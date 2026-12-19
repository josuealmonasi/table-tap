import React from "react";
import { expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { es } from "@/lib/i18n/es";
import { translate } from "@/lib/i18n";

vi.stubGlobal("React", React);
vi.mock("@/lib/i18n/context", () => ({
  useT: () => (key: string, vars?: Record<string, string | number>) => translate(es, key, vars),
  useLocale: () => ({ locale: "es" }),
}));
vi.mock("@/components/ui/Toast.react-component", () => ({ useToast: () => vi.fn() }));
vi.mock("@/components/ui/ConfirmDialog.react-component", () => ({ useConfirm: () => vi.fn() }));
import TableRow from "@/components/dashboard/tables/TableRow.react-component";
import PhoneRequest from "@/components/table-membership/phone-request.react-component";

const row = (waiting: boolean) => renderToStaticMarkup(
  <TableRow table={{ id: "t", label: "1" } as never} qr={{ url: "u", svg: "" }} status={{ free: true, owed: 0, orders: 0 }}
    currency="MXN" waiting={waiting} onRename={vi.fn()} onDelete={vi.fn()} />,
);

it("a table with a phone waiting to join is not shown as free", () => {
  expect(row(false)).toContain(es.dash.tableFree);
  const waiting = row(true);
  expect(waiting).toContain(es.dash.tableWaitingPhone);
  expect(waiting).not.toContain(`>${es.dash.tableFree}<`);
  expect(waiting).toContain("tt-table-state-busy");
});

it("staff are asked about this phone, not another one", () => {
  const phone = { id: "68f70dc5", tableId: "t", tableLabel: "1", createdAt: "2026-12-10" };
  expect(renderToStaticMarkup(<PhoneRequest restaurantId="r" phone={phone} onDecided={vi.fn()} staff />)).toContain(es.join.staffAsk);
  expect(renderToStaticMarkup(<PhoneRequest restaurantId="r" phone={phone} onDecided={vi.fn()} />)).toContain(es.join.ask);
});
