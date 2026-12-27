"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useToast } from "@/components/ui/Toast.react-component";
import { useT } from "@/lib/i18n/context";
import { confirmationCutoff, type StockEmailRecipient } from "@/lib/stock-email/recipient-status";
import { stockEmailSections, WEEKDAYS, type StockEmailSettings } from "@/lib/stock-email/settings";

type Settings = Required<StockEmailSettings>;
interface StockEmailResponse {
  settings?: Settings;
  recipients: StockEmailRecipient[];
  max?: number;
  error?: string;
  locked?: boolean;
  canDisable?: boolean;
}

const PATH = "/api/stock-email";

export default function StockEmailCard({ productsAllowed, ingredientsAllowed }: {
  productsAllowed: boolean;
  ingredientsAllowed: boolean;
}): React.JSX.Element {
  const t = useT();
  const toast = useToast();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [saved, setSaved] = useState<Settings | null>(null);
  const [recipients, setRecipients] = useState<StockEmailRecipient[]>([]);
  const [access, setAccess] = useState({ locked: false, canDisable: false });
  const [inviteCutoff, setInviteCutoff] = useState("");
  const [max, setMax] = useState(10);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(PATH, { signal: controller.signal });
        if (!response.ok) throw new Error("Could not load stock email");
        const data: StockEmailResponse = await response.json();
        if (controller.signal.aborted || !data.settings) return;
        setSettings(data.settings);
        setSaved(data.settings);
        setRecipients(data.recipients);
        setInviteCutoff(confirmationCutoff(Date.now()));
        setAccess({ locked: data.locked === true, canDisable: data.canDisable === true });
        if (data.max) setMax(data.max);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    }
    void load();
    return () => controller.abort();
  }, []);

  async function change(method: "PATCH" | "POST" | "DELETE", body: StockEmailSettings | { email: string } | { id: string }): Promise<void> {
    if (busy) return;
    setBusy(true);
    try {
      const response = await fetch(PATH, {
        method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      const data: StockEmailResponse = await response.json();
      if (!response.ok) { toast(data.error ?? t("apiErr.generic"), "error"); return; }
      setRecipients(data.recipients);
      setInviteCutoff(confirmationCutoff(Date.now()));
      if (data.settings) {
        setSettings(data.settings);
        setSaved(data.settings);
      }
      if (method === "POST") setEmail("");
      toast(t("stockEmail.saved"));
    } catch {
      toast(t("done.networkError"), "error");
    } finally {
      setBusy(false);
    }
  }

  function save(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (settings) void change("PATCH", access.locked ? { enabled: false } : settings);
  }

  const hasPlanSection = productsAllowed || ingredientsAllowed;
  const sections = settings && stockEmailSections(settings, productsAllowed, ingredientsAllowed);
  const needsSection = Boolean(settings?.enabled && !sections?.products && !sections?.ingredients);
  const canEdit = hasPlanSection && !access.locked;
  const canToggle = canEdit || (saved?.enabled && (!access.locked || access.canDisable));
  const hasRoom = recipients.filter(recipient => recipient.status !== "stopped").length < max;

  function add(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    void change("POST", { email });
  }

  function toggleDay(day: number): void {
    if (!settings) return;
    const days = settings.days.includes(day) ? settings.days.filter(value => value !== day) : [...settings.days, day];
    if (days.length) setSettings({ ...settings, days: days.sort((a, b) => a - b) });
  }

  return (
    <section className="tt-section" id="stock-email">
      <div className="tt-section-head"><h3 className="tt-serif tt-m-0">{t("stockEmail.title")}</h3></div>
      {failed && <p className="tt-field-error" role="alert">{t("stockEmail.loadFailed")}</p>}
      {!settings && !failed && <p role="status" className="tt-muted">{t("common.loading")}</p>}
      {settings && <>
        <form className="tt-stock-email-form" onSubmit={save}>
          <label className="tt-settings-toggle">
            <span>{t("stockEmail.enable")}</span>
            <span className="tt-switch">
              <input type="checkbox" checked={settings.enabled} disabled={busy || !canToggle}
                onChange={e => setSettings({ ...settings, enabled: e.target.checked })} />
              <span className="tt-switch-track" />
            </span>
          </label>
          {access.locked && <p className="tt-muted">{t("stockEmail.locked")}</p>}
          {needsSection && <p className="tt-muted" role="status">
            {t(hasPlanSection ? "stockEmail.noSections" : "stockEmail.noPlanSections")}
          </p>}
          {settings.enabled && canEdit && <>
            {productsAllowed && <label className="tt-settings-toggle">
              <span>{t("stockEmail.products")}</span>
              <input type="checkbox" checked={settings.products} disabled={busy}
                onChange={e => setSettings({ ...settings, products: e.target.checked })} />
            </label>}
            {ingredientsAllowed && <label className="tt-settings-toggle">
              <span>{t("stockEmail.ingredients")}</span>
              <input type="checkbox" checked={settings.ingredients} disabled={busy}
                onChange={e => setSettings({ ...settings, ingredients: e.target.checked })} />
            </label>}
            <label className="tt-field"><span className="tt-mod-label">{t("stockEmail.scope")}</span>
              <select className="tt-input" value={settings.scope} disabled={busy}
                onChange={e => setSettings({ ...settings, scope: e.target.value === "all" ? "all" : "low" })}>
                <option value="low">{t("stockEmail.low")}</option><option value="all">{t("stockEmail.all")}</option>
              </select>
            </label>
            <label className="tt-field"><span className="tt-mod-label">{t("stockEmail.hour")}</span>
              <select className="tt-input" value={settings.hour} disabled={busy}
                onChange={e => setSettings({ ...settings, hour: Number(e.target.value) })}>
                {Array.from({ length: 24 }, (_, hour) =>
                  <option key={hour} value={hour}>{String(hour).padStart(2, "0")}:00</option>)}
              </select>
            </label>
            <div className="tt-field">
              <span className="tt-mod-label" id="stock-email-days">{t("stockEmail.days")}</span>
              <div className="tt-chips" role="group" aria-labelledby="stock-email-days">
                {WEEKDAYS.map(day => {
                  const selected = settings.days.includes(day);
                  return <button key={day} type="button" aria-pressed={selected}
                    disabled={busy || (selected && settings.days.every(value => value === day))}
                    className={`tt-chip${selected ? " tt-chip-on" : ""}`} onClick={() => toggleDay(day)}>
                    {t(`stockEmail.weekday.d${day}`)}
                  </button>;
                })}
              </div>
            </div>
          </>}
          <div className="tt-prodform-actions">
            <button type="submit" className="tt-btn tt-btn-primary tt-btn-sm"
              disabled={busy || settings === saved || needsSection || !canToggle}>{t("common.save")}</button>
          </div>
        </form>
        <p className="tt-muted">{t("stockEmail.recipients", { max })}</p>
        {recipients.length > 0 && <ul className="tt-stock-email-recipients">
          {recipients.map(recipient => {
            const stopped = recipient.status === "stopped";
            const pending = recipient.status === "pending";
            const expired = pending && Date.parse(recipient.confirm_sent_at) < Date.parse(inviteCutoff);
            return <li key={recipient.id} className="tt-flex tt-flex-wrap tt-items-center tt-gap-2">
              <span className="tt-stock-email-address">{recipient.email}</span>
              {(stopped || pending) && <span className="tt-badge">
                {t(stopped ? "stockEmail.stopped" : expired ? "stockEmail.expired" : "stockEmail.pending")}
              </span>}
              {canEdit && (stopped || expired) && <button type="button" className="tt-btn tt-btn-ghost tt-btn-sm"
                disabled={busy || (stopped && !hasRoom)} aria-label={t("stockEmail.resendTo", { email: recipient.email })}
                onClick={() => void change("POST", { email: recipient.email })}>{t("stockEmail.resend")}</button>}
              {canEdit && !stopped && <button type="button" className="tt-btn tt-btn-ghost tt-btn-sm" disabled={busy}
                aria-label={t("stockEmail.remove", { email: recipient.email })}
                onClick={() => void change("DELETE", { id: recipient.id })}>{t("common.remove")}</button>}
            </li>;
          })}
        </ul>}
        {recipients.some(r => r.status === "pending" && Date.parse(r.confirm_sent_at) >= Date.parse(inviteCutoff)) && (
          <p className="tt-muted tt-text-13 tt-m-0">{t("stockEmail.pendingHint")}</p>
        )}
        {canEdit && hasRoom && <form className="tt-add-section" onSubmit={add}>
          <input className="tt-input" type="email" required value={email} aria-label={t("stockEmail.address")}
            placeholder={t("stockEmail.address")} onChange={e => setEmail(e.target.value)} />
          <button type="submit" className="tt-btn tt-btn-primary tt-btn-sm"
            disabled={busy || !email.trim()}>{t("stockEmail.add")}</button>
        </form>}
      </>}
    </section>
  );
}
