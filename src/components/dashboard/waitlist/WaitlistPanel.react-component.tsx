"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useConfirm } from "@/components/ui/ConfirmDialog.react-component";
import { WaitlistIcon } from "@/components/ui/icons.react-component";
import { Modal } from "@/components/ui/Modal.react-component";
import { useWaitlistBoard, type WaitlistState } from "@/hooks/useWaitlistBoard";
import { useT } from "@/lib/i18n/context";
import { openTables, suggestTables, type WaitlistEntry, type WaitlistTable } from "@/lib/waitlist";
import WaitlistAddForm from "./WaitlistAddForm.react-component";
import WaitlistOff from "./WaitlistOff.react-component";
import WaitlistQrView from "./WaitlistQrView.react-component";
import WaitlistRow from "./WaitlistRow.react-component";
import WaitlistTablePicker from "./WaitlistTablePicker.react-component";

interface WaitlistPanelProps {
  restaurantName: string;
  /** Owner or manager: who can say how many a table seats. */
  canSetSeats: boolean;
  initial: WaitlistState;
}

/** The line at the door: the app names who fits a free table, staff decide. */
export default function WaitlistPanel({ restaurantName, canSetSeats, initial }: WaitlistPanelProps) {
  const t = useT();
  const confirm = useConfirm();
  const { open, qr, board, stale, busy, act } = useWaitlistBoard(initial);
  const [dialog, setDialog] = useState<"qr" | "add" | null>(null);
  const [picking, setPicking] = useState<string | null>(null);
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(tick);
  }, []);
  const suggested = useMemo(() => board ? suggestTables(board) : new Map<string, WaitlistTable>(), [board]);

  // Switched off from Settings while this page was open.
  if (!open && !board?.entries.length) return <WaitlistOff canSwitchOn={canSetSeats} />;
  if (!board) {
    return (
      <div className="tt-section">
        <div className="tt-section-head"><h3 className="tt-serif tt-m-0">{restaurantName}</h3></div>
        {qr && <WaitlistQrView qr={qr} />}
      </div>
    );
  }

  const { entries, tables } = board;
  const people = entries.reduce((sum, entry) => sum + entry.party, 0);
  const picked = entries.find(entry => entry.id === picking);
  const unseated = tables.some(table => table.seats === null);

  async function place(entry: WaitlistEntry, table: WaitlistTable, seat: boolean): Promise<void> {
    const done = t(seat ? (entry.phone ? "waitlist.doneSeated" : "waitlist.doneSeatedNoPhone") : (entry.phone ? "waitlist.doneCalled" : "waitlist.doneCalledNoPhone"),
      { name: entry.name, table: table.label });
    if (await act("PATCH", { entryId: entry.id, tableId: table.id, seat }, done)) setPicking(null);
  }
  async function close(entry: WaitlistEntry, outcome: "no_show" | "removed"): Promise<void> {
    const ok = await confirm({
      title: t(outcome === "no_show" ? "waitlist.noShowTitle" : "waitlist.removeTitle", { name: entry.name }),
      message: t(outcome === "no_show" ? "waitlist.noShowMsg" : "waitlist.removeMsg"),
      confirmLabel: t(outcome === "no_show" ? "waitlist.noShow" : "waitlist.remove"), danger: true,
    });
    if (ok) await act("DELETE", { entryId: entry.id, outcome }, t("waitlist.doneRemoved", { name: entry.name }));
  }

  return (
    <div className="tt-section">
      <div className="tt-wait-head">
        <div>
          <h3 className="tt-serif tt-m-0">{t("waitlist.heading")}</h3>
          <span className="tt-muted tt-text-13">
            {entries.length === 0 ? t("waitlist.nobody") : t(entries.length === 1 ? "waitlist.countOne" : "waitlist.count", { n: entries.length, people })}
          </span>
        </div>
        {open && (
          <div className="tt-wait-head-actions">
            {qr && <button type="button" className="tt-btn tt-btn-primary tt-btn-sm" onClick={() => setDialog("qr")}>{t("waitlist.showQr")}</button>}
            <button type="button" className="tt-btn tt-btn-outline tt-btn-sm" onClick={() => setDialog("add")}>{t("waitlist.addGroup")}</button>
          </div>
        )}
      </div>
      {!open && <p className="tt-muted tt-text-13">{t("waitlist.closedStill")}</p>}
      {stale && <p className="tt-text-13" role="status">{t("waitlist.stale")}</p>}
      {unseated && (
        <p className="tt-muted tt-text-13">
          {t(canSetSeats ? "waitlist.seatsMissing" : "waitlist.seatsMissingAsk")}{" "}
          {canSetSeats && <Link href="/dashboard/tables">{t("waitlist.goTables")}</Link>}
        </p>
      )}
      {entries.length === 0 ? (
        <div className="tt-empty">
          <WaitlistIcon size={40} className="tt-empty-icon" />
          <strong>{t("waitlist.nobody")}</strong>
          <p className="tt-muted tt-text-13 tt-m-0 tt-mt-1">{t("waitlist.nobodyHint")}</p>
        </div>
      ) : (
        <ul className="tt-wait-list">
          {entries.map(entry => (
            <WaitlistRow
              key={entry.id}
              entry={entry}
              now={now}
              held={tables.find(table => table.id === entry.table_id)}
              suggested={suggested.get(entry.id)}
              busy={busy}
              onPlace={(table, seat) => void place(entry, table, seat)}
              onPick={() => setPicking(entry.id)}
              onNoShow={() => void close(entry, "no_show")}
              onRemove={() => void close(entry, "removed")}
            />
          ))}
        </ul>
      )}
      <Modal open={dialog === "qr" && Boolean(qr)} onClose={() => setDialog(null)} maxWidth={420} title={t("waitlist.qrTitle")}>
        {qr && <WaitlistQrView qr={qr} />}
      </Modal>
      <Modal open={dialog === "add"} onClose={() => setDialog(null)} maxWidth={420} title={t("waitlist.addGroup")}>
        <WaitlistAddForm busy={busy} onAdd={async (name, party) => {
          const added = await act("POST", { name, party }, t("waitlist.doneAdded", { name: name.trim() }));
          if (added) setDialog(null);
          return added;
        }} />
      </Modal>
      <Modal open={Boolean(picked)} onClose={() => setPicking(null)} maxWidth={420} title={picked ? t("waitlist.tableFor", { name: picked.name, n: picked.party }) : undefined}>
        {picked && <WaitlistTablePicker key={picked.id} entry={picked} tables={openTables(board, picked.id)} busy={busy} onPlace={(table, seat) => void place(picked, table, seat)} />}
      </Modal>
    </div>
  );
}
