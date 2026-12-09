"use client";

import { useEffect, useRef, useState } from "react";
import { MoreIcon } from "@/components/ui/icons";

export interface AdminRowMenuItem {
  label: string;
  onSelect: () => void;
  /** Destructive: painted red and kept last. */
  danger?: boolean;
  disabled?: boolean;
}

interface AdminRowMenuProps {
  /** Names the button for a screen reader: "More actions · Sakura Dining". */
  label: string;
  items: AdminRowMenuItem[];
}

/**
 * A restaurant row's less frequent actions, each with its words.
 *
 * They used to be bare icons (a pause and a bin) beside links scattered under
 * the name, and nobody could tell suspend from delete without hovering.
 */
export default function AdminRowMenu({ label, items }: AdminRowMenuProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onClick(e: MouseEvent): void {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent): void {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="tt-user-menu" ref={ref}>
      <button type="button" className="tt-iconbtn" aria-label={label} title={label}
        aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(o => !o)}>
        <MoreIcon size={18} aria-hidden="true" />
      </button>
      {open && (
        <div className="tt-user-dropdown tt-admin-row-menu" role="menu">
          {items.map(item => (
            <button key={item.label} type="button" role="menuitem" disabled={item.disabled}
              className={item.danger ? "tt-user-item tt-admin-row-menu--danger" : "tt-user-item"}
              onClick={() => { setOpen(false); item.onSelect(); }}>
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
