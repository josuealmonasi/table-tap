import React from "react";
import type { Metadata } from "next";
import { isLocale, messagesFor } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n/server";
import { readWeeklyStopToken } from "@/lib/weekly-report-token";

export const metadata: Metadata = { robots: { index: false, follow: false }, referrer: "no-referrer" };

export default async function StopWeeklyReportPage({ searchParams }: {
  searchParams: Promise<{ t?: string | string[]; stopped?: string; lang?: string }>;
}) {
  const { t, stopped, lang } = await searchParams;
  const token = typeof t === "string" ? t : null;
  const person = readWeeklyStopToken(token);
  const copy = messagesFor(person?.locale ?? (isLocale(lang) ? lang : await getLocale())).weeklyReport;

  return <div className="tt-login"><div className="container"><section className="tt-login-card">
    <h1 className="tt-serif">{copy.preference}</h1>
    {stopped === "1" ? <p role="status">{copy.stopped}</p>
      : person && token ? <form method="post" action={`/api/weekly-report/stop?t=${encodeURIComponent(token)}`}>
        <button type="submit" name="stopWeekly" value="1" className="tt-btn tt-btn-primary">{copy.stopAction}</button>
      </form> : <p role="status">{copy.invalidLink}</p>}
  </section></div></div>;
}
