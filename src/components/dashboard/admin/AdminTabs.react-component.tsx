"use client";

import { useT } from "@/lib/i18n/context";

export type AdminTab = "restaurants" | "logins" | "prices";

interface AdminTabsProps {
  tabs: { id: AdminTab; label: string; count?: number }[];
  active: AdminTab;
  onChange: (tab: AdminTab) => void;
}

/**
 * The console's sections. Restaurants, prices, logins and the form to create
 * one were stacked on one long page, and the one the admin came for was always
 * a scroll away.
 */
export default function AdminTabs({ tabs, active, onChange }: AdminTabsProps) {
  const t = useT();
  function onKey(e: React.KeyboardEvent, index: number): void {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = tabs[(index + step + tabs.length) % tabs.length];
    onChange(next.id);
    document.getElementById(`admin-tab-${next.id}`)?.focus();
  }
  return (
    <div className="tt-admin-tabs" role="tablist" aria-label={t("admin.tabsLabel")}>
      {tabs.map((tab, i) => (
        <button key={tab.id} id={`admin-tab-${tab.id}`} type="button" role="tab"
          aria-selected={active === tab.id} aria-controls={`admin-panel-${tab.id}`}
          tabIndex={active === tab.id ? 0 : -1}
          className="tt-admin-tab" onClick={() => onChange(tab.id)} onKeyDown={e => onKey(e, i)}>
          {tab.label}
          {tab.count !== undefined && <span className="tt-admin-tab-count">{tab.count}</span>}
        </button>
      ))}
    </div>
  );
}
