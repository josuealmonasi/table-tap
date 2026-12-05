import type { SplitState } from "@/lib/split-service";

export interface DinerSplitRead {
  split: SplitState | null;
  diner: string;
}

export interface DinerSplitWatch {
  sessionId: string;
  own: string;
  url: string;
  receive: (result: DinerSplitRead | undefined, pending?: boolean) => void;
}

export interface DinerSplitPoll {
  watch: (watch: DinerSplitWatch) => () => void;
  refresh: (watch: DinerSplitWatch) => Promise<DinerSplitRead | undefined>;
}

export async function readDinerSplit(url: string, signal?: AbortSignal): Promise<DinerSplitRead> {
  const response = await fetch(url, { cache: "no-store", signal });
  if (!response.ok) throw new Error("Could not read split");
  return response.json();
}
