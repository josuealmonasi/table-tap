import assert from "node:assert/strict";
import { restaurant, value } from "./fixtures.mjs";

// A combo is paused when one of its dishes is deleted, and never stands in the
// way of deleting the whole restaurant.

async function comboOfTwo(db) {
  const { id: tenant } = await restaurant(db);
  const menu = await value(db, "insert into menus (restaurant_id, name) values ($1, 'Contract') returning id as value", [tenant]);
  const combo = await value(db, `insert into promotions (restaurant_id, kind, name, combo_price)
    values ($1, 'combo', 'Contract combo', 50) returning id as value`, [tenant]);
  const dishes = [];
  for (const name of ["One", "Two"]) {
    const dish = await value(db, "insert into menu_items (restaurant_id, menu_id, name, price) values ($1, $2, $3, 30) returning id as value", [tenant, menu, name]);
    await db.query("insert into promotion_items (promotion_id, item_id, qty) values ($1, $2, 1)", [combo, dish]);
    dishes.push(dish);
  }
  return { tenant, combo, dishes };
}

export const menuComboCases = [
  ["deleting_a_dish_pauses_its_combo_for_review", async db => {
    const { combo, dishes } = await comboOfTwo(db);
    await db.query("delete from menu_items where id = $1", [dishes[0]]);
    const { rows: [left] } = await db.query("select active, combo_needs_review from promotions where id = $1", [combo]);
    assert.deepEqual(left, { active: false, combo_needs_review: true });
  }],
  ["a_restaurant_with_a_combo_can_be_deleted", async db => {
    const { tenant, combo } = await comboOfTwo(db);
    assert.equal((await value(db, "select admin_delete_restaurant($1, false) as value", [tenant])).outcome, "deleted");
    assert.equal(await value(db, "select count(*)::int as value from promotions where id = $1", [combo]), 0);
  }],
];
