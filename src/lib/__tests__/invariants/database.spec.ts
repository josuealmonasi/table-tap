import { describe, expect, it } from "vitest";
import { walk, walkAll, schema, sources, read } from "./helpers";

describe("a new table decides whether the world can read it", () => {
  it("locks down or explicitly grants every table created after the blanket revoke", () => {
    // `revoke all on all tables in schema public from anon` runs once, partway
    // down the file. A table created after it is NOT covered — it is created
    // with whatever Postgres grants by default, and the revoke has already
    // happened. The rate_limits table shipped that way once.
    const cut = schema.indexOf("revoke all on all tables in schema public from anon");
    expect(cut, "the blanket revoke has moved or gone").toBeGreaterThan(0);

    const later = [...schema.slice(cut).matchAll(/create table if not exists ([a-z_]+)/g)].map(
      m => m[1],
    );
    expect(later.length).toBeGreaterThan(0);

    const undecided = later.filter(
      t =>
        !new RegExp(`revoke all on ${t} from anon`).test(schema) &&
        !new RegExp(`grant [a-z ,()_\\n]*on ${t} to anon`).test(schema),
    );
    expect(undecided, `no anon decision for: ${undecided.join(", ")}`).toEqual([]);
  });
});

describe("the RLS gate asks about every table", () => {
  it("names every table in the public-key sweep, unless a diner reads it on purpose", () => {
    // The cash drawer's shifts and withdrawals shipped in no list of the RLS
    // gate. Their grants were right; nothing would have said so if they had
    // not, because the sweep asks only about the tables it names and nothing
    // made a new table be named. Six more private tables were found missing
    // the day this was written — all refused, none asked.
    const tables = [...schema.matchAll(/create table if not exists ([a-z_]+)/g)].map(m => m[1]);
    const src = read("scripts/rls-check.mjs");
    const start = src.indexOf(`console.log("The key on every diner's phone");`);
    expect(start, "the public-key sweep moved or was renamed").toBeGreaterThan(0);
    const listed = new Set([...src.slice(start, src.indexOf("]) {", start)).matchAll(/"([a-z_]+)"/g)].map(m => m[1]));
    // The menu hangs off a QR: a diner with no login reads these, and
    // `restaurants` is checked column by column right below the list.
    const PUBLIC = ["restaurants", "menus", "categories", "menu_items", "item_addons", "promotions", "promotion_items", "dietary_tags"];
    const unasked = tables.filter(t => !listed.has(t) && !PUBLIC.includes(t));
    expect(unasked, `tables the RLS gate never asks the public key about — add them to its first list:\n${unasked.join("\n")}`).toEqual([]);
  });
});

describe("a column exists before the grant that names it", () => {
  it("keeps reserve_stock locking the rows it counts", () => {
    // The whole promise of the stock count is that two diners cannot both be
    // sold the last portion, and the only thing delivering it is the row lock
    // inside reserve_stock. Ten simultaneous attempts on one portion produce
    // exactly one winner — verified by hand against a real database, which is
    // the sort of proof that rots the moment somebody edits the function.
    //
    // This cannot re-run that race without a database, so it guards the two
    // lines the race depends on: the lock, and the deterministic order that
    // stops two overlapping carts deadlocking against each other. Losing
    // either silently turns overselling back on.
    const sql = read("supabase/schema.sql");
    const fn = sql.slice(
      sql.indexOf("create or replace function public.reserve_stock"),
      sql.indexOf("grant execute on function public.reserve_stock"),
    );
    expect(fn, "reserve_stock is not in schema.sql").not.toBe("");
    expect(fn.includes("for update"), "reserve_stock no longer locks the rows it reads").toBe(
      true,
    );
    expect(
      /order by m\.id\s*\n\s*for update/.test(fn),
      "reserve_stock locks without a deterministic order — two carts can deadlock",
    ).toBe(true);
  });

  it("returns an order's stock in the transaction that removes it", () => {
    const sql = read("supabase/schema.sql");
    expect(sql).toMatch(/create trigger return_order_stock after update or delete on orders/);
    expect(sql).toContain("perform release_stock_reservation(old.restaurant_id, old.stock_reservation_id)");
    expect(sql).toContain("perform release_stock_reservation(new.restaurant_id, new.stock_reservation_id)");
    expect(read("src/lib/checkout-abandon.ts")).toContain("retirePayNowAttempt(null, orderId, session.id)");
    expect(read("src/lib/checkout/paynow-attempt.ts")).toContain('rpc("abandon_pay_now_order_v1"');
    expect(sql).toContain("perform public.abandon_checkout(p_order, true, '[]'::jsonb);");
  });

  it("creates every granted column earlier in schema.sql than its grant", () => {
    // schema.sql runs top to bottom, and the column grants sit a few hundred
    // lines above where new columns naturally get appended. Adding one the
    // obvious way and listing it in a grant fails the whole migration with
    // `column "…" does not exist` — which is loud, but only after you have run
    // it. The file already warns about this ordering twice; this checks it.
    const sql = read("supabase/schema.sql");

    const created = (table: string, column: string): number => {
      const alter = sql.indexOf(
        `alter table ${table} add column if not exists ${column} `,
      );
      if (alter !== -1) return alter;
      // Otherwise it has to be in the table's own CREATE block.
      const start = sql.indexOf(`create table if not exists ${table} (`);
      if (start === -1) return -1;
      const end = sql.indexOf("\n);", start);
      const block = sql.slice(start, end);
      return new RegExp(`^\\s+${column}\\s`, "m").test(block) ? start : -1;
    };

    const grants = [...sql.matchAll(/grant select \(([^)]*)\) on (\w+) to/g)];
    expect(grants.length, "the column grants moved or vanished").toBeGreaterThan(0);

    const late: string[] = [];
    for (const grant of grants) {
      const [, columns, table] = grant;
      for (const raw of columns.split(",")) {
        const column = raw.trim();
        const at = created(table, column);
        if (at === -1 || at > grant.index!) late.push(`${table}.${column}`);
      }
    }
    expect(late, `granted before they are created: ${late.join(", ")}`).toEqual([]);
  });
});

/**
 * A row policy is not a column policy.
 *
 * `owner manages restaurant` reads as though it grants an owner the settings
 * they edit. It does not: a policy decides which ROWS a statement may touch and
 * never which columns, so with Supabase's default table-wide grant still in
 * place an owner could write every column of their own row from the browser
 * console — the tier they are on, whether their trial has ended, and which
 * Stripe account their diners' money goes to.
 *
 * The fix is a revoke, and it is a single line that a later `grant` could undo
 * without anybody noticing, so it is asserted here.
 */
describe("a browser key cannot write what it must not set", () => {
  const schema = read("supabase/schema.sql");

  /** Tables whose every write goes through the server, with the secret key. */
  const SERVER_ONLY = ["restaurants", "plan_limits"];

  it("revokes browser writes on the tables that decide what is owed", () => {
    for (const table of SERVER_ONLY) {
      expect(
        schema,
        `${table} must be read-only to a logged-in browser — an owner could otherwise set their own plan`,
      ).toMatch(new RegExp(`revoke insert, update, delete on ${table} from authenticated`));
    }
  });

  it("never grants those writes back", () => {
    for (const table of SERVER_ONLY) {
      const granted = new RegExp(`grant [^;]*\\b(insert|update|delete)\\b[^;]*on [^;]*\\b${table}\\b[^;]*to [^;]*authenticated`, "i");
      expect(granted.test(schema), `${table} is granted back to authenticated somewhere`).toBe(false);
    }
  });
});

describe("every database function names its search path", () => {
  it("sets search_path on each function in schema.sql", () => {
    // A function without one resolves `dietary_tags` against whatever path
    // the caller set, so a caller who puts their own schema first decides
    // which table it writes. Supabase's advisor flagged the two seed functions
    // after every other function already had it; this keeps the list at none.
    const sql = read("supabase/schema.sql");
    const fns = [...sql.matchAll(/create or replace function (public\.[a-z_]+)\([^)]*\)([\s\S]*?)\$\$/g)];
    expect(fns.length, "no function found in schema.sql — the scan broke").toBeGreaterThan(20);
    const open = fns.filter(([, , head]) => !/set search_path/.test(head)).map(([, name]) => name);
    expect(open, "a function whose search path the caller decides").toEqual([]);
  });
});

describe("a policy asks who is signed in once, not once a row", () => {
  it("wraps auth.uid() in a select inside every policy", () => {
    // A bare auth.uid() in a policy is evaluated for every row the query
    // touches; (select auth.uid()) is evaluated once and means the same. The
    // staff-membership policy runs on every dashboard request, and Supabase's
    // advisor flagged it and the own-profile policy. Functions may call it
    // bare — they run once per call.
    const sql = read("supabase/schema.sql");
    const policies = [...sql.matchAll(/create policy "([^"]+)"([\s\S]*?);/g)];
    expect(policies.length, "no policy found in schema.sql — the scan broke").toBeGreaterThan(10);
    const bare = policies
      .filter(([, , body]) => /auth\.uid\(\)/.test(body.replace(/\(select auth\.uid\(\)\)/g, "")))
      .map(([, name]) => name);
    expect(bare, "a policy that asks auth.uid() once per row").toEqual([]);
  });
});

describe("approval requests are written only by guarded routes", () => {
  it("has no browser mutation of either request table", () => {
    const offenders = walkAll("src/components").concat(walkAll("src/hooks")).filter(file =>
      /\.from\("(?:discount_requests|write_off_requests)"\)\s*\.(?:insert|update|delete)\(/.test(read(file)),
    );
    expect(offenders).toEqual([]);
  });
});

describe("staff write only the columns their screens write", () => {
  it("lets the browser change a service request's status and nothing else", () => {
    // The board marks a call answered, and that is all. With the whole row
    // writable, a member could point their own request at another restaurant's
    // table, and that table's calls were answered "already asked".
    const writes = walkAll("src/components").concat(walkAll("src/hooks"))
      .flatMap(f => read(f).match(/\.from\("service_requests"\)\.update\(\{[^}]*\}/g) ?? []);
    expect(writes.length, "the scan found no browser update of service_requests").toBeGreaterThanOrEqual(1);
    expect(writes.filter(w => !/^\.from\("service_requests"\)\.update\(\{ status: "done" \}$/.test(w))).toEqual([]);
    const revoke = schema.lastIndexOf("revoke update on service_requests from authenticated;");
    const grant = schema.lastIndexOf("grant update (status) on service_requests to authenticated;");
    expect(revoke, "service_requests is still writable whole by staff").toBeGreaterThan(-1);
    expect(grant).toBeGreaterThan(revoke);
  });

  it("matches a duplicate call within its own restaurant, table and sitting", () => {
    const fn = schema.slice(schema.indexOf("create or replace function public.raise_service_request_v1"));
    const lookup = fn.slice(fn.indexOf("select id into v_id from service_requests"), fn.indexOf("limit 1"));
    expect(lookup).toContain("where restaurant_id = p_restaurant and table_id = p_table and kind = p_kind");
    expect(lookup).toContain("session_id is not distinct from p_session");
  });
});

describe("a database call names the arguments its function takes", () => {
  // PostgREST finds a function by its argument NAMES. A call with a stale set
  // finds nothing, and a route that does not read that error carries on as if
  // it had worked: proposing a split after the function gained its restaurant,
  // table and sitting arguments left the proposer without a seat, silently.
  // So every `.rpc()` with a literal argument object must fit one overload in
  // schema.sql: no unknown names, and every argument without a default given.
  const signatures = new Map<string, { name: string; optional: boolean }[][]>();
  for (const m of schema.matchAll(/create or replace function public\.(\w+)\s*\(([\s\S]*?)\)\s*returns/gi)) {
    const args = m[2].replace(/--[^\n]*/g, "").split(",").map(a => a.trim()).filter(Boolean)
      .map(a => ({ name: a.split(/\s+/)[0], optional: /\bdefault\b|=/.test(a) }));
    signatures.set(m[1], [...(signatures.get(m[1]) ?? []), args]);
  }

  /** The names in a call's argument object, or null when it spreads another. */
  function argumentNames(src: string, from: number): string[] | null {
    let depth = 1;
    let body = "";
    for (let i = from; i < src.length && depth > 0; i++) {
      if (src[i] === "{") depth++;
      if (src[i] === "}") depth--;
      if (depth > 0) body += src[i];
    }
    body = body.replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    let nested = 0;
    let top = "";
    for (const c of body) {
      if ("{[(".includes(c)) nested++;
      if ("}])".includes(c)) nested--;
      top += nested === 0 ? c : " ";
    }
    const names = top.split(",").map(s => s.trim()).filter(Boolean)
      .map(s => (s.includes(":") ? s.slice(0, s.indexOf(":")).trim() : s));
    return names.some(n => n.startsWith("...")) ? null : names;
  }

  it("fits every rpc call to a function in schema.sql", () => {
    const misfits: string[] = [];
    let checked = 0;
    for (const file of sources) {
      const src = read(file);
      for (const m of src.matchAll(/\.rpc\(\s*"(\w+)"\s*(,\s*\{)?/g)) {
        const overloads = signatures.get(m[1]);
        if (!overloads) { misfits.push(`${file}: ${m[1]} is not in schema.sql`); continue; }
        const names = m[2] ? argumentNames(src, m.index! + m[0].length) : [];
        if (names === null) continue;
        checked++;
        const fits = overloads.some(args =>
          names.every(n => args.some(a => a.name === n)) && args.every(a => a.optional || names.includes(a.name)));
        if (!fits) misfits.push(`${file}: ${m[1]}(${names.join(", ")})`);
      }
    }
    expect(checked, "the scan found too few database calls").toBeGreaterThanOrEqual(50);
    expect(misfits).toEqual([]);
  });
});

describe("a locked plan freezes every table the dashboard writes directly", () => {
  it("puts the dashboard-write trigger on every table the team manages with its own key", () => {
    // Only menus, items and tables were frozen; sections, extras, icon
    // palettes and dietary tags were written by the same editor and stayed
    // writable on a locked plan (paths audit #10). A table the team manages
    // through RLS needs the freeze too, unless it is listed here with why.
    const unfrozen: Record<string, string> = {
      restaurants: "the owner pays and unlocks through it; settings are refused by the API",
      staff: "the owner removes people on a locked plan",
      notifications: "marking one read is not editing the restaurant",
      service_requests: "the floor answers a call even while the plan is locked",
      discount_requests: "written through API routes that check the plan",
      write_off_requests: "written through API routes that check the plan",
    };
    const managed = [...schema.matchAll(/create policy "(?:team|owner) manages [^"]*"\s+on ([a-z_]+) for all/g)].map(m => m[1]);
    expect(managed.length).toBeGreaterThan(5);
    const missing = [...new Set(managed)].filter(
      t => !(t in unfrozen) && !new RegExp(`create trigger \\w+_dashboard_write before insert or update or delete on ${t}\\b`).test(schema),
    );
    expect(missing, `managed with no locked-plan freeze: ${missing.join(", ")}`).toEqual([]);
  });
});

describe("a query names only columns its table has", () => {
  // Unit tests mock the database, so a query on a column that does not exist
  // passes every one of them and fails only against Postgres. The slot-receipt
  // reader filtered bill_splits by table_id, which bill_splits never had, and
  // every approved phone's receipt list answered 503 until `pnpm api` ran.
  const columns = new Map<string, Set<string>>();
  const add = (table: string, column: string): void => {
    if (!columns.has(table)) columns.set(table, new Set());
    columns.get(table)!.add(column);
  };
  for (const m of schema.matchAll(/create table if not exists (?:public\.)?(\w+)\s*\(([\s\S]*?)\n\);/g)) {
    for (const line of m[2].split("\n")) {
      const c = line.match(/^\s+(\w+)\s+\w/);
      if (c && !/^(primary|foreign|unique|check|constraint)$/i.test(c[1])) add(m[1], c[1]);
    }
  }
  for (const m of schema.matchAll(/alter table\s+(?:public\.)?(\w+)\s+add column if not exists\s+(\w+)/g)) add(m[1], m[2]);
  for (const m of schema.matchAll(/alter table\s+(?:public\.)?(\w+)\s+rename column \w+ to (\w+)/g)) add(m[1], m[2]);
  const files = [...walk("src"), ...walkAll("scripts").filter(f => /\.mjs$/.test(f))];

  it("checks every plain select and filter against schema.sql", () => {
    let checked = 0;
    const missing: string[] = [];
    for (const file of files) {
      for (const m of read(file).matchAll(/\.from\("(\w+)"\)((?:\s*\.\w+\((?:[^()]|\([^()]*\))*\))+)/g)) {
        const known = columns.get(m[1]);
        if (!known) continue; // a view, or a table this parser cannot read
        const chain = m[2];
        const select = chain.match(/\.select\("([^"]*)"/)?.[1] ?? "";
        // Embedded relations (`orders(id)`) may be filtered by name.
        const embedded = new Set([...select.matchAll(/(\w+)\(/g)].map(e => e[1]));
        const names = /[(*:!]/.test(select) ? [] : select.split(",").map(s => s.trim()).filter(Boolean);
        for (const f of chain.matchAll(/\.(?:eq|neq|in|is|gt|gte|lt|lte|order|not)\("(\w+)"/g)) names.push(f[1]);
        for (const name of names) {
          checked++;
          if (!known.has(name) && !embedded.has(name)) missing.push(`${file}: ${m[1]}.${name}`);
        }
      }
    }
    expect(checked, "the parser stopped finding queries").toBeGreaterThan(2000);
    expect([...new Set(missing)]).toEqual([]);
  });
});

describe("the printed loyalty code is a credential", () => {
  // Loyalty QR credential (2026-12-09): a PostgREST filter or RPC argument
  // carrying the plaintext code ends up in request logs. The app looks a card
  // up by its keyed digest and writes through the *_by_card functions.
  const byCode = ["loyalty_stamp", "loyalty_stamp_v2", "loyalty_redeem", "loyalty_redeem_once", "loyalty_adjust_v1",
    "attach_loyalty_card_v1", "attach_loyalty_card_v2", "set_card_email", "set_card_email_v2", "loyalty_delete_card"];

  it("calls no loyalty function that takes the printed code", () => {
    const calls = sources.flatMap(file => [...read(file).matchAll(/\.rpc\(\s*"(\w+)"/g)]
      .filter(m => byCode.includes(m[1])).map(m => `${file}: ${m[1]}`));
    expect(calls).toEqual([]);
  });

  it("never filters loyalty_cards by its code column", () => {
    const hits = sources.filter(file => {
      const src = read(file);
      return /\.from\("loyalty_cards"\)/.test(src) && /\.(eq|in|ilike|like|match)\(\s*"code"/.test(src);
    });
    expect(hits).toEqual([]);
  });
});

describe("order ahead keeps its data on the server and its rules in the database", () => {
  const section = schema.slice(schema.indexOf("-- Order ahead (pickup), PR 1 of 6"));
  const PICKUP_TABLES = ["restaurant_pickup_settings", "order_pickups", "order_pickup_private"];

  it("enables RLS on every pickup table and grants it to the server key only", () => {
    expect(section.length).toBeGreaterThan(1000);
    for (const t of PICKUP_TABLES) {
      expect(section).toContain(`alter table public.${t} enable row level security;`);
      expect(section).toContain(`revoke all on ${t} from anon, authenticated, public;`);
      expect(section).toContain(`grant select, insert, update, delete on public.${t} to service_role;`);
      expect(schema).not.toMatch(new RegExp(`grant [^;]* on (public\\.)?${t} to (anon|authenticated)`));
    }
  });

  it("ties every pickup row to an order of its own restaurant that is a pickup", () => {
    expect(section).toContain("create unique index if not exists orders_restaurant_fulfilment on orders(restaurant_id, id, fulfilment);");
    expect(section).toContain("references orders(restaurant_id, id, fulfilment) on delete cascade");
    expect(section).toContain("fulfilment    text not null default 'pickup' check (fulfilment = 'pickup')");
    expect(section).toContain("references order_pickups(restaurant_id, order_id) on delete cascade");
  });

  it("gives a pickup no table, label, sitting or account, and never lets it be owed", () => {
    expect(section).toContain("(table_id is null and table_label is null and session_id is null and account_id is null)");
    expect(section).toContain("(not written_off and (paid or status in ('pending_payment', 'cancelled')))");
    expect(section).toContain("create or replace trigger keep_order_fulfilment before update of fulfilment on orders");
  });

  it("adds fulfilment before the first function that names it, defaulting every old row to standard", () => {
    const column = schema.indexOf("alter table orders add column if not exists fulfilment text not null default 'standard'");
    expect(column).toBeGreaterThan(0);
    const firstUse = schema.search(/fulfilment = 'standard'/);
    expect(column).toBeLessThan(firstUse);
  });

  it("starts every restaurant switched off with a 20-minute preparation time, on Servicio, Casa and Grupo", () => {
    expect(section).toContain("enabled       boolean not null default false");
    expect(section).toContain("prep_minutes  int not null default 20");
    expect(section).toContain("update plan_limits set allows_pickup = (plan in ('servicio', 'casa', 'grupo'))");
    const available = section.split("create or replace function public.pickup_available_v1(")[1].split("$$;")[0];
    expect(available).toContain("public.effective_restaurant_plan(p_restaurant)");
    expect(available).toContain("coalesce(");
  });

  it("makes every pickup function a definer with an empty search path, for the server only", () => {
    for (const [name, args] of [["pickup_available_v1", "uuid"], ["pickup_contact_v1", "uuid, uuid, uuid"]]) {
      expect(section.split(`create or replace function public.${name}(`)[1].split("$$;")[0]).toContain("security definer set search_path = ''");
      expect(section).toContain(`revoke all on function public.${name}(${args}) from public, anon, authenticated;`);
      expect(section).toContain(`grant execute on function public.${name}(${args}) to service_role;`);
    }
  });
});

describe("order ahead's checkout asks one evaluator twice and confirms with the payment", () => {
  const section = schema.slice(schema.indexOf("-- Order ahead (pickup), PR 2 of 6"));
  const body = (name: string) => section.split(`create or replace function public.${name}(`)[1].split("$$;")[0];
  const drop = read("supabase/drop.sql");
  const FUNCTIONS = [
    ["pickup_intake_v1", "uuid"],
    ["create_pickup_order_v2", "uuid, jsonb, jsonb, jsonb, jsonb, boolean, int, text, jsonb, text"],
  ];

  it("makes every new function a server-only definer with an empty search path, dropped by drop.sql", () => {
    expect(section.length).toBeGreaterThan(1000);
    for (const [name, args] of FUNCTIONS) {
      expect(body(name)).toContain("security definer set search_path = ''");
      expect(section).toContain(`revoke all on function public.${name}(${args}) from public, anon, authenticated;`);
      expect(section).toContain(`grant execute on function public.${name}(${args}) to service_role;`);
      expect(drop).toContain(`drop function if exists public.${name}(${args});`);
    }
    expect(body("confirm_pickup_payment_v1")).toContain("security definer set search_path = ''");
    expect(drop).toContain("drop trigger if exists confirm_pickup_payment on orders;");
  });

  it("checks the intake in the route and again under the money lock in the writer", () => {
    // Two places that must agree: the route refuses early, the writer refuses
    // what changed since. Both ask pickup_intake_v1, never a copy of it.
    const route = read("src/app/api/checkout/route.ts");
    expect(route).toMatch(/await pickupIntake\(supabase, restaurantId\)/);
    expect(read("src/lib/checkout/pickup.ts")).toContain('rpc("pickup_intake_v1"');
    const writer = body("create_pickup_order_v2");
    expect(writer.indexOf("public.lock_restaurant_money(p_restaurant)"))
      .toBeLessThan(writer.indexOf("public.pickup_intake_v1(p_restaurant)"));
    expect(writer).toContain("p.status = 'awaiting_payment') >= 20");
    // And one client's share of them, on the limiter's own key.
    expect(writer).toContain("p.status = 'awaiting_payment' and p.client_key = p_client) >= 2");
    expect(read("src/app/api/checkout/route.ts")).toContain("pickupClientKey(req, restaurantId)");
    expect(read("src/lib/rate-limit.ts")).toMatch(/isRateLimited\(`pickup:\$\{pickupClientKey\(req, restaurantId\)\}`/);
  });

  it("retires the first pickup writer, which had no client cap, and keeps contacts out of the retry scope", () => {
    expect(body("create_pickup_order_v1")).toContain("raise exception 'pickup_writer_retired'");
    expect(body("create_pickup_order_v1")).not.toContain("insert into");
    expect(drop).toContain("drop function if exists public.create_pickup_order_v1(uuid, jsonb, jsonb, jsonb, jsonb, boolean, int, text, jsonb);");
    // request_scope is readable by staff and outlives the contact's purge.
    const route = read("src/app/api/checkout/route.ts");
    const scope = route.slice(route.indexOf("const cardMode"), route.indexOf("const cardScope"));
    expect(scope).toContain("PICKUP_SCOPE");
    expect(scope).not.toMatch(/pickup\.(name|email|phone)|pickupContact|body\.pickup/);
  });

  it("writes a pickup with no table, sitting or account, paid online on the restaurant's own account", () => {
    const writer = body("create_pickup_order_v2");
    expect(writer).toContain("'pickup', null, null,\n      null, null,");
    expect(writer).toContain("v_order.total <= 0");
    expect(writer).toContain("v_attempt.stripe_account_id is distinct from v_account");
    expect(read("src/lib/checkout/paynow-opening-write.ts")).toContain('rpc("create_pickup_order_v2"');
  });

  it("confirms the pickup in the transaction that marks its order paid", () => {
    expect(section).toContain("create or replace trigger confirm_pickup_payment after update of paid on orders");
    expect(section).toContain("when (new.fulfilment = 'pickup' and new.paid and not old.paid)");
    expect(body("confirm_pickup_payment_v1")).toContain("p.status = 'awaiting_payment'");
  });

  it("needs live hours for the switch to be on", () => {
    expect(section).toContain("add constraint restaurant_pickup_settings_hours_live check (not enabled");
    expect(read("src/lib/pickup-settings.ts")).toContain("hasLiveSchedule(hours)");
  });
});

describe("order ahead's handoff and no-show decide one order at a time, by the counter", () => {
  const section = schema.slice(schema.indexOf("-- Order ahead (pickup), PR 4 of 6"));
  const body = (name: string) => section.split(`create or replace function public.${name}(`)[1].split("$$;")[0];
  const drop = read("supabase/drop.sql");
  const FUNCTIONS = [
    ["hand_over_pickup_v1", "uuid, uuid, text, text"],
    ["resolve_pickup_no_show_v1", "uuid, uuid, text, uuid, text, text, uuid"],
    ["pickup_staff_role_v1", "uuid, uuid"],
  ];

  it("makes every new function a server-only definer with an empty search path, dropped by drop.sql", () => {
    expect(section.length).toBeGreaterThan(1000);
    for (const [name, args] of FUNCTIONS) {
      expect(body(name)).toContain("security definer set search_path = ''");
      expect(section).toContain(`revoke all on function public.${name}(${args}) from public, anon, authenticated;`);
      expect(section).toContain(`grant execute on function public.${name}(${args}) to service_role;`);
      expect(drop).toContain(`drop function if exists public.${name}(${args});`);
    }
    for (const name of ["guard_pickup_completion_v1", "sync_pickup_status_v1", "assign_pickup_ref_v1", "sync_kitchen_ticket_v3"]) {
      expect(body(name)).toContain("security definer set search_path = ''");
      expect(drop).toContain(`drop function if exists public.${name}();`);
    }
  });

  it("takes the money lock, then the role, then the order row, as every cancellation and return does", () => {
    for (const name of ["hand_over_pickup_v1", "resolve_pickup_no_show_v1"]) {
      const fn = body(name);
      const lock = fn.indexOf("public.lock_restaurant_money(p_restaurant)");
      expect(lock).toBeGreaterThan(0);
      expect(lock).toBeLessThan(fn.indexOf("public.pickup_staff_role_v1("));
      expect(fn.indexOf("public.pickup_staff_role_v1(")).toBeLessThan(fn.indexOf("for update"));
    }
    expect(body("hand_over_pickup_v1")).toContain("v_role not in ('owner', 'manager', 'cashier')");
    expect(body("resolve_pickup_no_show_v1")).toContain("v_role not in ('owner', 'manager')");
    expect(body("resolve_pickup_no_show_v1")).toContain("greatest(p.promised_at, p.ready_at) + interval '30 minutes'");
    // The grace the screen offers is the one the database enforces.
    expect(read("src/lib/pickup-desk.ts")).toContain("NO_SHOW_GRACE_MINUTES = 30");
  });

  it("completes a pickup only through its handoff or its no-show", () => {
    expect(section).toContain("create or replace trigger guard_pickup_completion before update of status on orders");
    expect(body("guard_pickup_completion_v1")).toContain("current_setting('tabletap.pickup_writer', true)");
    // complete_when_paid sets the status itself, which a column trigger never sees.
    const paid = schema.split("create or replace function public.complete_when_paid()")[1].split("end; $$;")[0];
    expect(paid).toContain("new.fulfilment = 'standard'");
    // A no-show refund is a return, which never restocks; never a cancellation.
    const noShow = body("resolve_pickup_no_show_v1");
    expect(noShow).toContain("public.return_on_order_v1(");
    expect(noShow).not.toMatch(/prepare_order_refund|cancel_order/);
  });

  it("feeds the pass only paid pickups, with the reference and the promise and never the contact", () => {
    const sync = body("sync_kitchen_ticket_v3");
    expect(sync).toContain("if not new.paid and not exists");
    expect(sync).not.toMatch(/order_pickup_private|email|phone/);
    expect(section).toContain("for each row execute function public.sync_kitchen_ticket_v3();");
  });

  it("queues the ready email where the pickup becomes ready, and purges the contact on a clock", () => {
    const ready = schema.slice(schema.indexOf("-- Order ahead (pickup), PR 5 of 6"));
    const fn = (name: string) => ready.split(`create or replace function public.${name}(`)[1].split("$$;")[0];
    expect(ready).toContain("alter table public.pickup_ready_jobs enable row level security;");
    expect(ready).toContain("revoke all on pickup_ready_jobs from anon, authenticated, public;");
    expect(schema).not.toMatch(/grant [^;]* on (public\.)?pickup_ready_jobs to (anon|authenticated)/);
    expect(ready).toContain("unique (restaurant_id, order_id, channel)");
    expect(ready).toContain("check (idempotency_key = 'pickup-ready-' || order_id::text)");
    // On order_pickups, so every path that makes a pickup ready enqueues.
    expect(ready).toContain("create or replace trigger enqueue_pickup_ready after insert or update of status on order_pickups");
    expect(fn("enqueue_pickup_ready_v1")).toContain("v.email is not null");
    expect(fn("claim_pickup_ready_jobs_v1")).toContain("interval '23 hours'");
    expect(fn("arm_pickup_contact_purge_v1")).toContain("interval '30 days'");
    for (const hold of ["refund_operations", "refunds_due", "stripe_disputes"]) expect(fn("purge_pickup_contacts_v1")).toContain(hold);
    for (const [name, args] of [["claim_pickup_ready_jobs_v1", "int, int"], ["finish_pickup_ready_job_v1", "uuid, uuid, text, int, text"],
      ["pickup_ready_due_v1", ""], ["purge_pickup_contacts_v1", ""]]) {
      expect(fn(name)).toContain("security definer set search_path = ''");
      expect(ready).toContain(`revoke all on function public.${name}(${args}) from public, anon, authenticated;`);
      expect(ready).toContain(`grant execute on function public.${name}(${args}) to service_role;`);
      expect(drop).toContain(`drop function if exists public.${name}(${args});`);
    }
    expect(drop).toContain("drop table if exists pickup_ready_jobs cascade;");
  });

  it("refuses a pickup by name on every standard-only money path", () => {
    for (const name of ["account_charge_v2", "write_off_orders", "write_off_remainder_v1", "approve_write_off_request_v2"]) {
      const fn = schema.split(`create or replace function public.${name}(`)[1].split("$$;")[0];
      expect(fn, name).toContain("fulfilment <> 'standard'");
    }
  });
});
