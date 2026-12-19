"use client";

import { ScanIcon } from "@/components/ui/icons.react-component";

interface ScanButtonProps {
  /** What the button says ("Escanear"); the name of the round one. */
  label: string;
  onClick: () => void;
  /** `sm` in a row of small actions (the default); `md` beside a full-size field. */
  size?: "sm" | "md";
  /** The diner's menu header: a round icon control among the other round ones. */
  round?: boolean;
  disabled?: boolean;
  /** Set when the button opens and closes a camera shown inline, not in a dialog. */
  expanded?: boolean;
}

/**
 * The one way to start a scan, anywhere in the app: a bordered button with a
 * camera. The till had "Escanear" as loose text beside the same action drawn
 * as a camera button on Lealtad, so the same act looked like two different
 * things depending on the screen. Every scan entry point renders this — an
 * invariant fails a plain "Escanear" button.
 */
export default function ScanButton({
  label,
  onClick,
  size = "sm",
  round = false,
  disabled,
  expanded,
}: ScanButtonProps) {
  if (round) {
    return (
      <button
        type="button"
        className="tt-icon-round tt-scan-toggle"
        aria-label={label}
        aria-expanded={expanded}
        disabled={disabled}
        onClick={onClick}
      >
        <ScanIcon size={17} weight="bold" aria-hidden />
      </button>
    );
  }
  return (
    <button
      type="button"
      className={size === "sm" ? "tt-btn tt-btn-outline tt-btn-sm" : "tt-btn tt-btn-outline"}
      aria-expanded={expanded}
      disabled={disabled}
      onClick={onClick}
    >
      <ScanIcon size={size === "sm" ? 16 : 18} weight="bold" aria-hidden />
      {label}
    </button>
  );
}
