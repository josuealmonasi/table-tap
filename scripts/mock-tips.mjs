/**
 * Shares the seeded shifts' tips (tip_splits and the two tables under it) through the
 * writer the app uses, so the demo's amounts are the ones it would compute.
 * The newest shift waits when there is another: the demo shows both states.
 */
export async function shareMockTips(pg, rid) {
  const { rows: [owner] } = await pg.query(
    "select r.owner_id id, u.email from restaurants r join auth.users u on u.id = r.owner_id where r.id = $1", [rid]);
  const { rows: team } = await pg.query(
    "select user_id, role from staff where restaurant_id = $1 and role in ('waiter', 'cashier', 'kitchen') order by role, user_id", [rid]);
  if (!owner || team.length === 0) return 0;
  const { rows: shifts } = await pg.query(
    "select shift_ids, period, closed_at, pool, split from tip_groups_v1($1, now()) order by closed_at desc", [rid]);
  const hours = { waiter: 800, cashier: 800, kitchen: 600 };
  let shared = 0;
  for (const shift of shifts.length > 1 ? shifts.slice(1) : shifts) {
    if (shift.split) continue;
    const { rows: [{ saved }] } = await pg.query(
      "select save_tip_split_v1($1, $2, $7, $3, $4, 'hours', $5, $6, null, gen_random_uuid()) saved",
      [rid, shift.shift_ids, owner.id, owner.email, JSON.stringify([...team.map(p => ({ user_id: p.user_id, units: hours[p.role] })), { name: "Luis", units: 400 }]), shift.pool.pool_cents, shift.period]);
    if (saved.outcome !== "saved") throw new Error(`the demo tips of ${shift.closed_at} were not shared: ${saved.outcome}`);
    await pg.query("update tip_splits set created_at = $2::timestamptz + interval '10 minutes' where id = $1 and $2::timestamptz < now() - interval '1 hour'",
      [saved.id, shift.closed_at]);
    shared++;
  }
  return shared;
}
