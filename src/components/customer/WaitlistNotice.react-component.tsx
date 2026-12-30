"use client";

import { useEffect, useState } from "react";
import { useConfirm } from "@/components/ui/ConfirmDialog.react-component";
import { Modal } from "@/components/ui/Modal.react-component";
import { useWaitlistPlace } from "@/hooks/useWaitlistPlace";
import { useT } from "@/lib/i18n/context";
import { WAITLIST_NAME_MAX, WAITLIST_PARTY_MAX } from "@/lib/waitlist";

interface WaitlistNoticeProps {
  restaurantId: string;
  /** What the scanned QR carried; without it a phone can only follow its place. */
  joinKey: string | null;
}

/** The group's place in line, over the menu it reads while it waits. */
export default function WaitlistNotice({ restaurantId, joinKey }: WaitlistNoticeProps) {
  const t = useT();
  const confirm = useConfirm();
  const { answer, unread, busy, error, join, leave } = useWaitlistPlace(restaurantId);
  const [name, setName] = useState("");
  const [party, setParty] = useState("");
  // The table they were last told about: read once, the card keeps saying it.
  const [heard, setHeard] = useState<string | null>(null);
  const place = answer?.place ?? null;
  const tableUrl = place?.status === "seated" ? place.tableUrl : null;
  // Seated: the table's own page is where ordering is. The browser's back
  // button would only return here, and here only sends them on again.
  useEffect(() => { if (tableUrl) window.location.replace(tableUrl); }, [tableUrl]);

  if (!answer) {
    return <div className="tt-wait-card" role="status">{t(unread ? "waitlist.unread" : "waitlist.checking")}</div>;
  }

  if (place?.status === "seated") {
    return (
      <div className="tt-wait-card tt-wait-ready" role="status">
        <strong>{t("waitlist.seated", { table: place.tableLabel ?? "" })}</strong>
        {tableUrl && <a className="tt-btn tt-btn-primary" href={tableUrl}>{t("waitlist.openTable")}</a>}
      </div>
    );
  }

  if (place?.status === "waiting" || place?.status === "called") {
    const called = place.status === "called";
    const ahead = place.ahead === 0 ? t("waitlist.next") : place.ahead === 1 ? t("waitlist.aheadOne") : t("waitlist.ahead", { n: place.ahead });
    async function askLeave(): Promise<void> {
      if (await confirm({ title: t("waitlist.leaveTitle"), message: t("waitlist.leaveMsg"), confirmLabel: t("waitlist.leave"), danger: true })) await leave();
    }
    return (
      <div className={`tt-wait-card${called ? " tt-wait-ready" : ""}`}>
        <div role="status">
          <strong className="tt-wait-main">{called ? t("waitlist.ready", { table: place.tableLabel ?? "" }) : ahead}</strong>
          <p>{t(called ? "waitlist.readyHelp" : "waitlist.waitingHelp")}</p>
        </div>
        <div className="tt-wait-foot">
          <span>{t(place.party === 1 ? "waitlist.whoOne" : "waitlist.who", { name: place.name, n: place.party })}</span>
          <button type="button" className="tt-btn tt-btn-ghost tt-btn-sm" disabled={busy} onClick={() => void askLeave()}>{t("waitlist.leave")}</button>
        </div>
        {unread && <p role="status">{t("waitlist.stale")}</p>}
        {error && <p role="alert">{error}</p>}
        {/* The card is behind an open cart, and off screen once they scroll the menu. */}
        <Modal open={called && heard !== place.tableLabel} onClose={() => setHeard(place.tableLabel)} maxWidth={380} title={t("waitlist.ready", { table: place.tableLabel ?? "" })}>
          <p className="tt-m-0">{t("waitlist.readyHelp")}</p>
          <div className="tt-prodform-actions tt-mt-4">
            <button type="button" className="tt-btn tt-btn-primary" onClick={() => setHeard(place.tableLabel)}>{t("waitlist.gotIt")}</button>
          </div>
        </Modal>
      </div>
    );
  }

  const gone = place?.status === "no_show" || place?.status === "removed" ? place.status : null;
  if (!answer.open || !joinKey) {
    return (
      <div className="tt-wait-card" role="status">
        {gone && <strong>{t(`waitlist.${gone}`)}</strong>}
        <p>{t(answer.open ? "waitlist.scan" : "waitlist.closed")}</p>
      </div>
    );
  }

  const people = Number(party);
  const ready = name.trim() !== "" && Number.isInteger(people) && people >= 1 && people <= WAITLIST_PARTY_MAX;
  return (
    <form className="tt-wait-card" onSubmit={e => { e.preventDefault(); if (ready) void join(name, people, joinKey); }}>
      <div>
        <strong className="tt-wait-main">{t(gone ? `waitlist.${gone}` : "waitlist.title")}</strong>
        <p>{t("waitlist.intro")}</p>
      </div>
      <div className="tt-wait-fields">
        <label className="tt-field">
          <span className="tt-mod-label">{t("waitlist.name")}</span>
          <input className="tt-input" value={name} maxLength={WAITLIST_NAME_MAX} autoComplete="given-name" onChange={e => setName(e.target.value)} />
        </label>
        <label className="tt-field tt-wait-party">
          <span className="tt-mod-label">{t("waitlist.party")}</span>
          <input className="tt-input" type="number" inputMode="numeric" min={1} max={WAITLIST_PARTY_MAX} value={party} onChange={e => setParty(e.target.value)} />
        </label>
      </div>
      {error && <p role="alert">{error}</p>}
      <button type="submit" className="tt-btn tt-btn-primary" disabled={!ready || busy}>{t(busy ? "waitlist.joining" : "waitlist.join")}</button>
      <p className="tt-text-12">{t("waitlist.privacy")}</p>
    </form>
  );
}
