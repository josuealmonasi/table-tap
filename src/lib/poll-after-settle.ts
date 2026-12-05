interface PollOptions {
  immediate?: boolean;
  pauseWhenHidden?: boolean;
  refreshOnVisible?: boolean;
  refreshOnFocus?: boolean;
  cancelOnStop?: boolean;
}

interface SettlingPoll<Result> {
  refresh: () => Promise<Result | undefined>;
  refreshAfterCurrent: () => Promise<Result | undefined>;
  stop: () => void;
}

/** The longest one read may take before it counts as failed: twice the
 * interval, never under 15 s. A half-open connection can keep a fetch pending
 * for minutes, and the poll waits for its read to settle. */
export function readTimeoutMs(interval: number | null): number {
  return Math.max(2 * (interval ?? 0), 15_000);
}

/** Runs one read with an abort signal, and settles once the read does or its
 * time is up, whichever is first. A read that ignores the signal cannot
 * freeze the poll; one that passes it to `fetch` also frees the connection. */
export function boundedRead<Result>(read: (signal: AbortSignal) => Promise<Result>, timeoutMs: number, controller = new AbortController()): Promise<Result> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort(new DOMException("The read timed out.", "TimeoutError"));
      reject(new Error("The read timed out."));
    }, timeoutMs);
  });
  return Promise.race([Promise.resolve().then(() => read(controller.signal)), expired]).finally(() => clearTimeout(timer));
}

/** A slow read must finish before the next wait starts, including after a
 * refusal. A read that never answers fails after `readTimeoutMs(interval)`. */
export function pollAfterSettle<Result>(
  read: (signal: AbortSignal, scheduled: boolean) => Promise<Result>, interval: number | null, options: PollOptions = {},
  nextInterval?: () => number | null,
): SettlingPoll<Result> {
  let stopped = false;
  let running: Promise<Result | undefined> | undefined;
  let queued: Promise<Result | undefined> | undefined;
  let controller: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const refresh = () => run(false);
  function run(scheduled: boolean): Promise<Result | undefined> {
    if (stopped) return Promise.resolve(undefined);
    if (running) return running;
    clearTimeout(timer);
    if (options.pauseWhenHidden && document.visibilityState === "hidden") {
      schedule();
      return Promise.resolve(undefined);
    }
    const attempt = controller = new AbortController();
    running = Promise.resolve().then(() => stopped ? undefined : boundedRead(signal => read(signal, scheduled), readTimeoutMs(interval), attempt))
      .then(result => stopped || attempt.signal.aborted ? undefined : result, () => undefined)
      .finally(() => {
        running = undefined;
        controller = undefined;
        schedule();
      });
    return running;
  }
  function schedule(): void {
    clearTimeout(timer);
    const delay = nextInterval ? nextInterval() : interval;
    if (!stopped && delay !== null && (!options.pauseWhenHidden || document.visibilityState !== "hidden")) {
      timer = setTimeout(() => void run(true), delay);
    }
  }
  const visible = () => { if (document.visibilityState !== "hidden") void refresh(); };
  const visibility = () => {
    if (document.visibilityState === "hidden") {
      if (options.pauseWhenHidden) clearTimeout(timer);
    } else if (options.refreshOnVisible) void refresh();
    else if (options.pauseWhenHidden && !running) schedule();
  };
  if (options.pauseWhenHidden || options.refreshOnVisible) document.addEventListener("visibilitychange", visibility);
  if (options.refreshOnFocus) window.addEventListener("focus", visible);
  if (options.immediate === false) schedule();
  else void refresh();
  return {
    refresh,
    refreshAfterCurrent(): Promise<Result | undefined> {
      if (!running) return refresh();
      // Multiple changes during one read need only one fresh snapshot.
      return queued ??= running.then(() => {
        queued = undefined;
        return refresh();
      });
    },
    stop(): void {
      stopped = true;
      clearTimeout(timer);
      if (options.cancelOnStop) controller?.abort();
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("focus", visible);
    },
  };
}

/** A signal that aborts when either does: a component's own unmount signal
 * plus the poll's per-read timeout. */
export function eitherSignal(a: AbortSignal, b?: AbortSignal): AbortSignal {
  if (!b) return a;
  const controller = new AbortController();
  if (a.aborted || b.aborted) controller.abort((a.aborted ? a : b).reason);
  else {
    a.addEventListener("abort", () => controller.abort(a.reason), { once: true });
    b.addEventListener("abort", () => controller.abort(b.reason), { once: true });
  }
  return controller.signal;
}
