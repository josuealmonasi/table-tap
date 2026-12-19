import { expect, it } from "vitest";

import { orderRequestScope } from "@/lib/order-request";

const body = { method: "account" as const, accountId: "tab", items: [{ itemId: "milk", name: "Milk", price: 100, emoji: "", qty: 1, mods: {} }] };

it("display edits and object-key order do not change the requested meal", () => {
  expect(orderRequestScope("counter", body)).toBe(orderRequestScope("counter", {
    ...body, items: [{ ...body.items[0], name: "New menu label", price: 120 }],
  }));
});
