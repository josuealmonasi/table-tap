// ============================================================================
// Which screens `pnpm layout` checks, and as whom.
//
// Split from the runner because this is the list and that is the work: when a
// screen or a role is added, you touch this file and nothing else.
// ============================================================================

import { DEMO_CFDI_REQUEST } from "./mock-facturas.mjs";
import { SEED_STOP_TOKEN } from "./seed-stop-token.mjs";
import { DEMO_SUPPORT_EMAIL } from "./demo-support-login.mjs";

// The detail fixture is guaranteed on a freshly seeded development database.
const invoiceDetail = process.argv.includes("--prod") ? [] : [
  `/dashboard/facturas?status=in_progress&request=${DEMO_CFDI_REQUEST}`,
];

/** The five demo team logins, with what each one actually reaches. */
export const CREW = [
  {
    role: "owner",
    email: "demo@tabletap.shop",
    pages: [
      "/dashboard",
      "/dashboard/menu-principal",
      "/dashboard/orders",
      "/dashboard/table-order",
      "/dashboard/bills",
      "/dashboard/held-sales",
      "/dashboard/tables",
      "/dashboard/waitlist",
      "/dashboard/analytics",
      // The longer periods have the longer figures: a month's takings pushed
      // the tiles off a phone while "today" measured clean.
      "/dashboard/analytics?period=30d",
      "/dashboard/costs",
      "/dashboard/costs?tab=ingredients",
      "/dashboard/costs?tab=waste",
      "/dashboard/costs?tab=stock",
      "/dashboard/costs?tab=buy",
      "/dashboard/promotions",
      "/dashboard/loyalty",
      "/dashboard/accounts",
      "/dashboard/facturas",
      "/dashboard/facturas?status=in_progress",
      ...invoiceDetail,
      "/dashboard/settings",
      "/dashboard/staff",
      "/dashboard/plan",
      "/dashboard/profile",
    ],
  },
  {
    role: "manager",
    email: "demo-manager@tabletap.shop",
    // No staff or plan: they bounce, and a page you bounce off is another page,
    // already checked with its owner.
    pages: [
      "/dashboard",
      "/dashboard/menu-principal",
      "/dashboard/orders",
      "/dashboard/bills",
      "/dashboard/held-sales",
      "/dashboard/tables",
      "/dashboard/waitlist",
      "/dashboard/analytics",
      "/dashboard/costs",
      "/dashboard/costs?tab=stock",
      "/dashboard/waste",
      "/dashboard/promotions",
      "/dashboard/loyalty",
      "/dashboard/accounts",
      "/dashboard/facturas",
      "/dashboard/facturas?status=in_progress",
      ...invoiceDetail,
      "/dashboard/settings",
      "/dashboard/profile",
    ],
  },
  { role: "waiter", email: "demo-waiter@tabletap.shop", pages: ["/dashboard/orders", "/dashboard/table-order", "/dashboard/bills", "/dashboard/waitlist", "/dashboard/accounts", "/dashboard/waste", "/dashboard/profile"] },
  { role: "cashier", email: "demo-cashier@tabletap.shop", pages: ["/dashboard/orders", "/dashboard/bills", "/dashboard/pos", "/dashboard/waitlist", "/dashboard/accounts", "/dashboard/waste", "/dashboard/profile"] },
  { role: "kitchen", email: "demo-kitchen@tabletap.shop", pages: ["/dashboard/orders", "/dashboard/waitlist", "/dashboard/waste", "/dashboard/profile"] },
  { role: "support", email: DEMO_SUPPORT_EMAIL, pages: ["/dashboard/support", "/dashboard/profile"] },
  // The platform admin runs the whole business from one screen and was in no
  // check at all: at 390px its five columns gave the name 31px, so every
  // restaurant came out one letter per line and the headers overlapped.
  // Its password is its own, not the demo one.
  {
    role: "admin",
    email: "admin@tabletap.shop",
    passwordEnv: "PLATFORM_ADMIN_PASSWORD",
    // The two-step page: enrol while it is off (the admin's normal state in
    // the gates), the code once it is on.
    pages: ["/dashboard/admin", "/dashboard/admin/mfa"],
  },
];

/**
 * The front door: every page a person meets before they have an account.
 *
 * Checked signed out, because that is the only way anyone ever sees them, and
 * because nothing else in this repo looked at them — landing, sign-up, sign-in
 * and password recovery had never been measured at any width.
 */
export const PUBLIC = [
  "/",
  "/login",
  "/signup",
  "/signup/verify",
  "/signup/confirm",
  `/signup/confirm#token=${"a".repeat(64)}`,
  "/forgot-password",
  "/reset-password",
  "/terminos",
  "/terminos/saldo",
  "/privacidad",
  // The "stop emailing my tickets" page a ticket email links to.
  "/tickets/stop",
  "/digest/opt-out",
  "/weekly-report/stop",
  `/tickets/stop?t=${SEED_STOP_TOKEN}`,
  "/tickets/confirm",
  `/tickets/confirm?t=${"A".repeat(43)}`,
  // The daily digest's confirm and stop pages: one button each. A made-up
  // token shows the real screen and spends nothing.
  "/digest/confirm",
  "/digest/stop",
  "/digest/confirm?t=layoutPreviewToken0000000000000000000000000",
  "/digest/stop?t=layoutPreviewToken0000000000000000000000000",
  "/stock-email/confirm",
  "/stock-email/stop",
  `/stock-email/confirm?t=${"A".repeat(43)}`,
  `/stock-email/stop?t=${"A".repeat(43)}`,
  "/rewards",
  // Where the auth emails land: one button that posts the token. Opening it
  // spends nothing, so a made-up token shows the real screen.
  "/auth/confirm",
  "/auth/confirm?next=/signup/complete#token_hash=layout-preview-token&type=email",
];

/**
 * Pages that only send a person on and never draw a screen of their own, so
 * no width can measure them. /signup/complete finishes an owner's sign-up and
 * redirects; its one drawn state, the completion error, is held by
 * signup-completion.react-component.spec.tsx and wears the login card /login is measured in.
 * Listed so the invariant still sees every page.
 */
export const REDIRECT_ONLY = ["/signup/complete"];

/** What the till's buttons say, in the Spanish the team visits run in. */
export const TILL = {
  add: { label: "Agregar al carrito" },
  cash: { label: "Cobrar en efectivo" },
};

/**
 * Dialogs, which is where the unseen lives.
 *
 * A card overlapping on a page gets noticed; inside a modal that only appears
 * when something is clicked, nobody sees it until a waiter finds it mid-
 * service. Each one opens its own and is measured as another screen.
 *
 * Best effort: if the trigger is not there — because that account has no data
 * today — it is skipped rather than failed. A test that demands specific data
 * is a test that falls over on its own.
 */
export const DIALOGS = {
  "/dashboard/orders": [
    { name: "order detail", click: ".tt-order-card" },
    { name: "completed sale return", click: "[data-order-return]", shows: "[data-return-form]" },
  ],
  "/dashboard/analytics": [
    { name: "completed sale return", click: "[data-order-return]", shows: "[data-return-form]" },
  ],
  "/dashboard/bills": [
    { name: "settle", text: "Cobrar" },
    // The visit card's scanner: camera, the typed code, and what the card says.
    { name: "stamp a card", text: "Sellar tarjeta" },
    // The other scanner dialog (QrScanner): same stage, camera and spacing.
    { name: "scan to collect", text: "Escanear" },
    { name: "promotion on the bill", click: ".tt-bill-open-main" },
  ],
  "/dashboard/tables": [
    { name: "add table", text: "Agregar mesa" },
  ],
  "/dashboard/waitlist": [
    { name: "waitlist QR", text: "Mostrar QR" },
    { name: "add a group", text: "Agregar grupo" },
    { name: "pick a table", text: "Elegir mesa" },
  ],
  // The till's sheets. «Cobrar en efectivo» does nothing on an empty sale, so
  // the sweep that clicks what is enabled never reached the charge. `prepare`
  // and `open` name steps in layout-visits.mjs (cross-review of batch 5);
  // `shows` is the sheet itself, so a dish sheet never passes for the charge;
  // `required` because the demo always has dishes. Both close with Escape,
  // which the visit requires to work.
  "/dashboard/pos": [
    { name: "the till's charge", prepare: "dishInSale", text: TILL.cash.label, shows: ".tt-pos-ask", required: true },
    { name: "a dish on the till", open: "dishSheet", shows: ".tt-detail-overlay > [role=dialog]:not(.tt-pos-ask)", required: true },
  ],
  "/dashboard/promotions": [
    { name: "new combo", text: "Nuevo combo" },
  ],
  "/dashboard/menu-principal": [
    { name: "new product", text: "Agregar producto" },
    { name: "new add-on", text: "Agregar extra" },
    { name: "new icon group", text: "Agregar grupo" },
    { name: "new dietary tag", text: "Agregar etiqueta" },
    // Not a dialog, so neither sweep could see it: renaming a menu happens in
    // the breadcrumb, and at 390px it made the page scroll sideways. `shows`
    // names what opens when it is not a [role=dialog].
    { name: "rename the menu", click: ".tt-menu-switcher-edit", shows: ".tt-menu-switcher-rename" },
  ],
  "/dashboard/loyalty": [
    { name: "stamp a card", text: "Sellar tarjeta" },
  ],
  "/dashboard/staff": [
    // The button says what it does — "Enviar invitación" — not "Agregar".
    { name: "invite someone", text: "Enviar invitación" },
  ],
};

/**
 * What a diner does, step by step.
 *
 * The cart was already checked; the rest was not. The dish detail is the most
 * crowded screen in the app — photo, options, extras, note, price and counter
 * — and the coupon and the tip open modals on top of the cart.
 */
export const FACTURA_PATH = "/r/:restaurantId/factura";

export const DINER = [
  { name: "invoice request", at: FACTURA_PATH, readySelector: "input[name=rfc]", steps: [] },
  // `expect` is what proves we arrived: without it, a step that does not fire
  // leaves the previous screen up and the menu gets measured as something else.
  // It happened — a dish row is a div with role="button", not a <button>, so the
  // selector found nothing and nobody noticed.
  { name: "menu", expect: { es: "Llamar al mesero", en: "Call waiter" }, steps: [] },
  // The QR at the door: a key of the right shape shows the form a group fills in.
  {
    name: "waitlist",
    at: `/r/:restaurantId/waitlist?k=${"0".repeat(32)}`,
    expect: { es: "Unirme a la lista", en: "Join the list" },
    steps: [],
  },
  // `escape` is how many dialogs Escape must leave open: only the topmost one
  // answers it, so the coupon closes and the cart under it stays (S24).
  {
    name: "dish detail",
    expect: { es: "Agregar al carrito", en: "Add to cart" },
    steps: [{ dishDetail: true }],
    escape: 0,
  },
  {
    name: "cart",
    expect: { es: "Total", en: "Total" },
    steps: [{ addToCart: true }, { click: ".tt-fab" }, { bottom: true }],
    escape: 0,
  },
  {
    // From the restaurant's own link: a table QR never offers pickup. Intake
    // needs card payments, so this runs apart, with a lent account.
    name: "pickup choice",
    at: "/r/:restaurantId",
    cardReader: true,
    expect: { es: "Nombre de quien recoge", en: "Name for pickup" },
    steps: [{ addToCart: true }, { click: ".tt-fab" }, { text: { es: "Para recoger", en: "For pickup" } }],
  },
  {
    name: "coupon",
    expect: { es: "Aplicar", en: "Apply" },
    steps: [{ addToCart: true }, { click: ".tt-fab" }, { text: { es: "cupón", en: "coupon" } }],
    escape: 1,
  },
  // The order tracker, which nothing measured until it was found scrolling a
  // 180px QR code to reach the way out. `at` starts the flow somewhere other
  // than the table, because this screen is reached by its own URL.
  {
    name: "order tracker",
    at: "/order/:orderId",
    expect: { es: "Tus platillos", en: "Your items" },
    steps: [],
  },
  {
    name: "custom tip",
    expect: { es: "Monto de propina", en: "Tip amount" },
    steps: [{ addToCart: true }, { click: ".tt-fab" }, { text: { es: "Otro", en: "Other" } }],
  },
];

/** Private split fixtures are development-only; production sweeps never create memberships or money. */
export const SPLIT_SCREENS = [
  { name: "split between 20 people", role: "diner", state: "start" },
  { name: "diner paid, held and chosen parts", role: "diner", state: "parts" },
  ...["owner", "manager", "waiter", "cashier"].flatMap(role => [
    { name: "divided bill from Pedidos", role, door: "orders", state: "parts" },
    { name: "divided bill from Cuentas abiertas", role, door: "bills", state: "parts" },
    { name: "part receipt from Pedidos", role, door: "orders", state: "receipt" },
    { name: "part receipt from Cuentas abiertas", role, door: "bills", state: "receipt" },
    { name: "divided-bill actions from the open-bill row", role, door: "bills", state: "promotion" },
    { name: "write off the divided bill from Pedidos", role, door: "orders", state: "writeoff" },
    { name: "write off the divided bill from Cuentas abiertas", role, door: "bills", state: "writeoff" },
    ...["orders", "bills"].flatMap(door => ["closed", "paid", "unverified", "missing_identity"].map(outcome => ({
      name: `check payment from ${door}: ${outcome}`, role, door, state: "payment-check", outcome,
    }))),
  ]),
];
