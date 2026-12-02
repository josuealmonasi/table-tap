// @vitest-environment jsdom
import React, { act, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { useRetryIntent, type RetryIntent } from "@/hooks/useRetryIntent";

let intent: RetryIntent;
function Form({ storageKey }: { storageKey: string }): ReactElement | null {
  intent = useRetryIntent(storageKey);
  return null;
}

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

it.each([
  ["purchase", { ingredientId: "milk", packs: 2, packSize: 1000, total: 50 }],
  ["count", { counts: [{ ingredientId: "milk", counted: 500 }] }],
  ["waste", { itemId: "latte", quantity: 1, reason: "unsold", mods: { Milk: "Oat" } }],
] as const)("resumes the exact %s after a reload and clears it on acknowledgement", async (operation, body) => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const element = document.createElement("div");
  const key = `tabletap:costs:${operation}:restaurant:staff`;
  const first = createRoot(element);
  await act(async () => first.render(<Form storageKey={key} />));
  let request = "";
  await act(async () => { request = intent.body(body); intent.ended(); });
  await act(async () => first.unmount());

  const next = createRoot(element);
  await act(async () => next.render(<Form key="other" storageKey={key + "-other-actor"} />));
  expect(intent.pending()).toBe(false);
  await act(async () => next.render(<Form key="same" storageKey={key} />));
  expect(intent.unconfirmed()).toBe(true);
  expect(intent.frozen()).toMatchObject(body);
  await act(async () => {
    expect(intent.body({ changed: true })).toBe(request);
    intent.clear();
    intent.ended();
  });
  expect(localStorage.getItem(key)).toBeNull();
  await act(async () => next.unmount());
});
