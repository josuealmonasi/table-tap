import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

// The sticky dialog bar inside a section of another dialog pinned itself over
// the support notes and hid them (owner screenshot, 2026-12-04).
it("the admin support section uses plain rows, never the sticky dialog bar", () => {
  const source = readFileSync("src/components/dashboard/admin/AdminSupport.react-component.tsx", "utf8");
  expect(source).not.toMatch(/className="tt-prodform-actions"/);
});
