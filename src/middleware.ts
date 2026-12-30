import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { contentSecurityPolicy, loopbackDatabase } from "@/lib/csp";
import { FACTURAS_PATH } from "@/lib/facturas-access";
import { authConfirmRedirect } from "@/lib/auth-confirm-redirect";
import { keepLegacyCard } from "@/lib/loyalty/card-handles";
import { isRewardsPath, normalizeCode, rewardsBackPath } from "@/lib/loyalty/code";

type CookiesToSet = { name: string; value: string; options: CookieOptions }[];

/**
 * Keeps existing Supabase sessions fresh and carries the policy.
 *
 * The Content-Security-Policy lives here rather than in `next.config.ts`
 * because it holds a nonce, and a nonce has to be new on every request or it
 * is just a password an attacker can read off the page. Setting it on the
 * REQUEST is what lets Next stamp the same value on its own bootstrap script;
 * setting it on the response is what makes the browser enforce it.
 */
export async function middleware(request: NextRequest) {
  if (request.method === "GET" && isRewardsPath(request.nextUrl.pathname) && request.nextUrl.searchParams.has("c")) {
    // Printed cards still have a query. Bind the redirect to this browser so
    // the destination and Location carry only a random handle.
    const url = new URL("/rewards", request.url);
    const codes = request.nextUrl.searchParams.getAll("c");
    const back = rewardsBackPath(request.nextUrl.searchParams.get("back"));
    if (back) url.searchParams.set("back", back);
    const code = codes.length === 1 ? normalizeCode(codes[0]) : null;
    const handle = code ? crypto.randomUUID().replaceAll("-", "") : "";
    url.hash = `legacy=${handle}`;
    const response = NextResponse.redirect(url, {
      status: 303,
      headers: { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" },
    });
    if (code) await keepLegacyCard(response, handle, code);
    return response;
  }

  if (request.method === "GET" && request.nextUrl.pathname === "/auth/confirm") {
    const url = new URL(request.url);
    const tokenHash = url.searchParams.get("token_hash");
    if (tokenHash !== null) {
      const type = url.searchParams.get("type");
      url.searchParams.delete("token_hash");
      url.searchParams.delete("type");
      return authConfirmRedirect(url, tokenHash, type, 302);
    }
  }

  const nonce = btoa(crypto.randomUUID());
  const csp = contentSecurityPolicy(
    nonce,
    process.env.NODE_ENV !== "production",
    // A pull request's deployment. A real production build, so it needs none
    // of the development allowances — only the toolbar this repo's previews
    // are commented on, which the policy would otherwise silently refuse.
    process.env.VERCEL_ENV === "preview",
    // The GitHub gates' throwaway Supabase; "" for every deployed build.
    loopbackDatabase(process.env.NEXT_PUBLIC_SUPABASE_URL),
  );

  // Built fresh each time rather than snapshotted: Supabase refreshes the
  // session by writing cookies onto the REQUEST, and a response made from a
  // stale copy of its headers would send the old ones back.
  const carry = () => {
    const headers = new Headers(request.headers);
    headers.set("content-security-policy", csp);
    let response: NextResponse;
    // Mail clients POST the public link; opening that same link must still show the confirmation page.
    if (request.method === "POST" && request.nextUrl.pathname === "/tickets/stop") {
      const target = request.nextUrl.clone();
      target.pathname = "/api/tickets/stop";
      response = NextResponse.rewrite(target, { request: { headers } });
    } else {
      response = NextResponse.next({ request: { headers } });
    }
    response.headers.set("content-security-policy", csp);
    if (request.nextUrl.pathname === FACTURAS_PATH || /^\/r\/[^/]+\/factura\/?$/.test(request.nextUrl.pathname)) {
      response.headers.set("Referrer-Policy", "no-referrer");
    }
    return response;
  };

  let response = carry();
  if (!request.cookies.getAll().some(({ name }) => name.startsWith("sb-"))) {
    return response;
  }

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet: CookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = carry();
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options),
          );
        },
      },
    },
  );

  await supabase.auth.getUser();
  return response;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|api/cron(?:/|$)|api/webhooks/stripe(?:/|$)|manifest\\.webmanifest$|robots\\.txt$|sitemap\\.xml$|start/.*\\.mp4$|legal/.*\\.pdf$|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
