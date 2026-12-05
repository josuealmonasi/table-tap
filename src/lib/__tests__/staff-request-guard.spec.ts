import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

const read = (file: string) => readFileSync(file, "utf8");

it("a waiter's discount and write-off asks reuse the pending one and have a per-person ceiling", () => {
  const guard = read("src/lib/staff-request-guard.ts");
  expect(guard).toContain("isRateLimited(`${kind}:${actorEmail}`, 30, 60)");
  expect(guard).toContain('staffWriteLimited(actorEmail, "staff-request")');
  expect(guard).toContain('.eq("status", "pending")');
  const discount = read("src/app/api/bill/discount/route.ts");
  expect(discount.indexOf("repeatedStaffRequest(")).toBeLessThan(discount.indexOf('from("discount_requests").insert'));
  const writeOff = read("src/app/api/bill/write-off/route.ts");
  expect(writeOff.match(/repeatedStaffRequest\(/g)).toHaveLength(2);
  expect(writeOff.match(/from\("write_off_requests"\)\.insert/g)).toHaveLength(2);
});
