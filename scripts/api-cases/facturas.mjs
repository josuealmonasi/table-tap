import { createHmac, randomUUID } from "node:crypto";

const REQUESTS = "/api/facturas/requests";
const RESOLVE = "/api/facturas/resolve";
const fiscal = { rfc: "XAXX010101000", legalName: "API-Gate Customer", fiscalCp: "01000", regimen: "616", uso: "S01", locale: "en" };
const day = () => new Date().toISOString().slice(0, 10);

// The receipt emitter lands in PR 2b. Mint a token for the disposable
// fixture using the same wire format the API expects from that emitter.
function ticketToken(restaurantId, orderIds) {
  const secret = process.env.SUPABASE_SECRET_KEY;
  if (!secret) throw new Error("Missing CFDI fixture signing key");
  const body = Buffer.from(JSON.stringify({ restaurantId, orderIds })).toString("base64url");
  const signature = createHmac("sha256", secret).update(`cfdi-ticket-v1|${body}`).digest("base64url");
  return `${body}.${signature}`;
}

async function arrange(fx) {
  const restaurantId = randomUUID(), orderId = randomUUID();
  const name = `apicheck CFDI ${restaurantId}`;
  const cleanup = async () => {
    delete fx.cfdiCase;
    const { error } = await fx.admin.from("restaurants").delete().eq("id", restaurantId);
    if (error) throw error;
  };
  try {
    const { error } = await fx.admin.from("restaurants").insert({ id: restaurantId, name, timezone: "UTC", plan: "carta", plan_status: "active" });
    if (error) throw error;
    const order = await fx.admin.from("orders").insert({
      id: orderId, restaurant_id: restaurantId, items: [], subtotal: 12.34, total: 12.34,
      currency: "MXN", paid: true, status: "completed",
    });
    if (order.error) throw order.error;
    fx.cfdiCase = { restaurantId, orderId, name, ticketToken: ticketToken(restaurantId, [orderId]) };
    return cleanup;
  } catch (error) {
    await cleanup();
    throw error;
  }
}

function genericAck(body) {
  return body?.ok === true && Object.keys(body).length === 1;
}

export function facturasCases() {
  const headers = { cookie: "tt-locale=en" };
  const base = { as: "diner", method: "POST", headers };
  const ticketBody = f => ({
    ...fiscal, source: "ticket", restaurantId: f.cfdiCase.restaurantId, ticketToken: f.cfdiCase.ticketToken,
  });
  return [
    { ...base, name: "POST /api/facturas/resolve (settled ticket)", path: RESOLVE, expect: [200], arrange,
      body: f => ({ ticketToken: f.cfdiCase.ticketToken }),
      check: (d, f) => d.restaurantName === f.cfdiCase.name && typeof d.folio === "string"
        && d.purchaseDate === day() && d.total === 12.34 && d.currency === "MXN" && d.intakeOpen === true
        && Object.keys(d).length === 6 || "wrong purchase summary" },
    { ...base, name: "POST /api/facturas/resolve (signed ticket with missing purchase)", path: RESOLVE,
      body: () => ({ ticketToken: ticketToken(randomUUID(), [randomUUID()]) }), expect: [404],
      expectError: /This invoice ticket could not be found/ },
    { ...base, name: "POST /api/facturas/resolve (unsigned ID)", path: RESOLVE,
      body: { orderIds: [randomUUID()] }, expect: [400], expectError: /Check the invoice request details/ },
    { ...base, name: "POST /api/facturas/requests (manual reference)", path: REQUESTS, expect: [200], arrange,
      body: f => ({ ...fiscal, source: "manual", restaurantId: f.cfdiCase.restaurantId,
        folio: "HAND-TYPED", purchaseDate: day(), amount: 15, currency: "MXN" }),
      check: async (d, f) => {
        const { data, error } = await f.admin.from("cfdi_requests").select("source, folio")
          .eq("restaurant_id", f.cfdiCase.restaurantId).single();
        return !error && genericAck(d) && data?.source === "manual" && data.folio === "HAND-TYPED"
          || "manual request was not recorded or exposed details";
      } },
    { ...base, name: "POST /api/facturas/requests (ticket and replay)", path: REQUESTS, expect: [200], arrange, body: ticketBody,
      check: async (d, f) => {
        const replay = await fetch(`${f.base}${REQUESTS}`, { method: "POST",
          headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(ticketBody(f)) });
        const { data, error } = await f.admin.from("cfdi_claims").select("order_id")
          .eq("restaurant_id", f.cfdiCase.restaurantId).single();
        return !error && data?.order_id === f.cfdiCase.orderId && genericAck(d)
          && replay.ok && genericAck(await replay.json()) || "ticket was not claimed or replay exposed details";
      } },
    { ...base, name: "POST /api/facturas/requests (restaurant takes invoices elsewhere)", path: REQUESTS, expect: [409],
      arrange: async f => {
        const cleanup = await arrange(f);
        const { error } = await f.admin.from("restaurants").update({ factura_requests_enabled: false }).eq("id", f.cfdiCase.restaurantId);
        if (error) { await cleanup(); throw error; }
        return cleanup;
      },
      body: ticketBody, expectError: /no longer takes invoice requests here/ },
    { ...base, name: "POST /api/facturas/requests (wrong restaurant)", path: REQUESTS, expect: [400],
      body: f => ({ ...fiscal, source: "ticket", restaurantId: f.restaurant.id,
        ticketToken: ticketToken(randomUUID(), [randomUUID()]) }),
      expectError: /Check the invoice request details/ },
    { ...base, name: "POST /api/facturas/requests (closed manual purchase)", path: REQUESTS, expect: [409],
      body: f => ({ ...fiscal, source: "manual", restaurantId: f.restaurant.id,
        folio: "HAND-TYPED", purchaseDate: "2000-01-01", amount: 15, currency: "MXN" }),
      expectError: /Online invoice requests for this purchase are closed/ },
  ];
}
