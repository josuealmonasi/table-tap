// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import RemoveStaffDialog from "../RemoveStaffDialog.react-component";
import { translate } from "@/lib/i18n";
import { en } from "@/lib/i18n/en";
import { es } from "@/lib/i18n/es";

const locale = vi.hoisted(() => ({ current: "en" }));
vi.mock("@/lib/i18n/context", () => ({
  useT: () => (key: string, vars?: Record<string, string | number>) => translate(locale.current === "en" ? en : es, key, vars),
}));
vi.mock("@/components/ui/Modal.react-component", () => ({ Modal: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});
afterEach(() => vi.unstubAllGlobals());

it.each([
  ["en", "server", "Remove", "Try again"],
  ["es", "network", "Quitar", "Intentar de nuevo"],
  ["en", "malformed", "Remove", "Try again"],
])("blocks removal after a %s %s preview failure and offers a retry", async (language, failure, removeLabel, retryLabel) => {
  locale.current = language;
  const fetcher = vi.fn();
  if (failure === "network") fetcher.mockRejectedValueOnce(new Error("offline"));
  else fetcher.mockResolvedValueOnce(failure === "server" ? Response.json({}, { status: 503 }) : Response.json({ printer: false }));
  fetcher.mockResolvedValueOnce(Response.json({ printer: true, accountsOpened: 2, role: "manager" }));
  vi.stubGlobal("fetch", fetcher);
  const onRemove = vi.fn(async () => null);
  const element = document.createElement("div");
  const root = createRoot(element);
  const button = (label: string) => [...element.querySelectorAll("button")].find(item => item.textContent === label)!;
  try {
    await act(async () => root.render(<RemoveStaffDialog member={{ id: "manager", name: "Ana" }}
      busy={false} onRemove={onRemove} onClose={vi.fn()} />));
    expect(element.querySelector('[role="alert"]')?.textContent).toBe(
      translate(language === "en" ? en : es, "dash.removePreviewFailed"),
    );
    expect(button(removeLabel).disabled).toBe(true);
    await act(async () => button(removeLabel).click());
    expect(onRemove).not.toHaveBeenCalled();
    await act(async () => button(retryLabel).click());
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(button(removeLabel).disabled).toBe(false);
    await act(async () => button(removeLabel).click());
    expect(onRemove).toHaveBeenCalledWith("manager", { resetPrinter: true, resetAccounts: false });
  } finally {
    await act(async () => root.unmount());
  }
});
