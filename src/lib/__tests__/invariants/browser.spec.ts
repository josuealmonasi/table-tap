import { describe, expect, it } from "vitest";
import fs from "node:fs";
import ts from "typescript";
import { walkAll, sources, read } from "./helpers";

describe("dialogs do not stack", () => {
  it("never renders a dialog inside another dialog", () => {
    // Two open dialogs run two focus traps against each other and take two
    // Escapes to leave. This shipped three times: the receipt prompt over the
    // tracker, the write-off reason over the settle sheet, and again over the
    // bill discount dialog. The fix each time is to render the second as a
    // sibling and close the first.
    const offenders: string[] = [];
    for (const file of sources) {
      const body = read(file);
      for (const block of body.matchAll(/<Modal\b[^>]*>([\s\S]*?)<\/Modal>/g)) {
        for (const nested of new Set(
          [...block[1].matchAll(/<([A-Z][A-Za-z]*(?:Dialog|Sheet|Prompt))\b/g)].map(m => m[1]),
        )) {
          offenders.push(`${file}: <${nested}>`);
        }
      }
    }
    expect(offenders, `nested dialogs: ${offenders.join("; ")}`).toEqual([]);
  });
});

describe("nothing that moves money waits offline", () => {
  /**
   * A status move is safe to hold and replay: marking a ready ticket ready
   * again changes nothing. A payment is not. A settlement replayed on
   * reconnect charges a table twice, a refund replayed gives money away twice,
   * and an approval replayed decides on a board that has moved on.
   *
   * So the queue takes order status and nothing else, and this is what says so
   * — the file is small enough to read, and the next person adding a route to
   * it will find out here rather than from a double charge.
   */
  it("queues no endpoint but the order board's own", () => {
    const src = fs.readFileSync("src/hooks/useRestaurantOrders.ts", "utf8");
    const queued = [...src.matchAll(/writeQueue\(|enqueue\(/g)];
    expect(queued.length, "the queue is no longer wired in").toBeGreaterThan(0);

    // Every path that reaches the queue sits in this one hook, and the only
    // endpoint it sends is /api/orders. Anything else here is a red flag.
    const endpoints = [...src.matchAll(/fetch\(\s*"(\/api\/[^"]+)"/g)].map(m => m[1]);
    const forbidden = endpoints.filter(e => e !== "/api/orders" && e !== "/api/orders/cancel");
    expect(
      forbidden,
      `a money endpoint is being called from the hook that holds work offline —\nqueue order status only:\n${forbidden.join("\n")}`,
    ).toEqual([]);
  });

  it("keeps the offline queue out of every settlement path", () => {
    const offenders: string[] = [];
    for (const file of walkAll("src/components").concat(walkAll("src/hooks"))) {
      if (file.endsWith("useRestaurantOrders.ts")) continue;
      const src = fs.readFileSync(file, "utf8");
      if (/\bfrom "@\/lib\/offline-queue"/.test(src)) offenders.push(file);
    }
    expect(
      offenders,
      `only the order board may hold work offline; these import the queue:\n${offenders.join("\n")}`,
    ).toEqual([]);
  });
});

/**
 * Every route reads its body through `jsonBody`.
 *
 * `await req.json()` throws on anything that is not JSON and hands back a
 * perfectly good `null` for the body `null`, which then throws again the moment
 * somebody destructures it. Twenty-seven routes answered 500 to a truncated
 * upload, an empty POST or the four characters `null` — several of them
 * reachable with no login at all: calling a waiter, rating a dish, checking a
 * coupon, signing up.
 *
 * `.catch(() => ({}))` was the older attempt and covers only half of it: the
 * parse error, not the body that parses into something with no fields.
 */
describe("no route parses a body by hand", () => {
  it("reads every request body through jsonBody", () => {
    const raw = walkAll("src/app/api")
      .filter(f => f.endsWith("route.ts"))
      .filter(f => /await req\.json\(\)/.test(read(f)));
    expect(
      raw,
      `These parse a body directly, so malformed input reaches them as an exception.\n` +
        `Use \`jsonBody\` and answer 400:\n${raw.join("\n")}`,
    ).toEqual([]);
  });
});

describe("a refusal always carries a sentence", () => {
  it("never answers a bare rejection object", () => {
    // `/api/table-order` returned `{ rejection }` — a shape with no `error`
    // field. The waiter's screen falls back to "network error" when there is
    // no message, so a sold-out dish read as a dead connection: the waiter
    // retried instead of telling the table. Every refusal a screen shows has
    // to arrive as words.
    const bare = walkAll("src/app/api")
      .filter(f => f.endsWith("route.ts"))
      .filter(f => /json\(\s*\{\s*rejection\b/.test(read(f)));
    expect(
      bare,
      `These answer with a rejection the client cannot render, so it shows a\n` +
        `network error instead. Translate it with \`rejectionMessage\`:\n${bare.join("\n")}`,
    ).toEqual([]);
  });

  it("wires every CartRejection kind to a message", () => {
    // The mapping is exhaustive by type, but a new kind added with a `return`
    // in the wrong place would silently fall through to the extras sentence.
    const kinds = [...read("src/lib/verify-cart.ts").matchAll(/\{ kind: "(\w+)"/g)].map(m => m[1]);
    const wiring = read("src/lib/cart-rejection.ts");
    const unwired = [...new Set(kinds)].filter(k => !wiring.includes(`"${k}"`));
    expect(
      unwired,
      `These rejection kinds have no branch in rejectionMessage:\n${unwired.join("\n")}`,
    ).toEqual([]);
  });
});

describe("a polled route is sized for the room that polls it", () => {
  // Every public limit is keyed by address, and a restaurant's Wi-Fi is one
  // address for the whole room. The tracker's route allowed 120 a minute —
  // "far above what a real diner's phone asks for" — and thirty diners on the
  // menu, each following one order, used all of it. The poll and the limit
  // were two numbers in two files; now both come from poll.ts.
  const POLLED = {
    "/api/order-status": "src/app/api/order-status/route.ts",
    "/api/split?": "src/app/api/split/route.ts",
    "/api/bill?": "src/app/api/bill/route.ts",
  } as const;
  const code = (f: string) => read(f).replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

  it("polls these routes only at an interval from poll.ts", () => {
    const pollers: string[] = [];
    const offenders: string[] = [];
    for (const file of walkAll("src").filter(f => /\.(ts|tsx)$/.test(f) && !f.includes("__tests__") && !f.includes("/app/api/"))) {
      const src = code(file);
      if (!Object.keys(POLLED).some(route => src.includes(route)) || (!src.includes("setInterval(") && !src.includes("pollAfterSettle(") && !src.includes("refreshInterval:"))) continue;
      pollers.push(file);
      const fromPoll = /from "@\/lib\/poll"/.test(src);
      const literal = /(?:setInterval|pollAfterSettle)\([^;]*?,\s*[\d_]+\s*[,)]|refreshInterval:\s*[\d_]+/.test(src);
      if (!fromPoll || literal) offenders.push(file);
    }
    expect(pollers.length, "no poller of these routes was found — the scan broke").toBeGreaterThan(3);
    expect(offenders, `a poll whose rate its route does not know:\n${offenders.join("\n")}`).toEqual([]);
  });

  it("sizes each of those routes' limits from the same poll", () => {
    const offenders = Object.values(POLLED).filter(f => {
      const hits = [...code(f).matchAll(/isRateLimited\(`(order-status|split|bill):\$\{clientKey\(req\)\}`,\s*([^,]+),/g)];
      return hits.length === 0 || hits.some(m => !m[2].includes("forTheRoom("));
    });
    expect(offenders, `a limit sized for one phone:\n${offenders.join("\n")}`).toEqual([]);
  });
});

describe("the offline refusal is only said where it is true", () => {
  it("keeps \"you need a connection to take payment, cancel or approve\" to those", () => {
    // It was used for any failed request on the visit card screens: a diner
    // making a card offline was told they needed a connection to take a
    // payment. A plain network error says what happened there.
    const MONEY = [
      "src/components/dashboard/SettleTableDialog.react-component.tsx",
      "src/components/dashboard/TableCalculator.react-component.tsx",
      "src/hooks/useRestaurantOrders.ts",
    ];
    const users = walkAll("src")
      .filter(f => /\.(ts|tsx)$/.test(f) && !f.includes("__tests__") && !f.includes("/i18n/"))
      .filter(f => read(f).includes('t("offline.blocked")'));
    expect(users.filter(f => !MONEY.includes(f)), "the payment-only offline line, said about something else").toEqual([]);
    expect(users.length, "no screen says it any more — the scan broke").toBeGreaterThan(0);
  });
});

describe("a card brings its own padding", () => {
  it("never uses .tt-card without padding from its own style or another class", () => {
    // `.tt-card` draws the frame — background, border, radius — and leaves
    // the padding to whoever uses it. Every user set it inline except the
    // visit card offer, whose words and button sat on the border on the
    // paid-order screen until somebody opened it from the menu and looked.
    const css = read("src/app/globals.css");
    const padded = (cls: string): boolean =>
      new RegExp(`(^|[\\s,])\\.${cls}\\s*(,[^{]*)?\\{[^}]*\\bpadding\\b`, "m").test(css);
    const offenders: string[] = [];
    const files = walkAll("src").filter(f => f.endsWith(".tsx") && !f.includes("__tests__"));
    for (const file of files) {
      const src = read(file);
      for (const m of src.matchAll(/"([^"\n]*)"/g)) {
        const classes = m[1].split(/\s+/);
        if (!classes.includes("tt-card")) continue;
        const tag = src.slice(m.index, src.indexOf(">", m.index));
        const inline = /style=\{\{[^}]*\bpadding\b/.test(tag);
        if (!inline && !classes.some(c => c !== "tt-card" && padded(c))) offenders.push(`${file}: "${m[1]}"`);
      }
    }
    expect(files.some(f => read(f).includes('"tt-card')), "the scan found no card at all").toBe(true);
    expect(offenders, `a card with nothing between its border and its words:\n${offenders.join("\n")}`).toEqual([]);
  });
});

describe("the stylesheet parses", () => {
  it("closes every block it opens", () => {
    // A merge that kept both sides of a conflict in globals.css dropped one
    // closing brace. tsc, lint and every unit test passed; the dev server
    // could not compile the stylesheet and every page answered 500. Counted
    // outside comments, the braces must balance and never go below zero.
    const css = read("src/app/globals.css").replace(/\/\*[\s\S]*?\*\//g, "");
    let depth = 0;
    let line = 1;
    const negative: number[] = [];
    for (const ch of css) {
      if (ch === "\n") line++;
      else if (ch === "{") depth++;
      else if (ch === "}" && --depth < 0) {
        negative.push(line);
        depth = 0;
      }
    }
    expect(negative, "a } with no block to close, near these lines").toEqual([]);
    expect(depth, "blocks opened and never closed").toBe(0);
  });
});

const css = read("src/app/globals.css");
/** The body of a top-level rule whose selector is exactly `selector`. */
const cssRule = (selector: string): string =>
  css.match(new RegExp(`(^|\\n)${selector.replace(/\./g, "\\.")}\\s*\\{([^}]*)\\}`))?.[2] ?? "";

describe("a scanner dialog spaces its blocks with one gap", () => {
  it("puts the camera in .tt-scan-stage", () => {
    // The visit card scanner spaced hint, camera and typed code with margins
    // on each child. The camera was an inline <video> with a baseline gap
    // under it, so the gap above the code entry came out 19.5px against 14px
    // everywhere else. Now the stage's gap spaces every block.
    expect(cssRule(".tt-scan-view"), "the camera must be a block, not an inline box on a text line").toMatch(/display:\s*block/);
    const stage = cssRule(".tt-scan-stage");
    expect(stage, ".tt-scan-stage must be a flex column").toMatch(/display:\s*flex/);
    expect(stage).toMatch(/flex-direction:\s*column/);
    expect(stage, ".tt-scan-stage must space its blocks with gap").toMatch(/\bgap:/);

    const offenders: string[] = [];
    const scanners = sources.filter(f => f.endsWith(".tsx") && read(f).includes("tt-scan-view"));
    for (const file of scanners) {
      for (const block of read(file).matchAll(/<Modal\b[^>]*>([\s\S]*?)<\/Modal>/g)) {
        if (block[1].includes("tt-scan-view") && !block[1].includes('className="tt-scan-stage"')) {
          offenders.push(`${file}: camera outside .tt-scan-stage`);
        }
      }
    }
    expect(scanners.length, "the scan found no camera at all").toBeGreaterThan(1);
    expect(offenders, offenders.join("\n")).toEqual([]);
  });
});

describe("every scan starts from ScanButton", () => {
  // The till's "Escanear" was a ghost button — loose text — while Lealtad drew
  // the same act as a bordered button with a camera. Two looks for one action,
  // so the owner read them as two different things. Now one component draws
  // every scan entry point, and these fail a plain "Escanear" coming back.
  const SCAN_BUTTON = "src/components/ui/ScanButton.react-component.tsx";
  const QR_SCANNER = "src/components/dashboard/QrScanner.react-component.tsx";
  /** Opens the camera behind a stamp action, named for the stamp, not the scan. */
  const CAMERA_BEHIND_ANOTHER_ACTION = new Set(["src/components/dashboard/loyalty/StampCard.react-component.tsx"]);

  it("draws ScanButton as a bordered button with the camera", () => {
    const body = read(SCAN_BUTTON);
    expect(body).toMatch(/<ScanIcon\b/);
    expect(body).toMatch(/tt-btn tt-btn-outline/);
    expect(body, "ScanButton must not take a class from its caller").not.toMatch(/className=\{(?!size)/);
    expect(read(QR_SCANNER), "QrScanner's trigger must be ScanButton").toMatch(/<ScanButton\b/);
    expect(read(QR_SCANNER), "QrScanner must not draw a button of its own").not.toMatch(/<button\b/);
  });

  it("gives every camera a ScanButton", () => {
    const cameras = sources.filter(f => /\buseQrCamera\(/.test(read(f)) && !f.endsWith("useQrCamera.ts"));
    const offenders = cameras.filter(
      f => !CAMERA_BEHIND_ANOTHER_ACTION.has(f) && !/<ScanButton\b/.test(read(f)),
    );
    expect(cameras.length, "the scan found no camera at all").toBeGreaterThan(2);
    expect(offenders, `opens the camera without ScanButton:\n${offenders.join("\n")}`).toEqual([]);
  });

  it("never spells an 'Escanear' label outside ScanButton or QrScanner", async () => {
    const { es } = await import("@/lib/i18n/es");
    const scanKeys = new Set<string>();
    const flatten = (node: unknown, prefix: string): void => {
      if (typeof node === "string") {
        if (/^Escanear\b/.test(node)) scanKeys.add(prefix);
      } else if (node && typeof node === "object") {
        for (const [k, v] of Object.entries(node)) flatten(v, prefix ? `${prefix}.${k}` : k);
      }
    };
    flatten(es, "");
    expect(scanKeys.size, "no 'Escanear' string found in es.ts").toBeGreaterThan(3);

    const offenders: string[] = [];
    let uses = 0;
    for (const file of sources.filter(f => f.endsWith(".tsx"))) {
      const body = read(file);
      if (!/\bt\("/.test(body)) continue;
      const source = ts.createSourceFile(file, body, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      const visit = (node: ts.Node): void => {
        if (
          ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "t" &&
          node.arguments[0] && ts.isStringLiteral(node.arguments[0]) && scanKeys.has(node.arguments[0].text)
        ) {
          uses++;
          if (!insideScanTrigger(node)) {
            const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
            offenders.push(`${file}:${line} t("${node.arguments[0].text}")`);
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
    expect(uses, "the scan found no scan label in use").toBeGreaterThan(4);
    expect(offenders, `a scan label drawn outside ScanButton:\n${offenders.join("\n")}`).toEqual([]);
  });

  /** The label is a prop of ScanButton or QrScanner, or a dialog's title. */
  function insideScanTrigger(node: ts.Node): boolean {
    for (let at: ts.Node | undefined = node.parent; at; at = at.parent) {
      if (ts.isJsxAttribute(at)) {
        if (at.name.getText() === "title") return true;
        const tag = at.parent.parent;
        return (ts.isJsxOpeningElement(tag) || ts.isJsxSelfClosingElement(tag)) &&
          ["ScanButton", "QrScanner"].includes(tag.tagName.getText());
      }
      if (ts.isJsxElement(at) || ts.isJsxSelfClosingElement(at)) return false;
    }
    return false;
  }
});

describe("a field label is a block", () => {
  it("never renders an inline .tt-mod-label outside a .tt-field", () => {
    // `.tt-mod-label` spaces itself with margin-bottom, and an inline
    // <label> or <span> ignores it. Nine fields had one: the visit card's
    // code label touched its input (0.5px), the write-off note label sat 2px
    // under the chips and touched its textarea, the account limit label sat
    // on its input. A label must sit in a .tt-field (6px to its control, by
    // the field's gap) or carry a class of its own that makes it a block.
    // No allow-list: a new one is fixed, not excused.
    const blockClasses = new Set(
      [...css.matchAll(/(^|\n)\.([\w-]+)\s*\{([^}]*)\}/g)]
        .filter(m => /display:\s*(block|flex|grid)\b/.test(m[3]))
        .map(m => m[2]),
    );
    const offenders: string[] = [];
    let seen = 0;
    for (const file of sources.filter(f => f.endsWith(".tsx") && read(f).includes("tt-mod-label"))) {
      const ast = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      const visit = (node: ts.Node, inField: boolean): void => {
        const open = ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : null;
        let inside = inField;
        if (open) {
          const className = open.attributes.properties
            .find(p => ts.isJsxAttribute(p) && p.name.getText() === "className");
          const classes = className && ts.isJsxAttribute(className) && className.initializer
            ? className.initializer.getText().replace(/[`"'{}$]/g, " ").split(/\s+/) : [];
          const tag = open.tagName.getText();
          if (classes.includes("tt-mod-label") && (tag === "label" || tag === "span")) {
            seen++;
            if (!inField && !classes.some(c => blockClasses.has(c))) {
              const line = ast.getLineAndCharacterOfPosition(open.getStart()).line + 1;
              offenders.push(`${file}:${line} <${tag}> outside a .tt-field`);
            }
          }
          if (classes.includes("tt-field")) inside = true;
        }
        ts.forEachChild(node, child => visit(child, inside));
      };
      visit(ast, false);
    }
    expect(cssRule(".tt-field"), ".tt-field must space its label with gap").toMatch(/\bgap:/);
    expect(seen, "the scan found no inline field label at all").toBeGreaterThan(10);
    expect(offenders, offenders.join("\n")).toEqual([]);
  });
});

describe("one spacing scale", () => {
  // Owner, 2026-12-08: screens looked piled up in one place and loose in the
  // next, because the stylesheet used 40 different gap, margin and padding
  // values. Every spacing value is now one of --tt-space-1..8; 0–2px
  // hairlines are the only literals, and a geometric exception says why on
  // its own line with an "off-scale:" comment.
  it("uses only the spacing tokens in globals.css", () => {
    const lines = read("src/app/globals.css").split("\n");
    const offenders: string[] = [];
    const decl = /(?<![-\w])(gap|row-gap|column-gap|margin(-[a-z-]+)?|padding(-[a-z-]+)?)\s*:\s*([^;}]+)/g;
    lines.forEach((line, i) => {
      if (line.includes("off-scale:")) return;
      for (const m of line.matchAll(decl)) {
        const literal = (t: string): boolean => /^-?\d*\.?\d+(px|rem|em)$/.test(t);
        const hairline = (t: string): boolean => /^-?[012](\.\d+)?px$/.test(t);
        const bad = m[4].split(/\s+/).filter(t => literal(t) && !hairline(t));
        if (bad.length) offenders.push(`globals.css:${i + 1}: ${line.trim()}`);
      }
    });
    expect(offenders, "use var(--tt-space-N), or add an off-scale: comment saying why").toEqual([]);
  });

  it("uses only the spacing tokens in inline styles", () => {
    // 481 inline spacing values sat outside the stylesheet, so a screen could
    // still pick its own gaps. A literal above 2px in a style={{…}} gap,
    // margin or padding is refused; use "var(--tt-space-N)".
    const key = /\b(gap|rowGap|columnGap|margin[A-Z]?\w*|padding[A-Z]?\w*)\s*:\s*(-?\d+(?![\d.\w])|["'][^"'\n]*["'])/g;
    const offenders: string[] = [];
    for (const file of walkAll("src").filter(f => f.endsWith(".tsx") && !f.includes("__tests__"))) {
      for (const style of read(file).matchAll(/style=\{\{([\s\S]*?)\}\}/g)) {
        for (const m of style[1].matchAll(key)) {
          const values = m[2].replace(/["']/g, "").split(/\s+/);
          const bad = values.some(v => /^-?\d+(px)?$/.test(v) && Math.abs(parseInt(v, 10)) > 2);
          if (bad) offenders.push(`${file}: ${m[0]}`);
        }
      }
    }
    expect(offenders, "use var(--tt-space-N) in inline spacing").toEqual([]);
  });
});
