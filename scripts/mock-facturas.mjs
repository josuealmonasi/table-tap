// Stable demo request for the layout and dialog sweeps. Fiscal values are synthetic.
export const DEMO_CFDI_REQUEST = "8d56f200-c756-44c8-91ba-4374441aaad1";

export async function seedFacturas(pg, restaurantId) {
  const { rows: [order] } = await pg.query(
    `select id, total, currency, created_at::date as sale_date from orders
     where restaurant_id = $1 and paid and not written_off and status = 'completed' and total > 0
     order by created_at desc, id limit 1`, [restaurantId],
  );
  if (!order) throw new Error("The invoice fixture needs a settled order");
  const folio = `ORD-${order.id.slice(0, 6).toUpperCase()}`;
  await pg.query(
    `insert into cfdi_requests (id, restaurant_id, source, status, folio, purchase_date, amount, currency, needs_review)
     values ($1, $2, 'manual', 'in_progress', $3, $4, $5, $6, true)`,
    [DEMO_CFDI_REQUEST, restaurantId, folio, order.sale_date, order.total, order.currency],
  );
  await pg.query(
    `insert into cfdi_request_private (request_id, restaurant_id, rfc, legal_name, fiscal_cp, regimen, uso_cfdi)
     values ($1, $2, 'XAXX010101000', 'Cliente de demostración', '01000', '616', 'S01')`,
    [DEMO_CFDI_REQUEST, restaurantId],
  );
  await pg.query("insert into cfdi_claims (request_id, restaurant_id, order_id) values ($1, $2, $3)",
    [DEMO_CFDI_REQUEST, restaurantId, order.id]);
  await pg.query("insert into cfdi_events (request_id, restaurant_id, actor, action) values ($1, $2, 'customer', 'submitted')",
    [DEMO_CFDI_REQUEST, restaurantId]);
}
