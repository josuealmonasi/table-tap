import type { CookieMethodsServer } from "@supabase/ssr";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";
import { config, middleware } from "@/middleware";

const { createServerClient, getUser } = vi.hoisted(() => {
  const getUser = vi.fn(async () => ({}));
  const createServerClient = vi.fn<
    (url: string, key: string, options: { cookies: Required<CookieMethodsServer> }) => unknown
  >(() => ({ auth: { getUser } }));
  return { createServerClient, getUser };
});
vi.mock("@supabase/ssr", () => ({ createServerClient }));

beforeEach(() => vi.clearAllMocks());

it.each(["", "locale=es; diner=guest"])("carries a fresh CSP without creating an auth client (%j)", async (cookie) => {
  const request = new NextRequest("https://tabletap.shop/menu", { headers: { cookie } });

  const response = await middleware(request);
  const policy = response.headers.get("content-security-policy");
  expect(policy).toMatch(/'nonce-[^']+'/);
  expect(response.headers.get("x-middleware-request-content-security-policy")).toBe(policy);
  expect((await middleware(request)).headers.get("content-security-policy")).not.toBe(policy);
  expect(createServerClient).not.toHaveBeenCalled();
  expect(getUser).not.toHaveBeenCalled();
});

it.each(["sb-project-auth-token", "sb-project-auth-token.0"])("refreshes and forwards the session cookie %s", async (name) => {
  const request = new NextRequest("https://tabletap.shop/dashboard", {
    headers: { cookie: `${name}=original` },
  });
  getUser.mockImplementationOnce(async () => {
    const cookies = createServerClient.mock.calls[0][2].cookies;
    expect(cookies.getAll()).toContainEqual({ name, value: "original" });
    cookies.setAll([{ name, value: "refreshed", options: { path: "/" } }]);
    return {};
  });

  const response = await middleware(request);
  expect(createServerClient).toHaveBeenCalledTimes(1);
  expect(getUser).toHaveBeenCalledTimes(1);
  expect(response.headers.get("x-middleware-request-cookie")).toBe(`${name}=refreshed`);
  expect(response.cookies.get(name)).toMatchObject({ value: "refreshed", path: "/" });
  const policy = response.headers.get("content-security-policy");
  expect(policy).toMatch(/'nonce-[^']+'/);
  expect(response.headers.get("x-middleware-request-content-security-policy")).toBe(policy);
});

it.each([
  "/api/cron/recover",
  "/api/webhooks/stripe",
  "/api/webhooks/stripe/connect",
  "/manifest.webmanifest",
  "/legal/terminos.pdf",
  "/legal/aviso-de-privacidad.pdf",
])("excludes %s from middleware", (url) => {
  expect(unstable_doesMiddlewareMatch({ config, url })).toBe(false);
});

it.each([
  "/",
  "/menu",
  "/dashboard",
  "/auth/confirm",
  "/tickets/stop",
  "/api/tickets/stop",
  "/api/cron-status",
  "/api/webhooks/stripe-status",
  "/manifestXwebmanifest",
  "/legal/terminos",
])("keeps middleware for %s", (url) => {
  expect(unstable_doesMiddlewareMatch({ config, url })).toBe(true);
});
