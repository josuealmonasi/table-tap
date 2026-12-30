// ============================================================================
// TableTap — "reset data in dev and prod"
//
// Rebuilds the Demo Bistro data in BOTH environments from scratch, so the demo
// always looks like a restaurant that has been open for two months. Touches
// nothing else: the base seed (Sakura, test1..5) and any real restaurant are
// left exactly as they are.
//
// Production is what a prospect sees, so it gets the presentation version, as
// feed-demo builds it: Mexican prices, a register closing every day, supplier
// deliveries, a recipe for nearly every dish. Development keeps the small
// scale the gates' fixtures expect.
//
//   pnpm demo:reset            both environments
//   pnpm demo:reset --dev      just development
//   pnpm demo:reset --prod     just production
// ============================================================================
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { loginSecret } from "./login-secrets.mjs";

const only = process.argv.find(a => a === "--dev" || a === "--prod");
const targets = [
  ["development", ".env.development.local"],
  ["production", ".env.production.local"],
].filter(([name]) => !only || only.slice(2) === name.slice(0, only.length - 2));

// The seeders read the price scale once, when they load, and each environment
// has its own: one process per target.
if (targets.length > 1) {
  for (const flag of ["--dev", "--prod"]) {
    const { status } = spawnSync(process.execPath, [fileURLToPath(import.meta.url), flag], { stdio: "inherit" });
    if (status !== 0) process.exit(status ?? 1);
  }
  process.exit(0);
}
const presentation = targets[0][0] === "production";
if (presentation) {
  process.env.FEED_DEMO = "1";
  process.env.DEMO_PRICE_SCALE ??= "15";
}
const { seedMock, DEMO_OWNER, DEMO_RESTAURANT } = await import("./mock-data.mjs");
const { seedHistory } = await import("./mock-history.mjs");

function envFrom(file) {
  return parseEnv(readFileSync(join(process.cwd(), file), "utf8"));
}

for (const [name, file] of targets) {
  const env = envFrom(file);
  // seedMock reads the service key and password from the target environment
  // to create the logins. Never carry the first target's password into the next.
  process.env.DEMO_PASSWORD = loginSecret("DEMO_PASSWORD", env, file);
  process.env.SUPABASE_SECRET_KEY = env.SUPABASE_SECRET_KEY;
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.NEXT_PUBLIC_SUPABASE_URL;

  const client = new pg.Client({
    connectionString: env.DATABASE_URL,
    ssl: { rejectUnauthorized: false },
  });
  await client.connect();
  console.log(`\n▸ [${name}] rebuilding Demo Bistro…`);
  try {
    // The seeder deletes by name: a real restaurant called the same must stop it.
    const { rows: others } = await client.query(
      `select r.id from restaurants r left join auth.users u on u.id = r.owner_id
        where r.name = $1 and u.email is distinct from $2`, [DEMO_RESTAURANT, DEMO_OWNER.email]);
    if (others.length) throw new Error(`refusing: ${others.length} restaurant(s) named "${DEMO_RESTAURANT}" belong to someone else`);
    const out = await seedMock(client, { production: name === "production" });
    if (presentation) {
      const history = await seedHistory(client, out.restaurantId);
      console.log(`  ${history.shifts} register closings · ${history.deliveries} deliveries · ${history.waste} waste entries`);
    }
    console.log(`✓ [${name}] ${out.orders} order(s) · ${out.products} dish(es)`);
    console.log(`  menu: /r/${out.restaurantId}/t/${out.tableId}`);
  } finally {
    await client.end();
  }
}

console.log("\nDemo Bistro rebuilt. Login: demo@tabletap.shop; DEMO_PASSWORD is in each target's env file.\n");
