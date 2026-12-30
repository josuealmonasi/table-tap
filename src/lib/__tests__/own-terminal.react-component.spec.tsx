import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

vi.mock("@/lib/i18n/context", () => ({ useT: () => (key: string) => key }));

import OwnTerminalCard from "@/components/dashboard/settings/OwnTerminalCard.react-component";
import BillActions from "@/components/customer/BillActions.react-component";

beforeEach(() => { vi.stubGlobal("React", React); });

const card = (registerAllowed: boolean, tablesAllowed: boolean) =>
  renderToStaticMarkup(<OwnTerminalCard registerAllowed={registerAllowed} tablesAllowed={tablesAllowed} unlocksWith="caja" />);

it("tells a restaurant with tables how to offer its terminal, and that Stripe stays", () => {
  const html = card(true, true);
  for (const step of ["tables", "charge", "deposits"]) expect(html).toContain(`ownTerminal.step.${step}`);
  expect(html).toContain("ownTerminal.both");
});

it("sends a register-only plan to the till, never to a switch it does not have", () => {
  const html = card(true, false);
  expect(html).toContain("ownTerminal.step.till");
  expect(html).not.toContain("ownTerminal.step.tables");
  expect(html).not.toContain("ownTerminal.both");
});

it("names the plan instead of steps where there is no register", () => {
  const html = card(false, false);
  expect(html).toContain("plan.needs.pos");
  expect(html).not.toContain("ownTerminal.step");
});

it("says how the table can pay beside the online button, and not twice when it is the only way", () => {
  const props = { called: false, busy: false, reasonKey: "bill.cashOnly", onPayOnline: vi.fn(), onPayAtTable: vi.fn() };
  expect(renderToStaticMarkup(<BillActions {...props} alone={false} />)).toContain("bill.payAtTableHint");
  expect(renderToStaticMarkup(<BillActions {...props} alone />)).not.toContain("bill.payAtTableHint");
});
