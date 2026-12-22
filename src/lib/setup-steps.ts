/**
 * What a new restaurant still has to do before it can take orders and money,
 * worked out from what it has done — never from a box somebody ticked.
 *
 * Asked for by a café switching over: "help configure printers and payments".
 * Three of the steps are optional: a café with no printer, with no card
 * terminal of its own, or run by its owner alone, is not unfinished.
 *
 * Pure.
 */

export type SetupKey = "menu" | "tables" | "payments" | "terminal" | "printer" | "team";

export interface SetupStep {
  key: SetupKey;
  done: boolean;
  optional: boolean;
  href: string;
}

/** What the server read about the restaurant. */
export interface SetupFacts {
  hasDishes: boolean;
  hasTables: boolean;
  takesCards: boolean;
  /** Tables may pay at the end, on the restaurant's own terminal; null when the plan has no such switch. */
  paysAtTable: boolean | null;
  prints: boolean;
  hasTeam: boolean;
}

export function setupSteps(facts: SetupFacts): SetupStep[] {
  return [
    { key: "menu", done: facts.hasDishes, optional: false, href: "#menus" },
    { key: "tables", done: facts.hasTables, optional: false, href: "/dashboard/tables" },
    { key: "payments", done: facts.takesCards, optional: false, href: "/dashboard/settings#pagos" },
    ...(facts.paysAtTable === null
      ? []
      : [{ key: "terminal" as const, done: facts.paysAtTable, optional: true, href: "/dashboard/settings#terminal" }]),
    { key: "printer", done: facts.prints, optional: true, href: "/dashboard/settings#impresion" },
    { key: "team", done: facts.hasTeam, optional: true, href: "/dashboard/staff" },
  ];
}

/**
 * Whether there is anything left worth showing the checklist for. The terminal
 * alone is not: taking payment online only is a choice, and a restaurant that
 * had finished must not see the list come back for it.
 */
export const setupLeft = (steps: SetupStep[]): boolean => steps.some(s => !s.done && s.key !== "terminal");
