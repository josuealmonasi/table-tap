import { randomUUID } from "node:crypto";
import { sendMail } from "@/lib/mail";
import { runBatch, type PendingItem, type RecoveryContext, type Snapshot } from "./job";
import { priceNoticeMail } from "./price-notice-mail";
import { intervalPrice, priceInterval, type BillingInterval } from "@/lib/plan-interval";

interface NoticeBody { to: string; subject: string; text: string; html: string }
interface Notice extends PendingItem {
  change_id: string;
  mail_body: NoticeBody | null;
  plan_price_changes: { new_monthly_price: number; effective_at: string };
  restaurants: { owner_id: string | null; stripe_subscription_id: string | null };
}
interface Claim { state: string; key: string; body: NoticeBody; first: boolean }

async function noticeBody(context: RecoveryContext, row: Notice, owner: string): Promise<NoticeBody | null> {
  // A saved body is already leased to the original owner. The claim checks
  // whether it is still safe to use and can return it without a new lookup.
  if (row.mail_body) return null;
  const { data, error } = await context.db.auth.admin.getUserById(owner);
  if (error || !data.user?.email) throw new Error("owner email unavailable");
  let current: number | undefined;
  let interval: BillingInterval = "month";
  const subscription = row.restaurants.stripe_subscription_id;
  if (subscription) {
    const sub = await context.client.subscriptions.retrieve(subscription);
    const price = sub.items.data.length === 1 ? sub.items.data[0].price : null;
    const billed = priceInterval(price?.recurring);
    if (!price || !billed || price.currency !== "mxn" || price.unit_amount == null) {
      throw new Error("subscription price unavailable");
    }
    interval = billed;
    current = price.unit_amount / 100;
  }
  const link = `${(process.env.NEXT_PUBLIC_SITE_URL ?? "https://tabletap.shop").replace(/\/$/, "")}/dashboard/plan`;
  return {
    to: data.user.email,
    ...priceNoticeMail({ current, interval, next: intervalPrice(Number(row.plan_price_changes.new_monthly_price), interval),
      effectiveAt: row.plan_price_changes.effective_at, link }),
  };
}

export async function recoverPriceNotices(context: RecoveryContext) {
  const { db } = context;
  return runBatch("price notices", context, async (limit, offset = 0) => {
    const result = await db.from("plan_price_notices")
      .select("change_id, restaurant_id, created_at, mail_body, plan_price_changes!inner(new_monthly_price, effective_at), restaurants!inner(owner_id, stripe_subscription_id)", { count: "exact" })
      .is("sent_at", null).or("move_skipped.is.null,move_skipped.neq.tier_changed")
      .order("created_at").order("change_id").order("restaurant_id").range(offset, offset + limit - 1).returns<Notice[]>();
    return result as Snapshot<Notice>;
  }, async row => {
    const owner = row.restaurants.owner_id;
    if (!owner) throw new Error("owner unavailable");
    const token = randomUUID();
    const body = await noticeBody(context, row, owner);
    const { data, error } = await db.rpc("claim_plan_price_notice_v1", {
      p_restaurant: row.restaurant_id, p_change: row.change_id, p_owner: owner, p_body: body, p_token: token,
    });
    if (error) throw new Error("notice claim unavailable");
    const claim = data as Claim;
    if (claim.state === "uncertain") throw new Error("notice delivery needs reconciliation");
    if (claim.state !== "ready") return false;
    const save = async (patch: object) => {
      const { error: saveError } = await db.from("plan_price_notices").update({
        ...patch, mail_claim_token: null, mail_claimed_at: null,
      }).eq("change_id", row.change_id).eq("restaurant_id", row.restaurant_id).eq("mail_claim_token", token);
      if (saveError) throw new Error("notice delivery record unavailable");
    };
    let sent;
    try {
      sent = await sendMail({
        ...claim.body, idempotencyKey: `price-notice/${row.change_id}/${row.restaurant_id}/${claim.key}`,
        throwOnUncertainDelivery: true,
        signal: AbortSignal.timeout(Math.min(1500, Math.max(1, context.deadline - Date.now()))),
      });
    } catch (err) {
      await save({ last_error: "mail delivery uncertain" });
      throw err;
    }
    if (!sent.sent) {
      // A later refusal cannot prove a previous ambiguous send was refused.
      await save({ last_error: "mail failed", ...(claim.first && {
        mail_body: null, mail_owner_id: null, mail_attempt_id: null, mail_attempted_at: null,
      }) });
      throw new Error("mail failed");
    }
    await save({ sent_at: new Date().toISOString(), last_error: null });
    return true;
  }, "created_at");
}
