import { expect, it } from "vitest";
import { clock, RESEND_COOLDOWN_SECONDS, secondsLeft } from "@/lib/resend-cooldown";

it("counts the minute down from the last send and never below zero", () => {
  expect(RESEND_COOLDOWN_SECONDS).toBe(60);
  expect(secondsLeft(0, Date.now())).toBe(0); // nothing sent on this device
  expect(secondsLeft(1_000_000, 1_000_000)).toBe(60);
  expect(secondsLeft(1_000_000, 1_000_000 + 1_500)).toBe(59);
  expect(secondsLeft(1_000_000, 1_000_000 + 60_000)).toBe(0);
});

it("shows the wait as minutes and seconds", () => {
  expect(clock(60)).toBe("1:00");
  expect(clock(59)).toBe("0:59");
  expect(clock(5)).toBe("0:05");
});
