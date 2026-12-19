import { applySubscription } from "@/lib/subscription-sync";
import { stripeObjectId } from "@/lib/subscription-coverage";
import { runBatch, type PendingItem, type RecoveryContext } from "./job";

interface Customer extends PendingItem {
  id: string;
  stripe_customer_id: string;
  tier_assignment_id: string | null;
}

/** The customer ID is saved before Stripe gets a Checkout URL. A completed
 * session can therefore be found even if no webhook ever saved its contract. */
export function recoverSubscriptionCheckouts(context: RecoveryContext) {
  const { db, client } = context;
  return runBatch("unlinked subscription checkouts", context, (limit, offset = 0) => db.from("restaurants")
    .select("id, restaurant_id:id, created_at, stripe_customer_id, tier_assignment_id", { count: "exact" })
    .is("stripe_subscription_id", null).is("closing_at", null).not("stripe_customer_id", "is", null)
    .order("created_at").order("id").range(offset, offset + limit - 1).returns<Customer[]>(), async row => {
    const sessions = await client.checkout.sessions.list({
      customer: row.stripe_customer_id, status: "complete", limit: 25,
    });
    const candidates = new Map<string, boolean>();
    for (const session of sessions.data) {
      const id = stripeObjectId(session.subscription);
      if (!id || session.mode !== "subscription" || session.status !== "complete"
        || session.client_reference_id !== row.id || stripeObjectId(session.customer) !== row.stripe_customer_id
        || session.payment_status === "unpaid") continue;
      candidates.set(id, candidates.get(id) === true || session.payment_status === "paid");
    }
    let candidate;
    for (const [id, paid] of candidates) {
      const sub = await client.subscriptions.retrieve(id);
      if (sub.metadata?.restaurant_id !== row.id || stripeObjectId(sub.customer) !== row.stripe_customer_id
        || (sub.metadata.tier_assignment_id && sub.metadata.tier_assignment_id !== row.tier_assignment_id)
        || (sub.status !== "trialing" && (sub.status !== "active" || !paid))) continue;
      if (candidate) throw new Error("Multiple completed subscription checkouts need reconciliation");
      candidate = sub;
    }
    if (!candidate) return false;
    // Null is intentional: a late recovery read cannot replace a linked contract.
    await applySubscription(candidate, db, client, null);
    const { data, error } = await db.from("restaurants").select("stripe_subscription_id").eq("id", row.id).maybeSingle();
    if (error) throw new Error(error.message);
    return data?.stripe_subscription_id === candidate.id;
  }, "restaurant_created_at_upper_bound");
}
