// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { messagesFor, translate } from "@/lib/i18n";

vi.mock("@/lib/i18n/context", () => ({ useT: () => (key: string) => translate(messagesFor("es"), key) }));

import CartCheckoutActions from "../CartCheckoutActions.react-component";

function render(node: React.ReactElement): HTMLDivElement {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  act(() => createRoot(host).render(node));
  return host;
}
afterEach(() => vi.unstubAllGlobals());

const note = "Para pagar al final, un mesero tiene que dejar entrar a este teléfono primero.";
const actions = (payLaterNeedsStaff: boolean, payLater = true) => (
  <CartCheckoutActions pay={{ payNow: true, payLater, payCounter: false }} acceptingOrders orderAtRegister={false}
    canCheckout loading={false} onCheckout={() => {}} payLaterNeedsStaff={payLaterNeedsStaff} />
);

it("says before the tap that pay later at an empty table needs a waiter", () => {
  expect(render(actions(true)).textContent).toContain(note);
});

it("says nothing once the phone is let in, or where pay later is not offered", () => {
  expect(render(actions(false)).textContent).not.toContain(note);
  expect(render(actions(true, false)).textContent).not.toContain(note);
});
