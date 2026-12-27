import { MARK } from "../api-fixtures.mjs";
import { ask, checked } from "../api-retry-fixture.mjs";

// Sharing a closed shift's tips. Each case owns a one-minute shift ten days ago
// and the MX$10 tip taken in it, and removes both, and the splits.
export function tipSplitCases(fx) {
  const r = fx.restaurant.id;
  const pool = (f, state) => checked(f.admin.rpc("tip_pool_v1", { p_restaurant: r, p_shift: state.shift }));
  const splits = (f, state) => checked(f.admin.from("tip_splits")
    .select("id, pool_cents, replaced_at, tip_split_shares(name, amount_cents), tip_split_shifts!inner(shift_id)").eq("restaurant_id", r).eq("tip_split_shifts.shift_id", state.shift));
  const body = (state, over = {}) => ({ shiftIds: [state.shift], period: "shift", basis: "hours", poolCents: state.cents, replaces: null, ref: state.ref,
    shares: [{ name: "Ana", units: 200 }, { name: "Luis", units: 100 }], ...over });
  const arrange = state => async f => {
    Object.assign(state, { shift: crypto.randomUUID(), payment: crypto.randomUUID(), ref: crypto.randomUUID() });
    const at = (seconds) => new Date(Date.now() - 10 * 86_400_000 + seconds * 1000).toISOString();
    const cleanup = async () => {
      try { await checked(f.admin.from("payments").delete().eq("restaurant_id", r).eq("id", state.payment).is("account_id", null)); }
      finally {
        try { await checked(f.admin.from("user_logs").delete().eq("restaurant_id", r).eq("entity", "cash").eq("action", "tips_split").gte("created_at", fx.startedAt)); }
        finally {
          const mine = await splits(f, state);
          if (mine.length) await checked(f.admin.from("tip_splits").delete().eq("restaurant_id", r).in("id", mine.map(s => s.id)));
          await checked(f.admin.from("cash_shifts").delete().eq("restaurant_id", r).eq("id", state.shift));
        }
      }
    };
    try {
      await checked(f.admin.from("cash_shifts").insert({ id: state.shift, restaurant_id: r, currency: fx.restaurant.currency,
        opening_amount: 0, counted_cash: 0, expected_cash: 0, difference: 0, opened_by: MARK, closed_by: MARK, opened_at: at(0), closed_at: at(60) }));
      await checked(f.admin.from("payments").insert({ id: state.payment, restaurant_id: r, amount: 110, tip: 10, method: "cash",
        actor_email: MARK, cash_shift_id: state.shift, created_at: at(30) }));
      state.cents = Number((await pool(f, state)).pool_cents);
      if (state.cents < 1000) throw new Error(`the pool holds ${state.cents} cents`);
      return cleanup;
    } catch (error) { await cleanup(); throw error; }
  };
  const base = state => ({ method: "POST", path: "/api/tip-split", arrange: arrange(state) });
  const shared = {}, moved = {}, replay = {}, waiter = {};
  return [
    { ...base(shared), as: "manager", name: "POST /api/tip-split (every cent of a shift's tips is shared)",
      body: () => body(shared), expect: [200],
      check: async (d, f) => {
        const [split, ...more] = await splits(f, shared);
        const shares = split?.tip_split_shares ?? [], sum = shares.reduce((s, p) => s + Number(p.amount_cents), 0);
        return more.length === 0 && split?.id === d.id && sum === shared.cents && shares.length === 2
          || `split ${JSON.stringify(split)}, more ${more.length}, pool ${shared.cents}`;
      } },
    { ...base(moved), as: "manager", name: "POST /api/tip-split (tips that moved since they were shown)",
      body: () => body(moved, { poolCents: moved.cents - 1 }), expect: [409], expectError: /tips changed|propinas cambiaron/i,
      effect: async f => (await splits(f, moved)).length === 0 || "a split was written" },
    { ...base(replay), as: "manager", name: "POST /api/tip-split (the same request twice leaves one split)",
      arrange: async f => {
        const cleanup = await arrange(replay)(f);
        try { replay.id = (await ask(f, "/api/tip-split", body(replay))).id; return cleanup; }
        catch (error) { await cleanup(); throw error; }
      },
      body: () => body(replay), expect: [200],
      check: async (d, f) => { const all = await splits(f, replay); return all.length === 1 && d.id === replay.id || `answered ${d.id}, stored ${JSON.stringify(all)}`; } },
    { ...base(waiter), as: "waiter", name: "POST /api/tip-split (a waiter does not share out their own tips)",
      body: () => body(waiter), expect: [403], effect: async f => (await splits(f, waiter)).length === 0 || "a split was written" },
    { name: "POST /api/settings (a manager shares tips by the week)", as: "manager", method: "POST", path: "/api/settings",
      arrange: async f => {
        const before = await checked(f.admin.from("restaurants").select("tip_period").eq("id", r).single());
        return async () => { await checked(f.admin.from("restaurants").update({ tip_period: before.tip_period }).eq("id", r)); };
      },
      body: { tip_period: "week" }, expect: [200],
      effect: async f => (await checked(f.admin.from("restaurants").select("tip_period").eq("id", r).single())).tip_period === "week" || "the period was not saved" },
    { name: "POST /api/settings (tips are not shared by the year)", as: "manager", method: "POST", path: "/api/settings",
      body: { tip_period: "year" }, expect: [400] },
  ];
}
