import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
vi.stubGlobal("React", React);
vi.mock("@/lib/i18n/context", () => ({ useT: () => (key: string) => key }));
vi.mock("../DetailOverlay.react-component", () => ({ default: ({ children }: { children: React.ReactNode }) => <section>{children}</section> }));
vi.mock("../CartScreen.react-component", () => ({ default: () => <div id="cart" /> }));
import CartOverlay from "../CartOverlay.react-component";

it("puts the table admission notice inside the dialog's padding", () => {
  const props = {
    restaurant: { currency: "MXN" }, table: null, identity: null,
    cart: { items: [] },
    totals: { pricing: { subtotal: 0 }, soldOut: [], orderableItems: [], tipPct: 0, tipCustom: null, coupon: null, setCoupon: vi.fn() },
    admissionNotice: <p id="notice">wait</p>, onClose: vi.fn(),
  } as unknown as React.ComponentProps<typeof CartOverlay>;
  const html = renderToStaticMarkup(<CartOverlay {...props} />);
  expect(html).toContain('<div class="tt-p-4"><p id="notice">wait</p></div>');
  const bare = renderToStaticMarkup(<CartOverlay {...{ ...props, admissionNotice: null }} />);
  expect(bare).not.toContain("tt-p-4");
});
