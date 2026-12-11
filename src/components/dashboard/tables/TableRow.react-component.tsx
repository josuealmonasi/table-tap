"use client";

import { useState } from "react";
import type { RestaurantTable } from "@/lib/types";
import { useConfirm } from "@/components/ui/ConfirmDialog.react-component";
import { useT } from "@/lib/i18n/context";
import { useToast } from "@/components/ui/Toast.react-component";
import QrCard, { type QrTarget } from "./QrCard.react-component";
import { DeleteIcon, EditIcon } from "@/components/ui/icons.react-component";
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
  /** A refused rename keeps the draft open. */
  onRename: (id: string, label: string) => Promise<boolean>;
  onDelete: (id: string) => Promise<boolean>;
}

/** One table: its QR plus rename (inline) and delete (confirmed) actions. */
export default function TableRow({
  table,
  qr,
  status,
  waiting = false,
  currency,
  onRename,
  onDelete,
}: TableRowProps) {
  const t = useT();
  const toast = useToast();
  const [renaming, setRenaming] = useState(false);
  const [value, setValue] = useState(table.label);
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
        subtitle={t("dash.orderTagged")}
        qr={qr}
        downloadName={`table-${table.label}`}
        showNfc
      />
      <div className="tt-table-actions">
        <Modal
          open={renaming}
          onClose={() => {
            setValue(table.label);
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
              if (label && label !== table.label) {
                if (!(await onRename(table.id, label))) return;
                toast(t("done.tableRenamed"));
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
            <div className="tt-prodform-actions">
              <button
                className="tt-btn tt-btn-primary tt-btn-sm"
                type="submit"
                disabled={!value.trim() || value.trim() === table.label}
              >
                {t("dash.saveShort")}
              </button>
              <button
                type="button"
                className="tt-btn tt-btn-ghost tt-btn-sm"
                onClick={() => {
                  setValue(table.label);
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
