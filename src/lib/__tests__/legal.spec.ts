import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { needsTerms, TERMS_VERSION } from "@/lib/legal";

describe("who still has to accept the terms", () => {
  it("does not ask again once the current version is accepted", () => {
    expect(needsTerms(TERMS_VERSION)).toBe(false);
  });

  it("asks anyone who accepted an older version", () => {
    expect(needsTerms("2020-01-01")).toBe(true);
  });

  it("asks anyone who has never accepted", () => {
    // Signed up before the terms existed. Treating that as consent would be
    // recording an agreement nobody made.
    expect(needsTerms(null)).toBe(true);
    expect(needsTerms(undefined)).toBe(true);
    expect(needsTerms("")).toBe(true);
  });
});

/**
 * The text and the version people are asked to accept.
 *
 * Two records of one fact, which is this app's recurring bug shape. The
 * documents moved twice — a clause about the camera, then one about the device
 * identifier stored with an order — and `TERMS_VERSION` did not, so every
 * restaurant kept an acceptance of a document they had never been shown.
 *
 * These fingerprints are not here to be admired: when one fails, read what
 * changed and then decide. A clarified sentence may honestly keep the version
 * — asking for consent to a typo teaches people to click through. A new
 * category of data does not. Either way the decision gets made by a person.
 */
describe("the text and the version cannot drift apart", () => {
  const fingerprint = (name: string): string =>
    createHash("sha256")
      .update(readFileSync(join(process.cwd(), "src/lib/legal", `${name}.json`), "utf8"))
      .digest("hex")
      .slice(0, 16);

  // 2026-12-30, bumped from 2026-12-29 (#642): the full texts. Who TableTap is,
  // the ARCO procedure, named providers, the processor clause, CFDI, disputes
  // and jurisdiction, on top of everything added through 2026-12-29.
  // 2026-12-25, bumped from 2026-12-22: the terms said plan prices exclude
  // taxes while the checkout charged exactly the listed price. The owner decided
  // IVA is included, for the plans and for Carta's per-order fee. What a price
  // means is what somebody accepts, so every restaurant is asked again.
  // 2026-12-22, bumped from 2026-12-18: only Carta pays TableTap per order now,
  // and the notice says what a customer's invoice request holds (RFC, legal
  // name, postal code, regime, CFDI use, optional email), who sees it and that
  // it goes 90 days after the request is resolved. The invoice form was live
  // before the notice named it. New category of data: everyone is asked again.
  // 2026-12-18, bumped from 2026-11-25.3: order ahead (pickup) collects the
  // collector's name, an optional email for the ready notice, an optional
  // phone and the order's language, kept apart from the order and deleted 30
  // days after resolution (held while a refund, duplicate-charge return or
  // dispute is open). The notice stopped saying no diner phone is asked for.
  // A new category of data, so every restaurant is asked again.
  // 2026-11-25.3, bumped from 2026-11-25.2: signup limits mail per inbox, so
  // a keyed code is also derived from the confirmation email (deleted within a
  // day). A new source for an existing kind of data: every restaurant is asked again.
  // 2026-11-25.2, bumped from 2026-11-25: a guest's own change of the card's
  // ticket email waits for confirmation from that inbox (pending address and a
  // hashed code kept up to seven days), and staff changes are logged by name.
  // New handling of an existing category, so every restaurant is asked again.
  // 2026-11-25, bumped from 2026-11-24: the owner can add up to five outside
  // addresses (an accountant, a partner) to the daily digest, each confirmed
  // from its own inbox. Third parties' emails are a new category of data, so
  // every restaurant is asked again.
  // 2026-11-24, bumped from 2026-11-18.2: deleting a visit card from its page
  // now needs the phone that created it (staff see the printed code when they
  // scan it); from elsewhere the restaurant deletes it on request. A change to
  // how a diner exercises cancellation, so every restaurant is asked again.
  // 2026-11-18.2: the privacy notice promised the fiscal data is "not shown on
  // the menu", but the menu and checkout show the legal name and address
  // (PlaceIdentity). It now says exactly which two are shown and why.
  // 2026-11-18, bumped from 2026-11-12: the free trial is once per RFC, not
  // only per restaurant, and the privacy notice keeps a trial's RFC after the
  // account closes for that one purpose, a new retention, so every restaurant
  // is asked again.
  // 2026-11-12, bumped from 2026-11-11: a diner may link an email to their
  // visit card to receive every ticket there — the notice stopped promising
  // that no diner email is ever kept, so every restaurant is asked again.
  // 2026-11-11, bumped from 2026-10-21: the privacy notice gained the fiscal
  // data a restaurant may print on its tickets (legal name, tax id, tax
  // regime, address, phone) and a visit card presented before paying, linked to
  // the sale and stamped by the payment — a new category of data and a new
  // handling, so every restaurant is asked again. The terms say the ticket's
  // fiscal data is the restaurant's, the ticket is not a CFDI, and printing
  // at the till starts off.
  // S17b keeps 2026-10-21: deletion can finish once money is resolved, while
  // a separate copy retains the accounting already covered by the privacy
  // notice. No new data category, purpose or retention period; this clarifies
  // the existing duty, including S17's rule that closing preserves refunds.
  // 2026-10-21, bumped from 2026-10-15: the privacy notice gained the table
  // credential (a hash per phone per visit, with who let it in), a new
  // category of data, so every restaurant is asked again.
  // 2026-10-15, bumped from 2026-10-03: the till now keeps selling without a
  // connection, holding cash and own-terminal sales on the device until they
  // are sent. The terms' "nothing is recorded during an outage" stopped being
  // true, and the privacy notice gained what the device stores meanwhile —
  // new handling of data, so every restaurant is asked again. (The same day's
  // earlier change, naming more operations a staff email is recorded against,
  // kept the version as a clarification.)
  // 2026-12-27: sharing tips records who took part, with what hours or points
  // and for how much, people without a login included.
  // 2026-12-28: the waitlist asks a diner for a name and how many they are,
  // kept twelve hours. A new collection, so every restaurant is asked again.
  // 2026-12-29: a weekly summary emailed to the owner, and to managers who ask.
  it("has terms that match the version in force", () => {
    expect({ version: TERMS_VERSION, text: fingerprint("terms-es") }).toEqual({
      version: "2026-12-30",
      text: "2555f30465a92293",
    });
  });

  it("has a privacy notice that matches the version in force", () => {
    expect({ version: TERMS_VERSION, text: fingerprint("privacy-es") }).toEqual({
      version: "2026-12-30",
      text: "8d89d21ce6932eaf",
    });
  });
});

it("leaves none of our own details blank", () => {
  // The two restaurant blanks belong to the model notice each restaurant fills.
  const blanks = ["terms-es", "privacy-es"].flatMap(name =>
    readFileSync(`src/lib/legal/${name}.json`, "utf8").match(/«\[[^\]]+\]»/g) ?? []);
  expect([...new Set(blanks)].filter(blank => !blank.includes("RESTAURANTE"))).toEqual([]);
});
