import type { Metadata } from "next";
import localFont from "next/font/local";
import "./globals.css";
import { isFacturasOnlyRole } from "@/lib/facturas-access";
import { getMembership } from "@/lib/membership";
import { getPlatformAdmin } from "@/lib/admin";
import Navbar from "@/components/layout/Navbar.react-component";
import FrozenBanner from "@/components/dashboard/plan/FrozenBanner.react-component";
import TrialBanner from "@/components/dashboard/plan/TrialBanner.react-component";
import { trialNotice } from "@/lib/trial-notice";
import SuspendedBanner from "@/components/dashboard/SuspendedBanner.react-component";
import { dashboardFrozen } from "@/lib/plan";
import type { PlanStatus } from "@/lib/plan";
import SectionNav from "@/components/layout/SectionNav.react-component";
import TermsGate from "@/components/legal/TermsGate.react-component";
import { needsTerms } from "@/lib/legal";
import Footer from "@/components/layout/Footer.react-component";
import { ToastProvider } from "@/components/ui/Toast.react-component";
import { LocaleProvider } from "@/lib/i18n/context";
import { getLocale } from "@/lib/i18n/server";
import { NAV_FEATURES } from "@/lib/nav";
import { getPlan } from "@/lib/plan-server";
import { waitlistOpen } from "@/lib/waitlist-server";
import { can, type PlanFeature } from "@/lib/plan";
import ServiceWorkerRegistrar from "@/components/pwa/ServiceWorkerRegistrar.react-component";
import { createClient } from "@/lib/supabase/server";
import { currentUser } from "@/lib/current-user";
import { privateCacheIdentity } from "@/lib/private-cache-identity";
import DashboardCache from "@/components/layout/DashboardCache.react-component";

// One family, weight carries the hierarchy. The file lives in the repo
// (Archivo, SIL OFL 1.1 — src/app/fonts/Archivo-OFL.txt): next/font/google
// fetched it from Google at every build, and a bad answer from Google failed
// a Vercel deploy and a CI build on 2026-11-17 ("Cannot read properties of null
// (reading '1')" in its loader) with no code at fault. Google's latin subset of
// the variable font, weights 400–800: Spanish accents, ñ, ×, · and — included.
const archivo = localFont({
  src: "./fonts/archivo-latin.woff2",
  weight: "400 800",
  style: "normal",
  variable: "--tt-font",
  display: "swap",
});

export const metadata: Metadata = {
  title: "TableTap — Scan, Order, Enjoy",
  description: "QR table ordering for restaurants.",
};

export const dynamic = "force-dynamic";

// Site-wide chrome: Navbar only for logged-in restaurant users, Footer always.
export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // The navbar is drawn without the team's links when these cannot be read:
  // the page below asks the same question, gets the same failure (both are
  // cached per request), and shows the error screen with its retry. Letting
  // it throw here would skip that screen for Next's bare default.
  const admin = await getPlatformAdmin().catch(() => null);
  const membership = admin ? null : await getMembership().catch(() => null);
  const locale = await getLocale();
  const user = membership ? await currentUser() : null;
  const session = membership ? (await (await createClient()).auth.getSession()).data.session : null;
  // Membership was checked with getUser. A cookie alone cannot label a private
  // page: the label is refused unless the token is that verified user's.
  const cacheIdentity = membership && user
    ? privateCacheIdentity(session, membership.restaurant.id, membership.role, user.id)
    : null;

  // Which areas this tier includes at all. Read once here so the drawer, the
  // section bar and the home tiles cannot disagree about what exists.
  const facturasOnly = isFacturasOnlyRole(membership?.role);
  const plan = membership && !facturasOnly ? await getPlan(membership.restaurant.id) : null;
  // Derived, not listed. This named "pos" and nothing else, so the next tiered
  // area added to the nav was filtered out of it by a line that had no idea the
  // area existed — the link simply never appeared, on a plan that includes it.
  // The waitlist is a switch as well as a tier: off, it is a tab to nothing.
  // A failed read shows the tab, and the page says what it could not read.
  const waitlist = membership && plan && can(plan.limits, "waitlist")
    ? await waitlistOpen(membership.restaurant.id).catch(() => true) : false;
  const features: PlanFeature[] = plan
    ? NAV_FEATURES.filter(f => can(plan.limits, f) && (f !== "waitlist" || waitlist))
    : [];

  return (
    <html lang={locale} className={archivo.variable}>
      <body>
        {cacheIdentity && <meta name="tt-private-cache" content={cacheIdentity} />}
        <ServiceWorkerRegistrar identity={cacheIdentity} />
        <LocaleProvider locale={locale}>
          <ToastProvider>
            {(membership || admin) && (
              <DashboardCache identity={cacheIdentity}>
                {admin && (
                  <Navbar restaurantName="TableTap Admin" restaurantLogo="🛡️" role="admin" />
                )}
                {membership && (
                  <Navbar
                    restaurantName={membership.restaurant.name}
                    restaurantLogo={membership.restaurant.logo}
                    restaurantLogoUrl={membership.restaurant.logo_url}
                    role={membership.role}
                    plan={membership.restaurant.plan}
                    features={features}
                  />
                )}
                {membership && !facturasOnly && (
                  <SectionNav role={membership.role} features={features} />
                )}
                {admin && <SectionNav role="admin" />}
              </DashboardCache>
            )}
            {/* Only the team is offered the installable app. The manifest is
                linked here rather than through Next's metadata route because
                that one goes on every page — including a diner's menu, where an
                invitation to install the restaurant's dashboard is an odd thing
                to be shown. React hoists these into <head>. */}
            {membership && (
              <>
                <link rel="manifest" href="/manifest.webmanifest" />
                <link rel="apple-touch-icon" href="/icons/icon-180.png" />
                <meta name="mobile-web-app-capable" content="yes" />
                <meta name="apple-mobile-web-app-title" content="TableTap" />
                <meta name="apple-mobile-web-app-status-bar-style" content="default" />
              </>
            )}
            {/* Suspended by the platform: no new sales anywhere, so the whole
                team is told on every screen, not only the owner. */}
            {membership?.restaurant.suspended_at && <SuspendedBanner reason={membership.restaurant.suspended_reason} />}
            {/* The panel is read-only while the subscription is paused, and
                until now nothing on screen said so — the API answered 402 to
                saves the dashboard had happily offered. */}
            {membership &&
              dashboardFrozen(
                (membership.restaurant.plan_status ?? "active") as PlanStatus,
              ) && <FrozenBanner isOwner={membership.role === "owner"} />}
            {/* A payment failed and is being retried: the owner is told (terms,
                §5), everywhere, before anything freezes. */}
            {/* A free trial: how long is left and what comes after, to the owner. */}
            {membership?.role === "owner" && (() => {
              const notice = trialNotice(membership.restaurant);
              return notice ? <TrialBanner notice={notice} /> : null;
            })()}
            {membership?.role === "owner" && membership.restaurant.plan_status === "past_due" && (
              <FrozenBanner isOwner pastDue />
            )}
            {/* Only the owner is asked, and only in the dashboard: the diner's
                menu renders through this same layout, and holding up somebody's
                dinner over a contract with their restaurant would be absurd. */}
            {membership?.role === "owner" &&
              needsTerms(membership.restaurant.terms_version) && <TermsGate />}
            <main className="tt-flex-1">{children}</main>
            <Footer />
          </ToastProvider>
        </LocaleProvider>
      </body>
    </html>
  );
}
