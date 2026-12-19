import assert from "node:assert/strict";
import { actor, restaurant, value } from "./fixtures.mjs";

export function shift(db, tenant, opened, closed = null) {
  return value(db, `insert into cash_shifts
    (restaurant_id, opened_by, opening_amount, opened_at, closed_at, closed_by, counted_cash)
    values ($1, $2, 0, $3, $4, case when $4::timestamptz is not null then $2 end,
      case when $4::timestamptz is not null then 0 end)
    returning id as value`, [tenant, actor, opened, closed]);
}

export const dayCase = ["cash_shifts_for_day_v2", async db => {
  const { id: tenant } = await restaurant(db);
  const { id: other } = await restaurant(db);
  const start = "2025-03-02T00:00:00Z";
  const end = "2025-03-03T00:00:00Z";
  const bound = await shift(db, tenant, "2025-02-28T11:00:00Z", "2025-02-28T12:00:00Z");
  const legacy = await shift(db, tenant, "2025-03-01T11:00:00Z", "2025-03-01T12:00:00Z");
  const upperBoundary = await shift(db, tenant, "2025-03-01T13:00:00Z", "2025-03-01T14:00:00Z");
  const overlap = await shift(db, tenant, "2025-03-01T23:00:00Z", "2025-03-02T01:00:00Z");
  await shift(db, tenant, end);
  await shift(db, other, start);
  const payment = (shiftId, takenAt, recordedAt) => db.query(`insert into payments
    (restaurant_id, amount, method, actor_email, cash_shift_id, created_at, recorded_at)
    values ($1, 10, 'cash', $2, $3, $4, $5)`, [tenant, actor, shiftId, takenAt, recordedAt]);
  // Explicit attribution wins even when the device time misses that shift's interval.
  await payment(bound, "2025-02-28T12:05:00Z", start);
  await payment(null, "2025-03-01T11:30:00Z", "2025-03-02T02:00:00Z");
  await payment(upperBoundary, "2025-03-01T13:30:00Z", end);
  const { rows } = await db.query("select id from cash_shifts_for_day_v2($1, $2, $3)", [tenant, start, end]);
  assert.deepEqual(rows.map(r => r.id), [bound, legacy, overlap]);
}];
