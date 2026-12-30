"use client";

import { useEffect, useRef, useState } from "react";
import { ResumeIcon, SuspendIcon } from "@/components/ui/icons.react-component";
import { useT } from "@/lib/i18n/context";

interface ClipProps {
  /** File name under /start, without its ending: `<name>.mp4` and `<name>.jpg`. */
  name: string;
  label: string;
  width: number;
  height: number;
  phone?: boolean;
  /** In view when the page opens: its picture loads first. */
  first?: boolean;
}

/**
 * A silent recording of the app. It downloads and plays only while it is on
 * screen, waits for a tap when the visitor asked for less motion, and can
 * always be stopped.
 */
export default function Clip({ name, label, width, height, phone = false, first = false }: ClipProps) {
  const t = useT();
  const video = useRef<HTMLVideoElement>(null);
  const stopped = useRef(false);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    const node = video.current;
    if (!node) return;
    stopped.current = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const seen = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) node.pause();
      else if (!stopped.current) void node.play().catch(() => { /* The browser wants a tap: the button is there. */ });
    }, { threshold: 0.4 });
    seen.observe(node);
    return () => seen.disconnect();
  }, []);

  function toggle(): void {
    const node = video.current;
    if (!node) return;
    stopped.current = !node.paused;
    if (node.paused) void node.play().catch(() => {});
    else node.pause();
  }

  return (
    <div className={`tt-clip${phone ? " tt-clip-phone" : ""}`}>
      <video
        ref={video}
        width={width}
        height={height}
        poster={`/start/${name}.jpg`}
        aria-label={label}
        muted
        loop
        playsInline
        preload={first ? "metadata" : "none"}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
      >
        <source src={`/start/${name}.mp4`} type="video/mp4" />
      </video>
      <button type="button" className="tt-clip-toggle" onClick={toggle} aria-label={t(playing ? "landing.pause" : "landing.play")}>
        {playing ? <SuspendIcon size={18} weight="fill" aria-hidden="true" /> : <ResumeIcon size={18} weight="fill" aria-hidden="true" />}
      </button>
    </div>
  );
}
