import { amount as plain } from "@/lib/costs/display";
import { packLabel } from "@/lib/costs/input";
import { dateLocale } from "@/lib/format";
import { escapeHtml as h } from "@/lib/html";
import { messagesFor, translate, type Locale } from "@/lib/i18n";
import type { Mail } from "@/lib/mail";
import { button, GAP, heading, highlight, INK, MUTED, mailPage, money, notes, rows, TABLE } from "./report-mail-parts";
import { WEEKLY_LIST, type WeeklyFigures } from "./weekly-figures";
import { weeklyCopy } from "./weekly-mail-copy";

interface WeeklyMailOptions {
  name: string;
  currency: string;
  timezone: string;
  locale: Locale;
  owner: boolean;
  dashboard: string;
  stop: string;
  oneClick: string;
}

/** A block of the email: warnings first, then plain rows, then a quiet line. */
interface Section { title: string; warnings?: string[]; rows?: string[][]; quiet?: string }

function sectionsOf(f: WeeklyFigures, { currency, locale }: WeeklyMailOptions): Section[] {
  const copy = weeklyCopy[locale];
  const number = new Intl.NumberFormat(dateLocale(locale));
  const messages = messagesFor(locale);
  // A deposit's day is a calendar day, not an instant: written in UTC, read in UTC.
  const dayName = new Intl.DateTimeFormat(dateLocale(locale), { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" });
  // Inside a Spanish sentence the comma after the weekday reads as a pause: "del martes 15 de diciembre".
  const dayLabel = (day: string) => dayName.format(new Date(`${day}T00:00:00Z`)).replace(locale === "es" ? ", " : "", locale === "es" ? " " : "");
  const more = (total: number) => total > WEEKLY_LIST ? copy.more(total - WEEKLY_LIST) : undefined;
  const names = (list: string[]) => [...list.slice(0, WEEKLY_LIST), ...(list.length > WEEKLY_LIST ? [copy.more(list.length - WEEKLY_LIST)] : [])].join(", ");
  const sections: Section[] = [];
  if (f.regulars) sections.push({ title: copy.regulars, rows: [
    [copy.returning, number.format(f.regulars.returning)], [copy.first, number.format(f.regulars.first)],
    ...(f.regulars.rewards ? [[copy.rewards, number.format(f.regulars.rewards)]] : []),
  ] });
  if (f.deposits) {
    const { short, unrecorded, checked } = f.deposits;
    const warnings = [
      ...short.slice(0, WEEKLY_LIST).map(d => copy.short(dayLabel(d.day), money(d.missing, currency))),
      ...(unrecorded ? [copy.unrecorded(unrecorded)] : []),
    ];
    sections.push({ title: copy.deposits, warnings, quiet: warnings.length ? more(short.length) : copy.allGood(checked) });
  }
  if (f.margins) {
    const { drops, belowCost } = f.margins;
    sections.push({ title: copy.margins, warnings: belowCost.length ? [copy.belowCost(names(belowCost))] : [],
      rows: drops.slice(0, WEEKLY_LIST).map(d => [`${d.name} (${copy.because(d.because.join(", "))})`, copy.less(money(d.less, currency))]),
      quiet: more(drops.length) });
  }
  if (f.buy) sections.push({ title: copy.buy, rows: f.buy.slice(0, WEEKLY_LIST).map(s => {
    const pack = packLabel(s.packSize, s.unit);
    return [s.urgent ? `${s.name} (${copy.urgent})` : s.name,
      `${s.packs} × ${plain(pack.size)} ${translate(messages, `costs.unitShort.${pack.unit}`)} · ${money(s.cost, s.currency)}`];
  }), quiet: more(f.buy.length) });
  return sections;
}

const sectionHtml = (s: Section): string => `${heading(s.title)}
    ${s.warnings?.length ? notes(s.warnings) : ""}
    ${s.rows?.length ? `<table ${TABLE} style="font-size:14px;margin:0 0 ${s.quiet ? 6 : 22}px;">${rows(s.rows, 6, INK, true)}</table>` : ""}
    ${s.quiet ? `<p style="margin:0 0 22px;font-size:13px;color:${MUTED};">${h(s.quiet)}</p>` : ""}`;

export function weeklyMail(f: WeeklyFigures, options: WeeklyMailOptions): Omit<Mail, "to"> {
  const { name, currency, timezone: timeZone, locale, owner, dashboard, stop, oneClick } = options;
  const copy = weeklyCopy[locale];
  const number = new Intl.NumberFormat(dateLocale(locale));
  const week = new Intl.DateTimeFormat(dateLocale(locale), { timeZone, day: "numeric", month: "long" }).formatRange(f.from, f.lastDay);
  const place = `${name} · ${week}`;
  const sales = money(f.sales, currency);
  const change = f.change === null ? copy.noComparison
    : `${f.change > 0 ? "▲ " : f.change < 0 ? "▼ " : ""}${Math.abs(f.change)}% ${copy.compare}`;
  const orders = number.format(f.orders);
  const average = copy.average(money(f.orders ? f.sales / f.orders : 0, currency));
  const sections = sectionsOf(f, options);
  const footer = copy.footer(name, owner);
  const html = mailPage(locale, `
    <p style="margin:0 0 18px;font-size:13px;color:${MUTED};">${h(place)}</p>
    <h1 style="margin:0 0 18px;font-size:22px;line-height:1.3;color:${INK};">${h(copy.headline)}</h1>
    <table ${TABLE} style="margin:0 0 24px;"><tr>${highlight(copy.sales, sales, change, true)}
      ${GAP}${highlight(copy.orders, orders, average, false)}</tr></table>
    ${sections.map(sectionHtml).join("\n    ")}
    ${button(dashboard, copy.dashboard)}
    <p style="margin:0;font-size:12px;line-height:1.5;color:${MUTED};">${h(footer)} <a href="${h(stop)}" style="color:${MUTED};">${h(copy.stop)}</a></p>`);
  const text = ["TableTap", place, copy.headline, "", `${copy.sales} · ${sales}`, change, `${copy.orders} · ${orders}`, average,
    ...sections.flatMap(s => ["", s.title, ...(s.warnings ?? []), ...(s.rows ?? []).map(r => r.join(" · ")), ...(s.quiet ? [s.quiet] : [])]),
    "", copy.dashboard, dashboard, "", footer, copy.stop, stop].join("\n");
  return { subject: `${copy.headline} · ${name}`, html, text,
    headers: { "List-Unsubscribe": `<${oneClick}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } };
}
