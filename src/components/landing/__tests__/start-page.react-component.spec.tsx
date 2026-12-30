// @vitest-environment jsdom
import { existsSync, readFileSync, statSync } from "node:fs";
import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("@/lib/i18n/context", () => ({ useT: () => (key: string) => key }));

import Clip from "../Clip.react-component";
import PlanPrices from "../PlanPrices.react-component";
import { messagesFor, translate } from "@/lib/i18n";
import type { PlanLimits } from "@/lib/plan";
import robots from "@/app/robots";
import sitemap from "@/app/sitemap";

const es = messagesFor("es");
const t = (key: string, vars?: Record<string, string | number>) => translate(es, key, vars);
const page = readFileSync("src/app/page.tsx", "utf8");
const plan = (over: Partial<PlanLimits>): PlanLimits => ({
  plan: "servicio", monthly_price: 899, order_fee: 0, fee_cap: null, max_tables: 15, max_staff: 10, ...over,
} as PlanLimits);

let root: Root | null = null;
let host: HTMLElement;
function render(node: ReactNode): void {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root?.render(node));
}

let seen: (entries: { isIntersecting: boolean }[]) => void;
let lessMotion = false;
const play = vi.fn(async () => {});
const pause = vi.fn();

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  lessMotion = false;
  play.mockClear();
  pause.mockClear();
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: typeof seen) { seen = callback; }
    observe() {}
    disconnect() {}
  });
  vi.stubGlobal("matchMedia", () => ({ matches: lessMotion }));
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(play);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(pause);
});
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("ships a small recording and a still for every clip on the page", () => {
  const names = [...page.matchAll(/<Clip name="(\w+)"/g)].map(match => match[1]);
  expect(names).toEqual(["pedido", "cocina", "caja", "espera"]);
  for (const name of names) {
    expect(existsSync(`public/start/${name}.jpg`), name).toBe(true);
    expect(statSync(`public/start/${name}.mp4`).size, name).toBeLessThan(1_000_000);
  }
  expect(existsSync("public/start/share.jpg")).toBe(true);
});

it("plays a clip only while it is on screen", () => {
  render(<Clip name="pedido" label="Un pedido" width={390} height={780} />);
  expect(play).not.toHaveBeenCalled();
  seen([{ isIntersecting: true }]);
  expect(play).toHaveBeenCalledTimes(1);
  seen([{ isIntersecting: false }]);
  expect(pause).toHaveBeenCalledTimes(1);
});

it("waits for a tap when the visitor asked for less motion", () => {
  lessMotion = true;
  render(<Clip name="pedido" label="Un pedido" width={390} height={780} />);
  seen([{ isIntersecting: true }]);
  expect(play).not.toHaveBeenCalled();
  act(() => host.querySelector("button")?.click());
  expect(play).toHaveBeenCalledTimes(1);
});

it("prices each plan from the rows it is given", () => {
  render(<PlanPrices t={t} foundersTaken={50} plans={[
    plan({ plan: "carta", monthly_price: 0, order_fee: 3, fee_cap: 699, max_tables: 0, max_staff: 2 }),
    plan({ monthly_price: 912 }),
  ]} />);
  const text = host.textContent ?? "";
  expect(text).toContain(t("plan.free"));
  expect(text).toContain("912.00");
  expect(text).toContain("699.00");
  expect([...host.querySelectorAll("a")].map(link => link.getAttribute("href"))).toEqual(["/signup", "/signup"]);
});

it("offers the year as ten months, and only on the plans that cost something", () => {
  render(<PlanPrices t={t} plans={[plan({ plan: "carta", monthly_price: 0, order_fee: 3 }), plan({ monthly_price: 899 })]} foundersTaken={3} />);
  const [carta, servicio] = [...host.querySelectorAll(".tt-tier")].map(card => card.textContent ?? "");
  expect(servicio).toMatch(/8,990[^ ]* al año: 2 meses gratis/);
  expect(carta).not.toContain("al año");
});

it("keeps the plan that is not on sale out of the price list", () => {
  expect(page).toContain('plan.plan !== "grupo"');
});

it("tells search engines about the public pages and no private one", () => {
  const paths = sitemap().map(entry => new URL(entry.url).pathname);
  const rules = robots().rules as { disallow: string[] };
  expect(paths).toContain("/");
  expect(rules.disallow).toContain("/dashboard");
  for (const path of paths) expect(rules.disallow.some(blocked => path.startsWith(blocked)), path).toBe(false);
});
