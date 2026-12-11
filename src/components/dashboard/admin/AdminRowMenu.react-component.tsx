"use client";

import { useEffect, useRef, useState } from "react";
import { MoreIcon } from "@/components/ui/icons.react-component";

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
  const trigger = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);

  // Keyboard: focus goes into the menu when it opens, Up/Down move through
  // it, Escape and Tab close it and give focus back to the ⋯ button, which is
  // also where a dialog opened from it returns focus when it closes.
  function close(): void {
    setOpen(false);
    trigger.current?.focus();
  }
  function onMenuKey(e: React.KeyboardEvent): void {
    const enabled = itemRefs.current.filter((b): b is HTMLButtonElement => Boolean(b && !b.disabled));
    const at = enabled.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      enabled[(at + step + enabled.length) % enabled.length]?.focus();
    } else if (e.key === "Escape" || e.key === "Tab") {
      if (e.key === "Escape") e.preventDefault();
      close();
    }
  }
  useEffect(() => {
    if (open) itemRefs.current.find(b => b && !b.disabled)?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onClick(e: MouseEvent): void {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [open]);

  return (
    <div className="tt-user-menu" ref={ref}>
      <button ref={trigger} type="button" className="tt-iconbtn" aria-label={label} title={label}
        aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(o => !o)}>
        <MoreIcon size={18} aria-hidden="true" />
      </button>
      {open && (
        <div className="tt-user-dropdown tt-admin-row-menu" role="menu" onKeyDown={onMenuKey}>
          {items.map((item, i) => (
            <button key={item.label} ref={el => { itemRefs.current[i] = el; }} type="button" role="menuitem" tabIndex={-1} disabled={item.disabled}
              className={item.danger ? "tt-user-item tt-admin-row-menu--danger" : "tt-user-item"}
              onClick={() => { close(); item.onSelect(); }}>
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
