// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { Order } from "@/lib/types";
import { useCounterPickup } from "../useCounterPickup";

const socket = vi.hoisted(() => ({
  change: (() => {}) as (payload: { new: Order }) => void,
  status: (() => {}) as (status: string) => void,
  read: vi.fn(),
}));
vi.mock("@/lib/i18n/context", () => ({ useT: () => (key: string) => key }));
vi.mock("@/components/ui/Toast.react-component", () => ({ useToast: () => vi.fn() }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => {
    const channel = {
      on: (_type: string, _filter: unknown, callback: typeof socket.change) => {
        socket.change = callback;
        return channel;
      },
      subscribe: (callback?: typeof socket.status) => {
        if (callback) socket.status = callback;
        return channel;
      },
    };
    const query = {
      select: () => query, eq: () => query, in: () => query, is: () => query,
      order: () => query, abortSignal: () => query, range: socket.read,
    };
    return { channel: () => channel, from: () => query, removeChannel: vi.fn(),
      auth: { getSession: async () => ({ data: { session: null } }) } };
  },
}));

const ready = (id: string) => ({
  id, status: "ready", table_id: null, items: [], created_at: "2026-12-05T12:00:00Z",
}) as unknown as Order;

it("recovers pickup on rejoin and tab return while keeping changes during the read", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const host = document.createElement("div");
  const root = createRoot(host);
  const completed = ready("completed");
  const initial = [completed];
  function Till() {
    return <>{useCounterPickup("r", initial).ready.flatMap(row => row.orderIds).join(" ")}</>;
  }
  try {
    let resolve!: (value: { data: Order[]; error: null }) => void;
    socket.read.mockImplementation((from: number) => from === 0
      ? new Promise(done => { resolve = done; }) : Promise.resolve({ data: [], error: null }));
    await act(async () => root.render(<Till />));
    await act(async () => {
      socket.status("SUBSCRIBED");
      socket.status("CHANNEL_ERROR");
      socket.status("SUBSCRIBED");
    });
    expect(socket.read).toHaveBeenCalledTimes(1);
    await act(async () => {
      socket.change({ new: { ...completed, status: "completed" } });
      socket.change({ new: ready("arrived") });
      resolve({ data: [completed, ready("missed")], error: null });
    });
    expect(host.textContent?.split(" ").sort()).toEqual(["arrived", "missed"]);

    socket.read.mockImplementation(async (from: number) => ({
      data: from === 0 ? [ready("while-hidden")] : [], error: null,
    }));
    hidden.mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    hidden.mockReturnValue(false);
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(host.textContent).toBe("while-hidden");
  } finally {
    await act(async () => root.unmount());
    hidden.mockRestore();
    vi.unstubAllGlobals();
  }
});
