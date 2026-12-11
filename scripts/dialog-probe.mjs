import { AUDIT } from "./layout-audit.mjs";
import { deadline } from "./browser-jobs.mjs";
import { navigate, overlay, ready, trackData } from "./browser-ready.mjs";

/** What a person would call this button. */
// Never the language switch's options: once buttons a menu reveals were
// clicked too, "English" turned the page English mid-sweep, and every Spanish
// label still queued (the admin's delete, suspend, edit) was never found.
const LABELS = `
  [...document.querySelectorAll("button, [role=button]")]
    .filter(b => b.offsetParent !== null && !b.disabled && !b.closest(".tt-lang-option"))
    .map(b => (b.textContent || b.getAttribute("aria-label") || b.getAttribute("title") || "").trim())
    .filter(t => t.length > 0 && t.length < 80)
`;

const clickByLabel = (tab, label) =>
  tab.evaluate(`(() => {
    const b = [...document.querySelectorAll("button, [role=button]")]
      .filter(x => x.offsetParent !== null && !x.disabled)
      .find(x => ((x.textContent||x.getAttribute("aria-label")||x.getAttribute("title")||"").trim()) === ${JSON.stringify(label)});
    if (!b) return false; b.click(); return true;
  })()`);

const HAS_LABEL = label => `[...document.querySelectorAll("button, [role=button]")]
  .some(x => x.offsetParent !== null && !x.disabled &&
    ((x.textContent||x.getAttribute("aria-label")||x.getAttribute("title")||"").trim()) === ${JSON.stringify(label)})`;

export const LIVE_CLOCK = /hace\s+\d|\d+\s*(?:min|h)\s*ago/i;

const REVEALS = label => `[...document.querySelectorAll("[role=tab], [aria-expanded], [aria-haspopup]")]
  .some(x => ((x.textContent||x.getAttribute("aria-label")||x.getAttribute("title")||"").trim()) === ${JSON.stringify(label)})`;

/** Every open menu that runs past either side of the screen, as a sentence. */
export const MENUS_OFF_SCREEN = `
  [...document.querySelectorAll("[role=menu], [role=listbox]")]
    .filter(m => m.getClientRects().length > 0)
    // Scrolled to first, as a person would: a click on a card in a board
    // column scrolled out of view opens its menu out of view too, and that is
    // the column, not the menu. Nothing scrolls a page left of its own edge,
    // so a menu that opens past the left side is still reported.
    .map(m => (m.scrollIntoView({ block: "nearest", inline: "nearest" }), { m, r: m.getBoundingClientRect() }))
    .filter(({ r }) => r.width > 0 && (r.left < -1 || r.right > innerWidth + 1))
    .map(({ m, r }) => "menu off screen: «" + (m.textContent || "").trim().slice(0, 40) + "» spans " + Math.round(r.left) + "–" + Math.round(r.right) + "px of " + innerWidth + "px")
`;

/**
 * Nothing here may hang.
 *
 * Clicking every button on a page means eventually clicking one that opens a
 * native file chooser — Ajustes has three — and an unhandled chooser blocks
 * the page for as long as the process lives. This run sat silent for fifteen
 * minutes on one. Native dialogs do the same. Both are dismissed the moment
 * they appear, and every probe still gets a ceiling on top of that.
 */
function defuse(tab) {
  tab.on("filechooser", fc => fc.setFiles([]).catch(() => {}));
  tab.on("dialog", d => d.dismiss().catch(() => {}));
}

/**
 * Buttons that leave the app.
 *
 * Signing out throws away the session the rest of the sweep is using, and the
 * plan tiers hand off to Stripe's own checkout — another origin, on somebody
 * else's servers. Neither opens a dialog here, so neither is skipped for
 * convenience: there is nothing at the end of them to measure.
 */
const LEAVES_THE_APP = /cerrar sesión|sign out|log out|elegir|contratar|cambiar de plan|choose|subscribe/i;

/**
 * Typing into a dialog's fields: does each keep its focus and its text?
 *
 * Every form in a dialog lost focus after one character — it jumped back to
 * the first field — because the dialog re-ran its "move focus in" effect on
 * every render. Measuring the dialog never noticed: it looked perfect, it just
 * could not be typed into. So this types, the way a person does, and checks
 * the cursor stayed and the characters arrived.
 */
const TYPABLE =
  "input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=file]):not([type=range])" +
  ":not([type=color]):not([type=date]):not([type=time]):not([type=datetime-local]):not([type=month])" +
  ":not([type=week]):not([disabled]):not([readonly]), textarea:not([disabled]):not([readonly])";
export async function typingFaults(tab, scope = "[role=dialog]", most = 4) {
  const faults = [];
  const fields = tab.locator(scope).last().locator(TYPABLE);
  const n = Math.min(await fields.count(), most);
  for (let i = 0; i < n; i++) {
    const field = fields.nth(i);
    if (!(await field.isVisible())) continue;
    const name = await field.evaluate(e => e.getAttribute("aria-label") || e.getAttribute("placeholder") || e.name || e.type);
    // A field that says it takes digits (a number, or inputmode numeric/decimal
    // such as the admin's 6-digit code) rightly drops letters: type digits.
    const numeric = (await field.getAttribute("type")) === "number"
      || ["numeric", "decimal"].includes((await field.getAttribute("inputmode")) ?? "");
    const chars = numeric ? "12" : "ab";
    try {
      await field.click({ timeout: 3000 });
      await tab.keyboard.type(chars, { delay: 40 });
      const stayed = await field.evaluate(e => document.activeElement === e);
      const value = await field.inputValue();
      if (!stayed) {
        const now = await tab.evaluate(() => {
          const a = document.activeElement;
          return a ? a.getAttribute("aria-label") || a.getAttribute("placeholder") || a.tagName.toLowerCase() : "nothing";
        });
        faults.push(`typing in «${name}» moved the cursor to «${now}»`);
      } else if (!value.toLowerCase().includes(chars)) {
        // Case aside: a coupon code and the promotion search write in capitals.
        faults.push(`typing «${chars}» in «${name}» left «${value}»`);
      }
    } catch (error) {
      faults.push(`could not type in «${name}»: ${error.message.split("\n")[0]}`);
    }
  }
  return faults;
}

const DISCARD = /^\s*(Descartar cambios|Discard changes)\s*$/i;

/** Clicks Discard when a dirty form asked before closing; does nothing otherwise. */
/**
 * Whether a click opened a dialog. Most buttons open nothing, so the first
 * look is short. A click that started a read may be waiting on it to open one
 * («Cobrar» reads the bill first); 700 ms later it read as a button that opens
 * nothing, never measured and never failed (audit L, finding 9). So while a
 * read is in flight, wait for it and look again.
 */
export async function dialogOpened(tab, pending, phase) {
  if (await phase("readiness", () => overlay(tab, "[role=dialog]", true, 700, false))) return true;
  if (!pending?.size) return false;
  await phase("readiness", () => ready(tab, { pending }));
  return phase("readiness", () => overlay(tab, "[role=dialog]", true, 700, false));
}

export async function answerDiscard(tab) {
  const discard = tab.getByRole("button", { name: DISCARD });
  // The question opens a frame after Escape; 300 ms is ample, and every
  // probe pays it, so it is kept short.
  for (let tries = 0; tries < 3; tries++) {
    if (await discard.count() && await discard.first().isVisible()) {
      await discard.first().click();
      return true;
    }
    await tab.waitForTimeout(100);
  }
  return false;
}

/** Still on the page this visit is for. */
export function samePage(current, planned) {
  const a = new URL(current), b = new URL(planned);
  return a.origin === b.origin && a.pathname === b.pathname && a.search === b.search;
}

export async function probeDialogs({ tab, log, phase, stop }, { url, role, path }) {
  defuse(tab);
  const pending = trackData(tab);
  let failures = 0;
  let opened = 0;
  const ok = where => log(`    ok       ${where}`);
  const bad = (where, faults) => {
    failures++;
    log(`    BAD      ${where}`);
    // The layout audit reports a measured thing; the typing check, a sentence.
    for (const f of faults) log(`             ${typeof f === "string" ? f : `${f.kind}: «${f.text}» (${f.w}px)`}`);
  };
  await navigate(tab, url, phase, pending);
  // The page's own fields first, before any dialog opens: a field rebuilt
  // on every keystroke loses its cursor the same way outside a dialog.
  const pageFaults = await phase("audit", () => typingFaults(tab, "main, body", 8));
  const pageWhere = `${role} · ${path} (its own fields)`;
  pageFaults.length ? bad(pageWhere, pageFaults) : ok(pageWhere);
  await navigate(tab, url, phase, pending);
  const seen = new Set();
  // A tab or a menu shows its buttons only once it is clicked, and the labels
  // were read once, on arrival: when the admin console moved its logins into
  // a tab and a row's delete into a menu, four dialogs the sweep had always
  // opened went unchecked and the run still passed. A click that opens no
  // dialog may reveal buttons; they join the queue, remembering what revealed
  // them so it can be clicked again first.
  const queue = [...await tab.evaluate(LABELS)];
  const revealedBy = new Map();
  // What revealed it may be a toggle that is still open, so one click closes
  // it: a second click opens it again.
  const reach = async label => {
    if (await clickByLabel(tab, label)) return true;
    const via = revealedBy.get(label);
    if (!via || !(await reach(via))) return false;
    if (await clickByLabel(tab, label)) return true;
    return Boolean((await clickByLabel(tab, via)) && (await clickByLabel(tab, label)));
  };
  // Whether it, or what revealed it, can be clicked from here. An earlier
  // click may have hidden both: a second tab hides the first one's rows.
  const findable = async label => {
    for (let at = label; at; at = revealedBy.get(at)) if (await tab.evaluate(HAS_LABEL(at))) return true;
    return false;
  };
  for (let i = 0; i < queue.length; i++) {
    const label = queue[i];
    if (seen.has(label) || LEAVES_THE_APP.test(label)) continue;
    seen.add(label);
    // A click that navigated (a link-like button) left every later label to be
    // looked for on another page, and skipped without a word: on /dashboard,
    // «Main Menu Abrir →» went first, so the menus' rename, copy and delete
    // dialogs were never checked by any run. Come back before the next click,
    // outside the probe's deadline so a slow page is not a timed-out probe.
    if (!samePage(tab.url(), url) || !(await findable(label))) await navigate(tab, url, phase, pending);
    await deadline(20000, async () => {
      const reached = await reach(label);
      // DIALOGS_TRACE=1 says what became of each button, for a sweep that
      // opened fewer dialogs than it should have.
      if (process.env.DIALOGS_TRACE) log(`      trace ${role} · ${path}: «${label}» ${reached ? "clicked" : "NOT FOUND"}${revealedBy.has(label) ? ` (via «${revealedBy.get(label)}»)` : ""}`);
      // A control the sweep saw revealed and then could not reach again is a
      // dialog nobody checked: say so instead of passing (Codex review).
      // Not when the label carries a live clock ("hace 1 h 18 min", "42 min
      // ago"): the order card is still there, its text has moved on, and
      // that is not a dialog nobody checked (#865's CI, 2026-12-09).
      if (!reached && revealedBy.has(label) && !LIVE_CLOCK.test(label)) {
        bad(`${role} · ${path} → «${label}»`, [`could not reach it again through «${revealedBy.get(label)}»`]);
      }
      if (!reached) return;
      // A button can legitimately open nothing. Observe the full window then.
      if (!(await dialogOpened(tab, pending, phase))) {
        // Only a control that says it reveals something: a tab, a disclosure
        // or a menu button. Following every click let the till's product
        // buttons (each one adds a cart line with its own buttons) grow the
        // queue until the visit timed out at ten minutes.
        if (samePage(tab.url(), url) && (await tab.evaluate(REVEALS(label)))) {
          // A menu is an overlay too, and was measured by nothing: the admin
          // row's ⋯ menu opened 110px off the left edge of a phone, over the
          // next restaurant, and every run passed (owner's iPhone, 2026-12-10).
          const offScreen = await tab.evaluate(MENUS_OFF_SCREEN);
          if (offScreen.length) bad(`${role} · ${path} → «${label}» (menu)`, offScreen);
          for (const more of await tab.evaluate(LABELS)) {
            if (seen.has(more) || queue.includes(more)) continue;
            queue.push(more);
            revealedBy.set(more, label);
          }
        }
        return;
      }
      await phase("readiness", () => ready(tab, { pending }));
      opened++;
      const where = `${role} · ${path} → «${label}»`;
      // An audit that throws used to become an empty list, and an empty
      // list prints ok — so the one dialog heavy enough to break the check
      // was the one reported as flawless. A check that cannot run is not a
      // check that passed.
      const faults = await phase("audit", async () => [
        ...(await tab.evaluate(AUDIT)), ...(await typingFaults(tab)),
      ]);
      faults.length ? bad(where, faults) : ok(where);
      await tab.keyboard.press("Escape");
      // A form this probe typed into is dirty now, and asks before it closes
      // (useDirtyClose). Answer it as a person would, so the question itself
      // is exercised and the dialog closes, instead of the sweep waiting on a
      // dialog that is waiting on it.
      await answerDiscard(tab);
      // A dialog that will not close makes every later click hit it instead.
      if (!(await phase("readiness", () => overlay(tab, "[role=dialog]", false, 1000, false)))) {
        await navigate(tab, url, phase, pending);
      }
    }, stop);
    // A timed-out probe closes the whole visit and throws. It can never click
    // into the next probe, even if its JavaScript finishes after the timeout.
  }
  return { failures, opened, fieldChecks: 1 };
}
