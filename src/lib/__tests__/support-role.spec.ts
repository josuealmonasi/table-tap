import { describe, expect, it } from "vitest";
import * as membership from "@/lib/membership";
import { readFileSync } from "node:fs";
import { navItemsFor } from "@/lib/nav";
import { badgesFor } from "@/lib/badges";
import { assignableRoles } from "@/lib/plan";
import { messagesFor, translate } from "@/lib/i18n";

const { ROLES, SUPPORTS } = membership;
const predicates = Object.entries(membership)
  .filter(([name, value]) => /^[A-Z_]+$/.test(name) && typeof value === "function" && name !== "SUPPORTS") as
  [string, (role: membership.Role) => boolean][];

describe("the Support role", () => {
  it("is a known role", () => {
    expect(ROLES).toContain("support");
    expect(SUPPORTS("support")).toBe(true);
    expect(ROLES.filter(r => SUPPORTS(r))).toEqual(["support"]);
  });

  // A route that never heard of Support refuses it: every power a shift or a
  // manager has is false for it, so it only gets in where a route says so.
  it.each(predicates.map(([name]) => name))("%s is false for Support", name => {
    const predicate = predicates.find(([n]) => n === name)![1];
    expect(predicate("support")).toBe(false);
  });

  it("is checked for every predicate the module exports", () => {
    expect(predicates.map(([n]) => n).sort()).toEqual(
      ["HOLDS_THE_DRAWER", "KEEPS_ACCOUNTS", "MANAGES", "MOVES_ORDERS", "OWNS", "SERVES", "SETTLES",
        "TAKES_COUNTER_ORDERS", "TAKES_TABLE_ORDERS"].sort());
  });

  it("the generic route guards turn Support away", () => {
    const guard = readFileSync("src/lib/api-guard.ts", "utf8");
    for (const fn of ["actingStaff", "actingStaffWithRestaurant", "actingFrontOfHouse"]) {
      const body = guard.slice(guard.indexOf(`export async function ${fn}(`));
      expect(body.slice(0, body.indexOf("\n}\n")), fn).toContain('!== "support"');
    }
  });

  it("the database allows the role and gives it seats and a limit", () => {
    const schema = readFileSync("supabase/schema.sql", "utf8");
    expect(schema).toContain("'kitchen', 'support', 'contador'));");
    expect(schema).toMatch(/max_support int not null default 1/);
    expect(schema).toMatch(/support_limit numeric not null default 1000/);
  });

  it("is invited by the owner, from its own pool of seats, and never by the platform console", () => {
    const staff = readFileSync("src/app/api/staff/route.ts", "utf8");
    expect(staff.match(/const ROLES[^;]*;/)![0]).toContain("support");
    // Invite and re-role both check Support's seats, apart from the team's.
    expect(staff.match(/supportSeatBlocks\(/g)).toHaveLength(2);
    // The console creates owners and managers for a restaurant; Support is the owner's hire.
    expect(readFileSync("src/app/api/admin/users/route.ts", "utf8").match(/const ROLES[^;]*;/)![0]).not.toContain("support");
    expect(assignableRoles(null)).toContain("support");
  });
  it("has a name on the team screen in both languages", () => {
    // The row's select reads dash.<role>, the invite form dash.role<Role>: a
    // missing key printed "dash.support" beside a member (caught in the browser).
    for (const locale of ["es", "en"] as const) {
      for (const role of assignableRoles(null)) {
        for (const key of [`dash.${role}`, `dash.role${role[0].toUpperCase()}${role.slice(1)}`]) {
          expect(translate(messagesFor(locale), key), `${locale} ${key}`).not.toBe(key);
        }
      }
    }
  });
  it("sees only its own queue and no badge", () => {
    expect(navItemsFor("support").map(i => i.href)).toEqual(["/dashboard/support"]);
    expect(badgesFor("support", { approvals: 3 } as Parameters<typeof badgesFor>[1])).toEqual({});
  });
});

describe("the decision limit", () => {
  it("lets a manager decide any amount and Support up to its limit, never a non-number", async () => {
    const { withinDecisionLimit } = await import("@/lib/api-guard");
    expect(withinDecisionLimit({ limit: null }, 1_000_000)).toBe(true);
    expect(withinDecisionLimit({ limit: 1000 }, 1000)).toBe(true);
    expect(withinDecisionLimit({ limit: 1000 }, 1000.01)).toBe(false);
    expect(withinDecisionLimit({ limit: 1000 }, Number.NaN)).toBe(false);
    expect(withinDecisionLimit({ limit: 0 }, 1)).toBe(false);
  });
});
