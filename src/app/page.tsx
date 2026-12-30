import type { Metadata } from "next";
import Link from "next/link";
import Clip from "@/components/landing/Clip.react-component";
import PlanPrices from "@/components/landing/PlanPrices.react-component";
import { currentUser } from "@/lib/current-user";
import { messagesFor, translate } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n/server";
import { allPlans, foundersTaken } from "@/lib/plan-server";
import { SITE_URL } from "@/lib/site";

const ALSO = ["inventory", "costs", "loyalty", "facturas", "accounts", "report"] as const;
const QUESTIONS = ["equipment", "fee", "terminal", "offline", "cancel"] as const;
const PHONE = { width: 390, height: 780, phone: true };
const SCREEN = { width: 1024, height: 640 };

export async function generateMetadata(): Promise<Metadata> {
  const m = messagesFor(await getLocale());
  const title = translate(m, "landing.metaTitle");
  const description = translate(m, "landing.metaDescription");
  return {
    title, description, metadataBase: new URL(SITE_URL), alternates: { canonical: "/" },
    icons: { icon: "/icons/icon-192.png" }, twitter: { card: "summary_large_image" },
    openGraph: { title, description, url: "/", siteName: "TableTap", type: "website", images: [{ url: "/start/share.jpg", width: 1200, height: 630 }] },
  };
}

/** The prices, or null when they could not be read: the page still opens. */
async function readPrices() {
  try {
    const [plans, taken] = await Promise.all([allPlans(), foundersTaken()]);
    const onSale = plans.filter(plan => plan.plan !== "grupo");
    return onSale.length > 0 ? { plans: onSale, taken } : null;
  } catch (error) {
    console.error("start page prices not read:", error);
    return null;
  }
}

/** The start page: what TableTap does, seen working, and what it costs. */
export default async function Home() {
  const m = messagesFor(await getLocale());
  const t = (key: string, vars?: Record<string, string | number>) => translate(m, key, vars);
  const [prices, user] = await Promise.all([readPrices(), currentUser().catch(() => null)]);
  const start = user ? { href: "/dashboard", label: t("landing.panel") } : { href: "/signup", label: t("landing.signup") };
  return (
    <div className="tt-start">
      {!user && (
        <header className="container tt-start-bar">
          <span className="tt-serif tt-start-brand">TableTap</span>
          <Link className="tt-btn tt-btn-outline tt-btn-sm" href="/login">{t("landing.login")}</Link>
        </header>
      )}

      <section className="container tt-start-hero">
        <div className="tt-start-copy">
          <h1 className="tt-serif tt-start-title">{t("landing.title")}</h1>
          <p className="tt-start-lead">{t("landing.lead")}</p>
          <div className="tt-start-actions">
            <Link className="tt-btn tt-btn-primary tt-btn-lg" href={start.href}>{start.label}</Link>
            {prices && <a className="tt-btn tt-btn-outline tt-btn-lg" href="#precios">{t("landing.seePlans")}</a>}
          </div>
          <p className="tt-muted tt-start-note">{t("landing.trial")}</p>
        </div>
        <Clip name="pedido" label={t("landing.dinerClip")} {...PHONE} first />
      </section>

      <section className="container tt-start-row">
        <div className="tt-start-copy">
          <h2 className="tt-serif tt-start-h2">{t("landing.dinerTitle")}</h2>
          <p>{t("landing.dinerBody")}</p>
          <h2 className="tt-serif tt-start-h2 tt-start-next">{t("landing.kitchenTitle")}</h2>
          <p>{t("landing.kitchenBody")}</p>
        </div>
        <Clip name="cocina" label={t("landing.kitchenClip")} {...SCREEN} />
      </section>

      <section className="tt-start-band">
        <div className="container tt-start-row tt-start-row-flip">
          <div className="tt-start-copy">
            <h2 className="tt-serif tt-start-h2">{t("landing.tillTitle")}</h2>
            <p>{t("landing.tillBody")}</p>
          </div>
          <Clip name="caja" label={t("landing.tillClip")} {...SCREEN} />
        </div>
      </section>

      <section className="container tt-start-row tt-start-row-phone">
        <div className="tt-start-copy">
          <h2 className="tt-serif tt-start-h2">{t("landing.waitTitle")}</h2>
          <p>{t("landing.waitBody")}</p>
        </div>
        <Clip name="espera" label={t("landing.waitClip")} {...PHONE} />
      </section>

      <section className="container tt-start-block">
        <h2 className="tt-serif tt-start-h2">{t("landing.alsoTitle")}</h2>
        <dl className="tt-start-also">
          {ALSO.map(item => (
            <div key={item}>
              <dt>{t(`landing.also.${item}.title`)}</dt>
              <dd>{t(`landing.also.${item}.body`)}</dd>
            </div>
          ))}
        </dl>
        <p className="tt-muted tt-start-note">{t("landing.alsoNote")}</p>
      </section>

      {prices && (
        <section className="container tt-start-block" id="precios">
          <h2 className="tt-serif tt-start-h2">{t("landing.plansTitle")}</h2>
          <p className="tt-start-lead">{t("landing.plansLead")}</p>
          <PlanPrices t={t} plans={prices.plans} foundersTaken={prices.taken} />
        </section>
      )}

      <section className="container tt-start-block">
        <h2 className="tt-serif tt-start-h2">{t("landing.faqTitle")}</h2>
        <div className="tt-start-faq">
          {QUESTIONS.map(item => (
            <details key={item}>
              <summary>{t(`landing.faq.${item}.q`)}</summary>
              <p>{t(`landing.faq.${item}.a`)}</p>
            </details>
          ))}
        </div>
      </section>

      <section className="tt-start-band">
        <div className="container tt-start-end">
          <div>
            <h2 className="tt-serif tt-start-h2">{t("landing.endTitle")}</h2>
            <p>{t("landing.endBody")}</p>
          </div>
          <Link className="tt-btn tt-btn-primary tt-btn-lg" href={start.href}>{start.label}</Link>
        </div>
      </section>
    </div>
  );
}
