// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useWaitlistPlace } from "@/hooks/useWaitlistPlace";

const calls = vi.fn<typeof fetch>();
vi.mock("@/lib/i18n/context", () => ({ useT: () => (key: string) => key }));
let root: Root;
function Probe(): React.ReactNode {
  useWaitlistPlace("restaurant");
  return null;
}
const open = () => act(async () => root.render(<Probe />));
const wait = (seconds: number) => act(async () => { await vi.advanceTimersByTimeAsync(seconds * 1000); });
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", calls);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  const container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  calls.mockReset();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each([[undefined, 60], [30, 30], [300, 300], [7, 60]])("asks at once, then at the restaurant's pace: %s", async (everySeconds, pace) => {
  calls.mockImplementation(async () => Response.json({ open: true, place: null, everySeconds }));
  await open();
  await wait(0);
  expect(calls).toHaveBeenCalledTimes(1);
  await wait(pace - 1);
  expect(calls).toHaveBeenCalledTimes(1);
  await wait(1);
  expect(calls).toHaveBeenCalledTimes(2);
});
it("asks at once when the page is looked at again", async () => {
  calls.mockImplementation(async () => Response.json({ open: true, place: null, everySeconds: 300 }));
  await open();
  await wait(20);
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(calls).toHaveBeenCalledTimes(2);
});
it("asks again in ten seconds when no answer came", async () => {
  calls.mockImplementationOnce(async () => { throw new Error("offline"); });
  calls.mockImplementation(async () => Response.json({ open: true, place: null, everySeconds: 300 }));
  await open();
  await wait(10);
  expect(calls).toHaveBeenCalledTimes(2);
  await wait(299);
  expect(calls).toHaveBeenCalledTimes(2);
});
