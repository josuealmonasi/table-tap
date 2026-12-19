"use client";

import { useState } from "react";
import { Modal } from "@/components/ui/Modal.react-component";
import ScanButton from "@/components/ui/ScanButton.react-component";
import { useQrCamera, type ScanVerdict } from "@/hooks/useQrCamera";

export type { ScanVerdict };

interface QrScannerProps {
  /** What the button says before the camera opens. */
  label: string;
  title: string;
  hint: string;
  /** Copy for a camera that will not open — refused, absent, or plain http. */
  noCamera: string;
  onRead: (raw: string) => ScanVerdict;
  /** `ScanButton`'s size: `md` beside a full-size field. */
  size?: "sm" | "md";
  /** The diner's menu header: a round camera control; the label is its name. */
  round?: boolean;
}

/**
 * Point the camera at a code and do something with it: a button, and the
 * camera in a dialog. The reading is `useQrCamera`'s; what a code MEANS is the
 * caller's, because a bill and a table are read by the same lens and are not
 * the same question.
 */
export default function QrScanner({
  label,
  title,
  hint,
  noCamera,
  onRead,
  size,
  round,
}: QrScannerProps) {
  const [open, setOpen] = useState(false);
  const { videoRef, problem, setProblem } = useQrCamera(open, onRead, () => setOpen(false), noCamera);

  return (
    <>
      <ScanButton
        label={label}
        size={size}
        round={round}
        onClick={() => {
          setProblem(null);
          setOpen(true);
        }}
      />

      <Modal open={open} onClose={() => setOpen(false)} maxWidth={420} title={title}>
        <div className="tt-scan-stage">
          {problem ? (
            <p className="tt-muted tt-text-14">
              {problem}
            </p>
          ) : (
            <>
              <p className="tt-muted tt-text-13">
                {hint}
              </p>
              <video ref={videoRef} className="tt-scan-view" muted playsInline />
            </>
          )}
        </div>
      </Modal>
    </>
  );
}
