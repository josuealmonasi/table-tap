// ============================================================================
// TableTap — register subscription Prices that predate the Price registry
//
//   node scripts/register-subscription-prices.mjs         development
//   node scripts/register-subscription-prices.mjs --prod  production
//
// The tier a subscription grants comes from restaurant_subscription_prices.
// Prices are registered when a checkout is created, so a subscription bought
// before the registry existed has an unknown Price, and the sync locks that
// restaurant to Carta while it keeps paying. This finds those Prices and
// proposes them, but only when two server-written facts agree: the
// subscription's metadata.plan and the Product name our checkout gave it.
// It only reads. It prints the SQL that registers them, for a person to
// review and run, because no script here writes to production.
// ============================================================================

import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const LIVE = ["active", "trialing", "past_due", "unpaid"];

/** The tier a Price can be registered as, or why it cannot. */
export function inferPlan(sub, plans) {
  const items = sub.items?.data ?? [];
  if (items.length !== 1) return { skip: "needs exactly one item" };
  const price = items[0].price;
  const product = typeof price.product === "string" ? null : price.product;
  const named = /^TableTap (\w+)$/.exec(product?.name ?? "")?.[1]?.toLowerCase();
  const meta = sub.metadata?.plan;
  if (!plans.includes(meta)) return { skip: "metadata.plan is not a known plan" };
  if (named !== meta) return { skip: `product name "${product?.name ?? "?"}" disagrees with metadata.plan "${meta}"` };
  return { price: price.id, plan: meta };
}

async function main() {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const isProd = process.argv.includes("--prod");
  process.loadEnvFile(join(root, isProd ? ".env.production.local" : ".env.development.local"));
  const { default: Stripe } = await import("stripe");
  const { createClient } = await import("@supabase/supabase-js");
  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SECRET_KEY,
    { auth: { persistSession: false, autoRefreshToken: false } });

  const { data: rows, error } = await db.from("restaurant_subscription_prices").select("price_id");
  if (error) throw new Error(`Registry read failed: ${error.message}`);
  const known = new Set(rows.map(r => r.price_id));
  const { data: catalog, error: catalogError } = await db.from("plan_limits").select("plan, stripe_price_id");
  if (catalogError) throw new Error(`Catalogue read failed: ${catalogError.message}`);
  for (const row of catalog) if (row.stripe_price_id) known.add(row.stripe_price_id);
  const plans = catalog.map(row => row.plan);

  const found = new Map();
  for await (const sub of stripe.subscriptions.list({ status: "all", limit: 100, expand: ["data.items.data.price.product"] })) {
    if (!LIVE.includes(sub.status)) continue;
    const priceId = sub.items.data[0]?.price.id;
    if (!priceId || known.has(priceId)) continue;
    const result = inferPlan(sub, plans);
    if (result.skip) { console.log(`skip ${sub.id} (${priceId}): ${result.skip}`); continue; }
    if (found.has(result.price) && found.get(result.price) !== result.plan) {
      console.log(`skip ${result.price}: subscriptions disagree on its tier`);
      found.set(result.price, null);
      continue;
    }
    found.set(result.price, result.plan);
    console.log(`-- ${result.price} is ${result.plan} (${sub.id})`);
  }

  const values = [...found].filter(([price, plan]) => plan && /^price_\w+$/.test(price)).map(([price, plan]) => `('${price}', '${plan}')`);
  if (!values.length) { console.log("Nothing to register."); return; }
  console.log(`insert into restaurant_subscription_prices (price_id, plan) values\n  ${values.join(",\n  ")}\non conflict (price_id) do nothing;`);
  console.log("-- Review, then run it in the SQL editor. The next recovery run restores each tier.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
