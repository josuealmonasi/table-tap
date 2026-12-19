import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { messagesFor, translate } from "@/lib/i18n";
import type { KitchenTicket } from "@/lib/kitchen-ticket";
vi.mock("@/lib/i18n/context", () => ({ useLocale: () => ({ locale: "en" }),
  useT: () => (key: string) => translate(messagesFor("en"), key),
}));
vi.mock("../OrderDetailDialog.react-component", () => ({ default: () => null }));
vi.mock("../TicketWait.react-component", () => ({ default: ({ placedAt }: { placedAt: string }) => <time>{placedAt}</time> }));
import OrderCard from "../OrderCard.react-component";
vi.stubGlobal("React", React);

it("shows when the order was placed in the restaurant's zone, not the device's", () => {
  const order: KitchenTicket = { id: "ticket", code: "1234", restaurant_id: "r", status: "received",
    items: [], note: null, table_label: "1", created_at: "2026-12-10T19:27:00Z" };
  const html = renderToStaticMarkup(<OrderCard order={order} currency="MXN" onAdvance={vi.fn()} timeZone="America/Mexico_City" />);
  expect(html).toMatch(/<time>01:27/);
  expect(html).not.toMatch(/<time>07:27/);
});
