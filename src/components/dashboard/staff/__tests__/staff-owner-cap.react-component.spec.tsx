import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { translate } from "@/lib/i18n";
import { en } from "@/lib/i18n/en";
import { es } from "@/lib/i18n/es";
import { MAX_STAFF_OWNERS } from "@/lib/staff-owner-limit";

const state = vi.hoisted(() => ({ locale: "en", members: [] as { id: string; email: string; role: string; created_at: string }[] }));
vi.mock("@/lib/i18n/context", () => ({
  useT: () => (key: string, vars?: Record<string, string | number>) => translate(state.locale === "en" ? en : es, key, vars),
}));
vi.mock("@/hooks/useStaff", () => ({
  useStaff: () => ({ members: state.members, loading: false, error: null, refresh: vi.fn(), busy: false, addMember: vi.fn(), updateRole: vi.fn(), removeMember: vi.fn() }),
}));
vi.mock("@/components/ui/Toast.react-component", () => ({ useToast: () => vi.fn() }));
vi.mock("@/hooks/useRowMemory", () => ({ useRowMemory: () => 3 }));
vi.mock("@/components/layout/Breadcrumb.react-component", () => ({ default: () => null }));
vi.mock("@/components/ui/AddInDialog.react-component", () => ({ default: ({ children }: { children: (close: () => void) => React.ReactNode }) => <div data-invite>{children(() => {})}</div> }));
vi.stubGlobal("React", React);
const { default: StaffPanel } = await import("../StaffPanel.react-component");

const member = (id: string, role: string) => ({ id, email: `${id}@example.com`, role, created_at: "2026-12-01" });
const selects = (html: string) => [...html.matchAll(/<select[^>]*>([^]*?)<\/select>/g)].map(m => m[1]);
const hasOwner = (options: string) => /value="owner"/.test(options);

it.each(["en", "es"])("offers Owner to nobody new once the founder and staff owners fill the cap, and says why (%s)", locale => {
  state.locale = locale;
  // The founding owner holds one place, so MAX - 1 staff owners fill it.
  state.members = [...Array.from({ length: MAX_STAFF_OWNERS - 1 }, (_, i) => member(`owner${i}`, "owner")), member("cook", "kitchen")];
  const html = renderToStaticMarkup(<StaffPanel restaurantId="r" />);
  const [ownerRow, , cookRow, invite] = selects(html);
  expect(hasOwner(ownerRow)).toBe(true);
  expect(hasOwner(cookRow)).toBe(false);
  expect(hasOwner(invite)).toBe(false);
  expect(html).toContain(translate(locale === "en" ? en : es, "apiErr.ownerCap", { n: MAX_STAFF_OWNERS }));
});

it("applies the owner and Support caps to their own role options", () => {
  state.locale = "en"; state.members = [member("cook", "kitchen"), member("help", "support")];
  const html = renderToStaticMarkup(<StaffPanel restaurantId="r" supportSeats={1} />);
  expect(selects(html).every(hasOwner)).toBe(true);
  expect(html).not.toContain("data-owner-cap");
  const hasSupport = (options: string) => options.includes('value="support"');
  expect(selects(html).map(hasSupport)).toEqual([false, true, false]);
  expect(selects(renderToStaticMarkup(<StaffPanel restaurantId="r" supportSeats={2} />)).every(hasSupport)).toBe(true);
});
