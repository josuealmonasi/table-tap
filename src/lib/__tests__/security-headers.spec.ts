import { describe, expect, it } from "vitest";
import fs from "node:fs";
import nextConfig from "../../../next.config";
import { unstable_getResponseFromNextConfig } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { contentSecurityPolicy, loopbackDatabase } from "@/lib/csp";
import { readLegacyCard } from "@/lib/loyalty/card-handles";
import { middleware } from "@/middleware";

/**
 * The headers every response carries.
 *
 * Vercel sends HSTS on its own and nothing else, which left the one gap this
 * app cannot afford: the dashboard settles bills, approves refunds and writes
 * off tables, so a page able to frame it can put its own buttons on top and
 * let a signed-in manager click them. These assert the header is configured at
 * all — the browser was asked separately whether it actually refuses, and it
 * does.
 */
describe("security headers", () => {
  async function headersFor(path = "/dashboard"): Promise<Headers> {
    return (await unstable_getResponseFromNextConfig({ url: `https://tabletap.test${path}`, nextConfig })).headers;
  }

  it.each(["/rewards", "/api/rewards", "/api/loyalty", "/api/loyalty/card-email"])(
    "%s forbids caching and referrers", async path => {
      const headers = await headersFor(path);
      expect(headers.get("cache-control")).toBe("private, no-store");
      expect(headers.get("referrer-policy")).toBe("no-referrer");
    },
  );

  it("moves a printed QR credential to a fragment before the rewards page renders", async () => {
    const menu = "/r/10000000-0000-4000-8000-000000000001";
    const query = new URLSearchParams({ c: "k7qm-3xw9-k7p2", back: menu, extra: "discard" });
    const path = `/rewards?${query}`;
    const response = await middleware(new NextRequest(`https://tabletap.test${path}`));
    expect(response.status).toBe(303);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    const target = new URL(response.headers.get("location")!);
    expect(target.origin).toBe("https://tabletap.test");
    expect(target.pathname).toBe("/rewards");
    expect([...target.searchParams]).toEqual([["back", menu]]);
    expect(target.hash).not.toContain("K7QM3XW9K7P2");
    const token = new URLSearchParams(target.hash.slice(1)).get("legacy");
    const cookie = response.cookies.get(`tt-loyalty-legacy-${token}`)!;
    const lookup = (header?: string) => new NextRequest("https://tabletap.test/api/rewards", { headers: header ? { cookie: header } : {} });
    expect(cookie).toMatchObject({ httpOnly: true, path: "/api/rewards", maxAge: 120 });
    expect(response.headers.get("set-cookie")).not.toContain("K7QM3XW9K7P2");
    expect(await readLegacyCard(lookup(), token)).toBeNull();
    expect(await readLegacyCard(lookup(`${cookie.name}=${cookie.value}`), token)).toBe("K7QM3XW9K7P2");
    const logging = nextConfig.logging;
    const incoming = logging && logging.incomingRequests;
    expect(incoming && typeof incoming === "object" && incoming.ignore?.some(rule => rule.test(path))).toBe(true);
  });

  it.each(["c=invalid", "c=K7QM3XW9K7P2&c=ABCD3XW9K7P2"])(
    "drops invalid or ambiguous legacy credentials and external return targets (%s)", async query => {
      const response = await middleware(new NextRequest(`https://tabletap.test/rewards?${query}&back=//other.test`));
      expect(response.headers.get("location")).toBe("https://tabletap.test/rewards#legacy=");
    },
  );

  it("refuses to be framed, by both the old header and the modern one", async () => {
    // The old one is here, for the static files the middleware does not run
    // on; the modern one is `frame-ancestors` in the policy it writes.
    expect((await headersFor()).get("x-frame-options")).toBe("DENY");
    expect(contentSecurityPolicy("n", false)).toContain("frame-ancestors 'none'");
  });

  it("lets this app open a camera, and nobody else", async () => {
    // `camera=()` is an EMPTY list and refuses our own page too. It did: the
    // scan-to-collect button shipped and could never open a lens, and the
    // waiter's table scanner would have been dead on arrival beside it.
    const policy = (await headersFor()).get("permissions-policy") ?? "";
    expect(policy).toContain("camera=(self)");
    expect(policy).toContain("microphone=()");
  });

  it("serves a file as what it says it is, never as what the bytes look like", async () => {
    expect((await headersFor()).get("x-content-type-options")).toBe("nosniff");
  });

  it("does not hand an order's URL to another site", async () => {
    // An order URL names an order. Off-site requests get the origin only.
    expect((await headersFor()).get("referrer-policy")).toBe(
      "strict-origin-when-cross-origin",
    );
  });

  it("never restricts payment — money gets no speculative header", async () => {
    // Checkout is a full-page redirect today, so denying `payment` would
    // change nothing. The day somebody puts Apple Pay on our own page, a
    // header nobody remembers writing is a bad way to find out.
    expect((await headersFor()).get("permissions-policy")).not.toContain("payment");
  });

  it("writes the policy in one place, not two", async () => {
    // Two Content-Security-Policy headers on one response are both enforced,
    // and the second one is always the one nobody remembers. It carries a
    // per-request nonce, so the middleware owns it.
    expect((await headersFor()).get("content-security-policy")).toBeNull();
  });
});

/**
 * What the app is allowed to load, and where it may talk to.
 *
 * Read from the source rather than from a browser, because the browser was
 * asked separately — every screen, both roles, at two widths — and the point
 * of these is to say what must never quietly come back.
 */
describe("the content security policy", () => {
  const live = contentSecurityPolicy("abc123", false);
  const dev = contentSecurityPolicy("abc123", true);
  const preview = contentSecurityPolicy("abc123", false, true);

  it("trusts the nonce it was given, and what that script loads", () => {
    expect(live).toContain("'nonce-abc123'");
    expect(live).toContain("'strict-dynamic'");
  });

  it("does not carry `unsafe-eval` in production", () => {
    // The hot reloader needs it. A policy that ships with it is not a policy.
    expect(live).not.toContain("unsafe-eval");
    expect(dev).toContain("unsafe-eval");
  });

  it("never allows an inline script", () => {
    // The one that would undo the whole thing. Inline STYLE is allowed and has
    // to be — the app styles elements with React's `style` attribute, and a
    // nonce cannot apply to an attribute.
    const scripts = /script-src ([^;]*)/.exec(live)?.[1] ?? "";
    expect(scripts).not.toContain("'unsafe-inline'");
    expect(live).toContain("style-src 'self' 'unsafe-inline'");
  });

  it("lets the browser reach us and our database, and nowhere else", () => {
    // The directive that matters most: a script that somehow ran has no
    // address to send anybody's bill to.
    const connect = /connect-src ([^;]*)/.exec(live)?.[1] ?? "";
    expect(connect.split(" ").filter(Boolean).sort()).toEqual([
      "'self'",
      "https://*.supabase.co",
      "wss://*.supabase.co",
    ]);
  });

  it("keeps localhost out of the live policy", () => {
    expect(live).not.toContain("localhost");
    expect(live).not.toContain("127.0.0.1");
    expect(dev).toContain("ws://127.0.0.1:*");
  });

  it("shuts the doors nothing in this app uses", () => {
    for (const shut of [
      "object-src 'none'",
      "frame-src 'none'",
      "frame-ancestors 'none'",
      // A `<base>` somebody injected rewrites every relative URL on the page,
      // including the ones that post money.
      "base-uri 'none'",
      "form-action 'self'",
    ]) {
      expect(live).toContain(shut);
    }
  });

  it("still allows what the app actually loads", () => {
    // Menu photography, the offline worker for the kitchen board, and the
    // fonts `next/font` self-hosts.
    expect(live).toContain("img-src 'self' data: blob: https://*.supabase.co");
    expect(live).toContain("worker-src 'self' blob:");
    expect(live).toContain("font-src 'self' data:");
  });

  it("upgrades http in production and leaves the dev server alone", () => {
    expect(live).toContain("upgrade-insecure-requests");
    expect(dev).not.toContain("upgrade-insecure-requests");
  });

  it("lets a preview keep the toolbar its pull requests are commented on", () => {
    // A preview is a real production build, so it gets none of the
    // development allowances — only this, and only there.
    expect(preview).toContain("https://vercel.live");
    expect(preview).not.toContain("unsafe-eval");
    expect(live).not.toContain("vercel.live");
    expect(dev).not.toContain("vercel.live");
  });
});

describe("a production build against a local database (the GitHub gates)", () => {
  it("names the local Supabase only when it is on this machine", () => {
    expect(loopbackDatabase("http://127.0.0.1:54321")).toBe("http://127.0.0.1:54321");
    expect(loopbackDatabase("http://localhost:54321/")).toBe("http://localhost:54321");
    expect(loopbackDatabase("https://abc.supabase.co")).toBe("");
    expect(loopbackDatabase("http://127.0.0.1.evil.example")).toBe("");
    expect(loopbackDatabase(undefined)).toBe("");
    expect(loopbackDatabase("not a url")).toBe("");
  });

  it("lets the browser reach that database and nothing else extra", () => {
    const local = contentSecurityPolicy("n", false, false, "http://127.0.0.1:54321");
    const connect = /connect-src ([^;]*)/.exec(local)?.[1] ?? "";
    expect(connect.split(" ").filter(Boolean).sort()).toEqual([
      "'self'",
      "http://127.0.0.1:54321",
      "https://*.supabase.co",
      "ws://127.0.0.1:54321",
      "wss://*.supabase.co",
    ]);
    expect(local).not.toContain("unsafe-eval");
    expect(local).not.toContain("upgrade-insecure-requests");
  });

  it("leaves a deployed build's policy exactly as it was", () => {
    const deployed = contentSecurityPolicy("n", false, false, loopbackDatabase("https://abc.supabase.co"));
    expect(deployed).toBe(contentSecurityPolicy("n", false));
  });
});

describe("the shipped framework is a patched one", () => {
  it("pins Next past the unauthenticated RCE advisories", () => {
    // GHSA-2xp9-vwfh-vxw4 (CVSS 9.5, AVIF image optimisation) and
    // GHSA-p293-qw3h-jr36 are both fixed in 15.5.24; the App Router DoS and
    // the two SSRFs in 15.5.21. A range that can resolve below 15.5.24 puts
    // an unauthenticated RCE back into a production install. 15.5.29 fixes
    // three more (GHSA-f3mh-rxg3-f5g2 HttpOnly cookie exposure,
    // GHSA-pc58-hwjq-p385 cross-client response injection, GHSA-7qx7-33qx-rqx2
    // SVG rejection bypass in the image optimiser).
    const { dependencies } = JSON.parse(fs.readFileSync("package.json", "utf8"));
    const floor = dependencies.next.replace(/^[\^~]/, "");
    const [maj, min, patch] = floor.split(".").map(Number);
    expect(maj).toBeGreaterThanOrEqual(15);
    if (maj === 15 && min === 5) expect(patch).toBeGreaterThanOrEqual(29);
  });

  it("holds the image decoder above its own advisories", () => {
    // Twice now the worst finding has been the image optimiser: first Next's
    // own AVIF path, then the library underneath it. sharp 0.34.x carries CVEs
    // in libvips and libheif, and Next asks for `^0.34.3 || ^0.35.4` — so an
    // install is free to pick the vulnerable half unless something says not
    // to. `next/image` runs this on menu photography a restaurant uploads.
    //
    // Checked in pnpm-workspace.yaml and not package.json, because pnpm 11
    // stopped reading `pnpm.overrides` from package.json and says so only in a
    // warning that is easy to miss — the first version of this fix sat in the
    // wrong file and changed nothing.
    const workspace = fs.readFileSync("pnpm-workspace.yaml", "utf8");
    const pinned = workspace.match(/^\s*sharp:\s*"\^?([\d.]+)"/m)?.[1];
    expect(pinned, "no sharp override in pnpm-workspace.yaml").toBeTruthy();
    const [maj, min, patch] = String(pinned).split(".").map(Number);
    expect(maj > 0 || min > 35 || (min === 35 && patch >= 4)).toBe(true);
  });
});
