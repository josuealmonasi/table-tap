import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { printerForToken } from "@/lib/cloudprnt-printer";
import { jsonBody } from "@/lib/json-body";
import { isRateLimited } from "@/lib/rate-limit";
import { kitchenTicket } from "@/lib/ticket";
import { DEFAULT_LOCALE, messagesFor, translate } from "@/lib/i18n";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The kitchen printer's endpoint — Star CloudPRNT.
 *
 * The printer polls this URL over outbound HTTPS: POST asks "anything for
 * me?", GET collects it, DELETE confirms it came out. That direction matters —
 * nothing reaches into the restaurant's network, so no port forwarding, no
 * static IP, and no agent installed on somebody's Windows machine.
 *
 * SECURITY. A printer cannot log in, hold a session, or send a header we
 * choose. The URL it is configured with is the whole credential, which sets
 * the rules the rest of this file follows:
 *
 *   - the token is 32 random bytes, compared in constant time, and rotatable
 *     from the settings screen the moment anybody doubts it;
 *   - it names exactly one restaurant, and every query below is filtered by
 *     the id that token resolved to — never by anything in the request;
 *   - what it can obtain is a kitchen ticket: dishes, modifiers, and the name
 *     a walk-in gave. No totals, no card, no address, no diner account;
 *   - it is off until a restaurant turns printing on, so the surface does not
 *     exist for anyone who has not asked for it;
 *   - and it is rate limited per token, because an unauthenticated URL that
 *     runs a query is worth limiting whether or not the token is right.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function printerFor(token: string, use: "printer" | "confirm" = "printer") {
  if (!token || token.length < 32 || token.length > 128) return null;
  // Verified first, then counted. One shared per-address bucket let anybody on
  // the restaurant's network (the same public IP) use up the printer's
  // allowance and delay kitchen tickets (security sweep 2026-11-24). A known
  // printer now counts against its own restaurant: 120 a minute is generous
  // for a poll every few seconds. A wrong token gets nothing either way; the
  // lookup it costs is one indexed equality on a 32+ character random token
  // (unguessable), behind the firewall's per-address cap. Confirmations have
  // an allowance of their own: one refused because of polling leaves a ticket
  // that did print in the queue, and it prints again.
  const printer = await printerForToken(token);
  if (!printer) return null;
  return (await isRateLimited(`cloudprnt:${use}:${printer.restaurantId}`, 120, 60)) ? null : printer;
}

/** A printer's own address, as Star sends it: its MAC, however it is written. */
function deviceOf(mac: unknown): string | null {
  const hex = typeof mac === "string" ? mac.toLowerCase().replace(/[^0-9a-f]/g, "") : "";
  return hex.length === 12 ? hex : null;
}

/** As long as claim_kitchen_print_v2 keeps a ticket for the printer that took it. */
const HELD_MS = 2 * 60_000;

/**
 * The next ticket in queue order. Repeated failures send a job to the back. One
 * another printer took moments ago is that printer's, not this one's.
 */
async function pendingJob(restaurantId: string, device: string | null) {
  const db = createAdminClient();
  const { data } = await db
    .from("print_jobs")
    // A cancelled order is not work for the kitchen. Its job stayed in the
    // queue, and a printer that came back online printed the cancelled meal as
    // an ordinary ticket (sweep 4, finding 4). It is skipped, not deleted:
    // nothing else in the queue waits behind it. Nor is a card checkout whose
    // payment has not arrived.
    .select("delivery_token, orders!inner(status)")
    .eq("restaurant_id", restaurantId)
    .neq("orders.status", "cancelled")
    .neq("orders.status", "pending_payment")
    .is("printed_at", null)
    .or(["claimed_at.is.null", "claimed_by.is.null", "claim_failure_recorded.is.true",
      `claimed_at.lt.${new Date(Date.now() - HELD_MS).toISOString()}`, ...(device ? [`claimed_by.eq.${device}`] : [])].join(","))
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(1)
    .maybeSingle();
  return data ?? null;
}

/**
 * "Nothing waiting."
 *
 * The answer a real printer gets on a quiet counter, and — byte for byte — the
 * answer a wrong address gets. Written once because it was briefly written
 * twice, and the two differed: the wrong-address reply was missing
 * `mediaTypes` and `deleteMethod`, which turned a guess into a guess somebody
 * could confirm. The token is 32 random bytes, so nobody was going to guess it
 * — but a reply that says "not that one" is a reply that helps, and this one
 * should help nobody.
 */
// Plain text is the one format every CloudPRNT printer renders without a
// conversion step, and the one a test can assert on.
const IDLE = { jobReady: false, mediaTypes: ["text/plain"], deleteMethod: "DELETE" };

// POST — the printer's heartbeat, every few seconds. Answering `jobReady` is
// what makes it come back with a GET.
export async function POST(req: NextRequest, ctx: { params: Promise<{ token: string }> }) {
  const printer = await printerFor((await ctx.params).token);
  if (!printer) return NextResponse.json(IDLE);

  const poll = await jsonBody<{ printerMAC?: unknown }>(req);
  const job = await pendingJob(printer.restaurantId, deviceOf(poll?.printerMAC));
  if (!job) return NextResponse.json(IDLE);

  return NextResponse.json({ ...IDLE, jobReady: true, jobToken: job.delivery_token as string });
}

// GET — hand over the same ticket each time the printer names this delivery.
export async function GET(req: NextRequest, ctx: { params: Promise<{ token: string }> }) {
  const printer = await printerFor((await ctx.params).token);
  if (!printer) return new NextResponse(null, { status: 404 });

  const delivery = req.nextUrl.searchParams.get("token");
  if (!delivery || !UUID.test(delivery)) return new NextResponse(null, { status: 404 });

  const db = createAdminClient();
  const { data: job, error: lookupError } = await db
    .from("print_jobs")
    .select("order_id")
    .eq("delivery_token", delivery)
    .eq("restaurant_id", printer.restaurantId)
    .is("printed_at", null)
    .maybeSingle();
  if (lookupError) return new NextResponse(null, { status: 500 });
  if (!job) return new NextResponse(null, { status: 404 });
  const { data: order } = await db
    .from("orders")
    .select("id, items, note, table_label, customer_name, created_at, fulfilment")
    .eq("id", job.order_id as string)
    // Belt and braces: the job already named this restaurant, and the order
    // has to agree before a single character is printed.
    .eq("restaurant_id", printer.restaurantId)
    .maybeSingle();
  if (!order) return new NextResponse(null, { status: 404 });

  // The order can be cancelled, or a reprint can replace this copy, while it is
  // being read. The claim checks both under the order's lock: no paper then.
  // It also turns away a second printer on the same link.
  const { data: claimed, error: claimError } = await db.rpc("claim_kitchen_print_v2", {
    p_restaurant: printer.restaurantId, p_delivery: delivery, p_device: deviceOf(req.nextUrl.searchParams.get("mac")),
  });
  if (claimError) return new NextResponse(null, { status: 500 });
  if (!claimed) return new NextResponse(null, { status: 404 });

  // A pickup prints its handoff reference and promise, never its contact.
  const { data: pickup } = order.fulfilment === "pickup" ? await db.from("order_pickups")
    .select("handoff_ref, promised_at").eq("order_id", order.id as string)
    .eq("restaurant_id", printer.restaurantId).maybeSingle() : { data: null };

  // A printer carries no cookie, so nothing here can ask the reader what
  // language they want — the ticket has to pick one. It picks the app's own
  // default, which is Spanish for the same reason the menu is: this ships in
  // Mexico, and the person reading this ticket is standing in the kitchen.
  const messages = messagesFor(DEFAULT_LOCALE);
  const body = kitchenTicket(
    {
      id: order.id as string,
      items: order.items as never,
      note: order.note as string | null,
      table_label: order.table_label as string | null,
      customer_name: order.customer_name as string | null,
      created_at: order.created_at as string,
      pickup: pickup ? { ref: pickup.handoff_ref as string, promisedAt: pickup.promised_at as string } : null,
    },
    { name: printer.name, timeZone: printer.timeZone },
    (key, vars) => translate(messages, key, vars),
  );

  return new NextResponse(body, {
    status: 200,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });
}

// DELETE — it came out of the printer. Only then is the job closed.
export async function DELETE(req: NextRequest, ctx: { params: Promise<{ token: string }> }) {
  const printer = await printerFor((await ctx.params).token, "confirm");
  if (!printer) return new NextResponse(null, { status: 404 });

  // Close the job the printer was actually handed. The protocol echoes the
  // `jobToken` we sent, and using it matters the moment a restaurant points
  // two printers at one URL: closing "whatever is oldest" would let the
  // counter printer's confirmation throw away the kitchen's unprinted ticket.
  // Shape-checked before it reaches a query: a uuid column asked for something
  // that is not a uuid is a database error, not a 200 with nothing done.
  const echoed = req.nextUrl.searchParams.get("token");
  const delivery = echoed && UUID.test(echoed) ? echoed : null;
  if (!delivery) return new NextResponse(null, { status: 200 });

  // OK, 2xx and absent codes confirm printing. A failure keeps the copy queued.
  const code = req.nextUrl.searchParams.get("code");
  const db = createAdminClient();
  if (code !== null && !/^\s*(ok|2\d\d)\b/i.test(code)) {
    const { error } = await db.rpc("record_print_failure_v2", {
      p_restaurant: printer.restaurantId, p_delivery: delivery, p_device: deviceOf(req.nextUrl.searchParams.get("mac")),
    });
    return new NextResponse(null, { status: error ? 500 : 200 });
  }

  const { error } = await db
    .from("print_jobs")
    .update({ printed_at: new Date().toISOString(), consecutive_failures: 0 })
    .eq("delivery_token", delivery)
    // Scoped by the restaurant the TOKEN resolved to, so an echoed id from
    // somewhere else closes nothing.
    .eq("restaurant_id", printer.restaurantId)
    .is("printed_at", null)
    .not("claimed_at", "is", null);
  return new NextResponse(null, { status: error ? 500 : 200 });
}
