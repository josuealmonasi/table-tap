"use client";

import { useState } from "react";
import type { MenuSchedule, ScheduleAccess } from "@/lib/menu-schedule";
import AddInDialog from "@/components/ui/AddInDialog.react-component";
import type { Menu } from "@/lib/types";
import { useConfirm } from "@/components/ui/ConfirmDialog.react-component";
import { menuSlug } from "@/lib/slug";
import { useT } from "@/lib/i18n/context";
import { useToast } from "@/components/ui/Toast.react-component";
import MenuRow from "./MenuRow.react-component";
import { OrdersIcon } from "@/components/ui/icons.react-component";

interface MenusPanelProps {
  menus: Menu[];
  onOpen: (menu: Menu) => void;
  onAdd: (name: string) => Promise<string | undefined>;
  onRename: (id: string, name: string) => Promise<boolean>;
  onSetSchedule: (id: string, schedule: MenuSchedule | null) => Promise<boolean>;
  /** The restaurant's zone — the rows say whether a menu is live right now. */
  timeZone: string;
  /** Whether this tier carries schedules (decided on the server). */
  schedules: ScheduleAccess;
  onDelete: (id: string) => Promise<boolean>;
  onToggleActive: (id: string, active: boolean) => Promise<void>;
  onDuplicate: (id: string) => Promise<string | undefined>;
  onMove: (id: string, direction: "up" | "down") => Promise<boolean>;
}

/**
 * Dashboard panel listing a restaurant's menus. Clicking a menu opens it (to
 * add sections/products/extras). Each menu can be toggled on/off for customers
 * (switch + confirmation), reordered, renamed, duplicated, or deleted (with
 * confirmation). A brand-new restaurant with no menus is invited to create its
 * first one. A restaurant always keeps at least one menu, and at least one
 * menu stays active.
 */
export default function MenusPanel({
  menus,
  onOpen,
  onAdd,
  onRename,
  onSetSchedule,
  timeZone,
  schedules,
  onDelete,
  onToggleActive,
  onDuplicate,
  onMove,
}: MenusPanelProps) {
  const t = useT();
  const toast = useToast();
  const [newName, setNewName] = useState("");
  const [addError, setAddError] = useState<string | null>(null);
  const confirm = useConfirm();

  const activeCount = menus.filter(m => m.active).length;
  const empty = menus.length === 0;

  // A name collides if it produces the same URL slug as an existing menu
  // (catches case- and punctuation-only differences too). exceptId skips the
  // menu being renamed.
  const nameTaken = (name: string, exceptId?: string) =>
    menus.some(m => m.id !== exceptId && menuSlug(m.name) === menuSlug(name));

  async function toggle(menu: Menu, next: boolean) {
    if (!next && activeCount <= 1) {
      await confirm({
        title: t("menu.keepOneActive"),
        message: t("menu.keepOneActiveMsg"),
        confirmLabel: t("menu.gotIt"),
        cancelLabel: t("menu.close"),
      });
      return;
    }
    const ok = await confirm(
      next
        ? {
            title: t("menu.showConfirm", { name: menu.name }),
            message: t("menu.showConfirmMsg"),
            confirmLabel: t("menu.activate"),
          }
        : {
            title: t("menu.hideConfirm", { name: menu.name }),
            message: t("menu.hideConfirmMsg"),
            confirmLabel: t("menu.deactivate"),
          },
    );
    if (ok) await onToggleActive(menu.id, next);
  }

  async function remove(menu: Menu) {
    if (menus.length <= 1) {
      await confirm({
        title: t("menu.cantDeleteOnly"),
        message: t("menu.cantDeleteOnlyMsg"),
        confirmLabel: t("menu.gotIt"),
        cancelLabel: t("menu.close"),
      });
      return;
    }
    const ok = await confirm({
      title: t("menu.deleteConfirm", { name: menu.name }),
      message: t("menu.deleteMenuMsg"),
      confirmLabel: t("menu.delete"),
      danger: true,
    });
    if (ok) await onDelete(menu.id);
  }

  async function duplicate(menu: Menu) {
    const ok = await confirm({
      title: t("menu.duplicateConfirm", { name: menu.name }),
      message: t("menu.duplicateMsg"),
      confirmLabel: t("menu.duplicate"),
    });
    if (ok) await onDuplicate(menu.id);
  }

  const addForm = (close: () => void) => (
    <>
      <form
        className="tt-prodform"
        onSubmit={async e => {
          e.preventDefault();
          const name = newName.trim();
          if (!name) return;
          if (nameTaken(name)) {
            setAddError(t("menu.nameTaken", { name }));
            return;
          }
          const id = await onAdd(name);
          if (!id) return;
          toast(t("done.menuAdded"));
          setNewName("");
          setAddError(null);
          close();
          // Open the new menu right away so the user can start adding items.
          if (id) onOpen({ id, name } as Menu);
        }}
      >
        <input
          className="tt-input"
          placeholder={t("menu.menuNamePlaceholder")}
          value={newName}
          onChange={e => {
            setNewName(e.target.value);
            setAddError(null);
          }}
          autoFocus
        />
        <div className="tt-prodform-actions">
          <button
            className="tt-btn tt-btn-primary tt-btn-sm"
            type="submit"
            disabled={!newName.trim()}
          >
            {t("menu.addMenu")}
          </button>
          <button
            type="button"
            className="tt-btn tt-btn-ghost tt-btn-sm"
            onClick={() => {
              setNewName("");
              setAddError(null);
              close();
            }}
          >
            {t("menu.cancel")}
          </button>
        </div>
      </form>
      {addError && <p className="tt-field-error">{addError}</p>}
    </>
  );

  const addMenuDialog = (
    <AddInDialog label={t("menu.addMenu")} addIcon title={t("menu.addMenu")} maxWidth={520}>
      {addForm}
    </AddInDialog>
  );

  return (
    <div className="tt-section" id="menus">
      <div className="tt-section-head">
        <h3 className="tt-serif tt-m-0">
          {t("menu.title")}
        </h3>
        {!empty && (
          <span className="tt-muted tt-text-12">
            {t("menu.hint")}
          </span>
        )}
      </div>

      {empty ? (
        <div className="tt-empty">
          <OrdersIcon size={40} className="tt-empty-icon" />
          <strong>{t("menu.createFirst")}</strong>
          <p
            className="tt-muted tt-text-13 tt-m-0 tt-mt-1 tt-mb-4 tt-menu-hint-width"
          >
            {t("menu.createFirstDesc")}
          </p>
          {addMenuDialog}
        </div>
      ) : (
        <>
          {/* Above the list so it stays reachable as menus accumulate. */}
          {addMenuDialog}

          <div className="tt-menu-list">
            {menus.map((m, i) => (
              <MenuRow
                key={m.id}
                menu={m}
                canMoveUp={i > 0}
                canMoveDown={i < menus.length - 1}
                onOpen={onOpen}
                onRename={onRename}
                onSetSchedule={onSetSchedule}
                timeZone={timeZone}
                schedules={schedules}
                onToggle={toggle}
                onDuplicate={duplicate}
                onDelete={remove}
                onMove={onMove}
                nameTaken={nameTaken}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
