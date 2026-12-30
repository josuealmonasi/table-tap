"use client";

import { useState } from "react";
import type { RestaurantTable } from "@/lib/types";
import { useConfirm } from "@/components/ui/ConfirmDialog.react-component";
import { useT } from "@/lib/i18n/context";
import { useToast } from "@/components/ui/Toast.react-component";
import QrCard, { type QrTarget } from "./QrCard.react-component";
import { DeleteIcon, EditIcon } from "@/components/ui/icons.react-component";
import { SEP } from "@/lib/separator";
import SeatsField, { seatsValue } from "./SeatsField.react-component";
import { Modal } from "@/components/ui/Modal.react-component";
import { formatMoney } from "@/lib/format";
import type { TableStatus } from "@/lib/table-status";
import { balancesLabel } from "@/lib/currency-balances";

interface TableRowProps {
  table: RestaurantTable;
  qr: QrTarget;
  /** Free to seat, or what is still owed on it. */
  status: TableStatus;
  /** A phone is waiting for staff to let it in, so the table is not free. */
  waiting?: boolean;
  currency: string;
  /** A refused change keeps the draft open. */
  onUpdate: (id: string, changes: { label?: string; seats?: number | null }) => Promise<boolean>;
  onDelete: (id: string) => Promise<boolean>;
}

/** One table: its QR plus rename (inline) and delete (confirmed) actions. */
export default function TableRow({
  table,
  qr,
  status,
  waiting = false,
  currency,
  onUpdate,
  onDelete,
}: TableRowProps) {
  const t = useT();
  const toast = useToast();
  const [renaming, setRenaming] = useState(false);
  const [value, setValue] = useState(table.label);
  const savedSeats = table.seats ? String(table.seats) : "";
  const [seats, setSeats] = useState(savedSeats);
  const seatsChanged = seatsValue(seats) !== seatsValue(savedSeats);
  const confirm = useConfirm();

  async function remove(): Promise<void> {
    const ok = await confirm({
      title: t("dash.deleteTableConfirm", { label: table.label }),
      message: t("dash.deleteTableMsg"),
      confirmLabel: t("common.delete"),
      danger: true,
    });
    if (ok) await onDelete(table.id);
  }

  return (
    <div className="tt-table-row">
      {/* Whether it can be seated, before anything else about it. Derived from
          what is still owed, so it is never stale. */}
      <div className="tt-table-state-row">
        <span className={`tt-table-state ${status.free && !waiting ? "" : "tt-table-state-busy"}`}>
          {status.free
            ? t(waiting ? "dash.tableWaitingPhone" : "dash.tableFree")
            : t("dash.tableOwes", { amount: status.balances ? balancesLabel(status.balances) : formatMoney(status.owed, currency) })}
        </span>
      </div>
      <QrCard
        title={t("dash.tableN", { label: table.label })}
        subtitle={table.seats ? `${t("waitlist.seats", { n: table.seats })}${SEP}${t("dash.orderTagged")}` : t("dash.orderTagged")}
        qr={qr}
        downloadName={`table-${table.label}`}
        showNfc
      />
      <div className="tt-table-actions">
        <Modal
          open={renaming}
          onClose={() => {
            setValue(table.label);
            setSeats(savedSeats);
            setRenaming(false);
          }}
          maxWidth={460}
          title={t("common.editingNamed", { name: table.label })}
        >
          <form
            className="tt-prodform"
            onSubmit={async e => {
              e.preventDefault();
              const label = value.trim();
              const renamed = label !== "" && label !== table.label;
              if (renamed || seatsChanged) {
                if (!(await onUpdate(table.id, { ...(renamed ? { label } : {}), ...(seatsChanged ? { seats: seatsValue(seats) } : {}) }))) return;
                toast(t(renamed ? "done.tableRenamed" : "done.tableSeats"));
              }
              setRenaming(false);
            }}
          >
            <input
              className="tt-input"
              value={value}
              onChange={e => setValue(e.target.value)}
              autoFocus
            />
            <SeatsField value={seats} onChange={setSeats} />
            <div className="tt-prodform-actions">
              <button
                className="tt-btn tt-btn-primary tt-btn-sm"
                type="submit"
                disabled={!value.trim() || (value.trim() === table.label && !seatsChanged)}
              >
                {t("dash.saveShort")}
              </button>
              <button
                type="button"
                className="tt-btn tt-btn-ghost tt-btn-sm"
                onClick={() => {
                  setValue(table.label);
                  setSeats(savedSeats);
                  setRenaming(false);
                }}
              >
                {t("common.cancel")}
              </button>
            </div>
          </form>
        </Modal>

        <div className="tt-prod-actions">
          <button
            className="tt-iconbtn"
            title={t("dash.rename")}
            onClick={() => setRenaming(true)}
          >
            <EditIcon size={16} />
          </button>
          <button className="tt-iconbtn" title={t("dash.deleteTable")} onClick={remove}>
            <DeleteIcon size={16} />
          </button>
        </div>
      </div>
    </div>
  );
}
