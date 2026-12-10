// ============================================================================
// Order ahead: a pickup's payment and its progress are one fact.
//
// A pickup is prepaid online (schema.sql, "Order ahead (pickup)"). Its order
// is paid in the transaction that confirms its `order_pickups` row
// (confirm_pickup_payment), and the money is one card payment against that
// order. So: every pickup order has its progress row; a pickup still awaiting
// payment is an unpaid pending order; a confirmed, ready or collected pickup
// is a paid order with a card payment of its own covering it; and a cancelled
// order is a cancelled or no-show pickup, and a cancelled pickup a cancelled
// order.
// ============================================================================

const CENT = 0.011;

/** Read every source before reporting success: a failed page is never an empty table. */
export async function checkPickups(db, { ok, bad }) {
  try {
    // Paged like `all`, on each table's own key: order_pickups has no `id`.
    const read = async (table, fields, filter = q => q, key = "id") => {
      const rows = [];
      for (;;) {
        const { data, error } = await filter(db.from(table).select(fields)).order(key).range(rows.length, rows.length + 999);
        if (error || !Array.isArray(data)) throw new Error(`${table}: ${error?.message ?? "missing rows"}`);
        if (!data.length) return rows;
        rows.push(...data);
      }
    };
    const orders = await read("orders", "id, restaurant_id, status, paid, total, pay_method",
      q => q.eq("fulfilment", "pickup"));
    const progress = new Map((await read("order_pickups", "order_id, restaurant_id, status", q => q, "order_id"))
      .map(p => [p.order_id, p]));
    const ids = new Set(orders.map(o => o.id));
    const paidCard = new Map();
    for (let i = 0; i < orders.length; i += 200) {
      const chunk = orders.slice(i, i + 200).map(o => o.id);
      for (const p of await read("payments", "id, order_id, method, amount", q => q.in("order_id", chunk))) {
        if (p.method === "card") paidCard.set(p.order_id, (paidCard.get(p.order_id) ?? 0) + Number(p.amount));
      }
    }

    const orphans = [...progress.values()].filter(p => !ids.has(p.order_id));
    const missing = orders.filter(o => !progress.has(o.id) || progress.get(o.id).restaurant_id !== o.restaurant_id);
    const disagree = orders.filter(o => {
      const p = progress.get(o.id);
      if (!p) return false;
      // A cancelled order is a cancelled (or no-show) pickup, and a cancelled pickup a cancelled order.
      if (o.status === "cancelled" && p.status !== "cancelled" && p.status !== "no_show") return true;
      if (p.status === "cancelled" && o.status !== "cancelled") return true;
      if (p.status === "cancelled" || p.status === "no_show") return false;
      return p.status === "awaiting_payment" ? (o.paid || o.status !== "pending_payment") : !o.paid;
    });
    const unbacked = orders.filter(o => o.paid && Number(o.total) > 0
      && (o.pay_method !== "card" || (paidCard.get(o.id) ?? 0) + CENT < Number(o.total)));

    orphans.length + missing.length === 0
      ? ok(`every pickup order has its own progress row and nothing else does (${orders.length} checked)`)
      : bad(`${missing.length} pickup order(s) without their progress row, ${orphans.length} row(s) without a pickup order: `
        + [...missing.map(o => o.id), ...orphans.map(p => p.order_id)].slice(0, 3).map(id => id.slice(0, 8)).join(", "));
    disagree.length === 0
      ? ok(`every pickup's progress agrees with orders.paid (${progress.size} checked)`)
      : bad(`${disagree.length} pickup(s) whose progress and payment disagree: `
        + disagree.slice(0, 3).map(o => `${o.id.slice(0, 8)} ${progress.get(o.id).status} paid=${o.paid}`).join(", "));
    unbacked.length === 0
      ? ok(`every paid pickup is covered by a card payment of its own (${orders.filter(o => o.paid).length} checked)`)
      : bad(`${unbacked.length} paid pickup(s) without their card payment: `
        + unbacked.slice(0, 3).map(o => `${o.id.slice(0, 8)} ${o.total} got ${(paidCard.get(o.id) ?? 0).toFixed(2)}`).join(", "));
  } catch (error) {
    bad(`cannot audit pickups: ${error.message}`);
  }
}
