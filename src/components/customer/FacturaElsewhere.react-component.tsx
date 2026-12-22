"use client";

import { useT } from "@/lib/i18n/context";

interface FacturaElsewhereProps {
  restaurantName: string;
  contact: string | null;
}

/** The invoice page of a restaurant that takes requests somewhere else. */
export default function FacturaElsewhere({ restaurantName, contact }: FacturaElsewhereProps) {
  const t = useT();
  return <div className="tt-landing"><section className="tt-login-card tt-factura-card">
    <h1 className="tt-serif tt-mt-0">{t("factura.title")}</h1>
    <h2 className="tt-serif tt-factura-restaurant">{restaurantName}</h2>
    <p>{t("factura.elsewhere")}</p>
    {contact && <p className="tt-factura-contact"><strong>{t("factura.contact")}</strong> {contact}</p>}
  </section></div>;
}
