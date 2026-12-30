import { describe, expect, it } from "vitest";
import { setupLeft, setupSteps } from "@/lib/setup-steps";

/** The owner's checklist: worked out from what the restaurant has, never ticked. */
describe("what is left to set up", () => {
  const none = { hasDishes: false, hasTables: false, takesCards: false, paysAtTable: false, takesPickup: false, prints: false, hasTeam: false };

  it("lists the steps in order, the terminal, pickup, printer and team optional", () => {
    const steps = setupSteps(none);
    expect(steps.map(s => s.key)).toEqual(["menu", "tables", "payments", "terminal", "pickup", "printer", "team"]);
    expect(steps.filter(s => s.optional).map(s => s.key)).toEqual(["terminal", "pickup", "printer", "team"]);
  });

  it("leaves the terminal out where the plan has no pay-at-the-end switch", () => {
    expect(setupSteps({ ...none, paysAtTable: null }).map(s => s.key)).not.toContain("terminal");
    expect(setupSteps({ ...none, takesCards: true }).find(s => s.key === "payments")?.optional).toBe(false);
  });

  it("leaves pickup out where the plan does not include it", () => {
    expect(setupSteps({ ...none, takesPickup: null }).map(s => s.key)).not.toContain("pickup");
  });

  it("does not come back for the terminal or pickup alone", () => {
    const all = { hasDishes: true, hasTables: true, takesCards: true, prints: true, hasTeam: true };
    expect(setupLeft(setupSteps({ ...all, paysAtTable: false, takesPickup: false }))).toBe(false);
    expect(setupLeft(setupSteps({ ...all, takesCards: false, paysAtTable: true, takesPickup: true }))).toBe(true);
  });

  it("marks each step done from the facts, and goes away when all are", () => {
    const steps = setupSteps({ ...none, hasDishes: true, takesCards: true });
    expect(steps.filter(s => s.done).map(s => s.key)).toEqual(["menu", "payments"]);
    expect(setupLeft(steps)).toBe(true);
    expect(setupLeft(setupSteps({ hasDishes: true, hasTables: true, takesCards: true, paysAtTable: true, takesPickup: true, prints: true, hasTeam: true }))).toBe(false);
  });
});
