import * as React from "react";
import { afterAll, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { messagesFor, translate } from "@/lib/i18n";
import type { AdminUserRow } from "../AdminPanel.react-component";

vi.stubGlobal("React", React);
afterAll(() => vi.unstubAllGlobals());
vi.mock("@/lib/i18n/context", () => ({
  useT: () => (key: string, vars?: Record<string, string>) => translate(messagesFor("es"), key, vars),
}));

const { default: AdminUsersTable } = await import("../AdminUsersTable.react-component");

const team: AdminUserRow[] = [
  { user_id: "u1", email: "ana@example.test", full_name: "Ana", role: "manager", restaurant_id: "r1", restaurant_name: "Bistro", plan: "casa" },
  { user_id: "me", email: "admin@example.test", role: "admin" },
];
const actions = { adminUserId: "me", busy: false, onEdit: () => {}, onDelete: () => {} };

describe("the admin users table", () => {
  it("inside a restaurant, drops the Restaurante column and keeps edit and delete", () => {
    const html = renderToStaticMarkup(<AdminUsersTable users={team} showRestaurant={false} {...actions} />);
    expect(html).not.toContain("Bistro");
    expect(html).not.toContain(">Restaurante<");
    expect(html).toContain("tt-admin-tr--team");
    expect(html).toContain("ana@example.test");
    expect(html.match(/<button/g)).toHaveLength(2);
  });

  it("below, still names each login's restaurant", () => {
    const html = renderToStaticMarkup(<AdminUsersTable users={team} showRestaurant {...actions} />);
    expect(html).toContain("Bistro");
    expect(html).not.toContain("tt-admin-tr--team");
  });

  it("says so when a restaurant has no logins", () => {
    expect(renderToStaticMarkup(<AdminUsersTable users={[]} showRestaurant={false} {...actions} />)).toContain("Sin usuarios todavía.");
  });
});
