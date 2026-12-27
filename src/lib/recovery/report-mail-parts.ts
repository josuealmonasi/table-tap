import { formatMoney } from "@/lib/format";
import { escapeHtml as h } from "@/lib/html";
import type { Locale } from "@/lib/i18n";

/** The pieces the daily digest and the weekly report are built from: mail clients need tables and inline styles. */
export const TABLE = 'role="presentation" width="100%" cellpadding="0" cellspacing="0"';
export const INK = "#111113";
export const MUTED = "#6b6b72";
export const ACCENT = "#0e6e6e";
const LINE = "border-bottom:1px solid #e4e4e7;";

export const money = (amount: number, currency: string) => formatMoney(amount, currency).replace(/\.00$/, "");

export function rows(values: string[][], padding: number, color: string, borders = false): string {
  return values.map(([label, value], i) => {
    const style = `padding:${padding}px 0;${borders && i < values.length - 1 ? LINE : ""}`;
    return `<tr><td style="${style}">${h(label)}</td><td align="right" style="${style}color:${color};">${h(value)}</td></tr>`;
  }).join("");
}

export const heading = (title: string): string =>
  `<p style="margin:0 0 8px;font-size:15px;font-weight:700;color:${INK};">${h(title)}</p>`;

export const highlight = (label: string, value: string, detail: string, accent: boolean): string =>
  `<td width="50%" valign="top" style="padding:14px;${accent ? "background:#e7f1f1;" : "border:1px solid #e4e4e7;"}border-radius:10px;">
      <p style="margin:0;font-size:12px;color:#3a3a3f;">${h(label)}</p>
      <p style="margin:2px 0 0;font-size:24px;font-weight:700;color:${INK};">${h(value)}</p>
      <p style="margin:2px 0 0;font-size:12px;color:${accent ? ACCENT : MUTED};">${h(detail)}</p></td>`;

/** Between two highlights. An empty cell gives its width up on a phone; one with something in it does not. */
export const GAP = '<td width="10"><div style="width:10px;"></div></td>';

/** Lines somebody should act on. */
export const notes = (lines: string[]): string =>
  `<table ${TABLE} style="background:#fbf3e2;border-radius:10px;padding:6px 14px;margin:0 0 20px;font-size:14px;">
        ${lines.map(line => `<tr><td style="padding:7px 0;color:#3a3a3f;">${h(line)}</td></tr>`).join("")}
      </table>`;

export const button = (href: string, label: string): string =>
  `<p style="margin:0 0 22px;"><a href="${h(href)}" style="display:inline-block;background:${ACCENT};color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 22px;border-radius:8px;">${h(label)}</a></p>`;

export const mailPage = (locale: Locale, body: string): string =>
  `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
  <body style="margin:0;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#3a3a3f;">
  <table ${TABLE} style="background:#f4f4f5;padding:16px 12px 40px;"><tr><td align="center">
  <table ${TABLE} style="max-width:560px;background:#ffffff;border-radius:12px;padding:28px 26px;"><tr><td>
    <p style="margin:0 0 4px;font-size:14px;font-weight:700;color:${ACCENT};">TableTap</p>${body}
  </td></tr></table></td></tr></table></body></html>`;
