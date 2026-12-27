import { dateLocale } from "@/lib/format";
import { escapeHtml as h } from "@/lib/html";
import type { Locale } from "@/lib/i18n";
import type { Mail } from "@/lib/mail";
import type { DigestFigures } from "./digest-figures";
import { digestCopy } from "./digest-mail-copy";
import { button, GAP, heading, highlight, INK, MUTED, mailPage, money, notes, rows, TABLE } from "./report-mail-parts";

interface DigestMailOptions {
  name: string;
  currency: string;
  timezone: string;
  locale: Locale;
  owner: boolean;
  /** An outside address the owner added and its holder confirmed. */
  guest?: boolean;
  dashboard: string;
  stop: string;
  oneClick: string;
}

export function digestMail(f: DigestFigures, options: DigestMailOptions): Omit<Mail, "to"> {
  const { name, currency, timezone: timeZone, locale, owner, guest, dashboard, stop, oneClick } = options;
  const copy = digestCopy[locale];
  const date = new Intl.DateTimeFormat(dateLocale(locale), { timeZone, weekday: "long", day: "numeric", month: "long" }).format(f.day);
  const weekday = new Intl.DateTimeFormat(dateLocale(locale), { timeZone, weekday: "long" }).format(f.day);
  const number = new Intl.NumberFormat(dateLocale(locale));
  const place = `${name} · ${date}`;
  const amount = (value: number) => money(value, currency);
  const reduction = (value: number) => value ? `−${amount(value)}` : amount(0);
  const change = f.salesChange === null ? copy.noComparison
    : `${f.salesChange > 0 ? "▲ " : f.salesChange < 0 ? "▼ " : ""}${Math.abs(f.salesChange)}% ${copy.compare(weekday)}`;
  const tickets = `${number.format(f.count)} · ${amount(f.avgTicket)}`;
  const split = copy.split(f.dineIn, f.toGo);
  const amounts = [[copy.card, amount(f.card)], [copy.cash, amount(f.cash)],
    // Only when somebody paid with one: the rest of the restaurants have no such line.
    ...(f.saldo ? [[copy.saldo, amount(f.saldo)]] : []), [copy.tips, amount(f.tips)],
    [copy.discounts, reduction(f.discounts)], [`${copy.refunds} (${number.format(f.refunds.count)})`, reduction(f.refunds.amount)]];
  const a = f.attention;
  const attention = [
    a.discounts && copy.discountRequests(a.discounts),
    a.writeOffs && copy.writeOffs(a.writeOffs),
    a.offline && copy.offline(a.offline),
    a.accounts.count && copy.accounts(a.accounts.count, a.accounts.balances.map(b => money(b.amount, b.currency)).join(" · ")),
    a.stockouts.length && copy.stock(a.stockouts.length, a.stockouts.join(", ")),
    a.due && copy.due(a.due),
  ].filter((line): line is string => Boolean(line));
  const dishes = f.dishes.map(d => [d.name, number.format(d.qty)]);
  const footer = copy.footer(name, owner, guest);
  const html = mailPage(locale, `
    <p style="margin:0 0 18px;font-size:13px;color:${MUTED};">${h(place)}</p>
    <h1 style="margin:0 0 18px;font-size:22px;line-height:1.3;color:${INK};">${h(copy.headline)}</h1>
    <table ${TABLE} style="margin:0 0 18px;"><tr>${highlight(copy.sales, amount(f.sales), change, true)}
      ${GAP}${highlight(copy.orders, tickets, split, false)}</tr></table>
    <table ${TABLE} style="font-size:14px;margin:0 0 20px;">${rows(amounts, 7, INK, true)}</table>
    ${attention.length ? `${heading(copy.attention)}
      ${notes(attention)}` : ""}
    ${dishes.length ? `${heading(copy.dishes)}<table ${TABLE} style="font-size:14px;margin:0 0 22px;">${rows(dishes, 5, MUTED)}</table>` : ""}
    ${button(dashboard, copy.dashboard)}
    <p style="margin:0;font-size:12px;line-height:1.5;color:${MUTED};">${h(footer)} <a href="${h(stop)}" style="color:${MUTED};">${h(copy.stop)}</a></p>`);
  const lines = [...amounts.map(p => p.join(" · ")),
    ...(attention.length ? ["", copy.attention, ...attention] : []),
    ...(dishes.length ? ["", copy.dishes, ...dishes.map(p => p.join(" · "))] : [])];
  const text = ["TableTap", place, copy.headline, "", `${copy.sales} · ${amount(f.sales)}`, change,
    `${copy.orders} · ${tickets}`, split, "", ...lines, "", copy.dashboard, dashboard, "", footer, copy.stop, stop].join("\n");
  return { subject: `${copy.headline} · ${name}`, html, text,
    headers: { "List-Unsubscribe": `<${oneClick}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } };
}
