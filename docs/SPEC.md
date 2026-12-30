# TableTap — Product & Technical Spec

> What the app is, who uses it, how the money moves, and how it is kept honest.
> Written against the code: every claim here can be checked in the file it names.
> Last rewritten 4 Sep 2026 — the previous version described the July prototype
> and had gone badly stale (it still said the menu was edited by SQL).

## The idea

Every table has a QR code. A diner scans it, the restaurant's menu opens in
their phone browser — no app to install — they build an order, and it drops
straight into the kitchen. The diner watches it live; staff know which table it
came from because the QR said so.

It is a **platform**, not one restaurant's app: restaurants sign themselves up,
pick a plan, connect their own Stripe account and get paid directly. Launch
market is Mexico — prices in MXN, interface in Spanish with English alongside.

## Actors

| Actor | Reaches | Needs |
| --- | --- | --- |
| **Diner** | the QR, no login | browse, order, pay, track, rate, ask for the bill |
| **Kitchen** | `/dashboard/orders` | live preparation tickets and waiter calls, with no amounts, payment state or customer receipts |
| **Waiter** | orders + open bills + the pad | take the order, carry it out, collect in parts, ask for a discount or a write-off |
| **Cashier** | orders + open bills | take money at the till, see their own takings |
| **Support** | `/dashboard/support` only | decide discounts and card refunds up to the owner's limit, in arrival order |
| **Manager** | most of the dashboard | the menu, promotions, approvals, the daily count |
| **Owner** | all of it | plan, billing, staff, Stripe, settings |
| **Platform admin** | `/dashboard/admin` | every restaurant and login, ours alone |

Staff roles live in `staff`; `MANAGES(role)` in `src/lib/membership.ts` is the
line between running the business and working a shift. A platform admin is a
row in `platform_admins`, which no browser can read.
The platform admin can open **Usage** on a restaurant row. The on-demand
`GET /api/admin/restaurants/usage?id=...` checks `platform_admins` before
reading only that restaurant. It shows the last 30 calendar days and this
calendar month in Mexico City time: paid, non-cancelled orders by creation
and sales and tips net of completed returns; payments by collection date split
between cash and card; fees kept by settlement date and original checkout
currency (or unverified currency); team count and the latest order or team or
founding-owner sign-in. Amounts in different currencies are never combined.
The service-only `admin_restaurant_last_sign_in_v1` reads the team's latest
Auth sign-in without loading the platform's other logins.

The platform admin can move any restaurant to another plan from its row in
`/dashboard/admin` (`PATCH /api/admin/restaurants`, `assignTier` in
`src/lib/admin-tier.ts`), and its whole team moves with it — a plan belongs to
the restaurant. A dialog asks how the tier is paid (`billing`):
- `next_bill` — the restaurant pays through a live Stripe subscription. Its
  single item moves to the new tier's Price with `proration_behavior: "none"`:
  nothing is charged or credited today, the period already paid stays as paid,
  and the next invoice is at the new price. The tier changes at once
  (`applySubscription`). Refused for an overdue subscription (settle first),
  one already set to end, a non-monthly one, or a price change on classic
  billing mode. Flexible billing bases later credits on what Stripe billed.
  The change runs under the same billing lock as the owner's checkout.
- `payment_link` — no subscription. The tier starts now as the app's own trial
  ending on a pay-by date (default 7 days, at most 60), so whatever ends trials
  drops an unpaid one to Carta. Assigning runs under the billing lock and
  closes any Checkout the owner left open. The owner gets an email linking to
  `GET /api/billing/assigned?plan=<tier>&a=<assignment id>`, which opens
  Stripe Checkout only for that exact assignment, checked again inside the
  billing lock: same tier and `tier_assignment_id`, unpaid, before the
  deadline, and without a live subscription. Checkout from the link or the
  Plan screen carries the assignment ID and expires by its pay-by time.
  With fewer than 30 minutes left, the owner is told to ask for a new pay-by
  date. A stale link lands on the Plan screen. Signed out, sign-in returns
  to the link (`/login?next=`, that link shape only). Paying replaces the
  trial with the subscription.
- `free` — the original assignment (`moveRestaurantPlan`), under the billing
  lock after closing open Checkouts: `active`, trial and assignment id cleared,
  nothing charged; refused while a live subscription would write
  Stripe's plan back over it.
- `test` — "Asignado sin cobro (cuenta de prueba)": `free`, for a tester the
  owner lends the app to, and it gives back the restaurant's founding place if
  it holds one and no subscription pays for it (a paying founder keeps its
  number).
Carta costs nothing, so it is only ever assigned free. Every assignment is
written in the restaurant's activity log with its billing mode.

A platform admin can **suspend** a restaurant (`POST /api/admin/restaurants/suspend
{ id, reason }`, reasons: non_payment, abuse, owner_request, other; `DELETE`
lifts it), audited and written in the restaurant's activity log. While
suspended (`restaurants.suspended_at`) no new sale starts: diner checkout,
table orders and POS sales answer `apiErr.restaurantSuspended`. Bills already
open stay payable (a diner who ate can always pay) and refunds keep working.
A POS sale the till already collected keeps its money: collected before the
suspension it is recorded as usual; collected after it (the device was
offline) it stays held on the device for a manager (`posSuspensionAnswer`).
Every staff screen shows a suspended banner with the reason; diners see the
restaurant as not taking orders (`asDinerSees`, used by both menu loaders). In
the admin list each row has suspend/reactivate (reason dialog) and the billing
line reads "Suspendido · <reason>".

A platform admin can also **extend or end a trial** (`PATCH
/api/admin/restaurants/trial { id, endsAt | null }`): extend to a date at most
90 days out, or end it now, which drops to Carta exactly as an expired trial
does. Refused for a restaurant paying through Stripe or not on a trial. It runs
under the restaurant billing lock: ending or shortening a tier assignment first
expires every open Checkout bound to it (`tier_assignment_id`), and a checkout
already paid but not yet synced refuses the change. A subscription from an
ended or replaced assignment's Checkout grants no tier. A lift (`DELETE
/api/admin/restaurants/suspend { id, suspendedAt }`) clears only the suspension
the admin saw; a newer one answers 409 and asks to reload.

**Support's queue (backlog 114).** A Support login sees one screen,
`/dashboard/support` ("Solicitudes"), and is sent there from `/dashboard/orders`.
It lists every request waiting for a decision — a waiter's pending discount, a
card payment owed back (`refundsDue`), an order refund still to finish
(`orderRefunds`) — oldest first, the id breaking ties, never re-sorted.
`supportDecision` mirrors `actingDecider`: an amount above
`restaurants.support_limit` is a manager's, and so is any return that is not a
card refund (cash goes back from a drawer Support does not work; a refund under
review is a manager's). Those rows stay in the line, disabled, saying who
decides, so the queue never looks shorter than it is. The buttons call the same
routes the owner's screens do, which enforce the limit again, and the database
decides last: Support's writes go through `approve_discount_request_support_v1`,
`start_refund_attempt_support_v1` and `start_refund_due_attempt_support_v1`,
which check `support_may_decide_v1` under the money lock with the restaurant
row held `FOR SHARE` (a limit the owner lowers binds an approval in flight).
The amount counted is the whole bill (every discount already on the same
sitting) or the whole return (every card of it), and only in the restaurant's
currency; anything else answers `over_limit` and waits for a manager.
Below the queue Support reads, and cannot change, the ten newest orders,
payments, returns and disputes, and its own entries in the activity log —
never the rest of the log, which carries hires and role changes. These are read
on the server with the admin client, scoped to the restaurant (and to Support's
own email for the log), so no RLS policy is widened for the role.
The owner adds a Support login on the staff screen like any other role (backlog
116). Support has seats of its own — `plan_limits.max_support`: Carta, Caja and
Servicio 1, Casa 2, Grupo 3 — counted apart from the team's `max_staff`, so a
full team never blocks Support and Support never takes a waiter's seat. The
invite and a role change into or out of Support check that pool in the route
(`supportSeatBlocks`), and the insert/update trigger refuses it again. The staff
screen shows "Soporte: N de M", the plan screen counts it as its own row and
every plan card lists it. The limit per request is Settings → "Límite de
Soporte" (`restaurants.support_limit`, default MX$1,000, 0 to 1,000,000),
owner only: a manager decides above it, so a manager setting it would set their
own workload. The platform console does not create Support logins.

**Stamps by hand (backlog 115).** Owner, manager or Support may add or take
back one to three stamps on a card with a reason (3–120 characters), from the
card lookup (`/api/loyalty/adjust`, guard `actingCardKeeper`). Support sees the
lookup on its own screen, only while the program runs, with no stamp-against-a-
sale, redeem, undo, email or delete — those stay the floor's and the managers'.
Each change is a signed row in `loyalty_adjustments` (delta, reason, actor) and
a `loyalty.adjusted` line in the activity log; `loyalty_progress()` counts it,
so the diner's card, the lookup and a redemption all agree. `loyalty_adjust_v1`
locks the card and refuses to go below zero (`belowZero`) or past the card's
goal (`aboveGoal`: a full card waits for its reward). The form disables a step
the card cannot take, and the lookup lists the adjustments under the visits.

**Support tools** live in each restaurant's usage dialog: private notes by the
platform team (`restaurant_admin_notes`, author and time, never shown to the
restaurant; `GET/POST /api/admin/restaurants/notes`). Reads are audited as
`restaurant.view` and return 404 with a refused audit outcome if the restaurant
is missing. Writes are audited as `restaurant.note`. Both record the restaurant
ID without the note text. The dialog also has a button that emails
the owner the standard password-reset link (`POST
/api/admin/restaurants/owner-reset`, audited `restaurant.owner_reset`). The admin
never sees or sets a password.
Under each restaurant's name the list says how it pays (`billingSummary`):
the Stripe price and renewal date, a cancellation's last day, overdue or
locked, a trial or unpaid assignment with the day it drops to Carta, free, or
assigned at no charge. It reads the columns the subscription sync writes, not
Stripe, so it shows exactly what the app enforces.

Permanent deletion is refused only while a refund, duplicate-payment return or
provider operation is unfinished, or until 30 days after the latest successful Stripe refund evidence (operations, duplicate-payment returns and attempts); refusals return the unlock time. `admin_delete_restaurant` takes
`lock_restaurant_money` and the restaurant row lock, then copies completed books
to `restaurant_accounting_records` before cascading the live restaurant away.
Each copy keeps its source table, original row ID and contents under the
restaurant ID, with no restaurant FK. Orders, receipts and their allocations,
returns and attempts, adjustments, cash records, customer accounts, purchases,
checkout provenance, activity and visit/admission records survive, and so do
the evidence and approvals behind them: fee returns, refund failures and
coverage, fee epochs, coupon and loyalty redemptions, write-off and discount
requests, and every bill split table (tables keyed by something other than an
id get an md5 id of their key). A spec walks every `on delete cascade` path
from `restaurants` and fails on a table that is neither archived nor named as
outside the books. A queued fee reconciliation holds the deletion only while a
record says TableTap made that charge; the rest are closed as not ours. Customer
account email and statement access codes are excluded. RLS denies clients;
only the guarded definer inserts, and service-only reads/deletes support
accounting retention and expiry under the privacy notice. No profile, menu or
staff directory is copied. A failed copy or deletion rolls back the transaction.
The route checks before touching billing or logins and checks atomically again
at deletion. Staff logins are removed only after that guarded deletion; their
IDs survive in the billing recovery record until cleanup completes. A restaurant
with money outstanding stays available for its team to finish refunds.

Platform actions have a separate append-only `platform_admin_audit` stream:
actor and target identities, action, outcome and allowlisted before/after facts.
It covers login creation, updates (including founding-owner password resets),
platform admin creation/deletion, restaurant deletion and plan moves. The audit
represents password changes with set/reset flags. The audit wrapper and
the handler use the same parsed request body. A durable start precedes
writes and a result shares its attempt ID. Missing results mean unresolved work,
not a promise to retry safely. No actor or target FK can cascade this history.
RLS denies clients and only the service can insert/read; mutation and truncation
are refused. `GET /api/admin/audit` checks platform membership and returns
uncached keyset pages of 100. The API checks intentionally retain their genuine
admin audit events after removing disposable business fixtures.

**Restaurant deletion.** The platform admin starts deletion under the
restaurant's money lock. Outstanding refunds, provider work, account debt,
or collectible bills block deletion. An unpaid table or counter order still
counts while it is received, preparing, ready, or completed. Cancelled,
written-off, and pending-payment orders are excluded from that bill check.
When the checks pass, the restaurant enters Closing before Stripe
cancellation. New orders and subscriptions are refused, and existing bills,
refunds and held receipts can still be resolved. If the final locked check
finds new evidence that needs attention, the admin console keeps showing
Closing so staff can resolve it and the admin can retry. The final transaction
archives the books and saves the staff cleanup list before deleting live data.
Auth cleanup uses the saved list and preserves logins that still belong to a
restaurant or the platform admin team.

**Two-step verification for the platform admin.** `/dashboard/admin/mfa`
enrols an authenticator app (TOTP, Supabase MFA) and later asks for its code.
The admin guard reads the assurance claim from the exact access token that
Supabase Auth verified for the user.
Once enrolled, `getPlatformAdmin()` answers null for a session that has not
entered the code (token `aal` below `aal2`), so every admin page sends it to the
code and every admin API answers 403; the page offers sign-out, never a dead
end. Until enrolled nothing changes except a banner on the console. `pnpm roles`
accepts "asked for the code" as the console's guard and checks the API refuses.

**Requiring two-step for every admin (`ADMIN_MFA_REQUIRED`).** A server-only
switch, off by default. Off, an admin who never enrolled keeps full access with
the password alone (the nudge banner asks them to enrol). With
`ADMIN_MFA_REQUIRED=1`, `getPlatformAdmin()` treats "not enrolled" like "code
not entered": every admin API answers 403 with `apiErr.adminMfaRequired` (ES/EN,
naming `/dashboard/admin/mfa`; non-admins still get the plain "forbidden"), and
every admin page redirects to `/dashboard/admin/mfa`, which stays open in enrol
mode. A verified (aal2) admin is unaffected. `POST /api/admin/users` still
creates admins; the new admin enrols on first sign-in before anything else
opens. The console shows the switch's state ("Dos pasos: obligatorio /
opcional"). To turn it on: once the owner's factor is enrolled and verified
(they can sign in with the code), set `ADMIN_MFA_REQUIRED=1` in Vercel
production and redeploy. Check: `admin-mfa-required.spec.ts`.

**Owner transfer.** From a team member's edit dialog, a platform admin can make
that login the restaurant's owner (`POST /api/admin/restaurants/owner`,
`admin_transfer_ownership`). Only someone already on that restaurant's team
qualifies; the row is locked, their staff row is removed (an owner's role comes
from `restaurants.owner_id`), and the former owner stays on as a manager. The staff row's removal is the
eligibility check, so a member removed at the same moment is refused
(`not_on_team`), never made owner. A former owner who also owns another
restaurant is refused (`owns_another`): one login is one restaurant. It is
audited as `restaurant.owner_transfer` (before: `owner_id`; requested:
`new_owner_id`) and written in the restaurant's log. Co-owners qualify too.

**View as owner.** "Ver como dueño" on a restaurant in the console opens
`/dashboard/admin/restaurants/[id]`: plan and status, setup steps, menus with
dish counts, tables, team and the last 15 orders, read with the service key
(`readOwnerView`). It is read only — the loader never writes and the screen has
no control — and not an impersonation: the owner's own screens read under the
signed-in login's RLS, which a platform admin is not part of, and widening that
was refused. An authorized visit with a valid restaurant ID records a
`restaurant.view` attempt in `platform_admin_audit` before the restaurant
lookup. The result uses the same attempt ID and records a missing restaurant
as refused. If an audit write fails, the page withholds the result.

## Auth emails

Supabase sends legacy sign-up confirmations, password resets and email-change
emails from `no-reply@tabletap.shop` through Resend. Its legacy staff invitation
links still work. The Supabase email templates live in
`docs/auth-email-templates/` and are pasted into the
Supabase dashboard. Each is written in Spanish and English, switched on
`user_metadata.locale`, which signup, staff invites and admin-created logins
save from the request's language cookie (`requestLocale`); without it,
Spanish. Links go to `tabletap.shop/auth/confirm`, never to the Supabase host.
The token and type travel in the link fragment. The browser clears it and
shows a button that POSTs the token to `/auth/callback`, so a mail scanner
that opens the link cannot spend it. Older email links with query tokens
redirect to a fragment on the confirmation page, whether they first land on
the confirmation page or the callback. The callback still exchanges PKCE
authorization codes when the browser opens it.

New staff invitations, self-serve signup confirmations and existing-account
notices use the app's shared Resend sender. Staff invitations use the inviter's
language and a one-time Supabase recovery token bound to the reserved Auth
user. The app verifies the live staff membership and the token's user before
saving a session for password setup. See the self-serve signup flow below.
The POST is accepted only from our own pages
(`sameSitePost`), so another site cannot sign a visitor into its account.

## The free trial, told

A new restaurant gets 30 days of Servicio free with no card; it then falls
back to Carta (`effective_restaurant_plan`). The owner is told both things:
a welcome dialog the first time they reach the dashboard (remembered per
restaurant on that device), and a banner on every dashboard screen with the
days left and a link to Plan, which takes the warning look in the last 7
days (`trialNotice`). Staff see neither: only the owner can choose a plan.
An admin-assigned tier awaiting payment (`tier_assignment_id`) is not a free
trial: its banner says when to pay, with "Pagar ahora" on the same link the
assignment email carries, and no welcome is shown.
Three days before the end, the recovery job `trial_reminders` emails the owner
once (Spanish or English by `user_metadata.locale`): the date, that they then
move to Carta keeping their menu, tables and orders, and a link to Plan. It
reads the service-only view `trial_reminders_due` and records the reminded end
date in `restaurants.trial_reminded_for`, so an extended trial is reminded again
and none twice; the mail's idempotency key is that date too. The job claims the
end date before sending only if the restaurant is still on that free trial,
and releases the claim only if the mail provider definitely refused the send.

**One free trial per RFC.** Once a restaurant that had a trial saves an RFC,
it is recorded in `trial_rfcs` (service-only, no FK: it outlives the
restaurant). Saving an RFC another restaurant already used for its trial ends
this restaurant's free trial and moves it to Carta (`one_trial_per_rfc`, a
trigger on the column); the settings save answers `trialEnded` and the owner is
told. A paying restaurant or an admin pay-by window is never touched. The RFC
stays non-unique: one owner's second location keeps working, without a free
month. The terms (2026-11-18) and the privacy notice say so.

## The daily sales digest

At 7:00 a.m. in each restaurant's timezone, the recovery job emails the previous
local calendar day's digest if there were sales. Owners receive it by default.
Managers can opt in. The profile switch sets the login's `user_metadata.digest`
boolean, and the email uses that login's saved `user_metadata.locale` with a
Spanish fallback. The signed footer link opens a stop button. Mail providers
can also POST the one-click unsubscribe form. Eligible staff and confirmed
outside recipients share one copy per normalized mailbox at each restaurant.
Both kinds of stop link stop that mailbox's staff delivery and remove its
outside-recipient entry for that restaurant. Opting in from the profile clears
the restaurant's staff stop and renews the staff link version. An outside
address can subscribe again through a fresh confirmation.

Sales, average ticket, tips, and the top three dishes by quantity use Analytics'
paid, non-cancelled order reader. Both book a tab's sale and tip on the local
day of its allocated collection payment. An older paid tab without a verifiable
allocation keeps the order's original date, as ordinary sales do. The digest
compares sales with the same weekday one week earlier and breaks out table and
to-go orders. Card and cash
use the register's gross payment ledger for the day. Discounts use Analytics'
promotion and redemption reader, and refunds use successful return and
cancellation events from the same refund ledger. Items needing attention include
pending discount and write-off requests, undecided offline sales, customers
who owe money on open accounts, and refunds due to customers. Accounts uses
saved currencies, which the digest lists separately. The stock section uses
transitions to zero recorded during that local day, even with bell alerts off.

The service-only recovery views find new reports and pending batches. A
conditional write to `restaurants.digest_sent_for` claims the day and snapshots
its normalized mailbox keys. The job rechecks eligibility just before every
Resend submission. Each accepted or uncertain batch keeps its claim, and a
definitively refused batch stays pending for the original report day.

## The start page

`/` is the page for a restaurant that has no account yet: what TableTap does,
seen working, what each plan costs, common questions and the way in. A signed-in
visitor gets a link to their panel instead.

- **Prices come from `plan_limits`**, through `allPlans()`, the rows the checkout
  charges. The page and the panel's plan cards share `planIncludes`, so a plan
  cannot promise one thing outside and another inside. Grupo is not on sale and
  is left out. If the prices cannot be read, the page opens without them.
- **The four recordings** in `public/start/` were filmed on the test database
  with an invented restaurant: a phone order, the kitchen board, a cash sale and
  the waitlist. They are silent, load and play only while on screen, can be
  paused, and wait for a tap when the visitor asks for less motion. When one of
  those screens changes its look, film it again.
- `robots.txt` and `sitemap.xml` list the public pages only.

## The two ways in

- **A table QR** → `/r/<restaurantId>/t/<tableId>?k=<qr_key>`. The order knows
  its table, the bill can stay open, and a waiter collects at the end. The key
  (`restaurant_tables.qr_key`) lets a phone not yet let in call the waiter;
  renaming or moving the table rotates it, and the dashboard's QR changes with
  it. Tables created before keys existed have none, and their printed QRs keep
  calling the waiter until the table is renamed.
  In Mesas, owners and managers can copy the exact QR URL from the table's
  NFC action and follow the guide to write and lock an NTAG213 or NTAG215
  sticker, keeping the printed QR as a fallback. If the QR URL changes,
  replace any locked sticker with one written using the new URL.
- **The general QR** → `/r/<restaurantId>`. No table: the diner pays online, or
  walks to the till with a code. Counter orders can carry a name so the cashier
  can call it out.

The difference is not a setting. What changes is **who holds the order** — a
table holds its own, and where there is no table the counter does.

## How a phone joins a table (S7)

The printed QR opens the menu. It never grants access to the people eating
there now. `/api/table-membership` issues a random 256-bit credential in an
HttpOnly, SameSite=Lax cookie (Secure in production). Only its SHA-256 hash is
stored in `table_session_members`, with RLS enabled and all public and
signed-in client access revoked. The server's service role alone reads it.

An empty table stays empty while someone browses. The first phone to order
opens the sitting in one database transaction, under the physical table's
lock. It is approved there only when that order is paid by card; a pay-later
order at an empty table leaves it pending like any other phone, so a saved
photo of the QR cannot send unpaid food to the kitchen from anywhere. A card
order can still be abandoned on Stripe's page, so the phone let in that way is
marked `auto_approved` (`request_table_member_v4`): it may place pay-later
orders only once the sitting has a paid order, and is refused with 409
(`apiErr.payLaterNeedsStaff`) until then. A phone it admits inherits the mark;
a staff decision clears it (`decide_table_member_v2`). Another phone, including one returning from
an earlier party, is pending. It can browse and call the waiter, but cannot
read the shared bill, order onto it, divide it, request collection or claim
the table's visit card. It sees its phone code and a waiting message.

A waiter, cashier, manager or owner approves or rejects it next to the open
requests on the board. The kitchen cannot. Any approved phone at that same
sitting may also decide, matching the short phone code. Both screens poll
at `MEMBER_POLL_MS` (five seconds); credentials are never opened to realtime
readers. A rejection lasts for that credential and sitting; a decision cannot
revoke a phone that is already approved or has ordered.

Each diner poll is one serialized POST returning admission, the visit pass,
and the approved sitting's public pending-phone projection. Pending, rejected
and empty-table phones receive no other requests. Staff retain their scoped
GET list. This halves an approved phone's steady admission traffic from 24 to
12 requests per minute without changing the five-second interval or approval
rules. Credential creation stays serialized across page calls and Web Locks;
it is not placed under a generic cache's automatic mutation retries.

If admission succeeds but listing pending phones fails, the POST still keeps
the credential and admission and returns `pending: null`. The client retains
the last good list only for that same restaurant, table and sitting, shows a
specific retry warning, and reconciles on the next poll. A changed table or
restaurant hides the old view immediately, and late replies cannot restore it.

Staff-opened bills keep their existing collection rules. A diner joining one
is pending too. Approval needs no plan entitlement, so a downgrade cannot
prevent the floor from helping someone pay. Table orders and split seats use
the verified member id; a browser-supplied `diner` never proves identity.

At most five new phones may wait for approval in a sitting. The table lock
serializes admission; existing pending, approved and rejected phones keep
their rows and polling. A sixth phone gets a 429 asking it to speak to the
waiter, with no pending row. Approving or rejecting a phone frees a place, and
so does leaving: a waiting phone refreshes `seen_at` on every poll, and one
unseen for `PENDING_PHONE_MINUTES` (ten) is hidden from the lists and purged
by the next admission at that table (`request_table_member_v3`).

A call for the waiter, the bill or collection (`/api/service-requests`) is
written by `raise_service_request_v1`, which checks for an open call and
inserts under the table's lock, so two taps make one alert. The call records
the sitting of the phone that raised it (`service_requests.session_id`), and
only an approved phone of the LIVE sitting (open, under eight hours) may ask
for the bill or collection; a pending phone may call the waiter only with the
table's current QR key. Duplicates are matched within that sitting.

Membership ends with the sitting. An approved phone retains read/payment
access to its own closed sitting's orders without an age cutoff, never the
next party's food. Its credential cookie lasts a year to keep that payment
path available; retaining a cookie grants no membership of a later sitting.
Private order links for orders predating membership also remain payable, but
only for the exact remembered legacy orders: they cannot join, approve,
divide a new bill or obtain a table loyalty pass. New member orders cannot use
that legacy exception. Table loyalty passes name the sitting and are checked
against live membership again when the card is claimed. Table ratings require
the member that actually ordered; counter tracker capabilities stay as before.

## End to end

1. Scan → the menu loads (public read, RLS-filtered).
2. Add items, modifiers, extras, a note for the kitchen, a coupon.
3. Checkout → `POST /api/checkout`, which is the only authoritative money path:
   - refuses cart quantities other than integer numbers from 1 to 99, as do
     the waiter's pad and online till; already-collected offline receipts keep
     their previous quantity normalization
   - re-fetches **every price from the database**, never trusting the client
   - reserves stock before asking for money, so two tables cannot both be sold
     the last portion while each sits on a payment page
   - claims the coupon atomically, applies promotions, computes the fee
   - creates the order, then a Stripe Checkout Session **on the restaurant's own
     connected account** with our `application_fee_amount`
4. Stripe → `POST /api/webhooks/stripe`, signature-verified → the order becomes
   `paid` + `received`. An expired session hands back the stock and the coupon.
   If the webhook never arrives, the `checkouts` recovery job reads the session
   from Stripe after two minutes and settles or abandons it the same way.
5. The diner watches `/order/<orderId>` — the id is the capability; no login.
   Public status replies and server-rendered tracker data exclude the diner's
   name. The device keeps no name per order, so the tracker shows none.
   Until the payment is recorded the tracker says "Confirmando tu pago…" and
   never shows the pay QR; the receipt dialog waits (`/api/receipt` answers
   409 `settling`, never 404) and asks again every two seconds for a minute.
   A paid order shows "Pagado", "Total pagado" and "Ver ticket", which opens
   the receipt dialog. Only an order still owed (pay later, at the till, or a
   divided bill with parts outstanding) shows the code to collect.
6. The board advances it; each change reaches the diner's tracker.

Where the plan allows it, food can leave **before** it is paid for: at a table
the bill stays open and a waiter settles it; on the general QR the diner pays at
the till. Then the money path is one of four: `/api/bill/pay` for the diner's
card, `/api/split/pay` for one share of a divided bill, `/api/table-payment`
for a waiter settling the whole table, and `/api/table-payment/part` for the
calculator taking a piece of it.

A new pay-later counter checkout is refused with 409 when that restaurant has
25 unpaid counter checkouts from the last three hours. Cancelled, written-off,
table, account, till and card orders do not count. The refusal offers card
payment or ordering at the register. Referenced checkouts count under the
restaurant's money lock after checking for a saved retry; older clients with
no reference count immediately before their insert, so that abuse ceiling
allows a small concurrent overshoot. Table orders and card checkouts are exempt.

A table has its own ceiling: a sitting with 15 unpaid diner orders refuses
another pay-later diner order with 409 (`apiErr.tablePayLaterFull`); waiter
rounds and card orders do not count and are not refused. Every diner order at
a table is written under its sitting's share lock (`create_diner_order_v1`,
`create_diner_order_intent_v1`), together with the pay-later rules, so one
landing just after the cashier closed the bill is refused with 409
(`apiErr.tableBillClosedScan`, "scan again") and its stock and coupon go back.

## Order status

```
pending_payment ──(webhook: paid)──▶ received ──▶ preparing ──▶ ready ──▶ completed
                                          └──────────────────────────▶ cancelled
```

`pending_payment` never reaches the board. An order that is delivered before it
is paid rides the same track and carries its debt on the bills screen instead.
The status API accepts the next live stage, plus the kitchen's earlier-stage
undo. The floor can only complete ready food. Every write compares the current
status, restaurant and write-off flag. Cancelled, written-off, completed and
pending-payment tickets cannot move through it. Offline work keeps each step;
older collapsed queues expand into the same permitted forward steps.

Each ticket shows how long it has been waiting ("hace 12 min"), amber past
the restaurant's first threshold and red past the second
(`restaurants.ticket_warn_minutes` / `ticket_late_minutes`, 10 and 20 by
default, set by the owner or a manager in Settings, "Kitchen times"). The
kitchen login and the floor see the same thing. The clock time it was placed
stays in the tooltip.

Written-off orders also stay out of the initial/live preparation feed and its
badges, even when a historical source row still has a live status. The private
kitchen projection marks them inactive (`cancelled`) without disclosing money
or changing the original order. Both stage and station actions refuse them;
an authoritative inactive response removes a stale card without erasing takings.

The board's "today" figure (owner and manager only) is what the payments
ledger received since the restaurant's midnight, net of completed returns:
the same number the corte signs for (`collectedToday`, built from `corteFrom`).
It is never summed from the board's order list, so partial collections, split
shares and old account debt settled today all count, and a refresh can't count
an order twice. The browser can't read `payments`, so a manager-only GET at
`/api/orders/takings` reads the member's own restaurant, never a supplied id.
SWR starts with the page's figure, revalidates every 30 seconds while visible,
and invalidates on live paid, cancelled or total changes and after the board's
own collection or cancellation. Kitchen, waiter and cashier never request it;
the route also refuses them. Refreshed order/ticket snapshots repair missed
inserts, stages, station changes and completions. The page stamps the start of
its read; rows received afterwards and pending optimistic or queued moves win
over that snapshot, so a slow refresh cannot erase newer work.

Finding a sale by its ticket code: `ORD-xxxxxx` is the first six hex
characters of the order id (four until 2026-12-02), built only by `orderCode`
in `src/lib/order-code.ts`; the kitchen's `kitchen_tickets.code` is filled by
SQL at the same length. Search takes either length, with or without `ORD-`, in
any case, as an id prefix: old four-character tickets still find their order.
When a code matches more than one order, Cuentas and history list every match
with its full code and table, and the person picks; nothing opens the first
match by itself. On Cuentas it matches any order on
an open bill, a table's included. In Pedidos history a code search covers every
status, and open rows are labelled "not closed yet". Split-share and
part-payment receipts print `PAY-xxxxxxxx`, the payment's code. Both search
boxes resolve it through `GET /api/orders/by-payment`, which reads the
member's own restaurant's ledger and returns order ids only. A ticket's QR
(`/dashboard/bills?order=<uuid>`) opened signed out comes back to that order
after sign-in; `safeLoginNext` allows that exact pattern and the billing link,
nothing else.

An order paid for while it is `ready` ("Listos") moves to `completed` by
itself, whichever way the money came (card, cash, the till, a split's last
share, a customer account): the trigger `orders_complete_when_paid` does it
the moment `paid` turns true. Ready and not paid, it stays until somebody moves
it or the payment completes. Paid before it was ready — a card at ordering —
it reaches "Listos" and waits there to be carried out, as before.

A write-off is not a third terminal state: it forces the order to `completed`
from wherever the kitchen left it, and leaves an already-`cancelled` row alone.
`/api/order-status` carries `written_off`, and the diner's tracker treats it as
finished whatever the stage says — it stops polling for a change nobody is going
to make, withdraws the "follow your order" button, and does not ask them to rate
dishes on a bill the restaurant has just cancelled.

## Money

- **Stripe Connect, direct charges.** The restaurant's account takes the payment;
  we take an `application_fee_amount`. It used to be a destination charge on our
  platform, which had Stripe billing *us* for every order.
  Once connected, Settings → Pagos opens the owner's own Express dashboard
  (payouts, the bank they land in, disputes) through a single-use login link
  from `POST /api/connect/dashboard`, owner-only.
  So a restaurant's Stripe account is created with the Accounts v2 `merchant`
  configuration only (`card_payments`, payouts included), and "can take cards"
  is `card_payments` being `active` — `src/lib/stripe-connect.ts`. It once
  still asked for the `recipient` configuration a destination charge needs,
  which Stripe then refused outright, so no restaurant could connect.
- **The catalog, as decided by the owner on 2026-12-22** (production's
  `plan_limits`): only Carta pays per order. Servicio and Casa sell at their
  list price; the 50 founder places still freeze the price paid on joining, so
  earlier founders keep MX$699 / MX$1,499 and their own plan card shows it:

  | | Carta | Caja | Servicio | Casa | Grupo |
  |---|---|---|---|---|---|
  | Month | free | MX$299 | MX$899 | MX$1,499 | from MX$3,499 (soon) |
  | Year (ten months) | — | MX$2,990 | MX$8,990 | MX$14,990 | — |
  | Per card order / monthly ceiling | MX$3 / MX$699 | — | — | — | — |
  | Tables · staff · menus · dishes | 0 · 2 · 1 · 30 | 0 · 5 · 3 · ∞ | 15 · 10 · 3 · ∞ | 50 · ∞ · ∞ · ∞ | ∞ |

  These prices, and Carta's per-order fee, **include IVA** (owner,
  2026-12-25). The checkout charges exactly the listed number and adds no tax,
  the plan screen and the price-change email say "IVA incluido", and clause 3
  of the terms says the same; it used to say taxes were not included.

  On 2026-12-30 the owner lowered Caja (was MX$399) and Casa (was MX$1,899)
  after comparing prices in Mexico, and added paying by the year. A year is ten
  months of the same price (`src/lib/plan-interval.ts`), charged up front and
  renewing yearly. The Plan screen offers both; an emailed tier link and the
  admin's own moves stay monthly. A founder's year is ten of the months they
  already pay, because it is the same plan. Changing plan or interval credits
  the unused time through Stripe, and the screen asks first, since the saved
  card is charged at once. `restaurants.subscribed_interval` says which one
  Stripe bills. An announced price change is emailed and scheduled in the
  subscriber's own interval, from their first renewal after the notice.

  The per-order fee never exceeds 5% of the order. Each tier carries one
  line on its card (`plan.desc.*`, es/en), the table count read from the row
  through `planDescription` so a changed limit cannot leave the copy behind
  (`plan-description.spec.ts`). The first seed in `schema.sql` still says 25
  tables for Servicio; a later update sets the 15 production has.
- **Plans** (`plan_limits`): `carta` free, `caja` MX$299, `servicio`, `casa`,
  `grupo`. Each row carries the ceilings (tables, staff, menus, items) and the
  feature flags: dine-in, menu schedules, deferred payment, promotions,
  coupons, staff discounts, inventory, the counter till, waiter service, the
  visit card, ordering from the diner's phone, the kitchen board, and order
  ahead (`allows_pickup`: Servicio, Casa and Grupo; not Carta or Caja), and
  Saldo, the prepaid balance (`allows_saldo`: Servicio, Casa and Grupo; see
  "Saldo" below).
  `can(limits, feature)` is the only way to ask; the last two read as on unless
  a row says otherwise, because every tier before Caja had them.
- **Caja is the register on its own.** Cash or the restaurant's own card
  terminal, tips, receipts, promotions, inventory and the visit card — and
  nothing through the diner's phone: the QR menu is to read ("pasa a la caja"),
  the cart is a list to show the cashier, `/api/checkout` refuses with the same
  sentence, and a table's QR offers no waiter and no bill. No kitchen board: a
  register sale is `completed` the moment it is rung, the orders board sends
  staff on to the till, and only cashier, manager and owner logins can be
  handed out (`assignableRoles`). A kitchen or waiter login kept through a move
  down to Caja has no screen: the board tells it so and asks it to see the
  owner. It earns no per-order fee — none of its
  money touches Stripe — so the subscription is its price.
- **The ladder is not a line.** Caja sits above Carta in price and below it in
  one thing (ordering from the phone), so `nextPlan` and `cheapestWith` only
  name a tier that keeps everything the restaurant already has
  (`keepsEverything`): a Carta restaurant asking for the till is pointed at
  Servicio, not at Caja. Flags are set by naming their tiers in `schema.sql`,
  never by `rank`, so a tier added between two others inherits nothing by
  position.
- **A feature the tier lacks stops; what it made stays.** Promotions and
  coupons saved on a tier that had them are kept, untouched, after a move down
  — and take nothing off any sale while the tier lacks them: the menu, checkout,
  the till and the waiter's order all read promotions through
  `promotionsOnSale`, and every coupon lookup goes through `findCoupon`, which
  answers "not found" for a code the tier does not carry (`couponInPlan`:
  coupons for a diner's codes, staff discounts for the floor's). The cart and
  the bill offer no coupon field there (`coupons_enabled`), and the owner's
  promotions page says the saved ones are not reaching anybody. Back on a tier
  with the feature, they run again. The terms promise exactly this when a trial
  ends. Menu schedules follow the same rule: below Casa a menu follows its
  switch alone (`openMenuIds` takes `{ schedules }`, which every caller must
  decide), and the schedule button opens the plan lock instead of the editor,
  with a way to remove hours saved on a tier that had them.
- Online order writers check the priced menu revision, current menu hours and
  dish availability in the order transaction. A pay-later coupon commits with
  its order and redemption. Whole-bill checkout excludes locked splits and
  spreads coupon cents over dishes, preserving service and gratuities.
- Removing a dish pauses its combos. A manager reviews and saves each affected
  combo before resuming it. Bundle and tier prices use positive whole cents.
  A buy-N deal must charge for at least one unit and fewer than N.
- **Trials.** Signing up opens thirty days of `servicio` with `plan_status`
  'trialing' and a `trial_ends_at`. Nothing runs at night to end it: `getPlan`
  drops a lapsed trial to `carta` the first time anybody asks, and changes the
  row rather than only its answer. Database ceilings and feature guards also
  resolve expired local trials themselves, so direct writes cannot extend one.
  The two columns go together —
  `plan_status` defaults to 'trialing' and `trial_ends_at` to nothing, so an
  insert naming neither is a trial that can never end. A restaurant opened from
  the admin screen starts on `carta`, active. The invariant "a trial has an end"
  reads every insert into `restaurants`.
- **Entitlements at the write boundary.** Tables, menus, counted dishes and
  invited staff share a restaurant row lock before a ceiling count and insert.
  Owner invitations and promotions also count the founding owner and reserved
  owner seats under that lock, up to three owners in total. Staff invitations,
  role changes and removals recheck the acting owner's authority in the write
  transaction. Staff removal deletes the Auth login and cascades the membership.
  The removal dialog requires a successful preview before confirming the
  removal and any chosen printer or customer-account link resets.
  Dish conversions and restaurant moves check the destination's ceiling too;
  ordinary edits and server stock changes do not allocate another place.
  Frozen restaurants cannot insert, edit or delete menus, dishes or tables
  through authenticated database writes. Existing RLS still scopes every row.
  Settlement, refunds and kitchen work stay available. New diner table orders
  and waiter calls require dine-in; requests to pay an existing bill stay open.
- **Subscription Prices grant tiers.** `restaurant_subscription_prices` keeps
  each issued Stripe Price's tier, including past founding prices. Checkout
  registers generated Prices before offering a URL or changing a subscription.
  Sync resolves the actual subscription item Price and reports stale metadata;
  an unknown Price locks the restaurant to Carta and logs an error until the
  Price is registered, then recovery restores the tier. Prices issued before
  the registry existed are found by
  `scripts/register-subscription-prices.mjs`, which only reads: it prints the
  SQL to register each Price whose subscription metadata plan and Product name
  agree, for a person to review and run.
  Reopening Checkout requires the session to have the same currency and
  recurring Price as the current server-side quote. A mismatched session
  expires before its replacement opens.
  The plan screen lets an owner subscribe to the tier of their local trial.
- **Reporting history stays readable on every tier.** The plan cards promise
  no reporting lookback window. The unused `analytics_days` and `log_days`
  columns are removed; changing plans does not hide analytics or activity logs.
- **Founding price**: the first restaurants on a paid tier keep the price they
  came in at. `claim_founding_price` serialises the assignment with an advisory
  lock so two simultaneous subscribers cannot take the same place; under the
  lock it re-reads the restaurant, so a restaurant that already holds a place
  gets that number back instead of a second one. The limit counts the
  places held, not the highest number, so a place given back by a test account
  is free again; numbers keep rising and still record arrival order.
- **Coupons and promotions** are reserved and released like stock, for the same
  reason: a code with two uses left must not be spent three times.
- **Discounts and write-offs** are requests a waiter raises and a manager
  approves — `discount_requests`, `write_off_requests`. Authenticated clients
  have scoped reads only; request and decision writes use guarded APIs. Approval
  requires the amount shown on screen, the stored request and the current amount
  to agree, checked again under request and order locks before anything changes.
  Direct discounts use the same locked coupon eligibility and amount check:
  a changed bill or coupon is refused for review. Both writers spread the
  approved amount in integer cents by largest remainders (order ID breaks ties)
  and abort unless the shares sum to that amount.
  The person who gives
  money away is never the person who asks. A write-off also FINISHES the orders
  it cancels: `completed`, not `cancelled`, because the food went out and the
  kitchen spent it — that is the whole reason it is a write-off and not a
  refund, and `/api/orders/cancel` is the only path allowed to set `cancelled`
  because that one refunds what came through Stripe first. What a cancel gives
  back is decided once, by `cancelPlan` (`src/lib/cancel-plan.ts`), from the
  ledger rather than `pay_method`: each payment with a payment intent is
  refunded through Stripe for that payment's own amount — so one order of a
  table's bill paid online gets back its share, not the whole charge — and
  everything else is handed back by a person: cash from the drawer of whoever
  took it, a card charged on the restaurant's own terminal voided there, or,
  for an order with no payment of its own (paid as part of its table), its
  total. The dialog asks `GET /api/orders/cancel?id=…` first and words its
  offer from the same plan, so it cannot promise a refund the cancel will not
  make; it used to promise one for every paid card order, and the route
  answered "payment still settling" for ever to a POS card sale, a table
  settled by card at its terminal, and a table's bill paid online in one go.
  The payment stays on the ledger, where `pnpm money` already expects it of a
  cancelled order. `payments.amount` must be above zero, so the handback is
  not a negative payment: typed refund operations reserve the original
  allocations, and the corte deducts each one only after completion, from the
  confirmed payout drawer or the online total. Historical `refunded` log lines
  remain readable and are not counted twice when a typed import names them.
  The write that moves the order to `cancelled`
  is conditional on the status it read, so of two cancels racing only one
  writes a handback or puts stock back. Without the write-off rule the ledger was right and
  every screen showing live work was wrong: the pass kept tickets for a table
  that had gone, and the diner's phone kept offering to follow an order on a
  table the floor had cleared for the next party.
- **A table can divide its bill evenly**, where the restaurant leaves the
  switch on. `restaurants.split_enabled` defaults to true and either the owner
  or a manager can turn it off from Settings — a bar running one tab, a set
  menu, anywhere the floor would rather do the arithmetic itself. It gates the
  offer and the writers that start a new split: `start_bill_split_v2` and the
  legacy `/api/split` both refuse with `split_disabled` ("El restaurante
  desactivó dividir la cuenta."), never "no permission", and existing parts
  stay payable. The menu carries the flag once, so a bill sheet opened before
  the owner turned it off still offers to divide; on that refusal the sheet
  stops offering it and says why.
- **Only between the people who are actually eating.** The ceiling is the
  number of DEVICES that have ordered on this sitting — `orders.diner`, counted by
  `diningOn` — never the number of chairs, and never more than 20, which is
  what the `shares` column allows. Orders a waiter typed in carry no device and
  count as one party between them rather than one each. Under two devices the
  offer is not made at all: not a disabled control, not an explanation,
  nothing. `/api/split` refuses `party < 2` or `shares > party` with 409
  independently, because a dropdown is not a guard. One diner alone was offered
  a split between 2 and 20, chose twelve, and could not pay at all until the
  proposal was called off: eleven of those shares belonged to nobody, and a
  share nobody claims freezes the bill for everybody.
- **Dividing it does not need a card reader.** With Stripe connected the
  proposal goes round the table and each share is charged to its own phone.
  Without it there is no proposing and no freezing — just "MX$34.10 cada uno",
  the division the table shows the waiter, who collects each share on the
  calculator. That is most of what a table actually does with a bill, and the
  card gate belongs on *paying*, not on *dividing*.
- **It freezes when the agreed number of seats is claimed** — which can be
  fewer than the people at the table. Three phones order, two of them halve it,
  and it locks with the third outside; that phone is told its food is inside
  those shares and there is nothing for it to pay. The table divides what it
  owed at that instant, the odd cent goes to whoever asked (MX$10 between three
  is 3.34 / 3.33 / 3.33), and anything ordered afterwards belongs to whoever
  ordered it. Freezing is what lets a table keep ordering while the others are
  paying, which is money that would otherwise be turned away. A proposal nobody
  finishes expires after 30 minutes and the next read cancels it, so one person
  in the bathroom cannot leave the rest unable to pay; any diner may call a
  proposal off, and nobody may once it has frozen.
  The join transaction binds the split to its own restaurant, sitting and table,
  sums its locked orders and writes all shares before exposing the freeze. The
  final close checks share completeness and the sitting's unspent ledger credit
  against the covered orders before marking them paid.
- **A frozen split closes the other doors to the same money.** `/api/bill/pay`
  answers 409 while any sitting behind the table's unpaid orders holds a locked
  split, and `/api/bill` returns `dividing` so that even a phone which scanned
  without ordering — and therefore knows no sitting — learns of it and puts its
  own card button away. A phone that ordered and took no share could otherwise
  pay for the lot while the halves were being collected: one dinner, charged
  twice.
- **And it ends the moment the money arrives another way.** `endSplitsFor`
  closes every proposal or lock on a sitting when that sitting closes — paid,
  settled or written off — and on every sitting a waiter's part-collection was
  spread across. A share is the figure frozen at the lock and knows nothing of
  what happened since: MX$200 halved, MX$120 taken in cash at the table, and
  both halves still chargeable is MX$320 collected for a MX$200 dinner. Ended
  rather than recalculated, because the diners agreed to divide *this* bill and
  a different number is not what they agreed to. `/api/split/pay` refuses as
  well once the sitting owes nothing.
- **What is divided is the orders' totals.** An order's total is subtotal plus
  service charge plus any tip committed when it was ordered, so a gratuity a
  diner has already chosen is inside the pot the table splits. "The tip is each
  person's own" is true of the one added when a share is *paid*: clamped to the
  payable amount, recorded in `payments.tip`, and added to the oldest order on
  the sitting.
- **Tip percentages always use dishes after discounts.** `src/lib/tip-base.ts`
  is the shared rule for checkout, the bill, split shares and account payments,
  including the amounts printed on the tip chips. Service, earlier tips and
  principal already collected are excluded. A bill uses the selected unpaid
  orders' remaining dishes, less any new coupon. A split uses its share of the
  frozen dishes (the first share carries the odd cents), plus only that diner's
  later orders covered by the payment. Model 2 selected slots cover frozen food
  only; later orders stay outside that payment. Accounts use the dishes in the
  checkout's frozen order scope, in the selected currency. The server recomputes
  percentages with the same helper; explicit amounts retain their existing caps.
  Fee principal and fee budgets keep their existing meaning, including service.
- **A bill names every charge in its total.** The diner's bill lists the
  dishes, any discount, the service charge (with the percentage it was taken
  at) and any tip as their own lines, adding up to exactly what is charged.
- **The service charge only goes down on an open bill.** Each order stores the
  charge it was priced with. Switching it off or lowering it in Settings
  lowers it on the restaurant's open bills (`src/lib/service-reprice.ts`);
  switching it on or raising it never adds to an order already placed. Left
  alone is every order whose total is already promised: paid, written off,
  cancelled or waiting for its own card payment; with money against it or its
  sitting; being divided; named in a discount or write-off a manager has not
  decided; or covered by a saved unresolved card page, at any age and even
  before its Stripe session ID has been saved. Bulk repricing skips those
  quotes without asking Stripe about every page.
- **Our fee on a divided bill is the table's, not each person's.** It is
  computed only when no share has yet been paid and rides on the first one, the
  same way settling a whole table puts it on the first order. Charging it per
  person would be a fee for the courtesy of splitting.
- A share is money against the *sitting* rather than any order, so the floor's
  bill screen says how much of it is already in — a waiter taking cash for a
  table that has half-paid by card is how the same money gets collected twice.
  A waiter collecting the bill in parts puts money there the same way, and the
  board reads both from the ledger rather than from the split's own claims.
- **`payments` is the ledger of money that arrived**, as opposed to
  `orders.paid`, which only says an order is settled. That boolean is enough
  while a payment always covers whole orders and stops being enough the moment a
  table divides a bill: a third of MX$100 across orders of MX$60 and MX$40 is an
  amount belonging to no order. Every route that marks an order paid records the
  payment in the same breath; two invariants and `pnpm money` are what keep the
  two records from drifting apart. Settling a table in person — "Pagó en
  efectivo", a card on the waiter's terminal, and closing a bill collected in
  parts — is one database write, `settle_orders()`: the orders and their
  payments together under the orders' row locks, or nothing, and `not_owed`
  when any order the waiter saw has since been settled, so they look again.
  They were two writes, and a failed second one left a bill paid with no
  money behind it that no retry could repair. A card payment Stripe confirms
  is written the same way: `settle_card_orders()` marks the orders still owed
  paid and records each with the gratuity on one, and `settle_split_share()`
  claims a diner's share, records it and puts its tip on the sitting's oldest
  order. Each is safe to run twice, and a failure is thrown so Stripe sends the
  event again. The last share closes a divided bill on every delivery, not only
  the one that claimed it, so a close that failed is retried too. The till
  rings a sale in one transaction, `ring_pos_sale()`: it takes the stock,
  inserts the order as `pending_payment` — which no board, bill or corte
  counts — and `settle_sale()` gives it its real status and records its money,
  all or nothing. Nothing is ever deleted after the fact: a response that went
  missing may belong to a sale that committed. A sale on an account is
  `ring_pos_account()`, which locks the account first and runs the same
  `account_charge()` approval; a refusal rolls back the order and its stock
  together, so no ticket reaches the pass before the account owes it.
- **Money taken twice is kept, not dropped.** A waiter can take cash for a
  table while a diner is on Stripe's page; the card payment then arrives for
  orders already settled. The webhook used to record it nowhere. Now the
  webhook tells `settle_card_orders()` what Stripe charged, and whatever is
  not in the ledger under that payment is written to `refunds_due` — out of
  `payments`, because every reader of the ledger would count it as the
  table's money — with a `refund_due` notification in the owner's and
  managers' bell. `pnpm money` lists every open one. Cuentas abiertas lists
  them too, for owners and managers, each with a **Reembolsar** button
  (`POST /api/refunds-due`, `refundDue` in `src/lib/refund-due.ts`): it
  refunds the amount taken twice on the restaurant's own Stripe account with
  `refund_application_fee`, so our fee goes back in proportion, and only then
  marks the row (`refunded_at`, `refunded_by`, `stripe_refund_id`). Stripe is
  asked first so a row is never marked for a refund that does not exist; a
  retry finds the refund Stripe already made by its `refund_due` tag instead
  of making a second. One already refunded by hand in Stripe is marked done
  and our fee on it returned. Customer completion stays independent of fee
  completion: a failed fee return or lookup leaves `fee_reconciled_at` empty,
  keeps the row visible with a fee-only retry, and is recovered after a Bills
  response. Final verification saves the cumulative target and compares it with
  the returned fee under the money lock; a manual refund between provider reads
  keeps any new remainder pending for the next recovery. The target and the
  returned fee only rise, so an older snapshot can't finish a row a newer one
  left owed. They fall only when Stripe fails a refund it had reported as
  succeeded. The Connect webhook (`refund.failed`, `refund.updated`,
  `charge.refund.updated`) calls `reverse_failed_refund`, which puts the order
  refund or refunds-due row back in the state an immediate failure leaves it
  in (failed, owed, retryable) and clears every fee target on that charge so
  Stripe re-verifies it. The owner sees `refund_failed` in the activity log.
  Stripe sends events twice and out of order, so each failure is recorded once
  in `refund_failures` (a replay changes nothing). A "succeeded" read of a refund
  already known to have failed is refused by both finish functions. Only the
  latest attempt's refund reopens a row. Each charge has a fee epoch
  (`refund_fee_epochs`): a failure moves it on, and `syncReturnedFee` reads it
  before asking Stripe, so a verification that read Stripe before the failure is
  refused and retried. The owner's log line is written in the same transaction.
  A known failure is recorded on the attempt even if a stale success read
  arrives, so the retry opens a new attempt; rows completed before attempts
  existed are matched by their refund id. Fee writes go through
  `apply_verified_platform_fee` only via the epoch-checked entry points
  (`verify_refunded_platform_fee_v2`, `save_refund_due_fee_target`). The kept
  #548 verifier refuses once a charge has an epoch.
- **Our fee given back is one ledger per charge (`fee_returns`).** Duplicate-
  charge recovery and order-refund recovery both run the one charge reconciler
  (`src/lib/refunds/charge-reconciler.ts`). It reads the charge revision, reads
  Stripe (charge, fee, every refund), verifies, then prepares, claims, sends
  and records a fee return. Each step refuses a stale revision. A sent request
  is only ever resent with the same key, within Stripe's idempotency window;
  past it the request is `unresolved` until positive metadata evidence settles
  it, and absence never authorises a replacement. Successful refund events
  (`refund.created`, `refund.updated`, `charge.refunded`) enqueue the charge
  in `fee_reconcile_queue` before the webhook answers. An ack removes only the
  generation it reconciled. This is how a refund the restaurant made by hand in
  Stripe gets our fee share back automatically, as the terms promise.
  A refund event for a charge no local record explains yet (its checkout's
  completion webhook still on the way) is kept in `unmatched_refund_notices`
  by account, livemode and PaymentIntent. When verified checkout settlement
  binds that intent (`verifyDinerCheckout` → `adoptSettledIntent`,
  `adopt_settled_intent_v1`), the notice becomes a `fee_reconcile_queue` row.
  An absent Stripe application fee stays pending when our fee ledger or saved
  checkout proves a positive fee; only local zero-fee evidence permits zero
  verification. The platform webhook also enqueues `application_fee.created`,
  resolving its charge on the original connected account before acknowledging.
  Duplicate-charge refunds record every contributing refund in
  `refund_due_coverage`, and complete only when the active ones pay it all.
  Each attempt freezes the charge's live refund ids when its amount is
  decided (`refund_due_attempts.charge_refund_ids`, `start_refund_due_attempt_v3`).
  Right before every refund POST the charge is listed again
  (`src/lib/refunds/due-send-guard.ts`); a refund made by hand since then goes
  to `reconcile_refund_due_send_v1`, which holds while it is pending, counts
  it once it succeeded, retires the unsent attempt and reopens one (new
  idempotency key) for only what is still owed. If the diner is still owed
  and the charge has nothing refundable left, the due stays open and a row in
  `refund_due_reviews` asks a person to look.
  Its exact fee request
  is saved before Stripe is called and provider
  metadata recovers lost responses after idempotency expires. The obligation
  keeps the verified charge's currency and account from its frozen checkout;
  older rows are verified from checkout or Stripe evidence where possible and
  otherwise displayed as unverified. Display, approval, activity and the money
  report never substitute the menu's current currency. Its log line carries no `method`, because the
  corte takes `refunded` rows with one out of the day's takings and this money
  was never in them. The bell's notice opens Cuentas abiertas.
- **The month's fee ceiling lives in its own ledger.** Each plan caps our
  per-order fee in a month (`plan_limits.fee_cap`; "never more than X" on the
  plan card). Each order's fee is also capped at 5% of its food
  (`FEE_CAP_FRACTION`, a tenth until 2026-10-27), so Carta charges its full
  MX$3 only from MX$60. Every checkout that carries a fee — a diner's order, a table's
  bill, a divided bill (once per bill, `ref`), a customer account —
  *reserves* it in `platform_fees` before Stripe is asked, through
  `reserve_platform_fee`, which locks the restaurant and charges
  `min(per-order fee, ceiling − what the month holds)`. A divided bill still
  pays one fee: each share carries its slice of it, reserved under its own
  `ref`; a share reopened expires its earlier session first, and a share
  whose fee is still held by a checkout being opened is refused (409), so a
  share never has two payable sessions — and a second charge on a share
  already paid is a refund due (`record_duplicate_share`), never lost. The session carries the row as `fee_id`
  (with `fee_cents` and `restaurant_id`); the settling webhook marks it
  taken; it is released only when Stripe refused the session outright (a 4xx
  other than 409) or expired it — a dropped connection, a 5xx or an
  idempotency conflict may still be a session. A session with no reservation
  to take (its row gone) is recorded from what it carries, once. None from
  before the ledger can be open: no restaurant could take cards when it went
  live, and its migration refuses to apply while one can. A refund records the share of the fee that went
  back, rounded down and once per refund id. A month is the restaurant's own
  calendar month, in its timezone (`fee_month`), the fee was reserved in; the
  cap and the currency lock read the same function. What nobody confirms keeps counting: a little over,
  never under. The costs screen reads the same ledger
  (`src/lib/platform-fee.ts`). `orders.platform_fee` is no longer written: it
  is the frozen record of fees from before the ledger, which the schema
  copies in once per order.
- **Two Stripe accounts, so two webhooks.** A diner's food is a DIRECT charge
  on the restaurant's own Stripe account: Stripe's processing fee comes out of
  their balance and our per-order fee comes to us clean. As a destination
  charge on the platform it billed *us* MX$13.80 on a MX$300 ticket against
  MX$0.75 collected, and every restaurant we signed made that worse. The
  consequence is that a diner's events fire on the restaurant's account and a
  subscription's fire on ours — separate streams with separate signing secrets,
  so `/api/webhooks/stripe` takes our own account's events and
  `/api/webhooks/stripe/connect` takes the restaurants'. One secret each: an
  endpoint that tries several can no longer say which account sent it.
- **Stripe's limits are hard, and an ordinary busy table reaches them.** Three
  of them, each one refusing the whole request rather than degrading: a
  metadata value stops at 500 characters, which is fourteen order ids, so the
  list of orders a payment settles is written across as many keys as it needs
  (`packOrderIds`, first key keeping its old name so sessions created before
  that shipped still settle); Checkout takes 100 line items and the diner's
  cart makes one per line plus the service charge and the tip, so the card
  path caps the cart at 98 where the waiter's and the till's cap at 200; and a
  product name stops at 250, which a dish name written straight from the
  browser under RLS can exceed. Every one of them failed the same way — the
  API rejects it, the route's catch says "checkout failed", and tapping again
  does the same thing. No money was ever at risk; the bill simply could not be
  paid by card.
- **Corte de caja**: the day's takings by whoever took them, laid out as a sum,
  and the till each of them can count on their own. Both read `payments`, where
  an amount is a number the database checked. They used to be parsed out of the
  activity log's `amount=120 method=cash` sentence, which made the money a
  cashier signs for a substring — and the ledger and the log, two records of one
  night, had nothing comparing them. `pnpm money` now reconciles them per person
  and method. Write-offs still come from the log. Discounts use durable
  evidence: the order's initial `promo_detail` (item, quantity and coupon
  savings) on its acceptance day, and confirmed `coupon_redemptions` for later
  bill grants on their confirmation day. Checkout redemptions and activity
  logs never add a second copy. Pending and cancelled checkout orders are
  excluded until accepted. `orders.checkout_discount_at` is stamped in the
  order transaction: immediately for ordinary/offline sales (their original
  creation time), when leaving pending payment for card orders, then immutable.
  Legacy accepted orders lacking the stamp use creation day; older offline
  rows without a breakdown use their saved discount. Money handed
  back (a cancelled sale) comes from the log too: it DID arrive, so it stays in
  `payments`, and the `refunded` line subtracts it from the drawer of the
  person it names — on the day it was handed back, which is when it left the
  drawer — and shows the sum as "Handed back". Without that, a waiter who gave
  a cancelled cash sale back read as short by exactly its amount, and
  `pnpm money` could not see it: the ledger and the collection log both still
  said the money came in, which it had. `pnpm money` now also requires every
  paid order cancelled from 2026-09-22 to have handback lines adding up to its
  payments; cancels before then were logged without an amount. Card paid
  online is reported apart from every drawer: it is real, and nobody was
  standing there to put it in one.
  Food put on a customer's account is summed from the orders that charge
  stamped (`charged_at`), not from its log line, which a failed insert loses.
  The corte and each drawer count one currency; money taken in another (an old
  peso debt collected after a switch to dollars) is listed beside them by
  method, never added (`src/lib/other-currency-takings.ts`).
- **Caja**, above the corte's table: the cash drawer, a shift at a time
  (`cash_shifts`, server-only; one open per restaurant — there is one
  drawer). A shift is opened with the cash it starts with and closed on a
  **blind count**: the person closing enters what they counted and confirms
  it is theirs, the shift closes on that number, and only then are they told
  what it should have held — so the count cannot drift toward the answer, and
  it is final. What it should hold is worked out in the database at the close
  and stored: the opening, plus the cash taken while it was open (net of cash
  handed back, as the corte counts it), minus its withdrawals
  (`cash_shift_totals`, also used by the later review). Closing, withdrawal
  creation and withdrawal deletion share the restaurant money lock and check
  the exact open shift inside the transaction that writes the change.
  Online receipts are dated after their money lock, so a collection waiting
  behind a close is dated after that close. A till cash sale is also bound to
  the shift open when the route received it (`payments.cash_shift_id`, set
  once by `ring_pos_sale_v3`): it counts in that shift whatever its date, and
  one posted after that shift closed shows on the shift's record as cash that
  arrived after the count, never in the next shift. A cash sale the till holds
  offline saves the shift the till had open (`cashShiftId`), and
  `record_offline_sale_v3` binds it there under the money lock if that shift
  is the restaurant's, in the sale's currency, and still open. One whose shift
  closed before it arrived waits in Held sales (`apiErr.offlineShiftClosed`),
  where the manager confirms the shift — the one it was taken in, if the sale's
  time falls inside it, or the open one. Bound receipts count by when the
  server wrote them (`recorded_at`), so a fast device clock cannot push one
  past its shift's close. Unbound receipts (older rows, offline receipts from
  older tills, sales with no shift open) count by their date. Offline
  receipts retain the date the cash was taken. An offline receipt is posted
  automatically only if the menu's pricing (`offline_pricing_revision_v1`) is
  unchanged under the money lock since the route compared it; otherwise it
  waits in Held sales. An opening carries the dialog's reference
  (`open_cash_shift_v2`), so a retry returns the shift it opened. A close
  retry is answered with its saved, signed result before the held-cash check. Closing rechecks unapproved offline cash under the same
  lock as queue submission and refuses to sign until it is reviewed. A
  difference ("Sobrante" / "Faltante") is
  explained once, by the closer or a manager. Withdrawals (`cash_movements`)
  go only into the open shift, and a manager can strike one off only while it
  is still open. Each withdrawal records its purpose: "Propinas pagadas" /
  "Tips paid out" (`tips`) or "Otro retiro" / "Other withdrawal" (`other`,
  the default, including historical movements). The route rejects any other
  purpose; both withdrawal writers save it, and a retry must match its original
  purpose. The shift block, closed record and printed handover show the tips
  inside cash sales (`tips`) and, when positive, tips paid out (`tips_out`) below
  that line. Payouts are already part of withdrawals: expected cash remains
  opening + net cash sales − all approved withdrawals, regardless of purpose.
  **Approval (2026-11-25):** a withdrawal recorded by anyone but the owner or a
  manager (in practice, the cashier at the till) is saved `pending`
  (`cash_movements.status`; the role comes from the route, `p_role`, and any
  role but owner/manager is pending). It does not reduce expected cash until a
  manager approves it on the Caja block, which lists it with who, when, amount
  and note and offers "Aprobar" / "Rechazar" behind a confirmation
  (`PATCH /api/cash-drawer`, `review_cash_withdrawal`, recording `reviewed_by`
  and `reviewed_at`). A rejected withdrawal stays on record and never counts;
  the cash, if missing, shows as the close's difference. The Caja sum shows
  pending withdrawals on their own line, not subtracted. The close refuses
  while any withdrawal is pending (`pending_withdrawals`), with one message for
  the cashier (call a manager) and one for the manager. A returned-cash
  resolution links only an approved withdrawal. Owners' and managers' own
  withdrawals are approved at once, as before.
  **Cap:** no writer accepts a withdrawal that would take expected cash below
  zero, counting withdrawals still pending (`check_cash_withdrawal_room`,
  under the money lock after the open shift is locked; errcode `PT422`,
  answered 409 "mayor que el efectivo que debe haber en caja"). An approval
  re-checks against the drawer as it stands, counting only approved ones.
  **Retired references:** removing a withdrawal written with a retry
  reference stores that reference in `cash_withdrawal_retired_refs` in the
  same transaction; a late retry of that request answers `removed` (the till
  says a manager removed it) instead of writing the cash again. The deployed
  six- and seven-argument writers remain as delegates that record approved,
  under the same cap, for the deploy window.
  **Schema handoff:** `supabase/PROPOSAL-tips-out.sql` proposes the column and
  RPC changes; Claude must incorporate them into `schema.sql` and `drop.sql`
  and apply them before deploying the route's `p_purpose` argument.
  **Tip split (2026-12-27, "Propinas del equipo", under the corte in
  Analytics):** an owner or manager shares the tips of closed shifts equally, by
  hours or by points. `restaurants.tip_period` says what is shared together: one
  shift, or every shift opened on the same local day, week (from Monday) or
  month. `tip_groups_v1` lists two weeks of shifts or days, five weeks or two
  months. `tip_pool_v1` decides which
  tips belong to a shift, cash and card, in its currency: a cash sale bound to
  a shift is that shift's; any other payment goes to the first shift closed at
  or after it, so a card tip taken between two shifts goes to the next one (at
  most seven days before it opened; the first shift ever starts at its own
  opening). A tip refunded comes out of the shift that took it.
  `save_tip_split_v1` rereads the role, the pool and the standing split under
  the money lock and answers `changed` (409) if any moved; it shares whole
  cents by largest remainder, so the parts add up to the pool, and
  `src/lib/tip-split.ts` previews with the same rule. A split names its
  shifts (`tip_split_shifts`) and one stands per shift, so changing the period
  shares nothing twice: what was shared stays, and the rest is grouped the new
  way. A shift closed after its week was shared is a split of its own. A
  correction covers the same shifts and keeps the old split (`replaced_at`). Tips
  that change afterwards show the split as out of date. Owners cannot take part
  (Ley Federal del Trabajo, art. 346); somebody without a login is named by
  hand. The three `tip_split*` tables are server-only. Each person sees
  only their own parts, in their profile ("Mis propinas"). It records what is
  owed and moves no money: cash handed out is still a "Propinas pagadas"
  withdrawal. The sheet prints with a line for each signature.
  Every shift freezes its currency at opening, and each
  movement keeps that shift's currency. Receipts and completed cash returns
  are summed only in that currency; labels and printed handovers use it too.
  Old shifts whose opening currency cannot be proven use the restaurant's
  currency at backfill, linked movements use their shift, and unlinked
  movements use the restaurant's currency at backfill. A menu currency change
  leaves the open shift in its old currency: the cashier is told to separate
  the new currency's cash and count this shift only in its stored currency.
  Selling and closing remain available; the next opening uses the new
  currency. Each closed shift shows its count, difference and why, a
  trail of what happened to the money in it (withdrawals, refunds, discounts,
  cancellations, write-offs — the activity log's own wording), and prints as
  a handover sheet with two signatures. Cash dated inside a closed shift that
  arrived after its count (a sale the till held offline) is shown under the
  sign-off, with the verdict as it stands now; the sign-off itself is kept.
  Today's review includes shifts opened or closed today, still-open shifts,
  and older shifts with late matching cash receipts recorded today. Dates
  identify overnight shifts and older corrections. Owners and managers run it from the
  corte; the cashier opens, withdraws and closes from the till's header,
  never seeing the expected amount before counting. `/api/cash-shift` and
  `/api/cash-drawer`, for owner, manager and cashier. Card and online money
  has no opening.

## Writing off the rest of a part-paid bill

A whole order is written off only when nothing was paid against it. When part
of a table's bill was paid and the table walks out, only the rest is written
off (`write_off_remainder_v1`): each part-paid order comes down to what was
paid, is marked paid, and keeps an immutable `order_adjustments` row of kind
`forgive` with its original and resulting totals and the amount forgiven.
`written_off` keeps meaning "the whole order was forgiven". It is refused
while a card checkout is open, a split is a proposal or uses model 1, only
some split orders are selected, or a payment on the table is unattributed. The loss is logged once, as a write-off of the amount nobody
paid, which is what the corte and analytics total.
Staff can forgive a locked model-2 split's whole remainder from Pedidos or Cuentas abiertas when parts remain unpaid and none is held online: paid parts stay paid, later rounds stay separate, waiters/cashiers request approval, and owners/managers decide.

## Split by people, model 2: slots

The divided bill above is model 1. It waits for every phone to join, one share
per phone. A table of four with one phone could not divide its bill at all,
and the floor could not collect a share in cash. Model 2 is agreed in
`tabletap-release/loop/dialogue/split-slots-contract.md`. The database, routes and diner/staff screens now create and collect model-2
splits. Payment-based receipt screens follow after #567. Model-1 splits stay
readable and settleable as they are.

- **Slots exist at once.** `start_bill_split_v2` freezes the sitting's
  unpaid, non-account debt (the amount the screen showed, or `stale`) and
  creates every slot, 2 to 20 of them. The odd cents go on slot 0, as
  `sharesFor` does. Unpaid gratuities already in the orders stay inside the
  debt but outside the food.
- **One fee budget per bill:** the plan's flat fee, capped at 5% of the frozen
  food (#556), sliced per slot by the same rule. A card attempt carries the
  slices of the slots it pays; cash and the restaurant's own terminal carry
  none.
- **Any free slot can be paid by anyone.** A phone reserves one or more slots
  for a card attempt (`reserve_split_slots_v1`), all or none. The floor
  collects free slots in cash or on its terminal (`collect_split_slots_v1`)
  from Pedidos and Cuentas abiertas. A slot held by a card attempt cannot be
  collected; a paid slot is never paid twice or freed again.
- **N freezes at the first payment attempt.** Before it, the split can be
  resized or called off, on the current revision only.
- **Below Stripe's minimum** (MX$10, US$0.50) a slot can't be paid by card
  alone. It is combined with another or collected by the floor, never
  inflated.
- **A late card payment is owed back.** An attempt's slots are released only
  when Stripe says it expired or was refused. If they were then collected
  another way, its payment, when it lands anyway, becomes a refund owed with
  the bell, never another slot (`settle_split_slots_v1`).
- **The bill closes on coverage** (`close_divided_bill_v3`): every slot paid
  and every order covered by its allocations. `pay_method` is written only
  when every slot used one method; the old close wrote "card" for cash too.
- **The other collections step aside.** Collecting a table or a sitting used to
  cancel any live split. With a model-2 slot paid or held they answer `split`
  instead, so the floor collects the slots.

## Data model

`supabase/schema.sql` is one idempotent script; git history is the changelog.
Every table has RLS enabled, in groups:

- **The restaurant** — `restaurants`, `staff`, `profiles`, `platform_admins`,
  `plan_limits`, `user_logs`
- **The menu** — `menus`, `categories`, `menu_items`, `item_addons`,
  `dietary_tags`, `icon_groups`, `icon_group_items`
- **Selling** — `orders`, `payments`, `table_sessions`, `table_session_members`, `restaurant_tables`,
  `service_requests`, `dish_ratings`, `bill_splits`, `bill_split_claims`
- **Order ahead** — `order_pickups`, `order_pickup_private`,
  `restaurant_pickup_settings`, `pickup_ready_jobs` (server-only; see "Order ahead (pickup)")
- **The pass** — `kitchen_tickets`, `kitchen_requests` (safe live projections)
- **Paper** — `print_jobs`
- **Offers** — `promotions`, `promotion_items`, `coupons`, `coupon_redemptions`
- **Money asked for** — `discount_requests`, `write_off_requests`
- **Coming back** — `loyalty_programs`, `loyalty_cards`, `loyalty_visits`,
  `loyalty_redemptions`
- **The drawer** — `cash_shifts`, `cash_movements`
- **Costs** — `ingredients`, `ingredient_prices`, `recipe_lines`,
  `waste_entries`, `ingredient_purchases`, `ingredient_counts`,
  `ingredient_consumption`, `ingredient_movements`
- **Telling people** — `notifications`
- **Keeping the door shut** — `rate_limits`

`orders` snapshots its line items as JSON at purchase time, so a menu edited
tomorrow never rewrites what someone bought today.

`rate_limits` keys on a keyed hash of the caller's address (`clientKey`:
HMAC-SHA256 under the server's secret, 20 hex characters), never the address
itself, and `rate_limit_hit` sweeps windows older than a day. The privacy
notice says both.

`orders.diner` is the server-verified member id for a new table order. The
credential itself lives only in the HttpOnly cookie, with its hash in the
private membership table. Counter orders may still carry the old throwaway
localStorage id. Orders typed by staff carry no diner and count as one
anonymous party when dividing the bill. Split seats and later rounds are
matched to the member the server verified, never a client-chosen id.

## Security

Assume the browser is hostile; it holds the publishable key and nothing else.

- **RLS on every table**, and a policy is not optional: a table with RLS and no
  policy denies everything, which is how `platform_admins` is protected. Team
  membership is not always the line, either — `payments` is read by
  `has_role(restaurant_id, ['manager','waiter','cashier'])` rather than
  `works_at`, so the kitchen cannot read the night's takings or see what each
  person took.
- **Kitchen access stops at preparation.** The kitchen cannot select `orders`,
  `table_sessions`, `bill_splits`, `bill_split_claims` or `service_requests` with
  its session and the publishable key. Its board reads `kitchen_tickets` and
  `kitchen_requests` initially and through `postgres_changes`. Triggers update
  both in the source write's transaction. Ticket lines allowlist preparation
  fields recursively, including extras and combo components. No totals, prices,
  payment state, order UUIDs, sitting UUIDs or table UUIDs reach either feed:
  those UUIDs can open public diner bills. A separate `orders.kitchen_ticket_id`
  identifies kitchen actions, while the short displayed order code stays the
  same as the floor's and printer's. Terminal statuses remain readable so live
  completion and cancellation remove tickets from the board.
  Status moves, station readiness and kitchen reprints resolve that ticket ID
  server-side within the actor's restaurant. Calls are answered by request ID
  through `PATCH /api/service-requests`, which changes only `status` to `done`.
  The floor keeps its full order and call feeds and permissions.
- **Column grants, not just row policies.** `restaurants` is publicly readable
  by row — the menu hangs off a QR — so what is granted is an allowlist of the
  PUBLIC columns, identical for `anon` and for `authenticated`. The private
  ones (owner, plan and billing state, Stripe account and customer, the print
  token) are in no grant at all; they are read with the service key. The order
  matters and the script says so: the `revoke select ... from authenticated`
  comes FIRST, because granting columns does not remove a table-wide grant
  already held, and a row policy alone had leaked the lot to any signed-in
  account.
- **Writes that matter are server-only**, with the secret key, always scoped by
  the caller's restaurant. PostgREST returns no error when RLS filters a write to
  zero rows, so the routes check what actually changed.
- **`security definer` functions** — seventeen of them — all pin `search_path`,
  and Postgres grants EXECUTE to PUBLIC by default, so every one is revoked
  explicitly first. Most are then `service_role` alone: `reserve_stock`,
  `release_stock`, `redeem_coupon`, `rate_limit_hit`, `claim_founding_price`,
  `open_table_session`, `close_session_if_clear`, `join_bill_split`. Four are
  deliberately granted to `anon` and `authenticated` — `owns_restaurant`,
  `works_at`, `has_role` and `dish_rating_stats` — because the RLS policies
  themselves call them, and a policy that cannot execute its own predicate
  denies everybody.
- **Capability tokens**: an order id is unguessable, and that is what lets a diner
  track without an account. Public routes that take one are rate-limited.
- **A limit is per address, and an address can be a whole room.** A
  restaurant's Wi-Fi puts every diner behind one public address, so the routes
  a diner's screen polls (`/api/order-status`, `/api/split`, `/api/bill`) are
  sized for `PHONES_PER_ADDRESS` (30) phones, from the same intervals the
  screens poll at (`src/lib/poll.ts`). An invariant keeps the poll and the limit
  on one number. Every hand-written poll uses `pollAfterSettle`
  (`src/lib/poll-after-settle.ts`): the next read waits for the last one to
  settle, and a read that has not answered after `max(2 × interval, 15 s)` is
  aborted and counts as failed, so a half-open connection cannot freeze it.
  `invariants/polls.spec.ts` fails any `setInterval` that reaches the network,
  including through `router.refresh()` or a state setter that re-runs a
  fetching effect (a clock tick such as `setNow(Date.now())` is allowed). What a diner *writes* for a table — checkout, paying the bill,
  dividing it and paying a share, calling the waiter, a receipt — is counted
  twice: per table behind the address, at what one phone used to be allowed,
  and for the whole address at `TABLES_PER_ADDRESS` (10) times that
  (`isRoomLimited`, then `isTableLimited`, in `src/lib/rate-limit.ts`). A full
  room is not throttled and one client hammering one table still is; the room
  is counted before the body is read, so invented table ids meet its ceiling
  before each opens a counter. The table's key is one keyed hash of address
  and table, and the privacy notice says so (version 2026-10-02). The counter,
  with no table, is one place, as the whole address was before.
- **No secret can reach a client component** — an invariant walks the real import
  graph, counting only imports that survive compilation.
- **Realtime is the other door out of the database**, and the spec was silent on
  it for a long time. Three tables are published: `orders`, `service_requests`
  and `menu_items`. RLS applies on the socket exactly as it does on a read,
  which is the whole reason the tills may subscribe to stock while the diner's
  menu cannot — a staff read of `menu_items` is `works_at`, which does not move
  when the stock does, while the diner's is `available AND menu active`, so a
  dish selling out takes the row out of their reach and suppresses the very
  event they would want. What realtime does NOT filter is columns: the payload
  carries the whole row, so a table is only publishable when its row policy
  alone is enough. `pnpm rls` asks the socket the same questions it asks
  PostgREST.
- **One public storage bucket**, `menu`. Reads are public by policy because the
  pictures hang off a QR poster; writes are manager-scoped by path, the first
  segment of the object name being the restaurant id that `storage_restaurant()`
  reads back. The bucket itself is bounded — 5 MB, WebP, JPEG and PNG — and that
  bound is the Storage API's, not RLS's, so it holds against the service key
  too. Menu photos use WebP with a JPEG fallback; restaurant logos use PNG
  at `restaurant-id/logo.png` to keep transparency and print in ticket PDFs.

## What exists

Diner: menu with categories, search, dietary filters, combos and offers, item
modifiers and extras, cart, coupons, tips, card payment, pay-at-the-end,
pay-at-the-counter, dividing the bill with the rest of the table, live tracker
with a QR staff can scan, receipts by email, dish ratings, "lo de siempre", the
visit card and its page, a customer account's statement (`/cuenta/<code>`) to
check and pay, a scan button for TableTap's own codes, ES/EN.

Staff never receive every customer account's link at once: the account list
carries no codes, one account's link comes with its statement when someone
opens it (logged as `account`/`opened`), and a scanned card is resolved by the
server. Removing a login, the owner may also reset the kitchen printer's link
(on by default for a manager or owner) and the links of the accounts that
person opened; the new printer link and account codes are shown once.

Restaurant: multiple menus with schedules, full menu editing, dietary tags and
icon groups, tables with printable QR codes, the orders board, open bills,
discounts and write-offs with approval, promotions and coupons, inventory with
low-stock alerts and live counts on the selling screens, analytics, costs and
the margin each product leaves, corte de caja, staff and roles, plan and billing, Stripe onboarding, activity log,
notifications bell, the counter till, the waiter's pad, kitchen tickets on
paper, the visit card (stamping, rewards, its ladder), customer accounts (open,
charge, collect), and the switches that decide what the diner is offered —
taking orders, pay-at-the-end, dividing the bill.

Platform: sign-up, five plans (Carta, Caja, Servicio, Casa, Grupo), founding
prices, the admin console, legal documents generated as PDFs from the same
source the app renders.

### Getting around the dashboard

Every section a role and its plan allow is listed in one order, by how often
it is used (the owner's call): Menús, Pedidos, Caja, Tomar pedido, Cuentas,
Guardadas, Clientes, Promos, Lealtad, Mesas, Merma, Equipo, Ajustes, Plan,
Costos, Analíticas. `src/lib/nav.ts` holds that order. Three places read it:
- the home tiles;
- the ☰ drawer;
- the section bar.

The section bar leaves out Equipo, Ajustes and Plan, which are set once and
live in the account menu. On a desktop it is a row under the navbar; on a
phone it is a bar along the bottom. On a phone the bar keeps every section
and scrolls:
- each tab has its own width with room on both sides;
- the edge that hides more tabs fades out;
- the open section is scrolled into view.

Each section has its own icon (`nav.spec.ts` pins both the order and that no
two sections share an icon).

### Restaurant settings

Settings → “Tu restaurante” includes an owner-only “Datos fiscales y dirección”
card, saved through the existing settings flow. Every field is optional: legal
name, RFC, SAT tax regime, street, exterior/interior number, five-digit postal
code, neighborhood, municipality or borough, one of Mexico’s 32 states, and
receipt phone number. RFC is uppercased while typing and accepts the 12-character
company and 13-character individual formats, including Ñ and &. The regime
selector uses the 19 supported c_RegimenFiscal codes and their official Spanish
names in either language. Postal code comes before the locality fields to leave
room for future autofill; none is performed today.

Only owners receive these private values, read server-side with the admin
client as separate settings props. They are absent from the public restaurant
row and anonymous grants. Managers see no fiscal card; posting any fiscal field
returns 403 before any write. The server trims text, turns empty values into
null, validates types and schema limits, and checks RFC, postal code, phone,
regime and state against the shared rules. Invalid fields return a specific
Spanish or English 400 message. Activity logs record fiscal field names without
copying their private values into the staff feed. This card configures ticket
identity; the ticket rendering remains a separate concern.

## Switching over

A café that already keeps its menu in a spreadsheet brings it in at once.
The menu editor's "Importar desde una hoja de cálculo" reads a CSV in the
browser (`src/lib/csv.ts`: commas or the semicolons Spanish Excel writes,
quotes, CRLF, a byte order mark) and plans it (`src/lib/menu-import.ts`):
headers in Spanish or English, only name and price required, prices read as
people type them. A file can have up to 2 MB and 1,000 product rows.
Category names can have 60 characters and emojis can have 16. Before
anything is written it shows what will be added,
the sections it will make, and every line that will not go in and why. The
write is the editor's own, through the dashboard's Supabase client like
adding a product: the missing sections, then every product in one insert, so
the plan's dish limit — a trigger — refuses all of it or none; refused, the
sections made for it are taken back. "Empezar con un menú de cafetería" is
the same import fed a template kept in the copy (`menuImport.cafeCsv`), so it
is in the owner's language and doubles as the file to download.

The owner's home opens with "Para empezar" until it is done: a menu with
dishes, tables, Stripe taking cards, and — optional — the restaurant's own card
terminal ("Pagar al final" switched on, on plans that have it), a printer and a
team (`src/lib/setup-steps.ts`). Each step is read from what the restaurant has,
never ticked, and links to the screen that does it. The owner may hide it in
their browser.

## Costs: what each product leaves

A café asked to know what it makes on each product. `/dashboard/costs`, for
the owner and the managers on Casa and above (`allows_costs`), answers with a
contribution margin: the price without IVA, less what went into it, less what
taking the money cost. Rent, wages and electricity are not in it, and the
screen says so — it is what each sale leaves to pay them with, never the
business's profit.

- **Ingredients** are bought in packs and used in units: a 1 kg bag at
  MX$380 is MX$0.38 a gram. The pack's size may be typed in kg or l and is
  stored in g, ml or pieces; what one unit costs is a generated column
  (`pack_price / pack_size`), never typed. An unused ingredient's unit can be
  corrected along with its pack. Recipe or inventory references and price
  history beyond the initial price fix the unit for subsequent edits.
  Removing one archives it (`archive_ingredient`) and takes it out of every recipe in the same
  transaction: a recipe counting an ingredient nobody buys is a made-up cost.
- **Costs keep their currency.** `ingredients`, `ingredient_prices`,
  `ingredient_purchases` and `waste_entries` carry the currency they were typed
  in (trigger `stamp_cost_currency`; an ingredient takes the restaurant's again
  when its price is typed). History shows its own label. A price in another
  currency than the restaurant's today is unknown, not a number: margins,
  sale line costs (`sale_line_costs`), waste costs and price rises leave it
  out, and the ingredient list asks for it to be typed again.
- **Every change of price is kept** (`ingredient_prices`), written by a
  trigger on `ingredients` so no path that changes a price can forget to.
  "Precios que subieron" compares each ingredient's price with what it cost
  before the last 30 days' first change, and names every product with it in
  its recipe and what one now leaves less (`src/lib/costs/price-rises.ts`).
- **A recipe** (`recipe_lines`) says how much of each ingredient one product
  goes out with. A line may hold only on a choice — the oat milk belongs to
  "Leche: Avena" — and the route refuses a choice the product does not
  offer. Extras are products, with recipes of their own; a combo costs the
  dishes inside it. A recipe is replaced whole (`replace_recipe`), and a
  trigger refuses a line joining a product and an ingredient of different
  restaurants, whoever writes it.
  The recipe editor can create an ingredient on the current line from its
  name, fixed unit, pack size and pack price. An empty ingredient list opens
  the same form and selects the result on the first line. The ingredient is
  saved immediately. The recipe is saved separately. Owners and managers on
  Casa and Grupo can also open this editor from the product dialog in **Menú**.
  Creating a product there offers to add its recipe once, with an option to
  dismiss the prompt.
  From Menú the editor reads `GET /api/costs/recipe?item=` (owner and manager,
  Costs plans only, the product scoped to the caller's restaurant) and saves
  with the same `PUT` as Costos.
- **One unit's margin** is costed with the first option of each single
  choice, which is how a menu lists its default. **The last 30 days** are
  costed from what was actually sold, choices and extras included, with an
  order's own discounts shared across its lines by value
  (`src/lib/costs/margins.ts`). A line with any dish or extra lacking a recipe
  is left out of the totals and named apart — counted at nothing, a mostly
  uncosted menu would show a margin of nearly everything.
  Analytics revenue, average ticket and daily bars exclude staff tips, including
  tip components restored after returns, and retain service and IVA. Tips are
  reported separately. The corte and expected drawer cash still include tips
  received, less any actual cash handed back or withdrawn.
  Analytics product rows and contribution use the same final food revenue:
  `max(0, total - service_fee - tip)`, including IVA, allocated in whole cents.
  New diner, till, waiter-pad and offline sales freeze each whole line's
  `promotionRevenue` after item and quantity offers, before bill-wide coupons.
  Product offers reduce only their product's revenue; bill-wide discounts share
  the saved values. Legacy lines without this field retain the proportional
  sale-price fallback. Replay preserves the saved attribution; reports never
  consult today's promotions to price a past sale. This includes later table discounts without taking checkout
  discounts twice. Contribution then removes the order's inclusive IVA and
  deducts food returns completed in the window, including returns of older
  sales. Sales, units and consumed ingredient costs keep their original date.
- **The fee** is the restaurant's own mix over the last 30 days, from the
  ledger: cash costs nothing; a card through TableTap pays Stripe's Mexican
  rate (3.6% + MX$3, IVA on the fee) and TableTap's per-order fee
  (`platform_fees`, net of returned fees); a card on the restaurant's terminal pays
  `restaurants.terminal_fee_pct`, which the owner sets (3.5% until they do).
  Terminal fees use the original sales day's signed deposit rate when present,
  otherwise the current rate. Same-day returns reverse that fee; later-day
  returns retain it. A carried same-day return keeps the original signed rate
  after another deposit consumes it, so the terminal display still adds up.
  Fees over takings is one rate, applied to each product's price
  (`src/lib/costs/fees.ts`).
  Takings and platform fees use the current report currency. A fee's original
  currency comes from its saved checkout, joined by payment intent within the
  restaurant. Fees without that evidence are excluded and their count is shown
  for review; changing settings never relabels an old fee.

### Waste, the shelf, and what to buy

The same café asked what it wastes and what it needs to buy. Three more tabs
on the costs screen, and one screen for the whole team:

- **Waste** is recorded by whoever threw it away, on `/dashboard/waste` — the
  barista who spilled the milk, the cook whose plate came back — as an
  ingredient (in kg, l or pieces) or a product (whole ones), with a reason:
  went off, not sold, made wrong, eaten by the staff. Its cost is fixed when
  it is recorded, from the same recipe snapshot as its ingredient movement.
  A product whose stock is counted can lose only the units available under
  its dish lock. Removing a dish from the menu preserves its recorded waste
  and ingredient movement.
  The team sees what it recorded today; what it cost is the owner's and the
  managers', on the Merma tab, by reason. Recording waste returns no cost
  to the staff's browser. A manager can take back an
  entry made by mistake (the stock is not given back — it is corrected on the
  menu, where it is kept).
- **A delivery** adds what came in, and the price per
  pack it came at becomes the ingredient's price — so a supplier's rise is
  noticed where it happens, and the price trigger keeps it for the margins.
  The pack size the form showed rides with it and is compared under the
  ingredient row lock; changed meanwhile, the delivery is refused and the
  manager is asked to reload. A delivery in a new currency stamps that
  currency even when the pack price has the same number. Ingredient edits
  compare changed pack fields against the values shown when the editor opened.
- **A count** of the shelf is blind, like the drawer's: the counter sees the
  names and empty boxes, the expected figures are worked out at the moment
  the count lands and kept beside it, and only then shown. An ingredient's
  first count has nothing to compare with. `record_ingredient_counts` writes
  the expected figure, count and serial movement cutoff in one transaction.
  Sales, deliveries, waste and corrections use the same ingredient movement
  lock. New count, delivery and waste writes check the plan under a restaurant
  row lock. Each form keeps its saved request on the browser per restaurant
  and staff account until it is acknowledged or discarded.
- **What the shelf should hold** is each ingredient's last count, plus the
  deliveries since, less what the orders made since and the waste since took
  (`src/lib/costs/stock.ts`). Each sale and waste entry freezes its ingredient
  quantities in server-only `ingredient_consumption`; later recipe edits or
  removals never change them. `ingredient_movements` records their signed
  quantities and any later corrections. A correction of a waste or purchase
  record takes that record's place among counts (`count_position`), so
  deleting a pre-count entry does not move post-count stock. An order takes ingredients when it
  reaches a made state whether or not it is paid yet — the food was made.
  A pending checkout accepted after a count moves that count even if the
  checkout started earlier. A completed offline sale moves ingredients at
  its confirmed sale time, so a later physical count already covers it.
  Interrupted sales awaiting preparation move ingredients when recovered.
  Offline ingredient costs are unknown when there is no trusted sale-time
  valuation. Never counted, the shelf estimate is unknown. New counts use a serial cutoff; older counts retain their date boundary.
  The upgrade freezes legacy rows using the recipe still available then; it
  cannot recover recipes already overwritten before the upgrade.
- **What to buy**: what a day needed over the last 14 days, times the
  supplier's delivery days plus the days the restaurant buys for (7 unless it
  says otherwise), less what the shelf should hold, rounded up to whole packs
  and grouped by supplier, each list ready to copy into a message. One that
  runs out before a delivery ordered today would arrive says "Pídelo hoy"; one
  never counted is listed as though the shelf were empty, and says so. Sales,
  kitchen mistakes and staff meals count as need. What spoiled or went unsold
  does not, because buying for it again repeats the loss; each line shows it as
  a share of all that left the shelf. It still lowers what the shelf should
  hold. A returned dish was already counted by its sale.

The tables are server-only — revoked from `anon` and `authenticated`, read and
written with the secret key scoped to the restaurant — and every read the
screen makes pages through every row (`src/lib/paged.ts`): PostgREST stops at
a fixed number of rows per request and says nothing, and a month of a busy
café's orders read in one request is the first thousand of them.

## How it is kept honest

The gate, all of which must pass before anything ships:

| command | what it proves |
| --- | --- |
| `pnpm test` | the pure logic, and the invariants that span files |
| `pnpm api` | every route answers a legitimate request correctly (`pnpm test` fails on a route with no case) |
| `pnpm rls` | nothing is exposed, by read or by socket, as every role |
| `pnpm roles` | each role reaches its own screens and no others |
| `pnpm smoke` | every page renders |
| `pnpm layout` | every screen reads at 360 / 390 / 820 / 1280 |
| `pnpm promises` | no screen offers what the system will refuse |
| `pnpm attack` | nobody signed in can move a peso they should not |
| `pnpm dialogs` | every dialog, found by opening it rather than by listing it — with every write held back in the browser, and the demo data compared before and after |
| `pnpm money` | the ledger and the orders tell the same story |

Whole-table attack controls capture the exact paid-activity IDs they create,
scoped by restaurant, collector and amount. Cleanup removes only those IDs
after removing the test payments, and refuses ambiguous or failed reads.
`pnpm attack` also runs structural money reconciliation after teardown, so an
attack cannot pass while leaving a receipt or its activity behind.

The layout and dialog sweeps use one browser with isolated contexts per complete
role/path/viewport or diner-flow visit. `GATE_BROWSER_CONCURRENCY` defaults to 2
and accepts integers 1–4; 1 runs the same visits serially. Actions inside each
visit stay sequential, each diner has its own member cookie and development
cleanup, and job logs print together in manifest order. Navigation, typing,
audit, readiness, timeout and cleanup errors fail the visit. Missing verdicts
fail the run. Both sweeps retain the planted-overlap control, report visit and
audit counts, and print navigation/readiness/audit/auth worker seconds plus wall
time. Readiness observes route/content, completed data, absent skeletons, fonts,
images and stable geometry; dialog no-ops retain bounded observation windows.
Each visit bounds context/page creation, preparation, auth, navigation, readiness,
audit and close, including individual readiness samples (a sample that has
started gets at least 2 s to answer, so the last one in a window is not cut off
by what remains of it). Failed cleanup stops the
pool; unreported visits fail explicitly. A 90-minute watchdog covers the whole
script, including setup, the overlap control, final fingerprints and shutdown.
Development pools pause admission while the target port is unreachable, share a
recovery wait of at most 90 seconds, then retry connection failures once in fresh
contexts. Readiness failures qualify only with a sampled outage or listener PID
change during that visit; audit faults, redirects and cleanup failures never
qualify. Every retry is printed; repeat failures fail the run. Summaries include
peak listener RSS sampled once per second on DEV_URL's port and restart counts;
unavailable process measurements are stated explicitly. Production has no server
recovery retries or local RSS sampling.
Run different gates serially: contexts isolate browser state, not the database.

The table left `attack` out for a while and the prose below listed it, which is
the same drift this document exists to prevent. `pnpm api` does not police its
own list either — the invariant that fails when a route has no case lives in
`pnpm test`.

Two rules behind them, both learned the hard way. **A check only covers what is
on its list** — invariants now fail when a route or screen exists that nothing
checks. And **static guesses lie**: when the question is what a person actually
gets, measure it in a browser. `pnpm promises` learned the second one late: it
swept whole pages for months without ever opening a DIALOG, which is where the
bill lives, and the states that need it now press a button first. Its sweep
also follows every dashboard link a role is shown and fails when the link
sends that role somewhere else, and a link drawn as a button counts as a
control: the lock on a locked screen offered a manager the owner's plan page.

After a merge the deployed site is checked by the gates that only read it:
`prod:check`, `smoke:prod`, `roles:prod`, `layout:prod`, `dialogs:prod`,
`money:prod`, `rls:audit:prod`, and the sweeps of `promises:prod`. The gates
that write — `api`, `rls`, `attack`, and the states `promises` flips — refuse
`--prod` and exit 1, because production's ledger is somebody's real accounting,
and a guard that fails on the day it is tested would do its damage there. An
invariant fails on any gate that can reach production and writes before it
stops.

`docs/regressions.md` is the list of bugs that have really shipped here and what
now catches each one.

## The counter till

Managers can resolve a held cash receipt without creating a sale, payment or
stock movement. Retained cash is disclosed apart from sales in the shift an
approval would count it in: the one open when it was collected, even if that
shift has since closed (it then reappears in that day's handover); only a
collection no shift covers falls back to the open shift. Foreign cash is listed
with other-currency takings and never added to the drawer's expected count.
Returned cash in the drawer currency is received the same way, in the shift
that collected it, and requires a recorded withdrawal in the open shift (where
the cash left the drawer) whose purpose is not tips and that backs no other
resolution. With none chosen, saving records that withdrawal and the receipt
together (`resolve_held_return_v1`) and checks the drawer once, after both: a
withdrawal recorded first could not see the held cash and was refused by an
empty drawer (sweep-bills 2). Once linked
it cannot be removed, and the drawer shows why instead of "Quitar". Foreign
returned cash takes no withdrawal or new receipt. While any cash sale from any
till waits for review, the till disables "Cerrar caja" and says a manager must
review them; a cashier's refused close says to call a manager. Resolution history exposes
copyable full cash-receipt, payment and withdrawal IDs for later duplicate links.

A cashier rings a sale face to face, takes cash or a card on the restaurant's
own terminal, and the order lands on the pass already paid for. The customer is
called by name when it is ready; there is nothing for them to track, because
they never had a phone in this at all.

**No Stripe touches it**, which is the whole shape of the feature. Nothing is
written while the cart is being built, so an order abandoned half-rung leaves
nothing behind and holds no stock — and there is no async payment to wait for,
so one request creates the order already paid and already received. `pos_ref`
makes that request idempotent: sent twice, it answers with the ticket that
already exists rather than charging again. The reference is the till's own
random UUID, becomes the order's id, and is unique per restaurant: a retry
only ever finds this restaurant's ticket, and only once it is settled; a
reference that belongs to any other order is refused without a word about it.

An unanswered account sale keeps its original account, amount and food on
screen, with **Send again** as its only sale action. Cash and card choices
return after an answer settles that account attempt. The waiter's unanswered
round locks its table, food and note. For the diner, an unanswered pay-later
order shows its saved food and choices separately; food added later stays in
the cart when that original round is sent again. Withdrawal, drawer close,
purchase, shelf count and waste forms likewise show and lock their unanswered
values, restoring them when reopened. Only success or a refusal given after
the reference lookup releases that request; a lost reply, rate limit, timeout
or lapsed sign-in keeps it.

Because none of that money reaches Stripe there is **no per-order fee** to
take; the subscription is what pays for the till, and it is on the paid tiers
for that reason. Not on `carta`, even though carta is the counter tier: carta
is how a restaurant tries us, and this is the feature that replaces the
register they already own.

Prices come from the database through the same `verifyCart` and `priceCart` the
diner's own cart runs, so a dish cannot cost one thing at the counter and
another on a QR. Stock is taken before any payment is recorded — if the last
portion went while the cashier was ringing it up, the sale is refused and names
what is short, rather than selling food the kitchen cannot make.

**The tiles say how many are left**, on the till and on the waiter's pad alike
— the two screens share the tag, the subscription and the sentence line for
line. Only for the dishes that are counted: `stock` is null for most of them
and a tag on those is a number nobody can act on, and a sold-out tile keeps its
badge instead. It is a reading, not a promise — between seeing it and pressing
it somebody else can take the last one, and `reserve_stock` is what settles
that. Nothing trusts the number, which is what makes showing it safe.
`useLiveStock` keeps it close: the same subscription shape as the orders board,
pointed at `menu_items`, about two seconds from the shelf moving to the tile
moving, and a refresh whenever the tab comes back into view.

And the refusal names the figures, not just the dishes: "No alcanza: Calamari
(sólo quedan 4); Ribeye (ya no queda)". `reserve_stock` has always returned how
many are really left and both staff screens threw it away, so the answer to
"how many can I have then?" was a walk to the kitchen. Zero gets its own words,
because "ya no queda" is not "quedan 0". The diner's checkout already named its
count, and still trims the cart to what is left rather than only saying so.

Charging opens one modal: the tip, a name to call them by, a special request,
and an address for the receipt. Filled in or left blank, one button sends it;
clicking outside closes and changes nothing, because a stray click must never
take money.

**Paperless by default** (owner's decision, 2026-11-11). The till prints only
when Settings → Printing → "Print the ticket at the till"
(`restaurants.print_ticket_at_till`, default off, owner or manager) is on.
Off, the "Charged" confirmation offers "Print the ticket" for the customer who
asks — opened inside that click, so the browser lets the window through — and
the ticket stays available by email, as the PDF and as a reprint from Orders.
On, no address means the ticket prints — through the browser for now, with
`printReceipt()` as the single seam a Bluetooth thermal driver replaces — and
an address the mail never reached falls back to printing rather than leaving
the cashier with nothing.

The tip is priced by the same `priceCart` the diner's cart runs, so an exact
tip is capped at the subtotal by the engine rather than trusted from the till.

The cart lives in the cashier's own browser until it is charged, so an
accidental reload does not lose a half-rung sale — a counter is the worst place
to start an order again with the customer still standing there.

The cashier may ask for a name (to call them) and an address (to send the
receipt instead of printing). The address is used for that one message and
never stored, exactly as the diner's own receipt works — the privacy notice
makes that promise and the schema keeps it.

**The till can also scan what the customer is holding.** Somebody who ordered
from their phone arrives at the counter with a code that says, in our own words,
that the counter scans it and charges it — and until recently the caja could
not, so the cashier left the till, opened Cuentas abiertas and searched, with a
person waiting. The same camera and the same reader now sit in the till's
header, and Cuentas abiertas keeps its own: the list serves somebody who reads
out their name, the camera serves the queue. It collects nowhere near the till.
The code names a bill and the bill is settled on the screen that settles bills,
through `/dashboard/bills?order=<id>` — one way for money to be taken, not a
second one that has to agree with it.

Owner, manager and cashier. Not the waiter: carrying a card machine to a table
is settling a bill somebody else placed, which is a different act from ringing
a sale.

### The morning rush

A café judges the till by how fast a new employee serves a queue
(`src/lib/pos-quick.ts`):

- **One tap.** A dish with nothing to choose — no option group, no extra —
  goes into the sale on a tap; a second tap adds one more to the same line
  rather than a new one. A dish with something to choose opens its screen as
  before. Each tile shows how many the sale holds ("×2"); a line can still be
  opened from the sale to add a note.
- **Más vendidos**: the eight dishes that sold most over the last 14 days,
  still on the menu and available, in a row above the sections.
- **Repetir el último pedido**: the sale this device rang last, kept on the
  device by what was chosen (never what it cost), rebuilt from today's menu
  with the same rule as "lo de siempre" (`rebuildLine` in `src/lib/usual.ts`):
  at today's price, and only lines that can still be made exactly as they
  were. Combos are left out of it.
- **Listos para recoger**: counter orders the kitchen has called ready, by the
  code on the customer's ticket (the till already shows it large when the sale
  is rung). A tap means it went over the counter: completed, only if still
  ready. A refused handover stays visible to retry and never reports delivery.
  Live, quietly — the till does not ping for its own sales.

### Stations: the bar and the kitchen

A café makes drinks at the bar and food in the kitchen, and one order holds
both (`src/lib/stations.ts`). A section is made at the kitchen (default) or
the bar (`categories.station`, set in the menu editor beside the section's
name). When an order is written each line copies its section's station —
like `skipsKitchen`, so the board says what was true when it was ordered —
and the order is never split, because the bill would split with it.

The orders board offers "Todo / Cocina / Barra" once any section is made at
the bar, remembered per device (the bar's tablet stays on the bar). A
station's view shows only orders it makes something in, only its own lines,
and its "Listo" finishes its own part (`POST /api/orders/station`, the people
who move orders): `mark_station_ready` records it under the order's lock and
makes the order ready when every station it needs has finished — the bar and
the kitchen finishing in the same second both count. In a station's view an
order whose part is done sits in Listos, waiting for the other; the whole
view shows which stations are done. The kitchen ticket prints each station's
lines under its name, the bar first, when an order needs both, so one printer
serves both.

## The restaurant's own card terminal

Most cafés already have a terminal (Clip, Mercado Pago Point, a bank's), and
they keep using it by hand. The café asked not to type a total twice without
being shown it, to match each payment to its sale, to see the tips apart, and
to know what should reach the bank and when.

- **At the till**, a card sale's last step shows the amount to key into the
  terminal, tip included, in large type, and asks for the voucher's
  authorization or folio number (optional). It is kept on the payment
  (`payments.terminal_ref`, 1–40 characters) after the money is recorded,
  never from the card: the privacy notice says no card data is stored, and the
  field asks for none.
- **In Analytics**, under the corte, on every tier with the till: the last 14
  days of card payments that did not go through Stripe, by the restaurant's
  calendar day. Each day shows what was taken (and the tips inside it — a
  counter sale keeps its tip on the order), the fee at `terminal_fee_pct`,
  and the deposit expected `terminal_settle_days` business days later
  (weekends skipped; bank holidays are not known, so a deposit due after one
  reads late a day early). A day opens to its payments with their voucher
  numbers and sale codes (`src/lib/terminal.ts`, `src/lib/terminal-server.ts`).
- **A cancelled sale** was voided on the terminal by a person, as the cancel
  dialog asks; `cancel_order` stamps `orders.cancelled_at`. Voided the day it
  was taken, the bank never pays it: it counts in no day, and its payment is
  listed as voided. Voided on a later day, the bank paid it and takes it back
  out of a deposit to come: the first unsigned day from the void on with sales of its
  own shows it as voided from earlier days and expects that much less; with no
  such day yet, the void waits on its own day as coming. A sale from before
  the 14 days voided inside them is still taken back. Orders cancelled before
  `cancelled_at` was kept count as voided the same day.
- **Marking a deposit** (`POST /api/terminal/deposits`, managers) stores what
  the bank paid beside what the server worked out the day should pay at that
  moment — never a figure from the browser — in `terminal_deposits`, one per
  day. Within MX$0.50 it is received; otherwise it came in short or over, and
  the difference is shown. A day marked wrong is taken back and marked again.
  Unmarked, a day is coming, due today, or late. A card sale from a marked
  day that is outside its saved receipt IDs is shown beside it, and the
  deposit is judged against what was marked plus that sale; the figure that
  was reconciled is kept. Calculation and insertion share the restaurant
  money lock with settlement. New marks save exact payment and return IDs,
  the cutoff time and fee rate; old marks retain their timestamp rule.
  A payment a signed deposit holds stays on that deposit's day, even after
  the restaurant's time zone changes, and no deposit signs a payment another
  one holds.
  Returns after sign-off carry to the next unsigned day with net sales. If
  none exists yet, each return owns its own day (the next unsigned calendar
  day if its day is already signed) as a return-only bank movement. The bank
  can debit that amount: managers can mark a negative received amount even
  without new sales, including in a former currency. Before marking, a newly
  available sales day takes precedence; after marking, the manifest consumes
  those return IDs permanently until the mark is taken back. A day owning
  neither net sales nor carried returns still refuses reconciliation. Taking
  back a mark uses the same money lock.
- **Whole days and recovered sales:** the recent window starts at local
  midnight fourteen calendar days back. Older unsigned sales days and signed
  days with late receipts remain visible, with each day's complete contents.
  Confirmed typed terminal returns follow allocations to the original payment.
  A same-day void reverses its amount and fee; a later refund reverses the
  gross amount. A same-day void after sign-off carries the net return using
  that mark's fee rate without rewriting its original expected amount.

- **Said where the owner decides** (2026-12-22): keeping their terminal costs
  them nothing with us, and every place that sells paying online says so too:
  the plan cards of every tier with the till, the start page, the setup list,
  and Settings → "Tu propia terminal" beside the Stripe card, with the steps
  to record those sales. Carta has no till, so there it names the plan that
  does. Stripe stays a required step of the setup: diners choose, on the
  bill, between paying online and at the table, by cash or card.

Sending the amount to the terminal itself waits for a provider choice.

## Tickets on paper

The customer sales ticket shows the sale type, a short sitting ID when present, the order and print times in the restaurant's time zone, and the total with its currency code.
It also names who served the sale: "Mesero" for a table's round (the waiter who rang it), "Cajero" for a counter sale (who rang it at the till), by the login's profile name and never its address; no profile name, no line. Who rang each order is kept in `order_takers` (server-only, insert-only, deleted with the restaurant).

Two printers, two different documents, two different ways of reaching them.

The counter receipt prints from the browser. It is the same document that goes
in the email — built once, so a printed ticket cannot disagree with an emailed
one — wrapped at print time in an 80mm page with the screen's greys pushed to
black, because a thermal head has no grey. Any printer the counter machine can
see works: USB, Ethernet, AirPrint. Chrome started with `--kiosk-printing`
prints it with no dialog at all, which is what a counter actually wants.

The kitchen printer is polled, not pushed. Nobody stands at it to press print,
and reaching into a restaurant's network to talk to it is not a shape we will
build. So the printer asks us: a CloudPRNT printer POSTs to its own URL every
few seconds, we answer whether anything is waiting, it GETs the ticket and
DELETEs to confirm. Outbound HTTPS only — no port forwarding, no static IP, no
agent installed on anybody's machine.

That URL is the printer's whole credential; it cannot log in. So it is 32
random bytes, it is in no column grant, only an owner or manager can mint one
(checked again under the lock that removing a login takes),
and minting a new one revokes the old. Automatic printing is off until somebody
turns it on, and a wrong URL is told the same "nothing waiting" a quiet counter
hears.

A kitchen ticket is not a receipt. It carries no money at all: a cook does not
need the total and should not read it off the paper while food is waiting. What
it carries loudly is what to make, how many, and what somebody asked to be
different about it.

Queuing is a database trigger, not a line in each route. An order reaches the
pass from several directions — a diner paying online, a table ordering to
settle later, a cashier ringing a sale — and the row itself decides: the moment
an order becomes `received`, a ticket is queued, once. A path added later is
covered without anybody having to remember this exists.

## Some products never reach the kitchen

A bottled drink, a packaged snack, a bag of beans: `skips_kitchen` on the menu
row means the dish needs no preparation. Those lines stay off the kitchen
ticket — listed below the rule as handed over, so the runner still knows what
was in the bag, but not among the things a cook has to make.

At the counter it means more than that. A sale of nothing but shelf items was
put in the customer's hand as it was rung up, so it is created `completed`: no
ticket, nothing on the pass, no name to call out. One prepared line is enough to
make it an ordinary order again.

Only at the counter. The flag means "needs no preparation", and the counter is
the one place where that also means already delivered — a bottled water ordered
from table 6 still has to be carried to table 6, so a QR order is unchanged.

### The customer's ticket as an 80 mm PDF (2026-11-11)

**Every printed ticket is this PDF (owner, 2026-12-04).** The till's print
(at the till or from "Charged"), the order dialog's "Print receipt", a split
part's print and the diner's own "Print or save" all ask for `format: "pdf"`
(`src/lib/ticket-print.ts`; the diner through `/api/receipt` with
`delivery: "print"`) and show it in the window opened during the tap. The page
never calls `print()` on that window: it shares the page's event loop, and the
print dialog froze the screen behind it — a diner saw "Preparando recibo…"
until the hidden dialog closed. The viewer prints or saves it. Only a sale
still held on the device (no server yet) prints its local HTML. Every receipt
email — the diner's, the till's and the card's — carries the same PDF
attached (`ticketPdfFile` in `src/lib/ticket-pdf-response.ts`), best effort:
a PDF that cannot be drawn never holds back the email. The email's body is
the same slip in HTML (`buildReceipt`): a narrow white ticket in a typewriter
face, centred name and legal header (`ticketHeaderLines`, the PDF's order),
dashed rules, the total and its included IVA.

The PDF is asked from `/api/orders/print` with `format: "pdf"`
(front of house only, the caller's restaurant, like the HTML receipt) and opens
a PDF shaped like thermal paper: 80 mm wide, the page cut to the ticket's
length (`src/lib/ticket-pdf.ts`), the columns laid out by the font's own
measure. Its amounts come from
`receiptModel`, the same calculation as the email and the reprint.

- Header: the logo when it is a PNG or JPEG at an https address, the name,
  then whatever the owner filled in of the SAT simplified-receipt data (RMF
  2.7.1.24): razón social, address (street and number, colonia and CP,
  municipio and estado), phone, RFC and régimen fiscal. These columns are
  optional, owner-only and never granted to anon (`ticket-place.ts`).
- Diners see who they are paying: the menu, the cart and the table bill end
  with a muted line holding the razón social (else the trade name), the
  address as the ticket prints it, and a link to the privacy notice. It is read
  server-side by `place-identity.ts` (secret key, only those two strings reach
  the browser); the public restaurant columns are unchanged. The pickup-name
  and receipt-email fields carry a one-line notice with the same link.
- Body: date, folio (the order code), table, four columns (quantity, item,
  unit price, amount), the number of items, the receipt's rows, the total,
  the IVA it includes, and how it was paid.
- **"IVA 16% incluido" under the total** (owner's decision, 2026-11-12: "do
  as a Mexican ticket does"). Menu prices to the general public are
  IVA-inclusive, so the ticket prints the total and then the IVA inside it:
  `round2(base − base / (1 + rate/100))` (`ticket-vat.ts`). The base is the
  sale as charged — food and charges after every discount, after a
  forgiveness or a return, never the tip, which carries no IVA. A table's
  orders sum each order's total less its own tip; a paid split part is its
  own amount less its own tip, and only when the split's frozen debt carried
  no tips (`bill_splits.amount = food_principal`, read as
  `parts_without_tips`); otherwise, or whenever the numbers do not add up, the
  base is unknown and the line is left off rather than printed wrong. The
  rate is the order's own `orders.tax_pct`, saved when sold from Settings →
  Impuesto. A table with orders at different saved rates prints one line per
  rate; a split part prints a line only when every frozen order has the same
  known rate. Zero or missing rates print no line. The sample uses the current
  saved `restaurants.tax_pct`. There is no second tax setting or new column.
  Costs and the ticket share `withoutIva` in `money.ts`. Only the PDF ticket
  prints the line; the email/HTML receipt does not.
- The visit card when a card was presented before paying: its stamps drawn
  as circles (the earned ones filled), the code's last four, and the next
  reward. It is read from the receipt source — the sale's card, its sitting's,
  or a split part's sitting — the same read as the HTML receipt
  (`ticket-loyalty.ts`). Then the order's QR (it opens the sale on Cuentas for
  the staff), thanks, and "this is not an invoice".
- **The typeface is the owner's choice** (Settings → "Letra del ticket",
  `restaurants.ticket_font`): Archivo, the app's own and the default; IBM Plex
  Mono; or the classic Courier. Each option opens a sample ticket with the
  restaurant's own header (`/api/settings/ticket-preview`, owner only). The
  two embedded faces are static OFL files in `src/lib/fonts` — pdfkit cannot
  embed the variable Archivo — traced into the routes that print by
  `next.config.ts`.

### Tickets by email to the visit card's address (2026-11-11)

The same address may be saved on more than one card, each with its own consent
and stop token. Each card sends its own eligible tickets. Stopping one card
leaves the others sending; replacing an address invalidates that card's old
link. A card's save and rewards read never disclose another card's address.


Paperless without typing an address at every sale. A diner may link an email
to their visit card — making the card, at a stamp, or when paying — by
themselves (holding the card's code) or through staff (`/api/loyalty/card-email`),
always with an explicit consent tick; `loyalty_cards.email` keeps the address
with when consent was given, under which notice version, by whom, and a
"stop" secret replaced on every change. An address may belong to several cards.
Waiters and cashiers see it masked (`a***@dominio`); owner and manager see it
whole. The address is used for tickets only.

When a sale carrying that card becomes paid, `queue_ticket_email` puts it in
`ticket_email_outbox` (no address stored there) unless the cashier chose "No
enviar esta vez" (`orders.ticket_email_skip`, from the till, from table
collection including a table its parts already paid and that closes at MX$0
(the six-argument `settle_orders_v2`), and from a divided bill's part, where `/api/split/collect` marks
only that split's frozen orders inside the payment transaction; refused or
duplicate collections never change the winning collection's choice). Every route that takes a payment drains the outbox with `after()`
once it has answered (`src/lib/ticket-email.ts`), and the recovery schedule
catches the rest: the database's pg_cron job every five minutes, plus Vercel's
daily cron (see "Scheduled recovery"); a ticket a day old expires unsent. The
recovery response reports the drain (`tickets`: claimed, sent, retrying,
failed, released, errors, expired) and the GitHub backup job fails on any
failed, expired or unattempted ticket. A failed send waits 1
minute, then 10, then an hour before it is claimed again, and the fourth
failure, or a refusal no retry changes, finishes it as `failed` with
`failure_reason`; fresh tickets are claimed before retries. The email is
rendered once and kept on its rows (`mail_body`) until the batch finishes,
so a retry resends the identical body under the same idempotency key. Each
row records its settlement when queued (`group_key`: card, sitting or sale,
address generation) and a claim takes every waiting row of a settlement
together, so one payment is one email whatever the claim size. Right before
the provider call the sender reads the address again under the card's share
lock (`ticket_email_address_for_send`), which also confirms its claim and
renews the lease: an address removed or changed while the PDF rendered is not
sent to (review 2026-11-25). A sale
closed by forgiving a walkout queues no ticket and stamps no visit (owner's
decision, 2026-11-12). Orders of one card
and one sitting claimed together are one email: the receipt, the 80 mm PDF
attached, and the "Dejar de recibir los tickets de esta tarjeta por correo" link
(`/tickets/stop`, a button that POSTs — mail scanners open links — plus the
List-Unsubscribe header). Nothing is sent without a mail provider configured
(`RESEND_API_KEY`, `RECEIPT_FROM_EMAIL`): those rows finish as `unconfigured`.

## The customer can decline the ticket

Very common on a sale handed over as it is rung up. The cashier ticks one box
and nothing is printed and nothing is emailed — not built and quietly dropped,
but never built, so no address goes anywhere near the request. The sale is
recorded exactly as any other: declining the ticket does not decline the
accounting, and the restaurant's obligation to issue a fiscal receipt to
anybody who asks is unchanged.

## The waiter takes the order

The oldest act in the trade, and the one thing the app could not do: somebody
walks to a table and writes down what the people sitting at it want. Everything
around it already existed — the bill, the split, the discount that needs a
manager, taking cash at the table — and none of it was reachable, because an
order had to start on a diner's phone. A restaurant that runs on waiters needed
a second system for the first step, and given the choice between two systems and
one, nobody picks two.

`/dashboard/table-order` is the waiter's pad. The same menu the till shows —
sold-out dishes included and marked, the counts on the tiles and the refusal
that names them exactly as the counter has them — taken through the same dish
screen a diner uses — the modifiers, the extras, this item's own special request — because a
waiter is writing down the same order, and asking it a second way is how one
dish ends up with "less onion" and another in the same round has nowhere to say
"extra onion".

It sends the order to the kitchen **owing**. Nothing is charged: the table
settles at the end, which is what the bill screen has always been for. Two
orders at one table join one sitting, so what the diners see on the bill is
what they ate together.

The table must already exist. A waiter picks it and never invents one, so every
order can be found afterwards by the label the restaurant already uses — on the
board, on the bill, and in the history search.

**Or they scan it.** A waiter in their first week has not learned thirty table
names, and the one the app calls "Patio 3" may have nothing on it saying so —
scanning the code stuck to the table is how they say "this table" without
knowing what anybody calls it. The list is still there and still works. A code
from another venue decodes perfectly well, so the restaurant comes back with
the table and is checked before anything is selected; the route refuses it as
well.

On `servicio` and above. Deliberately the entry paid tier rather than higher:
`servicio` is the tier named for service and already carries dine-in and
settling at the end, and `carta` has no tables at all.

## The waiter collects

A table of three where one pays MX$100 and the others MX$50 each is an ordinary
Tuesday here, and the app could do neither: it took the whole bill at once, or
froze it into equal shares the diners claimed on their own phones. The waiter's
calculator is the other thing — a running balance, standing at the table.

**All of it, equal parts, or a figure somebody names.** Equal parts reuse
`sharesFor`, the app's one way of dividing a bill, so the odd centavo lands on
the first share exactly as it does when the diners divide it themselves. The
waiter can take any amount; the parts are the numbers the screen offers so
nobody does long division at a table.

**The balance is one sentence:** what the orders come to, less what has been
paid against them. A gratuity is added to the order as it is collected — the
attribution settling a whole table already used — so it appears on both sides
of that subtraction and never moves it. The bill closes when the balance reaches
zero, and only then are the orders marked paid.

That subtraction is done per SITTING and the table's figure is the sum, rather
than a second calculation that can disagree with it. A table can owe on more
than one — an old sitting expires with something still on it and the next party
opens another — and a sitting that had already closed one bill read as owing
nothing on the next, so a collection for it was recorded nowhere at all. Orders
old enough to predate sittings have none, and while NO unpaid order has one the
old single subtraction is what happens. Which sittings a table owes on never
leaves the server: the calculator is handed the arithmetic and not the ids,
because attribution is not something a screen has any use for.

An early version counted the food by taking `tip` back off `total`. It cancelled
the tips it had just added, and also cancelled a tip a diner had committed to
when ordering and nobody had collected: a table owing MX$94.07 read as MX$93.17.

**Every collection is recorded as it is taken**, against the sitting rather than
any one order — the money belongs to the table, and pinning it to a dish would
say that dish was paid for. `payments.tip` says how much of each was a gratuity,
which is what lets a corte separate the food from the tips. When a collection
covers more than one sitting it is shared out oldest first, the remainder
landing on the first, and the gratuity rides with that first share. Settling a
whole table uses the same reviewed collection; older callers can still write
one receipt per order on an untouched table.

**A tap is not a payment; a collection is.** `payments.client_ref` is unique per
restaurant: the phone names each collection and reuses that name on every retry,
so a button tapped twice on a bad signal lands in the ledger once. Without it a
second MX$100 reads as a bill covered while the table walks out still owing.

**Settling in full subtracts what was already collected.** Otherwise the orders
are recorded at their full totals and money that arrived once is counted twice.
The bills board says how much is already in on any part-paid table, read from
the ledger — which covers a divided bill and a waiter's collection alike.

A promotion still goes to whoever may grant one. The waiter asks from the
calculator instead of leaving the table.

## A bill the waiter opened is settled with the waiter

`table_sessions.opened_by` records who opened a sitting, and only when the call
creates one: a waiter bringing a round to a table that opened its own bill has
not taken it off them.

The diners keep everything except the card. They see what has been ordered, they
add to it, and the bill screen says who is collecting and offers to call them.
The coupon box and the tip chips go with the card button, because neither
changes a number the waiter's calculator will use, and dividing it goes too —
the waiter has a calculator that does the same job. `/api/bill/pay`,
`/api/split` and `/api/split/pay` refuse — a screen that hides a button is not
a guard.

There are three reasons the card button may be missing, and the screen says
which: the restaurant takes no cards, a waiter opened this bill, or the table
is dividing it. Two of them are decided by `billActions`; the third is the
locked split, which the screen learns from `/api/bill` rather than from
`/api/split`, because that one answers about a sitting and a phone that scanned
without ordering has none. Whichever it is, calling somebody over survives —
that needs nothing but a floor. Hiding it along with the card left a phone
looking at a bill with nothing on the screen to press at all, which is a worse
failure than the button it was hiding.

Two people collecting the same bill through different doors is how a table pays
twice.

## The floor is told when the food is ready

The board's two jobs meet at `ready`: the end of the kitchen's and the start of
the floor's. Nothing said so, and a waiter had to keep glancing at a screen
across the room while a plate sat under a lamp.

Ready food sits in the same bar as a raised hand, **one chip per trip** rather
than per ticket and longest wait first — a waiter walks to a table, and three
dishes for table four is one journey. Handing them over closes every ticket on
that trip through the board's own move, so it queues offline like any other.

**Waiters only see the chips.** The pass put that food there, so a chip telling
the kitchen their own plate is ready is one they learn to ignore — and then
they read past the table asking for a waiter two chips down. The same is true
of anyone else not carrying plates. Everybody still has the Ready column and
its Complete button; what is waiter-only is the queue of journeys.

No new column and no new kind of notification: `ready` already meant this, and
the bar was already how the floor is told something is waiting.

The nav badge follows the rule its own file states — count people only on what
they can act on. The kitchen is counted on what is still to cook, the floor on
what is waiting to go out, and whoever covers both jobs on both.

**Navigation reads share an in-memory cache.** Badges and the management bell
use SWR, scoped to the verified user, auth session, restaurant and role. They
poll every 30 seconds while visible and online, refresh on return/reconnect,
and retain their last successful answer on transient failures, with retry
backoff. Failed badge/notification database queries return 503 rather than
publishing empty or partial counts. Badge-changing actions invalidate the shared
read immediately.
Notification read markers update optimistically and reconcile on the next
poll; their POSTs are not retried automatically. Markers carry the restaurant
shown in the bell, and the server refuses a different active restaurant.
Legacy requests still use the authorized actor's restaurant. The bell loads 50
entries per page, unread first, then read history, with a time-and-ID cursor and
an older-page button. Marking the shown entries sends only their unread IDs;
unseen pages and new arrivals stay unread. Dates and times use the restaurant's
time zone, matching receipts. A forbidden badge
read clears its counts and stops polling. Sign-out or a new identity retires the cache,
including late responses. Token refresh keeps the same cache; a different
sign-in needs fresh server membership proof. None of this cache is persisted
to disk or used for money writes.

## Paper for an order that already exists

The order dialog prints, and the same dialog opens from the board and from the
history — so a ticket can be asked for whatever column the order is in, and long
after it was served.

Two different pieces of paper. **In the kitchen** puts it back on the
restaurant's printer, for a ticket that jammed or one the pass never saw because
the printer was off when it was placed. **The ticket** is the customer's
receipt, printed through the browser — the same document the till prints and the
same one an email carries, so a reprint cannot say something different from the
original.

The kitchen may reprint preparation paper only. `to: "receipt"` requires
`actingFrontOfHouse()` before reading the order; owner, manager, waiter and
cashier retain customer receipts. The kitchen dialog omits amounts, paid badges
and the receipt button, and the route enforces the same boundary.

Asking again is not the same as asking twice by accident. `print_jobs_once` is
unique on `(order_id, kind)` precisely so a repeated trigger cannot put one
ticket on the paper twice, which means a reprint cannot insert a second row: it
re-arms the existing one, unclaimed and unprinted, back in the queue. Each copy
has a fresh `delivery_token`, advertised as the CloudPRNT `jobToken`. GET must
name that exact pending delivery; a missing, old or completed token never gets
the next ticket. A successful DELETE closes only that token after it was
fetched, so a late confirmation cannot close a reprint. Two printers may share
a link: a copy belongs for two minutes to the one that fetched it, known by the
MAC address it sends (`claimed_by`), so the other takes the next ticket. If the
holder reports a failure, or says nothing in that time, the other may take it.
Printers must support
echoing the advertised job token on GET and DELETE.

Kitchen paper is only for an order the kitchen may cook: a cancelled order, or
a card checkout still waiting for its payment, is never queued by a reprint,
offered or handed over. The GET claims its copy under the order's row lock
(`claim_kitchen_print_v1`), so a cancellation already saved prints nothing.
Confirmations have their own rate-limit allowance, apart from polling.

A failed DELETE keeps the ticket pending. After every three consecutive
failures the ticket goes to the back of its restaurant's queue, allowing
newer tickets to print first. A successful confirmation or a manual reprint
clears the failure count.

A restaurant with no printer address is told so rather than having a job queued
for a machine that will never ask for it.

## A name is a way to find an order

The history searches the code, the table, and now the name a diner gave at the
counter — the three things anybody remembers about an order and the only ones
the person searching can see.

The term is quoted before it reaches PostgREST. `or()` takes ONE raw filter
string and splits it on commas, so a diner called "Perez, Juan" would not merely
fail to be found: the half after the comma would be read as another condition,
and anything shaped like `x,customer_name.not.is.null` would be a filter
somebody typed into a search box.

## "Lo de siempre": the diner's usual, one tap away

A phone that has ordered the same thing at a restaurant twice or more is
offered it back: a "Lo de siempre" tab on the menu — first after "Todo", in the
chip row and the desktop sidebar — whose card lists up to three of the lines it
orders most, each with its extras, options and note, and one button that puts
them in the cart. It asks for no account and sends nothing: `src/lib/usual.ts`
counts each line of every order placed from the phone in `tt-usual:<restaurant>`
(localStorage, thirty lines at most), and "Olvidar" clears it.

What is offered is rebuilt from the menu the page loaded, never from what was
remembered: today's price, and only a line whose dish, every extra and every
option are still on the menu and available — a usual that can no longer be made
exactly as ordered is left out, not changed. With nothing left, there is no tab.
The card shows no total on purpose: promotions and the table's charges are
priced in the cart. The tab lives in a row of fixed height, so appearing after
hydration moves nothing. `pnpm promises` seeds a usual into the browser and
checks the tab is offered, and that it is not once its dish sells out.

## The connection is a requirement — except at the till

TableTap runs online, and the terms say so rather than implying it. Without a
connection the dashboard and the diner's menu are unavailable. Two screens
keep working, deliberately, and the terms say which and how (version
2026-10-15):

- **The kitchen board** keeps showing the tickets it already had, because
  losing sight of what is cooking is worse than the alternative.
- **The counter till** keeps selling — cash, and cards on the restaurant's own
  terminal — and holds each sale on the device until it can be sent.

Everything else refuses rather than pretending. The restaurant is responsible
for its connection.

## Losing the connection

A service worker (`public/sw.js`) keeps the last board and the last till that
loaded, and Next's content-named scripts and styles so a stored page can run.
A banner says the screen is working without the network.

**Two pages are cached, deliberately.** The board carries tickets; the till
carries the menu it sells from. A stale bills screen showing a paid table as
still owing is how the same money gets collected twice, so nothing under
`/dashboard/bills`, and no API response at all, is ever stored. The cache holds
signed-in pages, so signing out empties it — most restaurant tablets are
shared.

**Status moves are held; money is refused — except a sale at the till.** A
board move made on a dead connection is kept and sent when the connection
returns, folded so three taps on one ticket are one change; settling,
cancelling and approving refuse offline and say why, because replaying them
charges a table twice. Each held move carries the status it began at, and the
server applies it only if nothing has happened since.

**A sale at the till is the exception**, because it is money already in hand:

- Every cash or own-terminal sale is saved on the device
  (`src/lib/offline-sales.ts`, `localStorage`, one key per sale so two till
  tabs on one tablet can never overwrite each other) before its first request
  leaves, and let go only when the server answers that this sale, at this
  amount, is settled, or that the exact full receipt was safely received into
  the manager queue. If the browser will not save it, it is not sent. With no
  connection, a request that never came back, a 5xx, or a refusal that says
  the money is already in the drawer (`held`: the menu's price changed, the
  ticket is not settled yet), the till keeps the sale under the reference it
  made for it, prints the receipt in the browser with the same
  `buildReceipt` the server uses, and tells the cashier it is held. Cash and
  card on the restaurant's own terminal only; an account's ceiling cannot be
  checked offline, so "a cuenta" refuses, and nothing goes through Stripe.
  Any other refusal — out of stock, the menu closed — is the sale not
  happening: the saved copy goes and the cart stays, as it always did.
- Every sale names the restaurant its till screen was opened for. One sent
  while the browser is signed in to a different restaurant (another tab
  signed in under it) is refused and kept on the device until that
  restaurant signs in again, never filed under the other one.
- It is sent when the connection returns, oldest first, and every 30 seconds
  while any are left (`useOfflineSales`). The reference becomes the sale's id,
  so the code on the offline receipt is the sale's code, and a sale sent twice
  is rung once.
- A till opened online saves signed original collector and currency context.
  Cashiers cannot choose another collector or finalize different line prices,
  even if the total matches. Legacy receipts need manager attestation.
- The server records it as it happened (`ringOffline`, through
  `record_offline_sale`, `ring_pos_sale()` and `settle_offline_sale()`): at its
  own time — so it lands in that day's corte and that shift's drawer — for
  what was collected, finished (the kitchen worked from the ticket; it never
  appears on the board as new), with stock taken down to nought at most
  (`take_stock_floor`, in the same transaction as the money).
- A price difference or missing dish, currency change, expired/downgraded/frozen
  plan, receipt older than 30 days, unverifiable collector or wrong device
  clock enters the private `offline_sale_queue`. A retry never replaces the
  original receipt. `/dashboard/held-sales` lets a manager review it on any
  device, confirm the original collector/currency/time and enter an approval
  reason. Approval never restores permission to create new sales on that plan.
- A manager can resolve a pending **cash** receipt without creating a sale at
  `POST /api/pos/recover/resolve`. The session supplies the actor and restaurant;
  the decision records a reason (8–500 characters), original collector,
  collection time, currency and an amount with cent precision. Cash kept becomes
  unclassified cash in the open shift, separate from sales. Cash returned also
  requires a matching recorded withdrawal from that shift. A duplicate links
  exactly one existing cash payment or held cash receipt. No cash collected
  requires zero and no links. The SQL transaction preserves the raw receipt,
  freezes the resolution and answers an identical retry with the same record.
  Resolved receipts leave pending, cannot later be approved and appear alongside
  approvals in history, newest decision first, labelled by disposition with the
  resolver, reason and amount. Card receipts have no resolve action. The form
  reads only the acting restaurant's open-shift withdrawals through the sibling
  route's manager-only GET; SQL rechecks all links under the money lock.
- Intake refuses non-string, non-null whole-order notes/names and money fields
  that are not finite JavaScript numbers in cents (allowing float noise).
  The normalized tip cannot exceed the total; the sum retains its one-cent
  tolerance. Raw receipts remain unchanged. Manager review renders normalized
  lines and charge fields, including legacy formatted amounts, and approval
  drops malformed legacy whole-order notes/names from the resulting order.
- Approved lines keep the till's original prices and combo parts, which are
  what stock gives up even after the promotion has ended. The order, money,
  stock and approval audit commit together, retaining both the collector and
  approving manager. A corrected time also retains the original device time.
  Today's menu stores the difference (`orders.offline_drift`; null when a dish
  is gone). Original MXN/USD remains unchanged, with no conversion or settings
  change. Reports in the current menu currency exclude foreign receipts;
  history, printed receipt, activity log and manager queue show the original.
- Analytics' "Ventas sin conexión" counts current-currency offline sales of the
  last 44 days and lists every one with a difference. The manager queue keeps
  every received exception regardless of age, including approved and resolved history.
- While the device holds unsent sales, it cannot close the shift or sign out:
  they are the only record of money in the drawer. One the server refuses is
  kept with the reason, never thrown away.

New sales are available on every plan with the till. Receiving and approving
held money remain available after that entitlement ends.

## What the browser is allowed to do

A real Content-Security-Policy, written against what the app actually fetches.
The shape of the app made a strict one affordable: scripts are Next's own from
our origin, `next/font` self-hosts the faces, Stripe Checkout is a full-page
redirect rather than an embedded frame — `@stripe/stripe-js` is never imported
— and the only other host the browser talks to is Supabase.

So it is nonce-based, which means it is written in the middleware rather than
in `next.config.ts`: a nonce that is not new on every request is a password an
attacker can read off the page. Setting it on the REQUEST is what lets Next
stamp the same value on its own bootstrap; setting it on the response is what
makes the browser enforce it. `'strict-dynamic'` then trusts that script and
what it loads, and nothing else. No inline script is allowed anywhere; inline
STYLE is, and has to be, because the app styles elements with React's `style`
attribute and a nonce cannot apply to an attribute.

The directive that earns the most is `connect-src`. A script that somehow ran
can reach us and our database and nowhere else — so it has no address to send
anybody's bill to. `base-uri 'none'` is the quiet one: a `<base>` somebody
injected rewrites every relative URL on the page, including the ones that post
money.

**Two things it broke, both worth having found.** The print windows said
`<body onload="window.print()">`, which is an inline handler — the opener does
it now, waiting for the same moment, because printing before the stylesheet
applies puts an 80mm ticket on a Letter page. And `Permissions-Policy` said
`camera=()`, an EMPTY list, which refuses our own page as well: the
scan-to-collect button shipped and could never open a lens. It is `(self)`.

## The visit card

A loyalty card a diner keeps on their phone, stamped by payment or by staff, and
worth the rewards the restaurant chooses, each at a number of visits it chooses
— a reward ladder: 4 visits a coffee, 8 a dessert, 12 a meal. Every paid tier
(`plan_limits.allows_loyalty`): Caja carries it, so the tiers above it must. It knows nobody: a card is a random code, a
visit is a card, a day and the member of staff who scanned it, and a reward is
the step it was, the visits it used and what it said at the time. No name,
email or phone.

- **The code** of a card issued now is 32 hex digits — 128 random bits —
  generated inside Postgres by `loyalty_issue_card` (the route never sends
  one). Cards printed before keep their twelve Crockford base32 characters
  (60 bits, no I, L, O or U, printed as `K7QM-3XW9-TB4R`); both shapes are the
  `loyalty_cards_code_check` constraint and `src/lib/loyalty/code.ts` parses
  them. The QR is a link to `/rewards#c=…`, so a diner can point their own
  camera at their card; old `?c=` links still redirect.
- **Lookup is by digest, writes by id.** `loyalty_cards.credential_digest` is
  HMAC-SHA256 of `loyalty-code|<code>`, keyed with the Vault secret
  `loyalty_credential_key`, which must hold the same text as the app's
  `LOYALTY_CREDENTIAL_KEY` (at least 32 characters); the `loyalty_card_digest`
  trigger fills it on every insert and code change, and a card cannot be
  inserted without the secret. Routes filter by the digest and call the
  `*_by_card` functions (`loyalty_stamp_by_card`, `loyalty_redeem_once_by_card`,
  `loyalty_adjust_by_card`, `attach_loyalty_card_by_card`,
  `set_card_email_by_card`, `loyalty_delete_card_by_card`,
  `loyalty_owner_write_by_card`), each scoped to the restaurant. The by-code
  functions stay in the schema for rollout only; an invariant fails if the app
  calls one. `loyalty_reissue_card(card, restaurant)` gives a card a new code;
  no API role can call it — it is run by hand from the SQL editor after the
  holder is verified.
- **Retained copies are redacted.** `queue_offline_sale` turns a legacy
  `loyaltyCode` into the card's id before storing; `redact_accounting_loyalty`
  strips loyalty fields from accounting copies of held receipts and replaces a
  `card=XXXX` code fragment in activity lines with `redacted=true`. The
  schema's one-time rewrites (digest backfill, held-receipt scrub, log and
  accounting redaction, plaintext `card-email:` limiter buckets) each match
  only rows still holding a credential, so a re-run is a no-op.
  Treat the complete code and its QR as a bearer credential. A loyalty
  attachment, card row ID or last four characters grants no Saldo spending
  authority. This change hardens existing loyalty cards before Saldo funding.
- **Progress is counted, never stored**: visits minus the visits rewards used,
  by `loyalty_progress()`. A counter beside the rows would be a second record.
- **One visit per card per day**, in the restaurant's time zone — a unique key,
  so a double tap, two waiters or a race add nothing. `loyalty_stamp()` locks
  the card and refuses when the program is off or the plan does not include
  loyalty, as well as the route refusing it.
- **A stamp stands on a sale** (review 2026-11-25): `POST /api/loyalty/stamp`
  takes `{ code, saleId }`. A waiter or cashier must name a paid sale;
  `loyalty_stamp_v2` locks it before the card and refuses (409) one that is not
  this restaurant's or not paid (cancelled, written off), was not paid today in
  the restaurant's zone (created today, or a payment of it or its sitting
  today), or already stands behind another card's stamp (the card it carried
  when paid, or `loyalty_visits.order_id`, unique). The till passes the sale it
  just charged; a waiter with no sale is told a manager can stamp. An owner or
  manager may stamp with no sale: an override, logged with `override=no_sale`
  and noted beside the button. `loyalty_stamp()` keeps its signature for the
  rollout.
- **Presented before payment** (owner request, 2026-11-11): front-of-house
  staff (owner, manager, cashier, waiter) may attach a scanned or typed bearer
  code to an unpaid sale or an open sitting through `POST /api/loyalty/attach`.
  Kitchen access is refused. An approved live table membership permits a diner
  to attach the card whose bearer code is saved on their device, only to their
  own sitting; legacy private-order links grant no attachment permission.
  Attachment does not stamp. Removal is conditional on the sale still being
  unpaid or the sitting still being open; a diner can remove only their card.
  Caja previews the card before its sale exists and carries its code in the
  immutable sale request and offline replay. The server resolves it within the
  cashier's restaurant and passes `loyalty_card_id` in the transaction's order
  payload. **Schema integration requirement:** `pos_insert_order` must persist
  that field before settlement; the application change alone cannot make Caja
  stamp. The schema owner supplies and verifies that writer extension.
- **Payment stamps automatically:** `stamp_loyalty_on_payment` records the
  restaurant-local day's visit with actor `payment` on an insert already paid
  or a false-to-true payment transition. Cancelled sales never stamp. An order's
  card takes precedence over its sitting's card; both must belong to the same
  restaurant. The program and plan are checked again in SQL and the existing
  card/day uniqueness keeps two payments on the same day at one visit.
- **The card on the bill and ticket:** Caja, the table collection dialog reached
  from Bills or the waiter pad, and the diner's bill offer attachment only when
  the server confirms the program, tier and target are open. A diner sees the
  saved-device action only with a valid saved code and a current sitting.
  Paying controls are disabled while attachment is in flight. Paid receipts
  (email, staff print, Caja and split payment copies) read confirmed standing,
  name the next unredeemed ladder reward and print only the code's last four
  characters. Earned rewards ask for handover on the next visit. Multiple orders
  with one card print it once. Paper loyalty lines wrap at the ticket's 48
  columns. Unpaid bill copies do not claim a visit; offline paper labels the
  card's visit as pending confirmation, never incrementing a cached counter.
  Replaying collected cash still works after a card is deleted or switched off;
  SQL decides whether the replay can stamp at that time.
- **The ladder** is one to four steps `{visits, reward}`, strictly increasing,
  2 to 50 visits and a reward of up to 80 characters each
  (`loyalty_programs.steps`). The last step's visits are the round, and are
  also the program's `goal`; its reward is `reward`. `checkProgram()` in
  `src/lib/loyalty/ladder.ts` checks a ladder for the form and the route alike,
  and `loyalty_steps_ok()` is the check constraint that finally refuses one —
  out of order, out of bounds, too many, a blank reward, or a goal that is not
  the last step. A program saved before the ladder is a ladder of one: its goal
  and its reward. A program switched off may have no reward yet, and then has
  no ladder, so no card can be made from it.
- **Rewards are redeemed in order, once per round.** The next reward is the
  lowest step not redeemed in the card's current round (`round_no`, carried on
  each redemption, so "this round" is an equality and not a guess from times).
  A step in the middle spends no visits; the last step spends the round's
  visits, closes the round and carries the rest over. A diner at 12 who skipped
  the coffee is offered the coffee first: nothing earned is lost.
- **A card keeps its own ladder.** A card snapshots the program's steps when it
  is made and again when a round closes (`loyalty_cards.steps`, with `goal` the
  last step), so editing the program never moves a finish line a diner is
  walking towards. `/rewards` says so: rewards the program has that the card
  does not yet are listed as the next round's, and a card whose own ladder
  moved on after its diner last saved the picture of it (`ladder_at` after
  `saved_at`) asks for the picture to be saved again. Only the phone holding
  the card's key records a save or sees its masked ticket address; a copied
  code still shows the card. The page links back to
  the menu the diner came from (`back`, accepted only as `/r/…`) or to the
  card's restaurant, and shows the card's shape while it looks it up.
- **A reward is spent once**, under the same card lock, by
  `loyalty_redeem_once()`. Both staff screens send the displayed `round` and
  `step` with a retry key saved on the device before sending. A repeat returns
  the original answer saved on the redemption; another key for an old round
  asks staff to look up the card again. This also protects the final step when
  banked visits have already earned the next round's reward. A step already
  redeemed in the current round answers "already redeemed". The original
  `loyalty_redeem()` stays available during rollout. Stamp undo still uses the
  same lock and redemption history. A reward already earned is honoured after
  the program is switched off or the plan changes — the diner did their part.
- **Server only.** The four tables and the functions are revoked from every
  browser key; staff and diners reach them through routes that check who is
  asking.

**Built to become a Wallet pass.** Today the card is an image the diner saves.
Everything a card shows is decided once, by `cardFace()` in
`src/lib/loyalty/face.ts` — name, mark, progress, printed code and QR payload —
and each way of showing a card draws from that. An Apple Wallet pass or a Google
Wallet object is one more way of drawing it: its serial is the card's id, its
barcode is the same link, its progress is the same count. Nothing the scanner,
the rewards page or the visits already earned depend on changes.

**`/rewards`** is where a diner checks a card: they type the printed code, or
their camera opens the card's QR link with it filled in. It shows the visits,
what is left and for what, every reward on the ladder and whether it is
redeemed, ready or how far off (`LadderSteps`, the same list the staff see), the
last visit and the rewards spent — what the card
itself would show, without staff identities or the card's row ID. Lookup has
a room-sized rate limit. Owner writes have a separate room budget and a per-card
budget after verifying the owner's cookie; a failed limiter refuses the request.
A short-lived, HttpOnly view handle lets the browser reopen the same card on
refresh or Back. The device's “My card” uses a longer-lived HttpOnly handle.
Browser storage remembers only that a device card was saved. Legacy saved
codes are exchanged for the handle when the diner next opens them.

New images, replacements and in-app links carry the credential in a fragment.
Legacy printed links keep working through a browser-bound redirect; their first
request still carries the old query at the hosting edge. Before lookup the
browser clears the credential from the current history entry. Rewards and
loyalty routes use `Cache-Control: private, no-store` and
`Referrer-Policy: no-referrer`. The rewards page is `noindex`.

Staff card and email lookups send the presented code in a JSON body. The server
resolves it by keyed digest and sends card IDs to the database writers. The till
retains a restaurant-scoped attachment that cannot redeem rewards. Recovery
keeps the same sale reference, and queue responses and accounting copies omit
the loyalty attachment. Routine screens, receipts and audit events use a label
derived from the card's independent row ID. Card issuance uses 128 random bits.
Before funding, verify redaction in the hosting and database logs and drains, and
reissue any card whose previous exposure cannot be ruled out.

**"Sellar tarjeta"** is the staff side, on Cuentas and at the till, for the
owner, a manager, a waiter or a cashier — never the kitchen. One dialog: the
back camera (native `BarcodeDetector`, jsQR on iPad Safari, the same
`useQrCamera` the bill scanner uses) or the code typed off the card, then what
the card says now and, when its reward is ready, the button that spends it.
`POST /api/loyalty/stamp` and `/redeem` check the role, the plan and the
program, and every stamp and redemption goes in the activity log with who made
it — a stamp without a sale behind it is how this would be abused, and the log
is where an owner sees it. The button appears only where `loyaltyOn()` says a
stamp would be taken: the plan has it and the program is on. Stamping and
redeeming are never queued offline — a stamp replayed on reconnect is a second
visit. `pnpm attack` judges it by rows: another restaurant's card gains
nothing, the kitchen adds nothing, three scans at once make one visit, and a
reward spent twice at once is spent once; on a ladder, one reward pressed twice
at once spends that reward and not the next, and a later reward pressed out of
order spends nothing.

**Lealtad** (`/dashboard/loyalty`) is the owner's and the managers' — on a
tier without the card it names the tier that has it. A banner says first
whether the card is on and what that means: off, diners are not offered it and
the team cannot stamp (the state every restaurant starts in, and one that
looked broken while nothing said so); on, where diners get it and where the
team stamps it. The program: switched on, and the rewards, one row each — the
visits it takes and what it is, added and removed up to four, sorted by visits
when saved — every one written before the card can be switched on, since a card
that promises nothing is not one; notes say each reward is redeemed once a
round in order, the last one ends the round, extra visits carry over and the
card never resets. The card as a diner gets it, drawn
from a sample code. Any card looked up by its code, typed or read with the
camera, with every visit, who stamped it and the rewards it spent — the page
where a stamp with nothing sold behind it shows up — stamped right there while
the card is on, and a reward already earned redeemed right there even while it
is paused, since the diner's page promises exactly that and this is the one
screen where a paused card can still be found. A manager can take back a stamp given today,
and nothing older — and not today's either once a reward has been spent after
it: the record a reward was earned on is not rewritten after the fact.
`loyalty_unstamp()` decides it under the card's lock, like the stamp and the
redemption, and the lookup offers the undo only where it would be taken.
Saving, pausing and taking back a stamp all go in the activity log.

**The offer.** Once a diner's order is paid — on the tracker, or on the menu
at the moment the money is settled, by card or in cash to the waiter, the same
moment the receipt is offered and never on top of it — a restaurant running the
card offers "Junta visitas": every reward and the visits it takes, and that the
card is an image with no sign-up, no name and no email. "Crear mi tarjeta" makes one
(`POST /api/loyalty/card`, refused where `loyaltyOn()` says no — the menu asks
the same function before offering it) and hands over the picture; "No volver a
preguntar" and a card already made are both remembered in that browser
(`tt-loyalty:<restaurant>`), so the offer is made once per phone and again only
if the phone forgets.

**Only from inside the restaurant.** The route is public — a card names nobody
— but it takes a visit pass, not just the restaurant's id, which is printed on
every QR and let anybody fill a program with cards nobody carries. The server
hands the pass to the page as it renders it (`src/lib/loyalty/pass.ts`): a
table's menu gets one for that table, an order's tracker one for that order,
the counter menu one for the counter. It is signed with the secret key for
that restaurant and lasts one sitting (`OPEN_BILL_HOURS`). One pass makes one
card. A table or an order makes at most a party's worth in a sitting
(`MAX_SHARES`), the counter 120 an hour, and one address the room's
(`PHONES_PER_ADDRESS` in ten minutes) — the old five a minute refused the sixth
diner to pay in the same minute on the restaurant's Wi-Fi. The phone's own
identifier is not used to tell phones apart: the phone chooses it, so it would
bound nothing, and the privacy notice gives it one use.

**From the menu, any time.** The menu's header carries a "Tarjeta de visitas"
row under the service buttons — every reward in order, the nearest first, one
line on a phone —
wherever the offer would be made. A phone that has not made a card opens the
same offer in a sheet, without "no volver a preguntar", since the diner asked;
a phone that has one goes to its card on `/rewards`. So a diner who wants the
card before ordering, or said "ahora no" and changed their mind, has a way to
it. The page asks `menuShowsLoyalty()` — the menu's own question — before the
menu streams, so the skeleton holds the row and the list does not jump.

**The card** is drawn on the phone, not the server — 1080 × 1350, the
restaurant's mark and name on the accent, a line per reward, the QR (smaller as
the ladder grows, never under the rewards), the code in groups of four — because the phone has the emoji a restaurant uses as
its mark and a server has no emoji font. The QR library stays on the server:
`POST /api/loyalty/card` and `POST /api/rewards` send the QR as a grid of modules
(`qrGrid()`) and the canvas paints the squares. `/rewards` can draw the card
again for a diner who lost the picture. Deleting a card with its visits and
rewards requires the printed code and the phone's deletion key. Card creation
sets per-card HttpOnly cookies whose names use a hash of the card code, and
stores the deletion key's SHA-256 hash on the card. A valid legacy owner
cookie is migrated on lookup or save. Saving the picture again renews the
owner cookies when the key matches the card. Guests with an
older card or without the key can ask the restaurant to delete it. An owner or
manager can delete a card of their own restaurant from the dashboard card
lookup, which records the deletion in the activity log in the same transaction.

The privacy notice says what the card keeps (a random code, the days it was
stamped and by whom, the rewards spent), what the phone keeps, for how long,
and that the diner can delete it; the terms say the rewards are the
restaurant's to honour, redeemed in order once per round, that a card keeps the
rewards its round started with, and that an earned reward is honoured after a
pause or a change of plan. Terms version 2026-09-23, and the PDFs regenerated
from the same text.

**Analytics** shows the card over the same period as the charts, for a
restaurant that runs one: cards made, visits stamped, cards that came back
(stamped on two or more days in the period — the thing the card exists to
cause), rewards spent, and the stamps each person gave, most first, which is
where a stamp with nothing sold behind it would show. Counted by
`loyaltyStats()` from the rows, read with the secret key like the corte.

### Wallet passes (built 2026-12-10, off until configured)

"Agregar a Apple Wallet" / "Agregar a Google Wallet" beside the card's picture
on `/rewards`. Built and shipped dark: the owner turns it on by adding the
accounts' credentials (`docs/wallet-setup.md`). Two gates, both required:

- **Credentials** (`src/lib/loyalty/wallet/config.ts`). Apple needs
  `APPLE_TEAM_ID`, `APPLE_PASS_TYPE_ID`, `APPLE_PASS_P12` (base64 .p12),
  `APPLE_PASS_P12_PASSWORD`, `APPLE_WWDR_PEM` (PEM or base64) and
  `WALLET_TOKEN_SECRET` (32+ characters); Google needs
  `GOOGLE_WALLET_ISSUER_ID` and `GOOGLE_WALLET_SA_JSON` (JSON or base64).
  A wallet with any of its variables missing is unconfigured: no button, no
  Lealtad switch, and every one of its routes answers 404 before reading the
  database. Asked without the database, so an unconfigured deployment never
  reads the new column.
- **The restaurant**: a plan with the visit card, the program running, and
  Lealtad's "Tarjeta en Wallet" switch (`loyalty_programs.wallet_enabled`,
  default false; `POST /api/loyalty/wallet`, owner or manager). The switch is
  shown only when a wallet is configured and a program exists.

iPhones see Apple, Android sees Google, a computer both. The image stays.

**The pass** is another drawer of `cardFace()`: visits `n / goal`, the next
reward, the card's label (`cardLabel`), the ladder and a privacy line on the
back. The serial is the card's row id. The barcode carries the same
`/rewards#c=<code>` link as the printed card, so every scanner keeps working;
the code is in the barcode payload and nowhere else — not in visible text
(Apple `altText` and Google `alternateText` are the label), not in a URL, not
in a log or an error body. The wallet routes find the card by its HttpOnly
handle (`?view=` with the rewards page's view cookie, or `?device=`), never by
a code; a failure while configured sends a navigating phone back to
`/rewards?wallet=failed`.

- **Apple** (`GET /api/rewards/wallet/apple`): a storeCard `.pkpass` — pass.json,
  the app icon as icon and logo, manifest.json of SHA-1s and a detached
  PKCS#7 signature with the Pass Type ID certificate plus the WWDR
  intermediate (`node-forge`, BSD-3-Clause; the zip is a stored-only writer
  in `zip.ts`). `webServiceURL` is `<site>/api/passkit`; the web service is
  `/api/passkit/v1/devices/{device}/registrations/{passType}[/{serial}]`
  (POST register, DELETE unregister, GET serials updated since a tag),
  `/api/passkit/v1/passes/{passType}/{serial}` (latest pass) and
  `/api/passkit/v1/log`. The authentication token is stable across re-adds of
  the same code; only its SHA-256 is stored (see below).
- **Google** (`GET /api/rewards/wallet/google`): the service account writes
  the restaurant's loyalty class (`<issuer>.tabletap-r-<restaurant>`) and the
  card's object (`<issuer>.tabletap-c-<card>-g<generation>`) first, then
  redirects to the save link, whose JWT names the object by id only and
  expires five minutes after it is made (`iat`, `exp`): the redirect lands in
  browser history.

**A new code revokes every wallet copy.** The Apple token is
HMAC(`WALLET_TOKEN_SECRET`, card id + `credential_digest`), so it belongs to
one code generation; every pass fetch and registration recomputes it from the
card's current digest and compares the stored hash too. On any code change
(`loyalty_reissue_card`, the remedy for a stolen code) the
`wallet_pass_touch` trigger calls `wallet_pass_revoke_v1`: the card's
`wallet_registrations` are deleted, `apple_token_hash` is cleared (old passes
get 401 and are never pushed again), the current generation is queued in
`google_retired`, and `generation` moves on. The hook then rewrites each
retired Google object as `INACTIVE` with no barcode; the new code is written
to no existing copy — the diner adds the card again. `wallet_pass_issue_v1`
takes the digest the route read and refuses a stale one.

**The switch is not a revocation.** Turning "Tarjeta en Wallet" off (or losing
the plan) hides the button and refuses new passes, but passes already in
phones keep updating while the wallet is configured: the card is still
valid. To cut off one card, reissue its code. The serials list
(`GET …/registrations/{passType}`) carries no token, per Apple's spec, so it
is rate limited per address and per device library id.

**Updates.** `wallet_passes` (one row per card ever added: Apple token hash,
whether a Google object exists, locale, `changed_at`, `pushed_at`) and
`wallet_registrations` (device id, APNs push token; at most ten per pass) are
server-only, RLS on, deleted with the card and the restaurant. Triggers on
`loyalty_visits`, `loyalty_redemptions`, `loyalty_adjustments` and
`loyalty_cards` (code, goal, steps, round) move `changed_at` and clear
`pushed_at` in the same transaction, whatever path made the change.
`walletCardChanged()` — called after a stamp, a redemption, an adjustment and
a stamp taken back — pushes that card and up to ten other pending passes of
the restaurant, after the response: an empty APNs push per device (certificate
auth with the Pass Type ID certificate, topic = Pass Type ID; 410 forgets the
device) and a PUT of the Google object. Unconfigured it returns before any
query; a failed push is logged and never fails the stamp. A stamp made by a
payment or a code reissued from the SQL editor is marked pending and pushed
with the restaurant's next staff change (a scheduled flush is not wired yet);
a reissue needs no push to be safe, since the revocation happens in SQL.

Functions: `wallet_pass_issue_v1`, `wallet_register_device_v1`,
`wallet_unregister_device_v1`, `wallet_updated_serials_v1`,
`wallet_pass_revoke_v1`, and the trigger helpers `wallet_pass_touch_v1` /
`_child_v1` / `_card_v1`; contracts in
`scripts/sql-contracts/wallet.mjs`.

## Debt currency and reviewed collections (S21)

An existing debt keeps each order's saved currency after a menu currency change.
Diner bills, staff collection, account statements, printed/emailed copies and
confirmations show separate currency balances and let each currency be paid
separately. A mixed bill cannot be divided into one card-payment scope. A new
account charge must match its outstanding debt currency: collect that debt
first or take cash/card for the new order. No exchange rate or second credit
ceiling is invented.

The partial calculator and server share `applyPayment`. An excessive tip must
be corrected before collection; it is never silently reduced. The screen sends
the balance it reviewed. Full and partial table collection compare that balance
inside the restaurant money transaction; a changed balance refuses all writes,
shows the new balance and asks staff to check the customer's cash and change.
A retry returns the saved receipt, whose actual amount and tip supply the
confirmation. Closing orders also verifies that their live remainder is covered.

## Customer accounts

Managers and owners can remove an account's saved email in its dialog. The
statement code holder can also remove it after confirmation. Both use the same
rate-limited route, scoped to the account's restaurant, and record the change
in activity without retaining the address. A statement email is sent only to
an address typed for that single message, independently of the saved address.

A customer the restaurant trusts can take food now and pay later, all at once
("cuenta abierta", a tab). It is credit the restaurant extends, so the rules
lean on who is trusted with what:

- **Paid tiers only** (`allows_open_accounts`: Caja, Servicio, Casa, Grupo),
  and only for the people who take money (`KEEPS_ACCOUNTS`: everyone but the
  kitchen). Opening one and charging one are plan-gated; collecting one is
  not, and neither is its page: an account opened on a paid tier still owes
  after a move down, and money owed is always collectable.
- **A ceiling on every account**, set by whoever opens it
  (`customer_accounts.credit_limit`), in the currency the form named
  (`credit_currency`, sent with the request). Only a manager or owner moves it,
  never below what is already owed, and every change is logged.
  `account_set_limit_v1` stores a new ceiling only in the currency the account
  owes in, or the restaurant's when it owes nothing; a screen that showed
  another currency reviews again. A legacy ceiling with no currency and no
  charge history is refused on the next charge (`account_charge_v3`,
  `ring_pos_account_v3`) until a manager saves it again: it never inherits the
  menu's current currency.
- **Account boundaries are checked at the write too.** Table discounts,
  write-offs and their approval requests exclude account orders, even when an
  order kept its table ID. Waived orders never enter account balances or
  collections. Statements page all orders by unique ID; a failed page fails
  the statement. Closing or changing the ceiling uses `account_change()` under
  the same account lock as a charge, and rechecks the debt before writing.
- **Only the staff charge an account.** The customer asks; the waiter (from
  the bills board's collect dialog, "Cargar a una cuenta de cliente") or the
  cashier (at the till, "A cuenta") picks the account and confirms — that
  second press is the approval, logged with who, whose account and how much.
  `account_charge()` does it under the account's row lock, so two charges at
  once cannot pass the ceiling together, and refuses a bill that changed since
  it was shown, one partly collected or being divided, and one a card checkout
  is open on. A till sale refused by the account is deleted with its stock
  given back.
- **An order on an account is delivered and not paid**: `paid` false,
  `account_id` set, `charged_by`/`charged_at` recorded. Every reader of what a
  table owes leaves these out (`.is("account_id", null)`, and the two sitting
  functions in SQL), or a table would be billed for food an account already
  owes; an invariant fails on a reader that forgets. A table whose whole bill
  goes on an account closes with `close_reason = 'account'`. The board shows
  "En cuenta", not "No pagado".
- **Paid whole, any day.** In person: the Accounts page (or the customer's QR,
  scanned there) → "Cobrar", with the same tip chips as the cart, cash or
  card, through `account_settle_reviewed_v1()` — one payment row with
  `account_id` for the whole balance, the tip on the latest order, the orders
  marked paid. The request must carry a nonblank `ref` (one per review, kept
  across retries) and the unpaid order ids the screen showed: a retried tap is
  answered as the same payment, and the same total over different orders is
  refused (`orders_changed`). Online: the statement's "Pagar en
  línea" opens `account_checkout_open()`, which snapshots exactly the orders
  owed and holds that debt against another collection until Stripe confirms
  expiry or its verified webhook records payment. The hold names its checkout
  with `checkout_id`; only that checkout's settlement
  or release can clear it. Settlement locks orders before summing what is owed.
  A cancellation rechecks its planned paid state and hold under account/order
  locks; a 409 makes the dialog fetch and confirm a fresh plan. Stripe's
  webhook settles that checkout with `account_checkout_settle()` (once, and a
  failure throws so Stripe retries), and an abandoned session lifts the hold
  through `account_checkout_release()` — only the named open checkout's, so
  an expiry Stripe delivers late cannot lift a newer checkout's hold. Neither
  an old `checkout_until` nor a missing session ID proves that a page expired.
  New food can still go onto an account while an older frozen checkout is
  unresolved. A duplicate card payment for food the till collected before
  this protection shipped is not booked against that food: what it paid twice is
  a refund due (`refunds_due.account_name`), shown in Cuentas abiertas and
  announced on the bell, exactly like a card payment on a settled table.
- **The statement** is `/cuenta/<code>`: a random twelve-character code (the
  visit card's alphabet) on a QR. Holding it shows the customer's name, what
  is owed day by day with times and dishes, and earlier payments, and lets
  them pay; nothing else — no ceiling, no email, no staff names. Staff can
  issue a new code. It prints, and emails the statement when mail is
  configured (the typed address is used once, never stored). The menu has a
  scan button beside the search that reads TableTap's own codes — a
  statement, a visit card, a table — and follows only paths in this app.
- **The corte** counts account money where it lands: a collection in person
  is in that person's drawer, one online is online. Underneath it shows what
  went on accounts today and what customers still owe across all accounts,
  because the corte closes the night, not anybody's account.
  Outstanding debt and monetary activity use the report's currency. New
  monetary log entries carry the original orders' currency when their whole
  scope agrees; mixed or unverifiable entries are excluded from money totals
  and called out for review in the activity log. Refund-only, write-off-only,
  and debt-only days remain visible and printable, including negative online
  and drawer balances.
- **`pnpm money`** reconciles each account's paid orders against its
  payments, and the drawer check reads account collections too.

## What is checked, and how

`pnpm test` `api` `rls` `roles` `smoke` `layout` `promises` `money` `attack`,
plus `dialogs` when a dialog, a shared component or the stylesheet moves.

The two that guard the money are `money` and `attack`. `money` reconciles the
ledger against `orders.paid` — two records of one fact, which is the shape of
every bug this app has had — and now fails in both directions: a sitting with
less money against it than it owed, and a sitting with more, which is the one
that flatters the takings and nothing checked before.

`attack` asks what somebody who IS signed in can do that they should not, and
judges every case on EFFECT rather than on the absence of an error: the ledger
is counted before and after with the secret key. A write RLS filters to zero
rows returns no error at all, and reading that as "allowed" once reported four
tables as wide open that were all fine.

The dev database is a small Supabase project with a disk I/O budget, and the
gates are what spends it. Two things keep them inside it. The build the gate
runner serves sets `NEXT_PUBLIC_GATE_LIVE_UPDATES=off`, so its screens do not
subscribe to realtime (`src/lib/supabase/live-updates.ts`): realtime's poll of
the change stream for the gate browsers was the database's largest consumer,
no browser gate waits for a live update, and `pnpm rls` asks the socket its
questions directly. `next.config.ts` refuses that setting on Vercel, so a
deployed build always subscribes. And `pnpm db:mock` writes the demo's ~300
closed sittings in two statements rather than two per sitting.

The third is to not spend it at all. On every pull request
`.github/workflows/gates.yml` runs `api`, `money`, `attack`, `rls`, `roles`
and `smoke` on GitHub's runners, one job each, and `layout`, `promises` and
`dialogs` on the pages `scripts/gate-plan.mjs` says the change reaches (the
core screens — orders, bills, POS, accounts, settings, the diner menu — when
it reaches everything; `scripts/gate-scope-ci.mjs`). Each job starts its own
throwaway Supabase with the CLI (`ci/supabase/config.toml`), builds it with
`pnpm db:create`, `db:seed` and `db:mock` from `supabase/schema.sql`, and
serves the run's one production build against it (built once by a `build` job
and shared as an artifact; each job checks the build inlined its own stack's
URL and key). `scripts/ci-env.mjs` writes the only env
file the gates read, refuses to run off GitHub Actions or over an existing
file, and refuses any API or database address that is not the runner's
loopback, so CI cannot reach the dev or production projects. Login passwords
are made per job. The CSP names that loopback origin only when the build
points at one (`loopbackDatabase` in `src/lib/csp.ts`); a deployed build's
policy is unchanged. Stripe is the one outside service: with the
`STRIPE_TEST_SECRET` repository secret (a test key) it is used; without it,
`GATE_NO_STRIPE=1` and the cases that need Stripe print
`skipped: no STRIPE_TEST_SECRET` by name and are counted in the job summary —
never passed.

Every check plants what it needs rather than depending on what the demo data
happens to hold, and removes it afterwards. A check that finds nothing to
attack passes without asking anything — the RLS sweep did exactly that on twelve
of twenty-one tables — and test litter comes back later disguised as a product
bug. Two money cases were written, passed on the day, and were asking nothing:
no restaurant in the development database has a Stripe account, so the routes
they probed refused them at the door long before the question they existed to
ask. Before believing a green check, ask what the FIRST refusal on that path is
and whether the case gets past it.

## Stack

Next.js 15 (App Router) · Supabase (Postgres, Auth, Realtime, RLS) · Stripe
Connect · TypeScript · pnpm · Node 22. Deployed on Vercel. Email/password auth
for staff, invitations for the team.

The production database is in Supabase's `us-west-2` (Oregon), and `vercel.json`
pins every server function to `pdx1` (Portland) beside it. Vercel's default,
`iad1`, put a cross-country round trip under every database read: the table
menu reads six to eight times in a row, took 1–2 s when quiet, and was the first
page to time out under load. Moving either one means moving the other in the
same change; an invariant test holds the pin.

## The diner menu is built once per restaurant, for at most 30 seconds

Every diner of a restaurant asks the same restaurant-wide questions: its menus,
sections, dishes, extras, promotions, dietary tags, ratings and visit-card
program. `src/lib/public-menu-cache.ts` answers them once per restaurant for at
most 30 seconds (`PUBLIC_MENU_TTL`) under the tag `public-menu:<restaurant id>`,
read with no visitor session so every diner gets the same, public answer. A
table visit went from about 19 database calls to 3 (the plan, the table and the
sitting stay live). What depends on the clock or the visitor is never cached:
which menus are open now, which promotions are in force now, the plan and its
trial, the table, the sitting, membership and the visit-card pass.

Staff see their edits at once. Every server route that changes something a
diner sees clears the restaurant's tag (held by
`invariants/public-menu-cache.spec.ts`), and the menu editor, which saves from
the browser, calls `/api/menu/refresh` after each save (held by the same file).
A sale that takes the last portion clears it too. Anything else catches up
within the 30 seconds, and checkout still refuses a dish that is gone.

Only Vercel production turns it on (`PUBLIC_MENU_CACHE=1` forces it on, `0`
off): the dev gates change restaurant state with direct database writes, and a
cached page would show the old state for 30 seconds and fail them for the wrong
reason.

## Still open

Not code — the things only the business can do: registering the two Stripe
webhook endpoints, live Stripe keys, a published contact address for privacy
requests, razón social / RFC / domicilio, a lawyer's read of the legal text, and
a mail provider for receipts and staff invitations.

`docs/before-launch.md` is the checked list, with what each one breaks while it
is missing and how to prove it works once it is done.

### Retrying checkout, stock returns and subscription events

Every new diner, waiter and counter order marks `stock_managed`, including
orders whose plan does not reserve inventory. When stock is taken, the
four-argument `reserve_stock` writes a `stock_reservations` row in the same
transaction as the decrement. Its demand contains only items actually counted,
with their quantities and tracking epochs. The order owns that reservation.
Changing plan afterwards does not change what is returned; restarting tracking
by switching it off and on starts a new epoch and does not receive older stock.

Cancellation and deletion return the reservation within the order transaction.
A failed return rolls the order change back. Expiring a pending checkout also
removes its unconfirmed coupon redemption and returns its use in that same
transaction. Repeating either operation cannot return anything twice. Deleting
an order removes its returned reservation; cancelled orders keep theirs.

A request that dies before inserting an order leaves a durable orphan instead
of an invisible decrement. `pnpm money` reports orphan reservations older than
one hour and fails while any remain. `pnpm db:recover-stock` returns up to 100,
one transaction each; append `--prod` only to recover production. Recovery locks
and rechecks ownership, skips every reservation with an order, and rejects a
late insert that tries to use a returned reservation. It is an explicit
operational repair, not a scheduled worker. Run `money` again after recovery. It also reports pending checkouts holding
stock for over an hour; those require verifying Stripe and retrying expiry,
not an automatic handback that could race a real payment.

Orders from older deployments lack a historical reservation. They retain the
former plan/current-tracking calculation for compatibility, now inside the
atomic cancellation/expiry operation. This cannot reconstruct tracking or plan
changes that happened before reservation records existed. New orders never use
that approximation. The original three-argument reserve/release functions stay
available while older workers finish during deployment.

A split payment retry resumes fees, additional orders and closing the bill even
if its share was already recorded. Database failures propagate to the webhook
so Stripe retries. Subscription events fetch Stripe's current subscription,
ignore a replaced older contract, and compare `subscription_sync_revision`
before writing. A competing update causes a fresh read; an exhausted retry or
failed read/write is not acknowledged as successful. Every other writer of a
restaurant's plan follows the same rule: the platform admin's plan move and
the end of an expired trial write only over the revision they read, and bump
it. A move that loses answers 409 and changes nothing; a trial ending that
loses reads the plan again, and a trial is never ended for a restaurant
Stripe already bills.


### One restaurant, one billing contract

Owner subscription checkout, cancellation and platform deletion share a
service-only claim in `restaurant_billing_operations`. Its durable Stripe IDs
survive restaurant deletion. A claim older than 15 minutes can be taken over
only after listing Stripe's open Checkout sessions and non-final subscriptions,
including customers lost before their local save, and recording all recovered
IDs under a token/expiry compare-and-swap. Every write checks its token again.
See [billing recovery](billing-reconciliation.md).

Setup reuses a pending checkout for the requested tier and expires a previous
tier's open link before replacing it. Existing active/trialing contracts change
their existing item with immediate prorations; a refused payment leaves the
old contract and entitlement. An unsettled contract offers its invoice or the
billing portal. Subscription prices are monthly MXN, independent of the menu
currency. A configured Stripe Price must match that currency and interval.

An active or trialing first subscription activates its tier. Failed first
payments preserve local entitlements and the trial deadline without linking an
unpaid contract or claiming a founding place. Linked renewals retain their
existing grace behavior. Sync stores cancellation dates and billing prices
under the same revision guard as the plan, clearing obsolete values. The
cancel/resume API goes through that same sync.

Platform deletion expires open subscription checkouts, cancels live contracts
immediately, and confirms termination before deleting staff or the restaurant.
It retains a durable intent and Stripe IDs for retries. Unknown billing state
preserves local data. Owner cancellation still keeps the paid period.

### Payment coverage and order returns (October 2026)

A receipt is immutable money received. `payment_allocations` records exactly
which orders it covers, in integer cents, with proportional principal and a
stable largest-remainder tie break `(created_at, id)`. Existing order tip
anchors are preserved: the receipt's tip follows its recorded order tip
entitlement rather than being redistributed on cancellation. Frozen split
order ids and account-checkout order ids prevent later rounds joining an old
payment. Every sitting in one collection and its tip commit together through
`collect_on_sittings_v1`, which keeps `collect_on_sitting_v2` as the compatible
sitting writer. References follow sitting ids; retries subtract receipts already
recorded from the original collection amount and do not add its tip again.
A settled order must have retained coverage; a concurrent partial collection
invalidates a stale full collection. Stripe charges arriving after another
collection record only remaining coverage and preserve the excess in refunds due.

Cancellation commits an immutable `order_adjustments` record and reserves
`refund_allocations` under a restaurant financial lock before contacting a
provider. `refund_operations` distinguishes pending, processing, succeeded,
failed and attribution-review obligations. Pending or uncertain returns cannot
be spent on another order. Stripe retries reuse a durable `refund_attempts`
request and account, and recover expired idempotency keys through metadata;
a confirmed failed attempt permits a separately keyed retry. Only provider
success completes an online return. A manager explicitly confirms money
actually returned in cash or on the restaurant's terminal. The original
collector and confirming manager are separately recorded. The corte and shifts
subtract completed typed returns, terminal deposits use confirmed terminal
returns, and account statements show return status. Activity text is not the
source of these financial amounts. Platform-fee returns use Stripe's verified
cumulative fee refund rather than a per-return estimate.

Historical receipts are preserved. An explicit order link can be backfilled;
pooled history remains unresolved and blocks another collection until a manager
uses the original receipt to attribute it from Bills. A manager attribution is
labelled estimated. Historical Stripe account provenance is never inferred from
today's connected account. The money check reconciles allocation and return
capacity and lists unresolved history or outstanding returns as exceptions,
without calling them a clean reconciliation. No schema reapplication creates
new receipts for old paid flags.

The backfill runs from the money writers under the restaurant's money lock. A
bill coverage read (`order_coverage`) runs it only when
`payment_allocations_need_backfill` finds something for it to do: a receipt
still at allocation version 0 or a retryable overlap receipt, or a cancelled
order whose legacy money has no cancel record, an unreturned allocation, or a
return still in historical review. A historical card return records that it
needs provider evidence, stays in the money review list and is not retried on
every bill read. Otherwise the read takes no lock and writes nothing, and
returns the same numbers.

#### Schema-first deployment and enforcement switch

Deploying this schema does not switch existing instances to the allocation
rules. Every deployed d7a0729 financial RPC retains its original body and
behavior, with the restaurant financial lock added before its other locks.
The legacy insert trigger captures a receipt's contemporaneous scope, currency
and account but leaves `allocation_version = 0`; allocation, paid coverage and
order-adjustment enforcement must not reject those callers. The retired receipt
initializer remains retired: reapplying the schema never invents receipts.

The new app explicitly calls the `_v2` financial RPCs, including till/offline,
account, split, collection, approval and settlement paths. These set the
transaction-local `tabletap.allocation_writer = v1`, reconcile overlap receipts
under the same restaurant lock, and enable strict receipt precision/scope,
retained coverage, separate principal/tip capacity, and protected order changes.
Cancellation uses `prepare_order_refund` and `cancel_order_v2`, reserving its
return obligations before a provider call. Strict checks are gated by the
writer marker, not by the mere existence of old allocations. Keep legacy RPCs
available while old instances drain; retiring them needs a separate cutover.

Receipt snapshots prevent later dishes joining an overlap payment. Receipts
that cannot yet reconcile (including an old app's tip update still in flight)
remain unresolved and retry against their frozen scope on the next locked
read. Pooled history without snapshots needs the original receipt, an explicit
currency and manager evidence. Historical cancelled orders remain eligible.
Uniquely evidenced old manual returns are imported with `historical_log_id`;
log-based sums and trails exclude their typed duplicate. Unknown return
provenance remains an explicit review item: use original payment evidence to
attribute it, then confirm an actual manual return; verify historical Stripe
returns in the original provider account rather than guessing its identity.
`breakdown_unknown` is allowed only for history and preserves the receipt's
original amounts; money checks report that exception separately.

Customer refund completion commits before fee reconciliation. The customer's
completion time is unchanged by later fee recovery. `fee_reconciled_at` is set
only by a verified cumulative provider fee read; until then the month's ceiling
conservatively counts the fee as retained. Opening Bills schedules completed-order fee recovery after the response
(the returns list Pedidos polls every 15 s does not; the recover cron drains the fee queue),
so provider delays cannot block collection. Duplicate-charge refunds use immutable numbered
`refund_due_attempts`, preserving unknown outcomes and separately keying only
confirmed terminal failures. Managers can keep returning money while fee work
is unavailable.

The attribution RPC signature changes from four arguments to seven (the extra
currency, evidence and historical-breakdown arguments have defaults); schema.sql
drops the four-argument definition before creating it. Main never calls that
new-manager-workflow RPC. Existing deployed financial signatures stay available.
The production delta is generated from the canonical provenance block plus
every changed existing function, without applying it. Before release Claude
must repeat main's api/money/attack/smoke window run against the delta, verify
refund and fee recovery, and run the full new-code gate, including allocation
and split probes. Local Vitest SQL source contracts complement those checks;
they do not establish PostgreSQL execution or concurrency correctness.


## Diner card checkout provenance (S4)

A diner Checkout Session becomes trusted only when Stripe's verified Connect
signature and our durable `diner_checkouts` row agree. A connected restaurant
owner can create sessions on their own account and choose their metadata, so
metadata alone never authorizes settlement or expiry cleanup.

Every pay-now order, bill, split share and account checkout saves the exact
session ID returned by our Stripe request, restaurant, connected account,
livemode derived from `STRIPE_SECRET_KEY` (`sk`/`rk`, test/live), integer cents,
currency, metadata and order IDs before returning its URL. Split scope contains
its frozen food and that diner's additional orders; account scope uses the
existing `account_checkouts.order_ids`. Scope reads page through large accounts.
The table has RLS, no anon/authenticated grants or policies, and server-only
select/insert/update access. It stores no provider credential.

The Connect route passes signed `event.account` and `event.livemode` to both
settlement and expiry. They must match the frozen record, the environment's
key mode and the restaurant's current `stripe_account_id`; session identity,
mode, currency, amount and complete metadata must match as well. Scope orders
must belong to the same restaurant and original currency. Only then may fees,
shares, accounts, orders, coupons or stock change. Lower settlement exports
require that verified session, and card settlement accepts only the order IDs
its metadata originally named. A repeated expiry can still authenticate after
its own pending order has already been deleted.

A successful paid-event check binds its intent to the record before financial
RPCs run. Card receipt snapshots, including pooled split/account receipts, use
that checkout's original currency and Stripe account and cannot allocate
outside its scope. Existing deployed financial RPC signatures are preserved;
legacy callers without a record keep their prior SQL behavior until cutover.

Restaurant settings and `restaurants.currency` allow only MXN/USD, both using
cent arithmetic. A bill uses its orders' currency even if the menu changed. A
split uses its frozen orders plus the diner's selected later orders. Account
checkout uses its frozen orders too. Mixing currencies in one checkout returns
a bilingual refusal before any card charge; no conversion or relabelling occurs.
The seed is MXN; subscription `plan_limits` prices remain independent of menu
currency.

Cutover deliberately refuses settlement and expiry events for sessions without
provenance. There is no metadata-only fallback or synthetic backfill; the release
brief reports no connected production accounts. Creation returns no URL until
its record is durable. A failed save attempts to expire the session. A webhook
arriving before the insert fails for retry; an unknown creation/save outcome
remains refused and requires investigation. Existing reservation cleanup and
conservative fee-hold rules continue to apply.

Production received this as an additive delta, applied before the deploy: the
private table, the currency check and the receipt trigger function, with no
signature changed. It fails on an unsupported existing restaurant currency
rather than silently changing it (production was all MXN, with no connected
Stripe account, when it was applied).

This boundary follows Stripe's [Connect webhook account/mode guidance](https://support.stripe.com/questions/connect-account-webhook-configurations?locale=en-GB)
and [currency amount rules](https://docs.stripe.com/currencies).


## Diner bill checkout ownership and accounting (S5)

Bill, split-share and customer-account payments open a durable attempt in
`diner_checkouts` before contacting Stripe. A restaurant money lock excludes
competing payable financial scopes regardless of platform fees. An exact retry
resumes the saved page; overlapping orders refuse a second page. Separate
shares of the same frozen split can pay at once, but their later own orders
cannot overlap. The Stripe request and its idempotency key are persisted, so a
lost response retries the original amount, tip, fee and expiry. A verified
expiry permits a fresh quote. Unknown outcomes retain their scope, coupon and
fee reservations until reconciled; a retry never extends the original quote.

Coupons belong to the attempt through `coupon_redemptions.checkout_attempt_id`.
A bill quote freezes per-order discounted entitlements before the charge;
settlement reduces totals and writes receipts atomically, once. Concurrently
collected food cannot be discounted again. The redemption records the discount
actually used, and any charge not used by the surviving debt is a separate
refund liability. Receipts cannot exceed the verified charge. Confirmation and
expiry affect only that attempt's reservation. Pay-now checkout commits the
pending order, coupon and frozen opening attempt together before contacting
Stripe. A verified completed single-order session with both totals zero goes
to the kitchen without a payment entry or platform fee.

Fee caps use remaining food principal, including service but excluding existing
and newly added tips. Splits freeze `food_principal` with their order IDs and
amount; their shares carry slices of the one capped fee. Existing splits with
no snapshot use current remaining principal conservatively. Every pooled
attempt also saves its explicit principal. Bill display and payment read the
same validated sitting, including a phone's valid sitting older than eight
hours. A stale selection requests review and never reports the debt as paid.


## Promotion edits, freezes and menu copies (S14)

Promotion creation and full edits save terms and product links in one private
server transaction. Complete promotions are loaded with one nested query.
Frozen restaurants may only switch an existing promotion or coupon off; they
cannot create, edit, resume or delete offers, including through authenticated
direct database writes. Server coupon redemption remains available to diners.

Menu duplication uses a private manager route and a single transaction. It
reads saved settings in one snapshot and copies schedules, categories with
preparation stations, products, extras, modifiers, prices, discounts, dietary
tags, kitchen settings and add-on links. The copy becomes visible only after
all writes succeed and retains the source active switch and schedule. Copying
a schedule requires the menu-schedule feature. Availability is preserved;
stock counts are not copied or shared, and stock tracking starts fresh.

### Stock recounts and older orders

A product's description and price edits do not write its opening stock count.
A changed count is a separate manager operation at `POST /api/products`, with
both the expected count and `stock_epoch`; a concurrent sale or recount refuses
it so the manager can reopen the dish and check the shelf. Ordinary product
edits use `PATCH /api/products` and keep RLS and frozen-dashboard guards.
A dish and its extras are one write: `PATCH /api/products` with `addonIds`
creates a dish (with `menuId`) or edits one, and replaces its extras in the
same transaction (`save_product_addons_v1`). The route and the function accept
the same fields, and a refused extra changes nothing about the dish.

A recount is the new authoritative available count. It advances the generation
and supersedes prior holds for that dish; those holds remain recorded, but
cannot later add portions to the new count. Sales, waste and valid returns keep
their generation. Older orders without proof of a deduction never receive a
stock credit on cancellation or expiry; activity asks the manager to check the
count, and cancellation and its money handling continue normally. Existing SQL
function signatures remain callable during deployment.

The menu editor pages all menus, sections, items and links with stable ordering
and refuses edits and copies until the whole read succeeds. Waiter orders obey
the restaurant's low-stock alert preference, just like checkout and the till.

Availability switches return the saved item and patch both the visible row and
the snapshot used by copies, including database-adjusted availability and stock.
Clicks on one item save in order across renders; other items save independently.
A failed/ambiguous save, changed structural membership or overlapping full read
reconciles with a fresh complete read. Late results and queued work cannot update
another restaurant's editor or an unmounted editor. Other mutations keep their
existing full-read behavior.


### Collection feedback on Pedidos and open bills

A payment request on Pedidos remains actionable after each part payment.
The server closes it only once the table owes nothing across all currencies;
the client never marks the request answered just because one collection landed.
While the confirmed collection refreshes the server-rendered bill list, both
actions on the affected table's rows are disabled and show an updating state.
The refreshed list removes fully paid rows and re-enables any remaining debt.

### Retry identity for kitchen orders, drawer writes and ingredient movements

An account POS sale, pay-later checkout, waiter order, withdrawal, ingredient
purchase, waste entry, physical count and cash-shift close each freeze a client
reference with their request on first submit. An unknown response keeps both.
A first-send 4xx refusal ends that intent except for 408 and 425. After an
unanswered send, every refusal keeps the reference, including one from the
serialized writer: an earlier request may still reach that writer later.
A confirmed success ends the intent.
Every pending screen offers a deliberate stop-retrying action after a warning
to check the records; this neither cancels an action nor returns its money. A second action gets a new
reference. Account POS uses its existing `posRef` transaction. Card checkout
keeps its own payment-attempt handling and receives no pay-later reference.

Kitchen-order intents reserve stock, write the ticket and spend any coupon in
one transaction; repeats return the original order before reserving anything.
References are restaurant-scoped and retrieval also checks the ordering surface
and a canonical request hash (items, table, coupon, tip, note and name), and, at
a customer table, the server-issued member identity. Counter diners need no
additional browser credential. Changed requests receive a 409 without the
original result. Account POS sales bind their account and meal too. Withdrawals use a
reference unique per shift and remain under the money lock. Ingredient writers
check their reference under the movement lock before touching an ingredient;
a retried count returns its original expected figure and movement cutoff,
without swallowing later deliveries or changing the shelf baseline.

Closing sends the shift reviewed in the form, with the frozen blind count and
close reference. Repeats return the saved close even if another shift is now
open; a stale or unnamed close is refused with an instruction to refresh and
count the open drawer. New SQL columns are nullable and indexes partial, and
old RPC signatures remain available while deployed writers roll forward.


Restaurant deletion also refuses collected offline sales awaiting approval and
completed refunds whose rounded fee share remains owed. Approved offline queue
rows survive deletion with the accounting books. Reference purchases save the
original pack count, compare ingredient/packs/total before replay, and write
one paid log transactionally through the additive `record_purchase_once_v2`
RPC, reached through `record_purchase_once_v3`, which answers a saved retry
before comparing the form's pack size (the old signatures remain deployable); other referenced cost and drawer writes compare
the complete original request too. Legacy references without enough evidence
are refused for review. Ingredient movement writers lock movement before any
ingredient row lock or foreign-key insert; product locks still come first as
in sales. The SQL promotion CHECK requires strictly positive tier prices.

- Stock and physical counts search ingredient names, prioritise unknown/negative stock, retain typed counts through filtering and preserve blind-count retries.
- Coupons search codes and filter active, expired or paused; expired follows the server's start/end boundaries, including codes that have not started.
- Saved sales open awaiting approval with a pending-only count and 30-second refresh; approved history reads stable pages of 20 while preserving manager approval and cashier upload.
- Diner receipts offer email or print/save through the existing receipt renderer and print stylesheet; browser printing can save PDF without sending email or writing a receipt timestamp.


### Split by people, model 2 — server pass (2026-10-28)

The server provides `/api/split/start`, `/resize` and `/cancel` for an approved
sitting member or front of house. Start takes `restaurantId`, `tableId`,
`sessionId`, `shares` (2–20), `expectedCents`, saved `currency` and a UUID `ref`.
It uses the server-read plan's flat fee; SQL caps the frozen fee budget at 5%
of food principal. Parts exist immediately, regardless of phone count. Only
the proposer or authorised staff resizes/cancels, with `splitId` and `revision`.
There is no automatic model-2 split expiry. The first accepted attempt or
collection freezes the size permanently; food cancellation uses refunds.

`/api/split/pay` retains the legacy claim path and dispatches model 2 to grouped
slots. Its body adds `revision`, unique zero-based `slots`, `expectedCents` and
optional `tipCents` (default zero, at most the selected parts), or `tipPct`
for a percentage of their frozen dishes. Sending both is refused. It creates a
durable attempt, reserves every selected part, then creates Stripe Checkout.
The amount is the parts plus the new tip. The application fee is the sum of
their frozen fee slices, reserved through the existing monthly cap. Below the
card minimum, parts must be combined or collected by staff; tips never inflate
that minimum or the fee base. Coupons must be applied before the split.
Staff-opened tables support model 2. The original attempt's tip, fee and expiry
survive retries. Its approved phone sees Continue payment for its exact saved
parts and tip, even if the reservation answer was lost before Stripe opened.
Other phones see those parts held. A browser return or lost answer never frees parts.

`/api/split/collect` is shared by the Pedidos and Cuentas abiertas part
selectors. It accepts the sitting scope, split/revision, selected slots,
`expectedCents`, `currency`, optional `tipCents`, `method` (`cash` or own-terminal
`card`) and a stable `ref` (at most 100 characters). The trusted staff identity
supplies the collector; kitchen and foreign restaurants are refused. It writes
through `collect_split_slots_v1`, with the existing coverage-based sitting close.
Both new collections and duplicate replies insert receipt-keyed activity before
reading the remaining balance. The original receipt supplies the cashier,
collection time, amount, tip, currency and method; concurrent retries count once.
The full and partial table collectors explain the SQL `split` refusal in both
languages. SQL settlement preserves actual methods for corte, shifts and
deposits, including a mixed-method close with no invented order pay method.

Connected webhooks authenticate the stored session and dispatch model-2 paid
attempts to the slot settlement writer; a late incompatible charge becomes a
refund owed. Positive expiry or provider refusal retires the attempt and returns
its unpaid parts, coupon and fee in one transaction. Uncertain requests keep
their reservations.
`pnpm money` now checks slots, immutable checkout links, attempts, receipts,
fee slices and allocations. API and attack cases cover the new routes and
concurrency/role boundaries. Those shared gates are run by the release owner.

Legacy creation/join/read/payment remains available for existing model-1
splits. The screens below start only model 2. Payment-based receipt screens
remain pass 3 and wait for #567.


### Split by people, model 2 — screens (2026-10-28)

The diner's BillSheet starts a division between 2 and 20 people without
counting devices, including on a waiter-opened or cash-only bill. Coupons
are applied to the stored bill by staff before dividing. A coupon chosen for
online whole-bill checkout stays usable there; it never silently disappears
into a split that cannot accept it. Every numbered person appears at once, with the
saved amount and a free, someone-is-paying or paid label. One phone chooses
several free parts and pays their exact summed cents plus an optional tip.
Below the card minimum, the screen asks for more parts or the waiter; a tip
never makes an undersized part eligible. The waiter call stays available.
Existing model-1 splits keep their joining and own-share payment flow.

A live division remains visible if the owner switches new splitting off or a
later order uses another currency. Its saved currency and the real remaining
balance are shown. While the split read is pending or has failed, the screen
keeps the waiter call and withholds a second whole-bill card offer. Polls use
SWR with the shared split interval and stop when the bill closes. Starting
again after a lost reply keeps the same reference; local HTTP phones use
random bytes when randomUUID is unavailable.

Pedidos and Cuentas abiertas use the same selector and collection component
for owner, manager, waiter and cashier; kitchen has neither the controls nor
access to the staff reader. `/api/table-bill` includes model-2 splits only for
sittings in the trusted outstanding orders of that restaurant/table. Parts
expose no private checkout ids. A failed split read fails the bill read rather
than offering whole-bill collection over an unread division.

Staff choose free parts, add an optional tip, and record cash or payment on
the restaurant's terminal through `/api/split/collect`. Cash includes the
existing change helper. The reviewed cents, currency and revision travel with
the selection; a lost-reply retry keeps its collection reference. Every
refusal is shown in the caller's language and answered with a fresh list.
Before the first attempt, both staff doors offer a visible revision-checked
stop-dividing button. Afterwards they explain why the people count cannot
change. Cancellation returns the real unpaid bill to ordinary collection.

Bills rows and totals subtract retained payment coverage. Progress counts
paid slots for model 2 and paid claims for model 1, matches the saved currency,
and includes every sitting represented by a row. New private browser fixtures
exercise the diner start, paid/held/free parts and both staff collection doors
for every collector in layout and dialogs. Promises includes a bill with a
paid part and requires slot controls while forbidding whole-bill collection.
These fixture visits run only in development and delete their own requests,
memberships, attempts, money, orders, sitting and table. The release owner runs
those browser/database gates; unit tests alone do not claim they passed.

### Receipt versions, forgiven bills and paid split parts (2026-10-28)

The diner receipt API reads `order_adjustments.kind=forgive` and shows the
original dishes, discount, service charge and tip, then original bill, forgiven
by the restaurant and paid. The original and resulting service/tip components
come from the adjustment. Email and browser print/save use the same renderer.
Order responses carry `version: { adjustmentIds: [...] }`; a reissue supplies
that version. Empty means the original bill, so later forgiveness cannot change
its financial values. Omitted means the current statement. Unknown version IDs
and inconsistent or failed financial reads do not issue a receipt. The prompt
shares its issued version across email and print. The version selects saved
financial facts.

Table receipt requests require staff membership in the order's restaurant or
the approved phone that placed the order or paid for it. A whole-bill card
checkout records its payer before opening the page. The diner bill keeps the
shared outstanding orders and shows paid orders only to the phone that placed
or paid for them. Receipt limits use canonical UUIDs and charge each order
once per request.

`POST /api/receipt` also accepts `paymentId` for a model-2 slot collection. It
reads the immutable payment and its paid slots, verifies their restaurant,
sitting and currency, and shows those numbered parts' principal plus the full
ledger tip and actual charge. Gratuities already inside frozen parts are not
added twice. This works before the other parts are paid and uses the payment's
currency and time, without reading today's order totals. Both receipt components
accept that payment identity. The menu remembers the selected parts only when
checkout returns a card URL, then resolves their payment after Stripe returns,
including late confirmation. Approved phones poll `/api/receipt/payments` for
their own payments in that sitting, including after it closes. Staff can
issue a receipt for a part collected in person. The first successful read
sets a baseline so only new payments are offered on a first visit. Each payment
is offered once per tab. Simultaneous payments wait their turn, and unshown
receipts survive a refresh. Failed reads preserve the previous observation.
The bill sheet and tracker wait while a receipt is open. Receipt memory never
blocks paying, selling or signing out. Newly observed payments queue even while
a returning card payment is still pending. Ordinary receipt offers exclude only
the orders covered by a split, so a later round in the same sitting can still
get its receipt; an unread payment discovery waits before making that choice.

`POST /api/orders/print` accepts exactly one of `orderId` or `paymentId` for a
staff receipt. Both are scoped to the staff restaurant before reading its
financial facts. Order reprints use the same forgiveness reader and return the
issued version; callers can pass that version on reissue. Payment reprints use
the immutable payment and paid parts without borrowing whole-order totals.
Kitchen paper still requires an order and cannot return either money receipt.
Both staff collection doors keep the returned payment identity, including on a
duplicate retry, and offer “Print this part” with its charged amount after the
last live part disappears. The control stays until that collection dialog
closes. Receipt documents reuse the existing bilingual copy.

`pnpm money` reconciles each forgiveness's rounded original/resulting amounts,
paid state and retained principal/tip coverage, and its single `kind=rest`
write-off event identified by `operation_ref`. The event must equal forgiveness
plus whole-order losses from the same transaction, actor, restaurant and
currency; ambiguous whole-order membership fails. Cancel adjustments retain
their cancellation meaning. Whole orders do not yet carry an operation ID.

### Split screen corrections (#574 audit, 2026-10-28)

The staff and diner readers treat any paid or held part, as well as a first
payment attempt, as frozen. A successful cancellation or fresh read with no
live split ends the phone's start reference; uncertain retries keep it.
Cuentas abiertas reads proposed and locked divisions and explains why a live
split or existing collection cannot take another promotion. The write-off
confirmation shows only the remaining loss and explains that collected money
stays paid. Remainder quotes use the existing decimal-cent conversion, rounding
each total and retained amount before subtraction, as SQL does. These changes
do not change collection rounding or add a database function.


## Unconfirmed card-page recovery

Every collection, account transfer, cancellation and forgiveness writer checks
saved unresolved diner/account pages under its money lock, without an age window.
`whole-bill-pages.ts` resolves the refused scope on its saved connected account:
confirmed unpaid expiry uses ordinary completion, atomic part retirement, or full
pay-now abandonment as appropriate. Paid pages wait for the verified webhook;
open, unreadable, mismatched and unrecoverable unbound pages stay refused.
An expiry cleanup permits one identical writer retry, preserving the quote,
reference, currency, tip, selected parts and approval. Only selected held parts
are recovered for part collection; another free part stays usable. Account state
on both screens follows unresolved rows, and the card action stays available to
resume its original page. Staff read that the payment is unconfirmed, to try
again, then ask a manager. No force-clear action is offered.

## Returns on completed sales

An owner or manager can find a completed, paid sale in Pedidos or Analytics
and choose **Devolver / Return**. The amount is positive, no greater than the
retained total, and a reason is required. The sale stays paid and completed;
its meal, stock, coupon use, account and split history do not reopen.
Forgiveness stays a loss: only money actually collected can be returned.

`POST /api/order-refunds` prepares with `action: prepare`, a UUID reference,
integer cents and the exact total/tip/service snapshot the manager reviewed.
Tenant and actor come from current membership. `return_on_order_v1` alone
reserves the complete plan and lowers the live components. It reduces principal
before tip, sharing food and service in cents, with food winning a tie. A saved
reference replays the same request even after a full return reaches zero;
a changed request conflicts. The form keeps the exact request after a lost
reply and across closing and reopening the dialog. Another sale, payment or
sign-out never waits for a return or provider review.

Pending operations remain visible on Pedidos and in Bills. Cash and the
restaurant's own terminal require explicit confirmation after giving money
back, naming the original collector's drawer or the manager's. The original
collector remains recorded separately. Execution uses
`finish_refund_operation_v2`; the older cancellation preparation stays supported.
A duplicate charge remains on `refunds_due` and never reduces the sale.

Before a Stripe POST, discovery pages the original account's charge refunds
and checks saved app attempts, explicit manual attribution and duplicate-refund
evidence. Unattributed manual refunds need review. A manager can name an
existing Stripe refund, but the server retrieves its amount, status, intent and
currency from Stripe before `record_order_return_coverage_v1`. A saved manual
40 against a promise of 100 permits a new attempt for only 60. Each attempt
uses its saved operation-scoped key and original account/currency. Unresolved
requests keep their exact body; an expired unknown key cannot authorize another
POST. Fee completion remains separate through charge-wide recovery.

Sales analytics and product contribution restore every immutable return delta
before computing the original sale on its original day. Product contribution
then deducts completed food returns without IVA on each success date, including
returns of sales before the 30-day window; sold units and ingredient costs are
not repeated. Service and tips are excluded using the immutable return plan.
Food is shared across payment operations by principal, in whole cents, and
cumulative success amounts fix the cents attributed to each dated piece.
Pending promises do not reduce contribution. Forgiveness is not
restored as earnings. Analytics keeps its separate return total and does not
deduct returns from historical product sales. That total dates each successful refund piece,
including manual partial coverage, with half-open local-day bounds. Pending
promises show only their outstanding amount separately. Analytics, corte,
collected-today and shift trails share `order_return_events_v1`; imported log
deductions remain deduplicated. This read requires Claude's SQL integration and
durable success timestamps (see `docs/returns-audit-ts-handoff.md`). Cash-shift
cutoff sums and signed terminal deposit manifests continue reading completed
typed operations; they are outside this dated-report reader change. Partial
provider coverage does not complete an operation. POS retries acknowledge the
original collection after returns so the device can remove its saved sale.

Email, plain text, thermal print and staff reprints show original, returned,
pending and retained amounts, methods and original currency. Slot receipts
follow their own payment allocations. Verified partial coverage is shown as
partial, never the whole promise. The customer tracker shares that verified
coverage and shows original paid, returned and pending money in both languages;
it never calls the retained bill the amount paid. Issued return versions carry a signed
financial copy, scoped to their restaurant and receipt, so a later return or
provider failure cannot rewrite paper already issued. Legacy versions continue
to reconstruct the original bill. Return copies have no expiry; they use the
existing server signing secret and need the same secret for later verification.

The completed-sale API cases and both dialog openers are registered for Claude's
integration and browser gates. Unit RPC fixtures verify the TypeScript boundary;
real transaction races, SQL enforcement and 390/1280 screenshots remain release
checks owned by Claude.

#### Checking an unconfirmed online payment

When a staff collection, account transfer or settlement, divided-bill action,
discount, write-off, approval or order cancellation returns
`checkoutCode: checkout_unresolved`, its screen offers **Revisar pago / Check
payment**. This is a separate status request at `POST /api/checkout/check` for
the exact refused scope. It refreshes the balance and never resends the original
collection or decision. The floor roles already allowed on each screen can
check; approval requests remain management-only. Every identity is checked
against the signed-in restaurant, independently of the browser's tenant data.
Checking past money is available even after a subscription ends.

| Check result | What staff see and can do |
| --- | --- |
| Confirmed expired and closed | The balance is refreshed; staff choose their next action themselves. |
| Paid online | The payment is waiting to appear on the bill; do not collect it again. Only the verified webhook records it. |
| Open, mismatched or unreadable | The payment could not be confirmed; check again later or ask a manager. |
| No recoverable saved identity | Ask a manager to review the payment before collecting again. A status check never opens a new payable page. |

All four answers and the action are translated in English and Spanish. An
unconfirmed result does not add a new time limit or block signing out, selling
or other payment scopes. Closing confirmed expired pages uses the existing
resolver's expiry cleanup; no SQL or resolver write contract changes are needed.

**Notification sweep 5: delivery and rollback.** Pending card checkout warnings
have attempt-owned IDs. If the request returns its stock and deletes the pending
order, it removes only those warning IDs for that restaurant and item; committed
sale warnings stay. Staff invitation mail is sent only after a password-less
login and its guarded membership insert commit. A failed send removes the new
membership and login, returning the seat. Statement email sends require a client
operation reference; retries keep it and confirmed sends renew it. The account
and reference form the Resend idempotency key (provider retention: 24 hours).
The existing IP, account and restaurant mail rate limits also apply to retries.
## Scheduled recovery

`/api/cron/recover` (GET or POST) runs independently of customer traffic, from
three schedulers:

- **The database, every five minutes.** `supabase/schema.sql` installs
  `pg_cron` and `pg_net` and schedules the job `tabletap-recover`
  (`*/5 * * * *`), which `net.http_post`s to
  `https://tabletap.shop/api/cron/recover` with a timestamp, random nonce and
  HMAC-SHA256 signature made using Vault's `recovery_signing_secret`. The
  reusable secret never enters the request queue. A project without that Vault
  secret (development) makes no call at all. The route accepts a signature for
  five minutes either side of its timestamp and consumes its nonce once.
- **Vercel Cron, once a day** (09:00 UTC, 03:00 in Mexico City): the schedule
  the Hobby plan accepts, since a schedule the plan refuses fails the deploy.
- **GitHub Actions, best effort** (`.github/workflows/recovery.yml`). It asks
  for every five minutes, but GitHub drops most scheduled runs: 8 ran in the
  two days after it shipped, 3.5 to 10 hours apart. It is a backup, and
  nothing relies on its cadence.

The ticket-email model (`ticket-email-schedule.spec.ts`, N10) counts only the
daily Vercel cron and the pg_cron job. The jobs are bounded per run whichever
scheduler calls. Vercel uses `CRON_SECRET` as a Bearer authorization header;
the database uses the separate `RECOVERY_SIGNING_SECRET` configured in the
route and Vault. Missing, empty and incorrect credentials return 401. Signature
comparisons are constant-time, and a unique nonce insert rejects replay.
Successful database runs are recorded separately from fallback runs; the route
and `prod-check` report failure when the latest is 15 minutes old or missing.
Development shows `skipped: no scheduler on dev`. `drop.sql` unschedules the job.

The GitHub job uses a signed, short-lived OpenID Connect identity instead of
copying that production secret. Only production accepts it. The server checks
GitHub's public signing key, issuer, exact endpoint audience, five-minute age,
expiry and not-before time, immutable repository and owner IDs, the recovery
workflow on `main`, and a scheduled or manually dispatched GitHub-hosted job.
Forks, pull requests, other branches and other workflows cannot start recovery.
The job checks out a pinned action with credentials disabled, runs Node 22 from
a SHA-pinned `actions/setup-node`, sends no token or response body to the
public log, and fails when recovery cannot observe a queue or the ticket drain
reports a failed, expired or unattempted ticket. Overlapping scheduled runs are
queued rather than cancelling a running writer. No paid scheduler is required.

Six isolated jobs use the admin client and the existing locked writers:

- Accounting deletes at most 1,000 archived records per run when the restaurant
  was deleted more than ten years ago and no longer exists. The archive records
  when the accounting copy was made in the deletion transaction. This job runs
  alongside the other jobs within its own time budget.
- Checkouts retry eligible diner checkouts still `open` more than two minutes
  after it was made from Stripe, on the connected account it was saved under.
  A complete, paid session or verified no-cost single order settles through
  the webhook's own `settleCheckout`. An expired one is given back through
  `abandonCheckout`. An unbound pay-now attempt replays its frozen key and
  parameters. After its fixed expiry, an exhaustive provider history read
  with no matching page frees it. These paths are safe beside a late webhook. A session still open
  or complete-but-unpaid waits for the next run. This runs alongside the other
  jobs: production once received no Connect webhook at all, and a diner who
  had paid online was shown "No encontrado" and a pay QR (2026-12-01).
- Stock calls `recover_stock_reservations` across restaurants. SQL keeps its
  one-hour grace period, checks that no order owns the reservation, and releases
  at most one orphan per call, at most ten calls per invocation.
- Customer refunds retrieve only saved provider refund IDs for pending app
  attempts, including duplicate-payment refunds. Charge, frozen account,
  currency and exact amount must match before the existing finish functions
  record the result. Recovery never starts an attempt or creates a refund.
  Successful evidence enqueues the existing fee reconciliation path.
- Checkout and saved refund recovery set aside a row on its third consecutive
  failure. The run reports it in `needs_review`, and later scheduled runs skip
  it. An attempt that returns without throwing clears the failure streak.
- Fees drain the existing charge queue through the same frozen-account lookup,
  generation checks and provider requests as Bills.
- Linked subscriptions for locally locked or past-due restaurants are read
  from Stripe and passed through the webhook's revision-checked transition.
  So are active or trialing paid tiers whose scheduled end (`plan_ends_at`)
  or paid period (`plan_period_ends_at`) passed more than three days ago: a
  cancellation or unpaid renewal whose webhooks all failed ends the tier the
  same way the webhook would. A failed Stripe read changes nothing. Paid
  tiers with no stored period end (synced before the column existed) are read
  once, a page per run, to store it.
  Paid access follows settled invoice lines for the current tier and service
  period. Subscription and invoice events refresh that evidence. Stripe trials
  and renewal grace remain available. A bounded pass also checks completed
  subscription Checkouts for known customers with no linked subscription. It
  verifies the customer, restaurant, payment and any tier assignment before
  linking the contract through the same transition.
  Recovery cannot relink a subscription that an admin has since replaced.
- Dispute events still pending or in error are refreshed; after ten failed
  attempts an event moves to `review`, which recovery no longer polls and
  restaurant deletion does not wait on. Costs, Analytics and the order
  history show such a case as "Requiere revisión" / "Needs review", counted
  apart from pending.

Each job has ten seconds, with bounded network requests and no Stripe network
retries. Each source reads at most 25 items per batch (refunds and
subscriptions have two sources sharing one budget). The ticket-email drain
runs alongside the jobs with its own 40-second budget, and the route answers
once it has stopped. A rotating page prevents a full batch of pending
items from permanently hiding later restaurants. Work stops before the budget
to leave time for observation; five jobs fit within the route's 60-second limit.
An item or job failure does not prevent subsequent items or jobs from running.

The JSON response and logs report each job's completed items, remaining
eligible count, failures, oldest pending date and age in seconds. Failed queue
observations return `pending: null` with `observation_failed`, never a false
zero. Subscription age is explicitly a restaurant-creation upper bound: the
schema has no date for entering locked or past-due status. Over-six-hour work
is logged with the affected restaurant. Duplicate-payment refunds also reuse
the existing bilingual `refund_due` bell message, with one conflict-safe
reminder per stuck refund, including repeated or overlapping invocations. Other
jobs have no matching bell kind and only log. Reading a reminder does not cause
cron to ring it again. Recovery does not block selling, paying or signing out.

The API gate covers both unauthorized refusal and an authorized clean-seed
invocation, including unchanged sales, payment and stock records. Set
`CRON_SECRET` in the dev server environment for that authorized case. Cron
setup follows [Vercel's authorization contract](https://vercel.com/docs/cron-jobs/manage-cron-jobs#securing-cron-jobs).

## Owner email verification and review fixes (9 Nov 2026)

Owner terms acceptance records the restaurant, user, email, version, time,
source and SHA-256 of the compact JSON encoding of the Spanish terms source.
It does not record an IP address or browser. A repeat by the same user for the
same version and hash within one minute shares the existing record. Only the
service role reads the history; it cannot be edited or individually deleted.
Restaurant deletion archives it with the accounting records for ten years.
The acceptance previously stored on each restaurant is backfilled without
guessing its user or text hash. Current acceptance fields remain on the restaurant.

Self-serve signup collects the restaurant name, email and terms acceptance.
For a new address it stores a server-only `pending_signups` row with hashes of
the normalized address and confirmation token. The payload holds the signup
details and terms version and hash. The row expires after 24 hours, and an
hourly job clears expired rows. The request creates no Auth user or restaurant.

Resend sends the confirmation email in the signup language from the shared
TableTap sender. Requests for addresses already registered receive sign-in and
password-reset links by email. Both cases return the same HTTP 200 response,
independent of mail delivery. The verification screen can resend a live
signup link using its original deadline. Signup and resend each allow five
requests per IP per minute.

The confirmation link carries the token in its fragment. The page asks the
owner to choose a password and spends the token on submit. Auth creation,
restaurant and terms provisioning, trial activation, and consumption of the
pending signup commit together. The email is confirmed, and the 30-day
Servicio trial begins when the restaurant opens. The owner can then sign in.
Existing in-flight Supabase confirmation links and `/signup/complete` still
work for signups from before this flow. Auth resends a legacy signup link
only for an unconfirmed login linked to a pending owner signup with the
same address. Disable **Allow new users to sign up** in hosted Supabase Auth.
TableTap creates owners and staff through the server's Auth admin API.

The restaurant name is 1 to 80 characters after trimming, at signup, on the
settings rename and on admin-created founding owners (`RESTAURANT_NAME_MAX`);
the database's `restaurants_name_length` trigger enforces it on inserts and
name changes. Existing longer names remain usable on other updates. If a
pending signup already has a longer name, the verified link accepts a
corrected name along with the new password in the same provisioning transaction.
An unconfirmed login that nothing vouches for (never confirmed or invited, no
staff seat, no owned restaurant, not a platform admin, older than a minute) is
what public signup used to leave behind. Signup request and confirmation
release it through `release_stale_signup_login_v2` under a lock on the address.
Staff creation marks the login in Auth app metadata immediately. The
reservation protects it for 24 hours while the seat commits, and the seat
and Auth invitation then protect it independently.
Signup and resend share one mail ceiling per inbox (one per 10 minutes, three
a day). The inbox is the canonical form of the address (`canonicalInbox`:
lowercased, `+tag` removed, Gmail dots removed and googlemail mapped to gmail,
domain in punycode). Resend checks eligibility for the exact address before
charging the shared inbox. Mail is stored and sent to the address as typed.

Password recovery goes through `POST /api/password-reset { email }`, never the
browser's Supabase client: Supabase rate-limits and mails only existing
addresses, so its answers told a script which addresses have accounts. The
route allows five requests per IP per minute. Each well-formed request within
that limit receives the same `200 { ok: true }`. After the response, it finds
the exact address before charging its separate canonical inbox budget and
uses the server client to send the standard Auth reset email. When a recovery
or invite link is verified, the callback binds the reset page to the user and
session from that link. `POST /api/password-reset/confirm` compares that
binding with the authenticated request session before updating the password.

Mixed-station combos keep one priced line and one bill. Each component stores its
verified preparation facts; the board, detail, paper and station-ready writer use
those parts. Backward stage moves clear completed stations atomically. An
interrupted online counter sale retains its pending preparation through replay
and manager recovery; a sale taken entirely offline remains completed, and Caja
continues serving at the till without a kitchen board.

Terminal reconciliation accepts signed bank movements, including debits, within
the same amount limits and signed payment/return manifest as credits. Costs retain
the existing MXN processing estimate; other payment currencies use original
connected-charge provider evidence and its settlement exchange rate. Missing fee
evidence makes the report unavailable for retry instead of mixing currencies.

## Customer-account credits (R8-4, part 1)

An owner or manager can credit an uncollected account order from its staff
statement. The dialog defaults to the remaining order amount, requires a reason
(and a note for Other), and previews the remaining order and same-currency
account balance. Cashiers, waiters and kitchen users cannot grant credits.
`walkout` is labelled uncollectible debt here; comp, billing error and other
retain the existing write-off reason codes and note limits.

`POST /api/accounts/credit` calls the service-only `account_credit_v1` writer.
It serializes restaurant money, then locks the account and order, validates the
reviewed cents and refuses unresolved online checkout or collected/unattributed
money. Reusing a request UUID with the same payload returns the saved result;
a different payload conflicts. Partial credits may repeat with new request IDs.
Principal is relieved before tip; food and service use the return writer's
largest-remainder rule, with food first on a tie. Full relief sets written_off,
never paid. No payment, payout, stock movement or wallet balance is created.
A legacy account's approved ceiling currency is preserved before full relief.

Each immutable `order_adjustments.account_credit` row stores the account in its
request context, order, actor, reason, note, currency, request ID, credited cents
and exact before/after total, tip and service fee. These snapshots permit a later
journal import; this feature has no journal-table dependency. Staff see dated
credits and who granted them and why. Public statements and emails expose only
amount, currency and date. History remains visible after full relief or later
collection and contributes no debt after settlement.

Debt readers use the reduced orders.total and exclude written_off. Staff and
online collection retain their locked expected-balance checks. A credit emits
the same dated bill/written_off event used by table forgiveness for corte;
receipts and drawers are unchanged. Existing reports do not distinguish reason
codes when reducing sales for table forgiveness: every reason lowers the live
paid total and appears as a write-off. Account credits follow that existing
behavior; reason-specific sales/loss reporting is not changed by this feature.

### Disputes — PR 1 (proposal awaiting Claude's schema fold)

Connect receives `charge.dispute.created`, `updated`, `closed`, `funds_withdrawn`
and `funds_reinstated`. Each verified notification commits a durable
`stripe_dispute_events` inbox row before acknowledgment. Provider read failures
stay retryable through the existing `/api/cron/recover` runner's dispute job;
there is no additional scheduler. A per-case lease fences expired workers.
Refresh always retrieves the current dispute and its balance transactions on
the original connected account; out-of-order event payloads never establish
status or money. Each provider balance transaction is recorded once, with its
signed principal, fee, net, currency, fee details and provider date. Provider
transaction identity and monetary evidence cannot be overwritten by a retry.
A dispute that arrives before its checkout settled matches no sale and is kept
as review with its event done; when settlement binds the PaymentIntent
(`adopt_settled_intent_v1`), the latest event of every review dispute on the
same account, livemode and intent goes back to `pending`, so the worker
re-reads it and puts its money in the restaurant's books.

`stripe_disputes`, `stripe_dispute_movements` and `stripe_dispute_events` have
RLS, service-only access, composite tenant references and Stripe identities
unique within account and livemode. The tables and their four functions are in
`supabase/schema.sql`; `admin_delete_restaurant` refuses deletion while a
matched dispute is open or unreconciled and archives all three tables with the
books.
Historical diner checkout and payment provenance establishes ownership by
PaymentIntent and original Stripe account. Account checkouts link through their
saved diner checkout session. Current Connect settings provide only the tenant
for an unmatched review case, with no linked order. A review case finishes its
inbox event (`done`), so recovery does not re-read it from Stripe; the case row
keeps `review` for a platform admin (no admin UI yet). Review cases and their
movements are not the tenant's books: Costs and Analytics leave them out of
every total, of contribution after chargebacks and of the pending/incomplete
notes. Unknown accounts remain in the private inbox for review. Shared-charge
history identifies the whole charge.

Costs shows **chargeback adjustments** below contribution, followed by
**contribution after chargebacks** (existing contribution plus actual signed
balance-transaction net). Movements use provider dates even for older sales or
a period with no sales. Analytics has a separate section for withdrawals,
reinstatements, actual net fees, current exposure and current won/lost counts.
Manager order/bill history appends dated chargeback status and actual movements.
Sales, product revenue, tips, payments, allocations, receipts and the corte
retain their original facts. Charge and settlement currencies remain separate;
foreign settlement is displayed in its own currency and excluded from the
current-currency contribution with an incomplete-total notice. Reports exclude
other Stripe modes, and failed reads fail visibly rather than displaying zero.

Deletion is blocked for open or unreconciled matched disputes and pending inbox
work, including events on historical accounts. Review cases never block it;
they are archived with the books. Completed dispute books are
archived by `admin_delete_restaurant` with the other financial records: all three
dispute tables join its archive list. A win without reinstated principal stays
pending; winning never invents a fee credit. No application-fee refund or
finding-7 resolution UI is included. Historical discovery/backfill and an
independent provider-completeness probe are deferred to PR 3.

The money gate checks integer `amount_minor - fee_minor = net_minor`, scoped
transaction uniqueness, tenant/account/mode attribution and per-case ID set
equality with the last verified provider snapshot. It reports pending work and
explicitly says **provider completeness unverified**. These structural checks
cannot detect a dispute never ingested. PostgreSQL lease/race/RLS probes,
Stripe sandbox transaction-shape checks, layout and full live gates remain
Claude's integration work; offline specs do not claim those results.

## Account journal (R8-7, PR 2 of 5)

`account_movements` is an immutable, private journal of integer cents per account
and saved MXN/USD currency. Charge and added_tip increase debt; live collection
and credit decrease it. Opening debt is a snapshot, while historical collections
and observations have zero debt effect. Return/refund kinds remain reserved for
later PRs. RLS still denies all client access; service_role has select/insert
only. Immutable guards, deferred source foreign keys, source identities and
restaurant/account/currency checks remain enforced. Tip and service components
are only non-negative, not bounded by the amount, because an approved coupon or a
full comp lowers the total but not them. A zero-priced order still
has a zero-cent charge when included in a charged bill.

The journal is **started on activation**, and written by these transactions:

- `account_charge_v2`: one charge per order, with its immutable original snapshot.
  Both POS account writers delegate to it.
- `account_settle_v2`, `account_settle_currency_v1` and
  `account_checkout_settle_v2`: one collection per payment and an added_tip for
  the new tip only. The payment freezes `account_added_tip_cents` and
  `account_tip_order_id`; its existing tip field also includes earlier tips.
- `account_credit_v1`: one credit keyed by its immutable account_credit adjustment.
- `prepare_order_refund` and direct `cancel_order_v2`: an unpaid, not written-off
  account cancellation reverses the remaining debt with a credit keyed by its
  unique cancel adjustment. The current cancellation plan already creates that
  adjustment. The legacy direct cancel path did not; it now creates one, using
  charged_by (or system) because that signature has no actor argument.

All legacy signatures remain and delegate to their v2 writer. Private append
helpers have no public, anon, authenticated or service_role execute grant. Every
writer takes the restaurant money lock, then the account, then orders in id
order. Lazy allocation repair, only when an account receipt still awaits
repair or manager evidence, prelocks the accounts that own orders and then only
account orders, both in id order, before touching historical receipts; credit/cancel/POS enter that repair before
locking their own order. Replays return before writes; unique source indexes
reject duplicate appends rather than suppressing them. Appends are conditional
on `customer_accounts.journal_started_at` being nonnull.

The production delta is one transaction in three parts. It starts with
`supabase/journal-lock.sql`, which takes every restaurant's `lock_restaurant_money`
in id order before any schema change, so no money writer can hold a lock the
delta waits for while waiting on the delta's table locks. Then it installs the
schema and writers, then includes `supabase/journal-activate.sql`, then commits.
That fragment takes the same locks again (a no-op inside the delta, and the same
order when dev mock runs it alone), sets the column default, and then, for each
restaurant in id order, calls `account_journal_backfill_v1`.
The cutoff uses `clock_timestamp()` after the lock: SQL `now()` is the earlier
transaction start and can predate a lock wait. Account charges, payments and
adjustments likewise stamp the actual write time after acquiring the lock.
The backfill locks accounts and orders in id order, opens current reduced unpaid,
not written-off, not cancelled debt per currency (including zero), imports
independently evidenced credits/collections without counting debt twice, then
stamps the cutoff. Unknown historical receipt currency aborts for review.
Unknown original amounts/components/charge dates remain JSON null; charged_at
is never inferred from created_at. Started accounts are skipped on replay.
Pre-cutoff coverage is explicitly incomplete.

Activation stamps `restaurants.account_journal_started_at`, including empty
restaurants, and sets its default for future restaurants. Opening an account
holds the same money lock and stamps `journal_started_at = now()` when its
restaurant is activated. Such accounts start from birth without an opening
backfill. Both activation markers and new-tip source metadata are immutable.
No additional historical movements can be imported into a started account.

Deferred constraint triggers on orders, payments, adjustments, accounts and
movements inspect the final transaction state. Each account is reconciled once
per transaction, tracked in the transaction-local `tabletap.journal_checked`
set; later row events skip that account-wide assert. Missing charge, added-tip
and collection append checks still run per row before consulting the set.
Order updates queue no journal work when neither version belongs to an account
or when account/restaurant identity, currency, charge date, paid/write-off state,
total, tip, service fee and cancellation state are unchanged. Ordinary kitchen
status moves (such as preparing to ready) therefore queue nothing; entering or
leaving cancellation still checks the account. Every live source must have one
matching movement, every live movement must have a source, components and
currency must agree, and journal debt must equal outstanding order debt per
currency. Original charge/opening components are reconciled against subsequent
reductions and added tips, including orders charged before activation. Detaching
or redating a started charge, a forgotten append, or an orphan append fails at
commit. These checks never repair a missing append themselves.

The money gate paginates all sources and movements, performs independent
bidirectional source checks and exact per-account/currency debt reconciliation,
and retains existing receipt/allocation/drawer checks. Dev `db:mock` runs
activation after seeding; mock account charges use the real writer so repeated
seeds also work after activation. The dev-only `scripts/probe-account-journal.mjs`
refuses production and covers activation, writers, replays, rollback on missing
and orphan appends, and both credit-versus-settle serializations. Staff settlement
still collects a whole currency balance; its partial-account probe collects MXN
while USD remains owed. A rolled-back planted second-call failure verifies the
account cache, including a control with its guard removed.
It also plants a trigger-entry failure to prove kitchen and note updates queue
no journal work, with cancellation as the positive control. The probe prints
COMMIT time for settling 50 outstanding orders among 500 charges and total time
for 200 non-account kitchen status updates. Database execution remains a
required release gate.

Statements, analytics and corte continue reading orders/payments until PR 3.

Release verification still needs fixture isolation in the older API/attack gates:
`api-cases/refunds.mjs` attaches and detaches an order directly;
`attack-accounts.mjs` and `attack-account-credit.mjs` seed direct account orders;
`api-fixtures.mjs` and `attack-accounts.mjs` delete account source rows individually.
Started journals intentionally reject those operations. These cases must use real
charge writers and disposable parent restaurants for cleanup before the full
gates can be reported green. `allocations-check.mjs` and the older
`probe-account-credit.mjs` likewise contain direct account-order seed paths.
The new journal probe already uses disposable restaurants and cascade cleanup.
Pre-cutoff event coverage is explicitly incomplete. The opening contains only
current outstanding-order snapshots; collected orders are represented only by
independently evidenced credit/payment history. Dev verification is provided by
`scripts/probe-account-journal.mjs`, which refuses production. It must not be run
against production during PR 1. The probe checks the function's own money lock
without a caller lock, verifies rollback leaves an account unstarted, and tests
effective client/service roles alongside catalog privileges.

## Visit-card ticket email screens (11 November 2026)

A diner can optionally request to link an email while making a visit card.
Later changes and removal from `/rewards` require the phone's card-owner
secret. Front-of-house staff can still make changes after scanning, stamping,
looking up or attaching a card in their restaurant. Each staff change is
recorded in the activity log.

Each link or replacement asks for explicit consent and links to the privacy
notice. A new address receives one confirmation email per pending request.
The link lasts seven days and requires a button press from the opened page.
The previous active address keeps receiving tickets until confirmation. Removing
the email from the card also cancels its pending request. Card reads report
the active address, masked for diners and waiter/cashier and full for owner
and manager. Cards can independently link the same address.
A bill need not expose the full bearer code: staff can scan the card to edit.

An attached card's email makes tickets automatic. The till and whole-table
or calculator collection show the address and a one-sale skip box. A skip
travels in the payment body and in held POS replays. With no linked address,
the till keeps its per-sale email and can optionally save it on the card with
fresh consent before charging. A failed optional save never prevents charging;
offline sales do not queue address changes. When an address is entered for
this sale, the existing per-sale email delivers its ticket and skips the
automatic duplicate, even if a card-save reply is lost. Future sales use the
card address automatically; existing linked cards need no extra paper copy.
Unread card email does not prevent payment or masquerade as an absent email.
Divided-slot collections use their separate `/api/split/collect` contract;
the skip control here is limited to the two table-payment routes.

The public `/tickets/stop?t=<uuid>` page asks before posting the token to
`/api/tickets/stop`. Mail providers can also POST the RFC 8058 one-click form
to that public link; it removes the same saved address and consent. Page loads do
nothing, so mail scanners cannot unsubscribe a diner by opening a link. Missing links and failed requests have distinct
messages. All new copy is available in Spanish and English.

The card-email and attach endpoints report the active address for collection.
An absent projection remains unread in the UI. Pending addresses stay out of
the ticket outbox.

### Second-pass collection consistency (2026-11-13)

A counter collection checks the amount and currency shown by its screen under
the same money lock that writes its receipt. A discount or currency change
between the route read and that lock refuses the collection without recording
less money. Staff coupons discount unpaid principal only; existing tips stay
owed in full, in both direct and approved discounts.

The owner's split switch travels through both public menu readers and refuses
new split creation under the money lock. Existing parts remain payable. Raw
cached menu collections page by stable keys before schedule filtering, so the
Data API row cap cannot hide dishes on the currently serving menu.

Held-sale history pages one indexed decision clock in the database. Approvals
keep the original line notes and component extras for interrupted kitchen work.
Subscription recovery reserves time for unpaid, expired and unknown-period
sources; duplicate-refund reminders inspect each pending case on the bounded
rotating page, with the existing per-case deduplication key.

### Old splits without a saved tip principal

A legacy phone-claim split whose frozen gross amount exists but whose
`food_principal` is missing exposes `tipPrincipal: null`. Its gross may include
earlier gratuities. Diners choose no tip or an exact amount for those shares;
the preview and `/api/split/pay` use the same capped amount. The server refuses
percentage requests before reserving a fee and retains support for zero-tip
payment. A retry reuses its original checkout only when its saved tip and total
match the current exact choice. Saved-principal legacy splits and model-2 slots
retain percentage tipping. New locks save `food_tip_principal` by summing the
food still owed on each frozen order after collections, and the preview and
payment route use it for percentage tips when present.

### Listbox rows in browser audits

A full-width direct `role="option"` child of a listbox is part of that widget.
Its background may meet the list border and adjacent option rows. The layout
audit measures its text against the row's own inner edges instead of treating
its background as a separate button needing a gap. Ordinary buttons, partial
rows and options outside listboxes retain the existing control checks. Positive
and broken fixtures cover both borderless and divided rows on every text edge;
the spacing thresholds are unchanged.

### Concurrent legacy checkout retries

For a legacy split with no trusted tip principal, both a resumed checkout and
the session returned by the attempt opener must match the selected exact tip
and gross before its URL is returned. This includes a concurrent request's
winning attempt discovered after the initial resume read. A mismatch refuses
the redirect while preserving the winner's pending attempt; missing, blank,
negative or nonfinite saved tip evidence refuses verification.

A resumed page (not a concurrent winner) whose tip matches but whose total
this share no longer owes — the diner ordered more after cancelling it, or a
waiter collected part of a later order — is expired at Stripe, read back
through `resumeDinerAttempt` so `finish_diner_checkout` closes the attempt and
gives back its fee, and a fresh page is opened at today's total with one new
fee reservation. If the old page cannot be proven closed (Stripe refuses, it
was paid, or another request opened a page meanwhile) the diner gets
`apiErr.splitPageChanged`, diner copy that says to reload; the waiter's
`apiErr.billChanged` is never sent from this route. `splitTakesExactTipOnly`
(`tip-base.ts`) is the one rule for "exact tip only": the route refuses a
percentage by it and `splitTipPrincipal` sends the screen `null` by it, so a
split frozen at zero or with no amount keeps percentages on both sides. The
modern v1 paths (with a principal) still reopen an earlier page whatever its
tip; that is a known follow-up.

## Scheduled plan price notices

A platform admin can schedule a positive plan price at least 30 full days ahead. The change and a notice queue for restaurants on that plan are saved together; founding-price restaurants are excluded. Recovery sends queued notices to owner email addresses in Spanish, using the current Stripe subscription price and a saved message for retries. Restaurants without a subscription receive the new price without a current-price comparison. Notices with an unreadable subscription price remain pending. Moving Stripe prices is separate work.

**Price changes, end to end.** The recovery job `price_notices` emails each
queued owner (Spanish; current price, new price, the date), saving the exact
message and claiming it against the current owner before sending. A definite
refusal allows a new message for a new owner. An uncertain delivery retains
the same recipient and key for retries within the provider's deduplication
window. Ownership changes and older uncertain sends require reconciliation.
`price_moves` then moves
each notified subscriber through a Stripe **subscription schedule**: today's
price until the first renewal on or after the later of the effective date and
30 days after the notice was sent, then the new price with no proration.
Stripe bills it at that renewal, whenever the job runs; nobody pays a new
price without a month's notice. Subscriptions set to end, non-monthly, or
already on another schedule are skipped with the reason recorded. The worker
rechecks the live tier and founding eligibility under the billing claim and
resumes an interrupted TableTap schedule. An owner who changes tier confirms
the displayed price and supersedes the previous tier's pending move. Overdue
subscriptions are retried later.
`price_catalogue` changes the plan's catalogue price for new subscriptions
once, at the effective date. The admin panel's "Precios de los planes" section lists each paid plan's
price and any scheduled change (with owners told of queued), and schedules a
change at least 31 days out. `price_recipients` runs first every time: for each pending change it adds a
notice row for every live Stripe subscription whose Price maps to the plan
(except founders), so a subscriber whose local plan had not synced yet is
still told, and still gets its 30 days.

**Platform health** heads the admin panel: when the database scheduler last
completed a recovery run (red after 15 minutes without one), ticket emails
that ended failed or unconfigured in the last 7 days, price notices still
unsent after a failed attempt, and restaurants that cannot take cards. Each
of these failed silently once; the counts read existing records
(`readPlatformHealth`).
Each Stripe webhook endpoint (platform and connect) also has a tile: when it
last accepted a signed event, red if it never has or has accepted none for 7
days. The last refusal and its reason (no secret, invalid signature) show
beside it but never turn it red, since anyone can send one; refusals are
written at most once per minute per endpoint on each server.
`readStripeEvent` records both in `webhook_heartbeats` (service-only) after
the webhook responds, with a short write deadline.
A failed health read shows "unavailable" instead of taking the console down.

### Database behavior probes

`pnpm probes` runs the development database behavior checks: the money and
split cases (`probe-money-behavior`), held sales (`probe-held-resolve`) and that
coverage reads never write (`probe-coverage-no-write`), 41 cases, each in a
transaction that is rolled back. It refuses production. A probe that fails,
cannot connect or never starts fails the gate, and the runner ends with one
`PROBES PASSED` / `PROBES FAILED` line. It runs on GitHub in every gates run
(it needs only the database) and locally when a change reaches `supabase/` or a
money path. The journal race and RLS before/after equivalence probes stay
separate: the first commits fixtures, the second needs a baseline from before
the schema change.

## Daily digest: extra recipients (25 November 2026)

Besides the owner (and managers who opt in), the owner can send the daily
digest to up to five outside addresses from Settings → "Resumen diario por
correo" (owner only; managers neither see nor change them). Adding an address
sends one confirmation email; nothing else goes to it until its holder presses
"Sí, quiero recibirlo" on `/digest/confirm` (link valid 7 days, resendable).
Every digest carries that address's own stop link (`/digest/stop`, a button,
so mail scanners change nothing). Unconfirmed addresses are deleted after 7
days by an hourly pg_cron job. Stored in `digest_recipients` (server only; the
confirm token is kept hashed; the limit is counted under the restaurant's row
lock in `add_digest_recipient_v2`, which also rechecks the caller's owner or
co-owner role under the same lock used for ownership transfers). Confirmed
addresses receive the digest in the owner's saved language under the same
daily claim, even when the owner has opted out. A mail client can also submit
the one-click unsubscribe form for that address. Privacy notice version
2026-11-25.

### Diner admission and preparation cycles

The first phone to start a card checkout at an empty table is provisional. It
can follow its own order and get its receipt. Staff approval or a verified
positive payment on that phone's own order grants shared sitting access and
permits pay-later orders. In the waiter pad, front of house can issue a
one-use code that expires after five minutes and admits a diner directly to
that sitting, including when the public waiting queue is full.

A sitting stays open while a pay-now order remains unresolved. Both age-based
openers serialize with order creation on that sitting. Order-board and pickup
moves compare the status and preparation revision together. Sending a ticket
back starts a new revision so a handoff queued in an earlier cycle cannot
finish it.

## Low-inventory email (backlog 117)

Owners and managers can turn on a separate inventory email in Settings. It
starts off. They choose products, ingredients, low stock or all tracked
inventory, a local send hour (07:00 by default), and days of the week (every
day by default). An enabled schedule needs at least one selected section
included in the plan. A downgrade that leaves no eligible section pauses
delivery. A locked subscription pauses delivery and lets the owner turn
the email off while keeping the saved schedule.

The list holds up to ten active addresses. Enabling with no recipient records
adds the verified owner's address, which is confirmed at once because it
already receives the account's mail. Every other address, team logins
included, confirms from its mailbox within seven days: Auth's verified flag is
no proof of the mailbox, since a platform admin can create a login already
marked verified. Unsubscribing or removing an address keeps a stopped record
and frees its slot. Re-adding a stopped address or an expired invitation sends
a fresh confirmation link and gives the address a new unsubscribe token, so an
old forwarded report cannot stop the new subscription. Adding an address holds
the adder's staff row until the insert commits, so a demotion in between makes
the add refuse.

Products qualify as low at or below the restaurant's stock threshold. Product
use is the past 14 days of paid, noncancelled orders, kitchen mistakes and
staff meals. Ingredients use the stock screen's purchase suggestions and the
same use. Neither counts what spoiled or went unsold. Each section ranks items by estimated days remaining
and gives a buy-by date one day before projected depletion, rounded down and
clamped to today. Days remaining are clamped at zero even if an estimate shows
a negative balance. An ingredient without a count shows an unknown balance.
Items unused in the past 14 days appear last.

Recovery checks for due schedules and retryable claims on each idle probe.
Yesterday's failed or stale claim is retryable before 03:00 restaurant time.
Recovery skips suspended restaurants, rechecks settings, plan entitlements
and mailbox confirmation before each send, and verifies that each
login-confirmed mailbox still belongs to the current owner or team member.
Each provider acceptance is recorded by restaurant, local report date and
lowercase address. Retries skip addresses already recorded and reuse the
same provider key for each outstanding mailbox. Low-stock-only reports with
nothing to report are suppressed. Both the confirmation and stop pages require
a POST. Each message also carries a one-click unsubscribe for its own address.

## Facturas (CFDI requests)

TableTap collects factura requests and hands the documents back; it does not
stamp CFDIs. The restaurant issues the factura in its own SAT or PAC system,
uploads the PDF and XML, and the records support delivery to the customer.
Available on every plan. PR 1 added the schema and RPCs. PR 2 added the
public intake, ticket links and form. PR 3 adds staff processing, document
uploads, monthly CSV and scheduled storage deletion. Customer email delivery
is separate integration work.

`POST /api/facturas/requests` accepts a restaurant id, fiscal details,
locale, and either a signed `ticketToken` or a typed purchase reference.
Manual submissions receive a generic acknowledgment. Ticket replays also
receive that acknowledgment by default. The intake form opts into the claimed
status when submitting a verified ticket. `POST /api/facturas/resolve` accepts the signed ticket token and
returns the restaurant name, printed folio, local settlement date, order
total, currency, and whether the online window is open. Only the server
signs tokens, which bind one restaurant and the receipt's ordered order ids.
Both routes are rate limited and send private, non-cacheable responses.
Manual requests and signed tickets have separate allowances per restaurant, so
typed requests cannot use up what ticket holders need. The online window shown
is the one `cfdi_submit_v1` applies: both read `cfdi_sale_month_v1`, and a
purchase with no single ledger month stays open and goes to review.

Paid receipts link to `/r/[restaurantId]/factura` from the diner receipt
prompt, PDF, and email. The signed link resolves the purchase before showing
fiscal fields. Split receipts and offline copies use manual intake, which
accepts the receipt folio, local purchase date, total, and currency.

Owners and managers can stop taking requests in Settings
(`restaurants.factura_requests_enabled`, on by default). Off, no ticket carries
the link, `/r/[restaurantId]/factura` tells the customer to ask the restaurant
and shows `factura_contact` when set, and `POST /api/facturas/requests` refuses.
Requests already received stay in the dashboard to be finished. The step
history shows people by name, or by email when they have none.

Data model (`supabase/schema.sql`, section "Facturas, PR 1 of 3"). Every table
is server-only: RLS on, revoked from `anon` and `authenticated`, every child
row tied to its restaurant by a tenant-qualified foreign key.

- `cfdi_requests`: source (`ticket` from a ticket link, `manual` typed by
  the customer from the restaurant QR, `assisted` recorded by staff), status,
  a hand-typed purchase reference (folio, date, amount, currency — required
  for `manual`), rejection reason, folio fiscal (`cfdi_uuid`, unique per
  restaurant), locale, and `needs_review` when staff must decide.
- `cfdi_claims`: which orders a request covers. `order_id` is unique, so an
  order belongs to at most one open or issued request.
- `cfdi_request_private`: the customer's RFC, legal name, fiscal CP,
  régimen, uso CFDI and optional email, in a row of its own so it can be purged.
- `cfdi_files`: the uploaded PDF (≤ 5 MiB) and XML (≤ 1 MiB), one of each,
  by derived storage key, SHA-256, upload ID and, for the XML, the folio
  fiscal its timbre carries (`stamp_uuid`). The server key may read it; every
  write goes through `cfdi_record_file_v1`.
- `cfdi_events`: who did what and when; no personal data.
- `cfdi_purge_queue`: storage keys of purged documents waiting to be deleted.
- `cfdi_upload_reservations`: keys handed out for uploads not finalized yet,
  with an expiry. No foreign keys and no access for any key.

Statuses: `new → in_progress → issued`, and `rejected` from either open
state with a reason the customer reads. `issued` needs both files uploaded
through the finalizer and the folio fiscal, which must match the XML's timbre
(`stamp_mismatch` otherwise). A rejection deletes the request's claims, so the
customer can send a new request for the same purchase. Both resolved states
are final. The stored values are English; the UI shows them as Nueva / En
proceso / Emitida / Rechazada (the i18n keys come with PR 2 and 3).

Who may submit. A `ticket` request is trusted with the order set it names
because the route (PR 2a) accepts only a signed ticket link and passes exactly
its orders; the database cannot tell a guessed order id from a real receipt.
A `manual` request is the customer typing folio, date, amount and currency.
An `assisted` request takes the signed-in staff login, and `cfdi_submit_v1`
checks inside the transaction that it may manage facturas (`forbidden`
otherwise), because assisted requests skip the cutoff.

`cfdi_submit_v1` locks the orders and checks that every one exists, belongs
to the restaurant, is settled (paid, not written off, not cancelled, not a
pending till sale, total above zero) and is not already claimed, so two submits
for one sale cannot both succeed (`claimed`). Online intake for a purchase
closes at local midnight on the first day of the next month
(`restaurants.timezone`), read with `clock_timestamp()` so a submit that waited
on a lock across midnight sees the new month. The month comes from the ledger
alone (`cfdi_sale_month_v1`): every payment attributable to the orders, by
allocation or by the payment's own order. When an order has no attributable
payment (pooled legacy account collections) or the payments fall in more than
one local month (installments, or orders paid in different months), nothing is
guessed: the request is recorded with `needs_review` and staff decide. A typed
request is filtered by the month of its typed date. Staff (`assisted`) may
record a request after the cutoff.

A typed request reserves nothing until staff match it (`cfdi_match_v1`): the
orders go through the same lock and unique claim as a ticket, and a customer's
typed request sent after the real sale's month closed answers `closed`. A
request with no claimed orders cannot be issued (`unmatched`).

`cfdi_transition_v1` locks the request and rechecks inside that lock that
the caller is the owner or a staff `owner`, `manager` or `contador`, holding
their staff row for share (`cfdi_may_manage_v1`). Issuing locks the claimed
orders and checks them again. A sale
cancelled, written off or returned to zero since the request answers
`sale_changed` and flags the request for review. A folio fiscal already on
another request answers `uuid_taken`, decided by the unique index so two
concurrent issues cannot both pass. Every function locks the restaurant row
first, then the request, the staff row and the orders, the order
`admin_delete_restaurant` uses.

`cfdi_files` keys are derived from the restaurant, request, kind and upload ID.
A CHECK binds each row to its own tenant's object and also accepts legacy keys.
An upload is two calls to `cfdi_record_file_v1` around the storage write: the
first reserves a fresh key for 15 minutes (or answers `stored` when the same
file is already recorded); the second, under the request's lock, checks the
reservation is live and the object is in the bucket, writes the row and
releases the reservation. Only an `in_progress` request takes files, a
recorded file is never swapped for a different one (`file_conflict`), and a
refusal after the upload expires the reservation so the purge removes the
object. Legacy rows (no upload ID, written before PDF/XML validation) do not
count towards issuing; uploading again replaces them once and queues the
legacy key.
Resolving a request sets `purge_after` to 90 days later. `cfdi_purge_v1` deletes the fiscal data
whose time is up, marks the request's files `purged_at`, and queues their
storage keys in `cfdi_purge_queue` (no foreign keys, so a pending deletion
outlives the request) for the server to delete from the bucket; the request,
its claims and its history stay, with a `purged` event. `cfdi_events` is
append-only through the functions: the server key may only read it.

**Contador role and stored documents (PR 3 schema).** `contador` is a staff
role that the staff dashboard limits to invoices. `cfdi_may_manage_v1` admits
it and `works_at` excludes it. Issued PDF and XML files live in the private
`cfdi-files` bucket, accessible by the server key. The 90-day purge and
restaurant deletion queue registered files and both legacy keys; expired
upload reservations also enter the queue. The daily Vercel cron calls
`cfdi_purge_v1` and deletes queued objects through the Storage API before
marking their entries complete.

### Staff dashboard

Owners and managers open Facturas from the dashboard on every plan. The
planned accountant login (`contador`) opens the same screen and can export
its CSV. Its drawer and dashboard home lead to Facturas, and the ordinary
operational page and API guards exclude it. The staff picker continues to
offer the roles supported by the current database. Staff reads and writes
take the restaurant and user from the verified session. They require
`cfdi_may_manage_v1` and scope every query by that restaurant. Staff API
requests are rate limited per restaurant and user. Invoice detail and order
search share a separate allowance. Refused API callers have an IP quota.

The inbox filters requests by status and flags those requiring review. The
detail shows fiscal identity while retained, the submitted reference,
matched orders and the latest request events first. A staff member can search
for settled orders using whole printed order or payment codes and select which
orders to match. The browser gets a reference that only works for that request,
never an order's id, because the id also opens the customer's receipt and
tracker (`src/lib/facturas/match.ts`). The match RPC checks the real purchase and the cutoff.
Start, issue and reject use the transition RPC. Rejections require a reason.
Issuing requires both validated documents, matched orders and a fiscal UUID
that matches the stamp in the uploaded XML.

Staff upload each file separately during processing. The private
`cfdi-files` bucket stores each upload under its own derived key. The server
checks the PDF header, trailer and cross-reference section, parses the CFDI
XML with document types disabled, and records SHA-256 and byte count. Each
upload reserves cleanup before sending bytes. Finalization locks the request
and rechecks staff authority and processing status. Identical retries succeed
for a registered upload. Different bytes require a new request after a validated
upload is registered. In-progress legacy uploads require revalidation. The
file route returns 413 above 5 MiB for PDFs or 1 MiB for XML. On Vercel, the
full PDF limit requires the larger project request allowance.

The CSV lists requests received in the restaurant's current calendar month,
across all statuses. It includes the shopper's reported sale reference,
workflow status, fiscal UUID and the retained RFC and legal name. Purged
identity fields are blank. Responses are private and non-cacheable. Free
text that starts with a spreadsheet formula prefix after Unicode normalization
receives a visible `_ ` prefix in the CSV.

## Order ahead (pickup)

A customer orders from the restaurant's link, pays online, and collects at
the counter as soon as the food is ready. Owner decisions (2026-12-09):
Servicio, Casa and Grupo only (`plan_limits.allows_pickup`, `can(limits,
"pickup")`); prepaid online only; ASAP only, 20 minutes' preparation by
default; the ready notice is the tracker page plus an optional email (no
SMS); after a 30-minute grace a manager decides any no-show refund. It ships
in six PRs. PR 1 (data, entitlement, compatibility) adds nothing a customer
can reach in production: public intake stays off through PR 5, and every normal
restaurant starts switched off. The PR 6 development mock seed is the explicit
gate fixture exception described below.

Data model (`supabase/schema.sql`, section "Order ahead (pickup), PR 1 of 6").
Every new table is server-only: RLS on, revoked from `anon` and
`authenticated`, granted to `service_role`.

- `orders.fulfilment`: `standard` (default, every existing row) or `pickup`.
  It never changes (`keep_order_fulfilment` trigger). A pickup has no table,
  table label, sitting or account (`orders_pickup_shape`), and is prepaid:
  never written off, and paid whenever it is live, i.e. not `pending_payment`
  or `cancelled` (`orders_pickup_prepaid`).
- `order_pickups`: the pickup's progress, no personal data — status
  (`awaiting_payment → confirmed → ready → picked_up`, or `no_show`,
  `cancelled`), the frozen `prep_minutes` and `promised_at`, and when each
  step happened. Its key `(restaurant_id, order_id, fulfilment)` references
  `orders`, so it can only hang from a pickup order of its own restaurant.
- `order_pickup_private`: the customer's name, optional email and optional
  phone, in its own row to be purged 30 days after resolution
  (`purge_after`). Read through `pickup_contact_v1(restaurant, user, order)`,
  which answers only the owner, a manager or a cashier of that restaurant.
- `restaurant_pickup_settings`: `enabled` (false) and `prep_minutes` (20,
  5–120). No row means off. `pickup_available_v1(restaurant)` is the tier
  flag (an expired trial counts as Carta) and the switch together; the
  checkout PR adds pause, hours, a serving menu and Connect at write time.

Compatibility. A pickup has no table, so it looks like a counter order to
every reader that asks only for `table_id is null`. Because it is prepaid,
every reader of debt — open bills, counter and table collection, bill
discounts, write-offs, account debt, the pay-later quota
(`counter_pay_later_full`) — already leaves it out by asking for unpaid,
live orders, and the database refuses a pickup that would be anything else.
The counter readers also exclude it by name (`fulfilment <> 'pickup'` in
`fetchCounterBill`, `readDiscountableBill`, `/api/table-payment`,
`/api/bill/write-off`, the open-bills screen and `unpaidOrders`), and the
till's settlement (`settle_orders_v2`) refuses it with `not_owed`. Its
payment is a card payment like any other: revenue, the ledger
reconciliation and receipts count it. Walk-ins and orders whose table was
deleted are `standard` and behave as before.

Checkout and settlement (PR 2; section "Order ahead (pickup), PR 2 of 6").
The customer, settings and tracker screens are PR 3 (below).

- Settings. `POST /api/settings` takes `pickup_enabled`, `pickup_prep_minutes`
  (clamped to 5–120) and `pickup_hours` (the menu-schedule shape, in the
  restaurant's time zone) and saves them in `restaurant_pickup_settings`
  (`src/lib/pickup-settings.ts`). The owner sets all three; a manager may
  switch it and change the time, not the hours. Switching on needs the tier,
  live hours and card payments; switching off needs nothing. The database
  refuses `enabled` without live hours (`restaurant_pickup_settings_hours_live`).
  Unlike a menu, no hours means closed.
- Intake. `pickup_intake_v1(restaurant)` answers null when a pickup can be
  taken now, or `off` (tier, switch, hours or card payments), `paused`
  (orders paused, suspended or closing) or `closed` (outside the hours, by
  the same evaluator as menu hours). The checkout route asks it before
  reserving anything; the writer asks it again under the money lock.
- Checkout. `POST /api/checkout` with `fulfilment: "pickup"` and `pickup:
  { name, email?, phone? }`. Refused with a table, with pay later, without a
  name or with an email or phone that is not real (`src/lib/checkout/pickup.ts`),
  and with a restaurant id that is not a hyphenated UUID; the canonical
  lower-case id is used from then on, so another spelling never opens another
  allowance. Ten attempts per address per restaurant in ten minutes (fails
  closed). It prices like any card order and refuses a total of zero;
  Stripe's cancel URL adds `&pickup=1`. Settlement tells a pickup by its
  order's `fulfilment`, never by Stripe metadata. The retry scope adds only
  `pickup:asap`, never who collects it (`orders.request_scope` is readable by
  staff and outlives the purge); a retry naming somebody else is refused
  against `order_pickup_private`. `create_pickup_order_v2` writes, under the
  money lock, the pending order (fulfilment `pickup`, no table, sitting or
  account, `customer_name` = the pickup name, as counter orders keep it), its
  stock and coupon, the frozen Stripe request on the restaurant's own
  connected account, the `order_pickups` row (`awaiting_payment`, the
  preparation time, promised now + that time, and `client_key`, the pickup
  limiter's keyed hash of address and restaurant) and the contact. At most 2
  pickups per client and 20 per restaurant await payment at once (owner
  2026-12-10). `create_pickup_order_v1`, which had no client cap, reached dev
  before review and now refuses to run.
- Settlement. The payment is the single-order card payment every counter card
  order uses (`settle_single_card_order_v1`): one card payment against the
  order, `paid = true`, status `received`. Marking it paid confirms the pickup
  in the same transaction (`confirm_pickup_payment` trigger): `confirmed`,
  and the promise moves to payment + preparation time if that is later.
  Webhook and recovery replays change nothing. An open page is honoured even
  if pickup was switched off since. Expiry deletes the pending order
  (`abandon_pay_now_order_v1`), and its pickup and contact rows go with it.
- Money. `pnpm money` checks that every pickup order has its progress row,
  that `awaiting_payment` means an unpaid pending order and every later state
  a paid one, and that every paid pickup is covered by a card payment of its
  own (`scripts/money-pickup.mjs`). Every reader of `orders.paid` sees a paid
  pickup exactly as a paid counter card order: revenue, receipts and the
  ledger count it, and no bill, split, account or collection path reaches it.

Customer and settings screens (PR 3; no schema).

- Settings. `PickupCard` ("Recoger en el local") in Settings → Operación,
  read from `restaurant_pickup_settings` by the settings page (no row = off,
  20 minutes, no hours). The owner switches it, sets the preparation time
  (saved when the field is left, 5–120) and edits the hours with the menu's
  `ScheduleDialog`; a manager sees the switch and the time, and the hours
  read-only (the route refuses `pickup_hours` from a manager with
  `settingNotAllowed`). While it is on, `PickupShare` says whether customers can
  order right now, asked of `pickup_intake_v1` as checkout asks it (open, outside
  the hours, orders paused, or hours or card payments missing), and shows the
  restaurant's general link with a copy button. Off the tier the card shows `PlanLock` ("Pedir para
  recoger viene con …") and only a switch left on can be turned off. Every
  refusal (`pickupNeedsHours`, `pickupNeedsCard`, the plan) is the route's
  own message, and the switch goes back.
- Entry. Only `/r/[restaurantId]` asks `loadPickupOffer`
  (`src/lib/pickup-offer.ts`: `pickup_intake_v1` null, then the prep minutes
  and hours); a table QR, found or not, never offers pickup, and neither does
  Caja's read-only menu. A failed read hides the choice. The cart then shows
  "¿Cómo lo quieres?" — "Aquí en el local" (chosen) or "Para recoger"
  (`PickupChoice`). Choosing pickup asks a required name ("Nombre de quien
  recoge"), shows the pickup hours, "Listo aproximadamente a las …" (now +
  prep, the restaurant's clock), the optional email and phone with the
  `pickupReady.*` hints, the no-show notice (30 minutes after it is ready,
  then the restaurant decides any refund) and the 30-day deletion line
  (`PickupDetails`). Only the card button remains: no counter, no pay later.
- Request. `useCheckout` sends `fulfilment: "pickup"`, `pickup: { name,
  email?, phone? }`, `tableId: null`, `payLater: false` and no
  `customerName`. Email and phone stay in memory (`usePickupMode`): never in
  storage or the address; the name is remembered as a counter order's is.
- Return. Stripe's cancel URL carries `&pickup=1`; the menu reopens the cart
  in pickup mode only while pickup is still open (`returnsToPickup`), then
  takes the parameter out of the address.
- Checks. `pickup-mode.spec.ts`, `useCheckout-pickup.spec.ts`,
  `cart-pickup.react-component.spec.tsx`, `pickup-role-split.spec.ts`. The PR 6
  development mock seed enables all-day pickup with the default 20-minute
  preparation time. The demo has no card processor, so `pickup_intake_v1` still
  answers off; `layout`, `promises` and `api` lend it a fake account for the
  checks that need intake open and take it back. The presentation demo
  (`FEED_DEMO`) also has pickup on, open for real through its kept Stripe link;
  any other production seeding keeps it off. Two paid, card-backed demo pickups (ready and picked up)
  have obviously fake private contacts; the ready progress row is inserted
  before its private contact, so it cannot enqueue a demo ready email.

- Found by owners (2026-12-27). Every plan with it lists "Pedidos para recoger,
  pagados en línea" on its card, and "Para empezar" has an optional "Recibe
  pedidos para recoger" step that opens the settings card. Like the terminal
  step, it never brings a finished list back. It stays off for every restaurant
  until its owner switches it on.

Kitchen, handoff and no-shows (PR 4; section "Order ahead (pickup), PR 4 of 6").
Production intake stays off through PR 5.

- Handoff reference. Every `order_pickups` row gets `handoff_ref`, five
  characters from `ACDEFHJKMNPRTUVWXY34679` (`assign_pickup_ref` trigger),
  unique among the restaurant's unresolved pickups (`order_pickups_active_ref`).
  It is random, not derived from the order id, which is the customer's tracker
  credential. The tracker (PR 3) shows it; the counter matches it.
- The pass. `kitchen_tickets` carries `fulfilment`, `pickup_ref` and
  `pickup_promised_at` (`sync_kitchen_ticket_v3`, which replaces v2 on the
  `orders_sync_kitchen_ticket` trigger). An unpaid pickup never gets a ticket
  (and `orders_pickup_prepaid` already keeps one out of the live statuses).
  The board card says "Para recoger", the reference and "Para las HH:MM" on the
  kitchen's feed; the staff feed (`orders`) has only the label. A ready pickup
  card offers no "Entregado": it reads "Se entrega en caja". The printed kitchen
  ticket prints "Para recoger · ref · name" and "Para las HH:MM", never a contact.
- Status. `sync_pickup_status` follows the order: `ready` when the order is
  ready (the board, or the last station through `mark_station_ready_v2`), back
  to `confirmed` (ready_at cleared) when a plate is sent back, `cancelled` when
  the order is cancelled (its refund is the cancellation's, through
  `prepare_order_refund_manager_v1`). Completion is written only by the two
  functions below: `guard_pickup_completion` refuses `status = 'completed'` on a
  pickup unless the transaction names it in `tabletap.pickup_writer`, so the
  board's PATCH (which also answers `apiErr.pickupHandoffOnly` first), a
  waiter's delivery and `complete_when_paid` (now standard orders only) never
  complete one. A return on a picked-up pickup leaves its status alone; the
  refund is in `order_adjustments`.
- Handoff. `POST /api/pickups { ref }` (owner, manager, cashier:
  `actingCounter`) calls `hand_over_pickup_v1(restaurant, user, actor, ref)`:
  money lock, the role reread (`pickup_staff_role_v1`, restaurant row FOR
  SHARE), then the order and pickup rows FOR UPDATE — the order every
  cancellation and return takes, so a handoff and a refund never both win.
  Only a paid, ready pickup: `picked_up`, `picked_up_at`, `picked_up_by`, the
  order `completed`, a `picked_up` user log. A repeat answers `handed` with
  `replay: true`; a cancelled one `inactive`, a no-show `resolved`, one still
  cooking `not_ready`, an unknown reference 404. No plan check.
- No-show. `POST /api/pickups/no-show { orderId, decision: refund|keep,
  reason, ref }` (owner or manager) calls `resolve_pickup_no_show_v1`: same
  locks; only a paid, ready pickup, 30 minutes after the later of
  `promised_at` and `ready_at` (`early` with `dueAt` before). The order is
  completed and the decision recorded apart from the status
  (`no_show_by`, `no_show_decision`, `no_show_reason`, `no_show_at`,
  `no_show_adjustment`; constraints `order_pickups_no_show_decided` and
  `_refund`). A refund is a full `return_on_order_v1` (reason `no_show: …`,
  `ref` as its operation reference, so a retry is the same request): the
  Connect refund obligations every return creates, sent by the route with
  `executeOrderRefund`; one Stripe could not finish stays in Pedidos' returns.
  A return never restocks, so the prepared food stays consumed (a
  cancellation, by contrast, gives reserved stock back). The same decision
  again replays; the other one answers `decided`.
- The desk (`PickupDesk`). Paid pickups being made or ready, from
  `GET /api/pickups` (server-only table; polled every 15 s): reference, name,
  status, "Para las HH:MM", items, "Entregar" on a ready one, and for an owner
  or manager "No se presentó" once the grace is over (dialog: keep or refund,
  a required reason). Shown on the till (also when the subscription is locked
  or the tier has no till) and on the board for owner, manager and cashier.
  On a tier without the board (Caja) the board stays open while a paid pickup
  is live, so accepted orders are still made. History labels a pickup and how
  it ended (`GET /api/pickups?orders=`).
- The till's counter strip (`useCounterPickup`, `/dashboard/pos`) and the
  waiter's ready strip (`readyToDeliver`) leave pickups out on purpose: a
  pickup is handed over at the desk by reference, and their "handed over" is a
  board completion the database refuses for a pickup. The waiter's ready badge
  counts standard orders only.
- Standard-only money paths refuse a pickup by name instead of the raw
  `orders_pickup_*` check violation: `account_charge_v2` (so v1 and v3) and
  `write_off_orders` answer `{outcome: 'pickup'}`, `write_off_remainder_v1`
  the same, `approve_write_off_request_v2` `'pickup'`; the routes answer 409
  `apiErr.pickupNotOwed`.

Ready email and contact purge (PR 5; section "Order ahead (pickup), PR 5 of 6").
Production intake stays off through PR 5.

- The job. `pickup_ready_jobs` (server-only, RLS on, no anon/authenticated
  access): one row per order and channel (`email`), with `status` (`pending`,
  `sending`, `sent`, `failed`, `uncertain`, `skipped`), `attempts` (at most 6),
  `next_attempt_at`, a lease (`lease_token`, `lease_until`),
  `first_attempt_at`, `outcome_unknown` and `last_error` (a status or code,
  never provider text). It holds no contact. `idempotency_key` is
  `pickup-ready-<order_id>`, checked by the table. The `enqueue_pickup_ready`
  trigger on `order_pickups` inserts it in the transaction that makes the pickup
  ready (the board or the last station), only when the private row has an email;
  `on conflict do nothing`, so a plate sent back and readied again queues nothing new.
- The worker. `/api/cron/recover` runs `recoverPickupReady`
  (`src/lib/recovery/pickup-ready.ts`) alongside the other jobs, and the idle
  probe runs everything when `pickup_ready_due_v1()` says a notice is due.
  `claim_pickup_ready_jobs_v1(limit, lease_seconds)` locks due jobs (`skip
  locked`) and answers the address and locale from the private row, the
  restaurant's name and the handoff reference. A pickup sent back keeps its job
  waiting; a resolved pickup or a purged contact finishes it `skipped`; an
  expired lease counts as an unknown outcome. The send goes through `sendMail`
  with the job's key and `throwOnUncertainDelivery`; then
  `finish_pickup_ready_job_v1(job, lease, outcome, retry_seconds, error)`, only
  by the lease that claimed it: `sent`, `retry` (Resend refused and said so,
  e.g. 429; backoff 1, 2, 4, 8, 16 minutes), `unknown` (a 5xx, a 409, a dropped
  reply: retried with the same key, which Resend deduplicates for 24 hours) or
  `failed` (a refusal no retry fixes). An unknown outcome 23 hours after the
  first attempt, or after six attempts, is `uncertain` and never sent again; the
  pickup desk shows "No sabemos si el aviso llegó" on that row. Without
  `RESEND_API_KEY` nothing is claimed, so no attempt is spent. The tracker never
  depends on the email.
- The email (`src/lib/recovery/pickup-ready-mail.ts`, `pickupReady.*` keys):
  "Tu pedido {ref} está listo para recoger", the restaurant's name, a link to
  `/order/<id>`, in the customer's language (`order_pickup_private.locale`,
  written by `create_pickup_order_v2` from the checkout's locale), Spanish
  otherwise. The sender's name is the restaurant's.
- The purge. Resolving a pickup (handed over, no-show, cancelled) sets
  `purge_after` to 30 days later (`arm_pickup_contact_purge` trigger; pickups
  resolved earlier were back-filled from their resolution). Each recovery run
  calls `purge_pickup_contacts_v1()`: it deletes the private row (name, email,
  phone, locale) and clears `orders.customer_name` (and so the pass's copy), at
  most 500 a run, but holds an order while a refund operation on it has not
  succeeded, a duplicate charge listing it is not returned (`refunds_due`), a
  dispute on it is open, or its notice is being sent.
- Copy. The `pickupReady.*` keys also hold the checkout's words for the
  optional email and phone and the 30-day deletion, shown by the cart's
  `PickupDetails` (PR 3). The privacy notice describes pickup contacts since
  version 2026-12-18 (`privacy-es.json`: the data, who sees it, the
  ready-notice purpose, the email provider and the 30-day deletion with its
  holds).
- Checks. `scripts/sql-contracts/pickup-ready.mjs` (one job across ready twice,
  none without email, claim/lease/reclaim and the stable key, retry and fail,
  uncertain after the window, cross-tenant, the purge and its holds);
  `src/lib/recovery/__tests__/pickup-ready.spec.ts` (Resend mocked).

Notes for later PRs.

- PR 6 gate coverage: `demo-coverage.spec.ts` now requires seed data for
  `restaurant_pickup_settings`, `order_pickups` and `order_pickup_private`;
  `pickup_ready_jobs` remains intentionally unseeded because a ready email job
  is delivery work. `layout-paths.mjs` opens the cart's pickup choice and routes
  the tracker through a ready pickup, while the existing owner/manager board
  and cashier till paths render the seeded desk. `promise-cases.mjs` checks an
  open choice, no choice while paused or outside pickup hours, owner hours
  editing, and the manager's read-only hours. `api-cases/pickup.mjs` checks
  settings, checkout and desk routes with named refusals; `api-cases/diner.mjs`
  checks the pickup tracker projection. `pnpm money` reconciles the seeded
  pickups against their card payments.
- Covered by `pnpm api`: a locally signed Connect completion event settles a
  saved pickup attempt through the kitchen and cashier handoff, including
  duplicate delivery and refused account, amount and signature variants. Not
  covered: Stripe's own hosted page, real capture, and a real no-show refund.
- Done (2026-12-18): the privacy notice's pickup paragraph and its PDFs.

## Saldo: the ledger, caps and lost-card controls (PR 2 of 6)

**The owner's switch and the pilot (2026-12-19).** Ajustes has a Saldo card for
the owner: the switch, and every limit. `POST /api/saldo/settings` saves them
with `saldo_configure_v1`. Switching on needs the restaurant's id in the
server-only `SALDO_PILOT_RESTAURANTS` (comma-separated ids; unset, or with
anything in it that is not an id, it allows nobody), besides the plan and MXN
the database checks. The card is absent outside the pilot, unless Saldo is on:
switching off never needs the list. Nobody is on it until Stripe and an
accountant have signed off in writing.

Saldo is a prepaid balance in MXN that the issuing restaurant accepts for its
own sales. The restaurant receives the money and owes the balance. This PR is
the ledger only: no top-up, no spending, no screen. PR 3 (loads) and PR 4
(spend) call the primitives below; PR 5 adds returns and the money
reconciliation; PR 6 adds terms, reporting and the switch on screen. Build
plan: `loop/codex/saldoplan-answer.md`.

**Off by default, twice.** The tier must carry it (`plan_limits.allows_saldo`:
Servicio, Casa and Grupo; `can(limits, "saldo")`) and the owner must switch it
on (`saldo_settings.enabled`, no row = off). `saldo_available_v1` also needs
the subscription not locked, the restaurant not closing and its currency MXN.
Only new value asks: a downgrade, a lock or switching off stops loads and
bonus, never spending what a customer already holds.

**Money.** Integer centavos, MXN only. No expiry, no fees, no transfers, no
cash-out, spendable only at the issuing restaurant (Grupo too: per
restaurant). The balance is never stored: it is the sum of `saldo_entries`,
an append-only journal (`load`, `bonus`, `spend`, and `return` since PR 5a,
which refills the lots a sale drew). Every load or bonus opens a
funding lot (`saldo_lots`, `paid` or `bonus`); every spend draws from lots
(`saldo_lot_draws`), **bonus first**, oldest first, and records its paid and
bonus parts on the entry. Available = posted − active, unexpired holds
(`saldo_holds`). A pending load (`saldo_load_reservations`) reserves cap
headroom until it posts, is cancelled, or expires.

**The card is the credential.** An account (`saldo_accounts`) belongs to one
restaurant and one loyalty card; the card's printed QR is a bearer credential
(owner decision 2026-12-08). Holds and spends take the keyed digest of the QR
shown and compare it with the card's current `credential_digest` under the
lock, with the card row held FOR SHARE, so a reissue that commits first
revokes the old code for that write too. Deleting the card unlinks it (the
foreign key sets `card_id` null) and keeps every money row. Deleting a card
or a restaurant is refused by trigger while a balance, a pending load (even
expired: a late capture may arrive) or a live hold remains;
`admin_delete_restaurant` answers `saldo` for it and archives the saldo
tables with the other books. The two routes that delete a card — the manager's
`DELETE /api/loyalty/lookup` and the diner's `DELETE /api/rewards` — answer
that refusal with a 409 and a message for each (`saldoBlocksCardDelete`,
`src/lib/saldo/delete-refusal.ts`), not a 500.

**Caps**, checked under the lock when a load is reserved, counting other
pending loads. Stored per restaurant in `saldo_settings`; the per-card caps
may be lowered but never raised past the pilot's.

| Cap | Default | Column |
| --- | --- | --- |
| One load | MX$1,000 | `max_load_cents` (≤ 100000) |
| Posted + pending balance | MX$2,000 | `max_balance_cents` (≤ 200000) |
| Gross loads per card, rolling 24 h (posted by posting time + pending) | MX$2,000 | `max_card_loads_24h_cents` (≤ 200000) |
| Restaurant's outstanding saldo + pending | MX$50,000 | `venue_max_exposure_cents` |
| Restaurant's loads, rolling 24 h | MX$20,000 | `venue_max_loads_24h_cents` |
| One cashier's till loads, rolling 24 h | MX$5,000 and 20 loads | `cashier_max_loads_24h_cents`, `_count` |

Bonus credit counts toward the balance and venue exposure caps, not the 24-hour
load caps (it is not money in). A reservation that is still live held its room,
so it posts even if the rolling, exposure or cashier caps were lowered since;
only the balance cap is always checked. Posting one that has **expired**
re-checks the balance, the rolling card, venue and cashier caps and the venue
exposure as of the posting time, counting posted loads and other live
reservations, because it no longer held its headroom (Codex review of #887). On
captured online money a refusal there becomes the load's one refund obligation
(PR 3).

**Lost card.** A manager or owner freezes the account
(`saldo_freeze_v1`). A frozen account refuses loads, bonus, holds and spends;
holds can still be released and an already-reserved load can still post (its
money was received). A card that turns up is unfrozen, which needs a second, different manager or
owner (one person alone could thaw a card its customer reported lost); one that does not is
reissued with `saldo_reissue_card_v1`: the account must be frozen, two
different people approve (each a manager or owner), and a funding-evidence
reference is recorded. The card keeps its id and gets a new random code, so
the old QR (and its Wallet pass) stops working in the same transaction; the
journal, lots and 24-hour history are untouched; the account is active again.

**Every write** is a SECURITY DEFINER function with an empty search path,
service_role only, that takes `lock_restaurant_money` first and is scoped by
restaurant. Each is idempotent on a client key (8–200 characters): the same
key with the same details answers the first result (`replayed: true`), with
other details it is refused. A source (`source_type`, `source_ref`) credits
or debits once per kind, a reservation posts once and a hold is captured once.
The tables have RLS on, no policies, and service_role may only read them; the
journal, lots, draws, audit and terms are immutable by trigger. Staff
decisions (configure, freeze, unfreeze, reissue) write `saldo_audit`, with the
second approver for unfreeze and reissue; money
movements carry their actor on the entry, and till loads their cashier.
Refusals raise `saldo_refused:<code>`; `src/lib/saldo/refusal.ts` lists them
and a spec keeps the two lists equal.

| Primitive | For |
| --- | --- |
| `saldo_available_v1(restaurant)` | may new value be issued here now |
| `saldo_balance_v1(restaurant, account)` | posted, paid, bonus, held, pending, available |
| `saldo_open_account_v1(restaurant, card)` | one account per card |
| `saldo_accept_terms_v1(restaurant, account, version, text_hash, key)` | needed before any load |
| `saldo_reserve_load_v1(restaurant, account, amount, channel, cashier, expires_at, key)` | PR 3, before the money is taken; `channel` online, cash or terminal; a till load names its cashier; ≤ 24 h |
| `saldo_post_load_v1(restaurant, reservation, source_type, source_ref, actor, key)` | PR 3, once the money is proven |
| `saldo_cancel_load_v1(restaurant, reservation, reason)` | PR 3, money that will not come |
| `saldo_post_bonus_v1(restaurant, account, amount, source_type, source_ref, actor, key)` | promotion credit |
| `saldo_place_hold_v1(restaurant, account, digest, amount, expires_at, source_type, source_ref, key)` | PR 4, mixed tender; ≤ 2 h |
| `saldo_release_hold_v1(restaurant, hold)` | PR 4 |
| `saldo_debit_v1(restaurant, account, digest, amount, hold, source_type, source_ref, actor, key)` | PR 4, one debit per sale |
| `saldo_freeze_v1(restaurant, account, actor_user, reason, key)` | lost card |
| `saldo_unfreeze_v1(restaurant, account, actor_user, approver_user, reason, key)` | card found, second approver |
| `saldo_reissue_card_v1(restaurant, account, actor_user, approver_user, evidence_ref, reason, key)` | lost card, second approver |
| `saldo_configure_v1(restaurant, owner_user, enabled, caps, key)` | the switch and caps, owner only |

The TypeScript adapters are in `src/lib/saldo/` (`ledger.ts`, `controls.ts`).
Checked by `pnpm sql` (`scripts/sql-contracts/saldo*.mjs`: caps, bonus-first,
holds, frozen, reissue, replay, cross-tenant, immutability, deletion) and
`pnpm money` (`scripts/money-saldo.mjs`: every credit has its lot, every spend
drew its amount, journal = lots per account and kind, holds ≤ balance).
Spending is PR 4, returned sales PR 5a, refunded top-ups PR 5b and money Stripe
pulls back PR 5c, below, with the balance report by date.

## Saldo: loading online and at the till (PR 3 of 6)

How money comes in. A **funding** (`saldo_fundings`) is one load's evidence
and receipt: the reservation that held its cap headroom, its rail
(`stripe_checkout`, `cash`, `terminal`), that rail's unique reference
(`source_ref`: the Checkout session, the cash funding's own id, the terminal
voucher; unique per restaurant and rail), and once credited its journal entry
(`source_type` `saldo_funding`, `source_ref` the funding id) and its own
receipt folio (`folio`, per restaurant). Loads stay outside `orders` and
`payments`: a top-up is a liability, never a sale. Fundings and refund
obligations only move forward, by trigger.

**The customer's screen (2026-12-19).** `/rewards` shows a card's balance, its
last receipt number and a top-up form (`SaldoBalance`, read by `cardSaldo`). The
form appears only where a top-up would be accepted; a balance shows even after
the switch is off. A frozen card shows no receipt number, because that number is
what proves the balance when a card is lost. The tab keeps the request's key and
the page's 15-minute card handle, never the code: cancelling and trying again
reopens the same Stripe page, and the way back reopens the same card. The page
says the payment was received, never that the balance is there: only the webhook
or recovery credits it.

**The till's screen (2026-12-19).** Cuentas has a top-up card for owner, manager
and cashier (`SaldoLoadCard`, `SaldoLoadDialog`), shown only where
`saldo_available_v1` answers true: after the switch is off, old balances can
still be spent and refunded but not topped up. The customer's acceptance is a
box the cashier ticks under the full terms, and the version shown is the one
sent. The request holds the card's code, so it is never stored: while an answer
is missing the window stays open and only the same request, under the same key,
can be sent again.

**Online** (`POST /api/saldo/load { restaurantId, code, amountCents,
termsVersion, key }`, a diner). The card's code is the credential, read from
the body only and digested at once. Refused unless saldo is available here
(tier + switch, `saldo_available_v1`) and the restaurant can take cards. The
route records the terms version and the hash of their text
(`src/lib/legal/saldo-terms.ts`, published at `/terminos/saldo`; a lawyer has
not reviewed them yet), reserves the load under every cap
(`saldo_open_online_load_v1`, reservation 2 h), and saves the exact Checkout
request with the attempt. The page is a **direct charge on the restaurant's
connected account** in MXN, no TableTap fee, opened under the idempotency key
`saldo-load-<funding>` and bound to the attempt
(`saldo_bind_online_load_v1`) before its URL is answered. Nothing is credited
there. The signed Connect webhook (`checkout.session.completed`) or the
recovery job credits it with `saldo_credit_online_load_v1`, which compares
account, mode, session, currency, amount and payment intent with the saved
attempt and writes nothing if one differs (`funding_mismatch`). A duplicate
delivery answers the first outcome. `checkout.session.expired` cancels the
reservation (`saldo_expire_online_load_v1`). A capture that cannot be credited
(over the balance cap when it posts, over a rolling or exposure cap when its
reservation had expired, or its reservation already cancelled) becomes **one refund obligation** (`saldo_refund_obligations`, unique per
funding), sent at once on the same charge and account
(`src/lib/saldo/refund-obligation.ts`, idempotency key
`saldo-refund-<funding>`) and recorded with
`saldo_finish_refund_obligation_v1`; recovery retries it. If Stripe fails or
cancels that refund later (`refund.failed`, or `refund.updated` to failed), the
Connect webhook moves the obligation to `failed`, even from `refunded`
(`saldo_fail_refund_obligation_v1`, which matches account, mode, refund and
amount). Failed obligations are counted with the cases to review in the
platform health panel and the recovery result. A posted load on a
frozen account or after saldo is switched off still credits: the money was
received. Top-up sessions never reach the order paths, and their refunds queue
no fee reconciliation. Recovery (`src/lib/recovery/saldo-loads.ts`, job
`saldo_loads`) reads pending attempts older than two minutes from Stripe,
replays an unbound attempt's frozen request to get its session back, and
sends due obligations; three permanent failures leave a row for review. The
count is `recovery_failures`, the only column of either table the server's role
may update directly.

**Till** (`POST /api/saldo/till-load { code, amountCents, rail, terminalRef?,
termsVersion, key }`, owner, manager or cashier). `saldo_till_load_v1` writes
the evidence and the credit in one transaction. Cash needs an open shift in
MXN and counts in the drawer as money in, never as a sale (`cash_shift_totals`
→ `saldoLoads`, included in `expected`; the open shift and the printed close
show it as its own line when there was any). A terminal load names its voucher
reference, used once per restaurant. The cashier is re-read under the lock and
the cashier caps apply; the route checks the role before it reads the card, so
any other login opens no account and records no terms. Online only: a body carrying the offline till's
`offline` field is refused (`refusal: "offline"`).

Both routes are rate limited **fail-closed** (`onError: "refuse"`) and answer a
refusal as `{ error, refusal }` (`src/lib/saldo/route-refusal.ts`). Top-up
promotions (bonus credit on a load) are not part of this PR. Checked by
`pnpm sql` (`scripts/sql-contracts/saldo-loads.mjs`: credit once on replay,
mismatched facts refused, expiry cancels the reservation, an uncreditable
capture is one obligation, cash needs an open MXN shift, a terminal reference
is used once, frozen/off/downgrade refuse new loads, cross-tenant, written
once), `pnpm money` (`scripts/money-saldo-loads.mjs`: every load entry has one
credited funding of its amount, every credited funding its evidence, every cash
load sits in its open MXN shift, a closed shift's expected cash includes them
(`scripts/money-shifts.mjs`), every funding owed back has one obligation,
every reservation agrees with its funding) and `pnpm api`
(`scripts/api-cases/saldo-loads.mjs`: refusals only, since a credited load
leaves journal rows that cannot be deleted). A failed refund
obligation is settled as PR 5b describes, below.

### Paying with the balance (PR 4 of 6, 2026-12-18)

`saldo` is a tender in `payments`. A saldo payment is in MXN, carries no tip,
processor, voucher, drawer or customer account (`payments_saldo_shape`), is
allocated to its orders like any receipt, and has exactly one debit in the
journal: `saldo_entries.source_type = 'payment'`, `source_ref` the payment's id.
`saldo_check_payment_link` checks both directions at commit. Staff screens
offer the shared spend flow described below.

**Staff spend in two steps.** `POST /api/saldo/quote { code, key, maxCents?,
posRef, items, tipPct?, tipAmount? }` (owner, manager, cashier) or `{ code, key,
maxCents?, tableId, orderIds, tipCents? }` (also waiters) freezes what is owed
(`saldo_quotes`) and holds the balance for 15 minutes. The amount is the
database's, from the live orders or the priced cart; the caller sends only a
ceiling. Saldo pays food and service, as much as it has; tips and the rest go to
cash or the restaurant's terminal. A counter sale is then rung by
`POST /api/pos/order` with `saldoQuote` and the other tender's `method`
(`"saldo"` when there is none), through `ring_pos_saldo_sale_v1`; a bill, whole
or the orders one person pays for, by `POST /api/saldo/collect { quoteId,
method?, terminalRef?, skipTicketEmail? }` (`saldo_settle_quote_v1`). Payments,
allocations, debits, the other tender and the paid orders are one transaction
under `lock_restaurant_money`. Any change since the quote refuses it whole
(`quote_stale`, `order`) and writes nothing. When the hold has lapsed, a late
collection settles only if the balance is still there (`hold_expired`
otherwise): the bill then stays owed whole, and what a terminal already took is
recorded as an ordinary partial collection. A quote ends after two hours. A
newer quote of the same card for the same sale replaces the older one, and
`POST /api/saldo/cancel { quoteId }` gives the held part back.
The staff screens share one quote dialog (`useSaldoSpend`). It scans or accepts
the card code, shows what the balance covers and what is left, then records the
rest as cash or the restaurant's terminal payment. The till submits the same
`posRef` and quote to `/api/pos/order`; bills submit the quote to
`/api/saldo/collect`. The code stays in component memory.

A collection, once sent, ends only as recorded or refused. While its answer is
lost the tender cannot change, "try again" repeats the same request, and
leaving asks `/api/saldo/cancel` first: under the money lock that either gives
the quote back, so it can never be collected, or answers `quote_settled`, and
the dialog then repeats the request to finish the sale. With no answer the
dialog stays open. After an unanswered send, only a refusal that names the
quote counts as one (`spendOutcome`); a rate limit or a closed kitchen does
not. The till keeps the quote's id on the device (`tt-pos-cart:<id>:saldo`,
never the card's code) from before the send until it is resolved. A reload asks
the same question and charges nothing until it is answered
(`useSaldoRecovery`): a collected cart is cleared, any other is charged again.
A refusal after a terminal charge says what to do with it: a partial payment on
a bill, a cancelled terminal charge at the till, which has no bill. The
confirmation says what is left on the card, except on a replayed till sale,
whose stored ticket does not carry it.

The button is decided on the server: it is shown for MXN when the plan carries
Saldo and its owner switch is on, or when this restaurant already has an
account. Account data and the account count are not sent to the browser.
Counter staff who can ring sales see it at the till; all roles that can settle
bills, including waiters, may see it on bills. Offline and non-MXN screens do
not offer it. Open-account charges remain refused.
While a bill's quote is open and inside its 15 minutes no card page opens on
those orders (`saldo_block_checkout_v1`, `checkout_scope_busy`), so a diner
cannot pay by card what staff are collecting. A repeated collection with another
terminal voucher is refused (`key_reused`): it may be a second charge.

**A diner pays in one step**: `POST /api/saldo/pay { restaurantId, tableId,
sessionId?, orderIds, code, maxCents, key }`, whole orders of their own table,
under the same rules as `/api/bill/pay` (at the table, no waiter's bill, nobody
dividing). The table bill offers it under the card button only where the shared
server-side visibility rule permits Saldo and the bill is in pesos, with no tip,
coupon or division. Its window shows the exact amount and one button that names
it. A balance that does not cover the orders is `online_mixed`: the screen offers
card, or asking staff to take the rest in cash. A bill with a tip is
`tip_tender`, and the screen says why Saldo is not offered.

An attempt with no answer stays on the phone (`tt-saldo-pay:<restaurant>:<table>`:
key, order ids and ceiling, never the card code). Until it ends, the card button
is disabled and only the same attempt can be sent again; the server answers the
saved result. It ends with an answer, or when the bill owes none of its orders,
so the next party at the table never inherits it.

The card code is filled in from the visit card the phone keeps, read through
`/api/rewards` and held in memory; otherwise the diner scans or types it.

**Refused by name**: open accounts (`on_account`), pickup (`pickup`, still paid
online when ordering), a divided bill somebody paid into (`split`), an open card
page (`paying`), another currency, unattributed old money (`review`), the rest
on an online card (`online_mixed`), offline sales (`offline`) and a frozen card.
Spending never asks whether saldo is on: a switch off or a downgrade stops
loads, not what a customer holds. No manager approves a spend (owner's
decision). The order's visit counts for the card it already had, else for the
one that paid.

**The code** is read from the body of quote and pay only, after the role and a
fail-closed limiter, digested at once and never logged; the sale itself carries
the quote's id, so nothing the till saves holds it. Reissuing the card revokes
an open quote.

**What reads it.** The drawer and the terminal deposit ledger count cash and
card only, so a sale paid with Saldo moves neither. `Till.saldo` and `Corte.onlineSaldo`
keep it apart from cash and card and inside the sales total; loads are not in
any of them. It costs no payment fee. The daily email and the admin usage show
it on its own line when there was any. The register close has a Saldo column on
a day with any, a return's negative figure included. Checked by `pnpm sql`
(`scripts/sql-contracts/saldo-spend.mjs`), `pnpm money`
(`scripts/money-saldo-spend.mjs`) and `pnpm api`
(`scripts/api-cases/saldo-spend.mjs`).

### Giving back a sale paid with saldo (PR 5a, 2026-12-18)

Cancelling an order (`prepare_order_refund`) or returning part or all of a
completed one (`return_on_order_v1`) puts the saldo share back on the account
that paid. It is never cash and never a card return. The refund operation has
its own source, `saldo`, and is finished in the transaction that creates it, so
nobody confirms it; the other tender's part waits for a person as always.

**The credit** (`saldo_return_operation_v1`, internal) is a new journal entry of
kind `return` that names the spend it gives back (`spend_entry_id`) and the
refund allocation it pays (`source_ref`). The spend is never edited. The value
goes back to the lots that sale drew, in the reverse of the order it drew them:
paid newest first, then bonus newest first (`saldo_lot_returns`), so the
customer gets paid value back before promotional value. Never more than the
sale drew and has not had back. `saldo_check_return_link` checks at commit, from
the refund, the entry and its lots, that a refund of saldo money and its credit
exist together; a writer that forgets one fails whole.

**A partial return of a mixed sale** splits food and service in the proportion
each tender paid, on the running total. With S paid in saldo out of P, after R
has been returned in all, saldo has had `round(S × R / P)` back (half a centavo
up), and this return gives the difference; the rest goes to the other receipts
in their usual order, tips last and only from them. Example: MX$40 saldo and
MX$60 cash, returned as 33.33, 33.33 and 33.34, gives saldo 13.33, 13.33 and
13.34, and cash 20.00 each time. The proportion turns no saldo into cash and
keeps no cash the customer is owed, the drawer gives back only its own share,
and any sequence of returns ends at the same centavo. A sale without saldo keeps
its old plan: oldest receipt first.

**It never asks** whether the account may receive it. A balance may pass its
maximum this way: the cap limits new loads and bonuses, which stay refused
until it is spent down. A frozen account receives the value and cannot spend it
until it is unfrozen or its card reissued. A reissued card keeps its account.
When the loyalty card was deleted, the value stays on the account, which blocks
deleting the restaurant; no path links another card to it yet. Saldo does not
expire. A switch off or a downgrade changes nothing.

**Refused by name**: only `return_unmatched`, saldo money whose own spend, lots
or credit cannot be matched exactly. Nothing is written then.

**What reads it.** `order_return_events_v1` (both forms) reports it with source
`saldo`. The corte takes it off the collector's saldo column, or off saldo paid
from a phone, never off cash or card; the drawer and the terminal ledger read
only their own sources. Receipts name it "Saldo del cliente". Checked by `pnpm
sql` (`saldo-returns.mjs`, `saldo-returns-safety.mjs`) and `pnpm money`
(`money-saldo-returns.mjs`).

### Refunding a top-up, and settling a refund that failed (PR 5b, 2026-12-18)

On Cuentas, owner and manager only, while Saldo is on or any of its money is
still owed. The customer's card code (typed or scanned) lists its balance and
newest 100 top-ups with what is left of each; one window gives back part or all
the way it came in. Money still owed is listed without a card, because the card
may be gone and the debt is not. A debt can be settled only once Stripe has
failed: while it may still pay, the list says so and offers nothing.

`POST /api/saldo/refund/read` serves both lists. The code travels in the body and
is never stored. What is left is worked out as `saldo_refund_load_v1` does, and
never above the available balance. A failed read is an error, never "nothing
owed". A refund with no answer is kept on the device per restaurant and login,
without the code, and only that same request can be sent again until it is
answered. One Stripe is still processing has been answered, and blocks nothing.

A manager or the owner, checked again in SQL, gives back money a customer loaded.

**What can be refunded** is what is left of that one top-up: its paid lot's
value not spent, returned sales included, and never more than the available
balance, so a live hold counts. In parts or whole, as many times as there is
value left. Bonus value is never paid out. A bonus is not linked to the top-up
it came with, so refunding the top-up leaves the bonus on the balance to spend.

**The balance goes down first.** `saldo_refund_load_v1` writes, in one
transaction under the money lock, the journal entry (kind `refund`), its draw on
that lot and the refund (`saldo_refunds`); `saldo_check_refund_link` checks at
commit that they exist together. From then on it is money owed, not balance. A
Stripe failure never credits it again: the refund is `failed` and still owed,
which blocks deleting the card or the restaurant.

**It goes back the way it came.** Online: a Stripe refund of the same charge, on
the saved account and mode (`saldo_refund_attempts`, each with its own
idempotency key). Cash: out of the open MXN shift, never more than the drawer
holds. Terminal: the return's reference, used once per restaurant. Cash and
terminal are `succeeded` at once (`saldo_refund_payouts`, written once).

**It never asks** whether the account is frozen, its card was deleted, saldo was
switched off, the plan changed or a cap is exceeded.

**A refund that failed**, of a top-up or of a captured load owed back (PR 3), is
settled one way (`saldo_settle_refund_v1`): `retry` opens a new attempt, `cash`
and `terminal` record what a person handed back. Only after Stripe said the last
try failed or was canceled. While an answer is unknown both are refused
(`refund_unknown`), and once paid both are (`refund_settled`). An obligation
being tried again is `retrying`; a late event of its first try changes nothing.
A refund Stripe reports failed after it had succeeded is owed again.

**Routes**: `POST /api/saldo/refund { fundingId, amountCents, terminalRef?, key }`
and `POST /api/saldo/refund/settle { kind: "refund" | "obligation", id, action,
terminalRef?, key }`. Both are rate limited fail-closed and answer refusals as
`{ error, refusal }`. Stripe is asked after the transaction; whatever it did not
answer is sent again by the recovery job, which first looks on the charge for a
refund naming the attempt, so a late retry never refunds twice. The Connect
webhook records Stripe's later answers. Every fact (account, mode, charge,
currency, amount, refund) must match the attempt. Failed refunds and stuck
attempts count in the platform admin's review.

**A refund or dispute made in Stripe's dashboard** names no attempt, so it is
never matched to one; it is taken from the top-up by itself (PR 5c, below). A
refund of ours Stripe refuses to create (the charge was already refunded there)
stays `pending`, reaches review after three failures, and cannot be paid by
hand: the customer may already have the money.

**What reads it.** `cash_shift_totals` takes cash refunds off the drawer of the
shift that paid them (`saldoRefunds`, its own line on the open shift and the
printed close); no sale, return or sales total moves. Checked by `pnpm sql`
(`saldo-refunds.mjs`, `saldo-refunds-settle.mjs`), `pnpm money`
(`money-saldo-refunds.mjs`: each refund is one debit and one draw on its own
lot, settled once) and `pnpm api` (`saldo-refunds.mjs`, refusals only). Still to
come: the liability rollforward.

**The restaurant's terminal.** `terminal_deposit_ledger_v1` holds Saldo's
terminal money beside the card sales, because the bank deposits them together: a
terminal top-up is a receipt on its day, marked "balance top-up" in the report,
with the terminal's fee; one given back there is its return, and gives the fee
back only on the same day. An online top-up given back on the terminal has no
charge there, so the bank's debit is counted whole, in no day's sales. A top-up
never takes a reference a return used, nor the reverse. Checked by `pnpm sql`
(`saldo-terminal.mjs`) and by `pnpm money`, which rebuilds the same rows from the
raw tables.

### Money Stripe pulls back from a top-up (PR 5c, 2026-12-19)

Two things take money out of an online top-up's charge without a refund of
ours: a dispute, and a refund made by hand in Stripe's dashboard. Each is one
row of `saldo_clawbacks` (one per dispute, one per Stripe refund id), whose
amount is split between what was left of THAT top-up and what was not (the
**shortfall**, which the restaurant bears). The sale a spent top-up paid stays
paid. Other top-ups and bonus value are never touched.

**A dispute** runs through the pipeline in "Disputes": re-read from Stripe with
all its balance transactions, never taken from the event.
`finish_stripe_dispute_event` applies it in the transaction that writes its
evidence (`saldo_apply_dispute_snapshot_v1`):

- open: what is left is frozen. It stays on the balance but cannot be spent,
  held or refunded (`disputed_cents`; available = posted - held - disputed).
  Live holds that no longer fit are released, newest first, and settling their
  quote answers `insufficient`.
- an inquiry (`warning_*`, `prevented`) freezes nothing unless Stripe took money.
- won: released, once the money is back. Until then it stays frozen.
- lost: what is frozen is debited, once, when the MXN principal withdrawn equals
  the disputed amount. Less evidence stays frozen and debits nothing.
- a currency or amount that does not fit the top-up, a principal that does not
  add up, or an inquiry closed without the money back: `review`. All that is
  left is frozen, nothing is debited, and the platform admin's count includes it.

**A dashboard refund** debits what is left up to its amount as soon as Stripe
lists it (pending counts: the customer is being paid). Failed or canceled puts
back exactly what it took and is final. Any refund event on a top-up's charge
queues a reading (`saldo_charge_reads`) before Stripe hears 200; the reading
lists every refund of the charge and records those that are not ours. The
database decides which are: by the Stripe ids our refunds recorded, never by
metadata alone, which anyone with the dashboard can write. One that names a
refund of ours still without an id, for this top-up and amount, debits nothing
and keeps the charge queued until it has one. A failed reading is retried by the
recovery job, and after three failures waits in the platform admin's count.

**One value, one taker.** Refunds of ours, dashboard refunds and disputes draw
from the same lot under the restaurant's money lock, then the account, then the
lot. Value that comes back to the lot (a returned sale, a released dispute, a
failed refund) first covers the shortfalls of that top-up, oldest first: a
customer the bank repaid does not also get the balance back. While a dispute is
open a top-up cannot be refunded, nor a failed refund of it settled
(`disputed`); after, a failed refund is refused if the charge already gave that
much back (`charge_returned`), and is no longer owed when it gave back all.

**Any order.** A dispute or refund heard of before the top-up was credited is
adopted in the transaction that credits it (`saldo_adopt_charge_v1`). A top-up
never credited has no balance: its case is recorded with nothing frozen, debited
or short.

**The journal** gains `clawback` (a debit, paid value only, one draw on the
top-up's lot) and `clawback_reversal` (gives those draws back through
`saldo_lot_returns`), source `saldo_clawback`, ref `<clawback id>:<n>`.
`saldo_check_clawback` checks at commit that they net to what the row debited.

None of it asks whether saldo is on, the plan carries it, the account is frozen
or the card still exists. An open case or an unread charge blocks deleting the
restaurant, not the card. Analytics and Costs show the figures under
Chargebacks, as they stand now and apart from the Stripe movements, which
already include the money. Checked by `pnpm sql` (`saldo-disputes.mjs`,
`saldo-disputes-order.mjs`, `saldo-dashboard-refunds.mjs`) and `pnpm money`
(`money-saldo-clawbacks.mjs`).

Known limits: value is frozen once Stripe has been read, so while Stripe cannot
be read (the event waits, and is set aside after ten failures) it can still be
spent; what is spent then becomes shortfall.

### Cases only a person can settle (PR 6, 2026-12-19)

The platform admin sees a list while there is any: chargebacks in `review`, and
charges the recovery job could not read three times. `PATCH
/api/admin/restaurants/saldo-cases` settles the first or retries the second, and
is in the platform audit (`restaurant.saldo_case`). Settling needs a reason and
has two answers (`saldo_resolve_clawback_v1`): **taken** debits what was frozen
and leaves the rest as the restaurant's shortfall; **returned** unfreezes it.
The request carries a fingerprint of the dispute's status, amount and movements
as the admin saw them, and is refused if Stripe has reported anything since. The
same facts never reopen a settled case; new ones follow the rules above. Checked
by `pnpm sql` (`saldo-stuck.mjs`).

### What the restaurant owes, by date (PR 5c, 2026-12-19)

`saldo_balance_report_v1(restaurant, from, to)` reads the journal once: the
opening balance, every movement per local day (top-ups, bonus, purchases,
returned purchases, refunds, what Stripe took back, net of what it gave back)
and the closing balance. Opening plus movements is closing, and the server
refuses to show a report where it is not. `owed_now_cents` is apart, and as of
now whatever the period (a refund's past states are not kept): refunds and
uncredited top-ups that have not reached the customer. An entry kind
added later is counted with what Stripe took back until it has its own column.

Analytics shows it for the period of the charts, to owners and managers, while
the restaurant has any Saldo account, whatever the switch or the plan say.
`GET /api/saldo/report?month=YYYY-MM` is one month as a CSV, day by day with a
running balance, for the accountant. It is separate from the invoice export: a
top-up is not a sale. Checked by `pnpm sql` (`saldo-report.mjs`).

### A lost Saldo card (2026-12-19)

Cuentas has a lost-card block for owner and manager, wherever top-ups can be
given back. The customer has no code, so the balance is found by a top-up's
receipt number or terminal voucher (or by the card, if it was read).

1. **Freeze** (`POST /api/saldo/card/freeze`): one person, at once.
2. **Ask** (`POST /api/saldo/card/request`): the same card again, or a new one
   backed by that top-up. One pending request per balance (`saldo_card_requests`).
3. **Decide** (`POST /api/saldo/card/decide`): a different owner or manager, from
   their own login. SQL refuses the person who asked, who can only withdraw it.
   The exception is a founding owner with no other owner or manager on the team
   (`saldo_sole_owner_v1`): there is nobody to ask, so they approve their own
   request, and `saldo_audit` shows the same person twice. It is in their list,
   not in their badge.

The receipt number is the proof, so the card's own page shows it only for an
hour after a top-up, and never once the balance is frozen.

Approving a new card replaces the code in the same transaction, so the old card
and any phone that saved it stop working; the balance and its history stay. The
new card is shown only to whoever approved it, for 15 minutes, and its code is
never logged. `saldo_audit` keeps both people, the receipt and the reason. What
waits for a second person counts in the Cuentas badge of everyone who may
approve it.

## Waitlist (2026-12-28)

A group scans a QR at the door, gives a name and how many they are, and waits
with the menu in hand. They can fill a cart but not order until staff sit them
at a table. Off by default; an owner or a manager switches it on in Ajustes
(`restaurant_waitlist_settings`, saved by `/api/settings`). Servicio, Casa and
Grupo carry it (`plan_limits.allows_waitlist`).

- **The QR** (`/r/<id>/waitlist?k=<key>`). By default the key changes every five
  minutes and each member of the team shows it from Lista de espera, the kitchen
  included; the key before the current one still works, so nobody loses their
  place to a code that changed as they scanned. Printed instead, it is one fixed
  key until a manager renews it, which stops the old paper. The secret behind
  the changing key never leaves the database (`waitlist_key_v1`).
- **The phone** (`/api/waitlist`) is known by the table credential it already
  uses (`tt-table-member`), so it reads its own place and nobody else's: how many
  groups are ahead, that its table is ready, or that it was given away. It never
  promises minutes. It asks every minute while the page is on screen, or at the
  pace an owner or manager picks in Ajustes: 30 seconds to 5 minutes, in steps
  of 30 (`restaurant_waitlist_settings.phone_seconds`). It also asks at once when
  it is opened, reloaded or looked at again; an answer that never came is asked
  for again in ten seconds. The staff list asks every ten seconds. No email or
  message is sent.
- **The staff list** (`/dashboard/waitlist`, `/api/waitlist/board`) is for owner,
  manager, waiter and cashier. Each table can say how many it seats
  (`restaurant_tables.seats`, in Mesas), and the app offers each waiting group,
  in turn, the smallest free table that holds it (`suggestTables`). Staff decide:
  call the group (the table is held and the phone told), sit it down, pick
  another table, or take it off ("No llegó" frees the table; the row shows how
  long ago it was called, and nothing expires by itself). A group without a phone
  is written down by hand.
- **Sitting down** (`place_waitlist_v1`) opens the table's sitting with that one
  phone admitted, and the phone goes to its table's page by itself. The rest of
  the group scan the table's QR and are let in as always. A table with a party,
  or held for another group, is refused by name.
- **What is kept.** Name, party size, the credential's hash and who decided, for
  twelve hours after joining; `purge_waitlist_v1` runs with the scheduled
  recovery. A hundred groups at most. Switched off, nobody new joins and those
  already in line can still be seated.

Checked by `waitlist.spec.ts`, `waitlist-routes.spec.ts`,
`waitlist-screens.react-component.spec.tsx`, `pnpm sql` (`waitlist.mjs`) and the
API gate's walk from the door to the table (`api-cases/waitlist.mjs`).

## Weekly summary (2026-12-29)

Every Monday from 08:00 in the restaurant's zone, an email about the week that
just closed, Monday to Sunday. Owners receive it until they stop it; managers
turn it on in Mi perfil ("Resumen semanal"). The choice is per restaurant
(`weekly_report_preferences`), apart from the daily digest's, and the daily
digest's outside addresses never receive it.

- **What it says.** Sales and orders, against the week before. Then, by tier:
  the visit card's week (customers who came back, first-time ones, rewards) with
  `allows_loyalty`; the card terminal's deposits with `allows_pos` (each one
  recorded that week that came up short, those due that week that nobody
  recorded, or that all matched); products that leave at least 1% of their price
  less because an ingredient rose, and those sold below cost, and what to buy, with `allows_costs`. An empty section is left
  out. A restaurant that has never recorded a deposit is not told about it. No
  sales that week, no email. Figures come from the same readers as Analíticas and
  Costos (`weekly-figures.ts`); lists stop at six lines and say how many more.
- **Once.** `queue_weekly_reports_v1` writes one row per person per week in
  `weekly_reports`, on Monday from 08:00 or on Tuesday, never later. Each row is
  claimed right before its own request. A refusal that may pass is retried up to
  six times; an answer that was lost ends as `uncertain` and is never resent. A
  report not sent in two days is dropped. Rows go after 90 days.
- **Stopping it.** Every email carries a signed link and the one-click header
  (`/weekly-report/stop`, `/api/weekly-report/stop`). It only ever turns that
  person's own summary off, so it does not expire. The profile switch turns it
  back on.
- **Suspended or locked** restaurants receive none; an ended trial leaves only
  the sales.

Checked by `weekly-report.spec.ts`, `weekly-mail.spec.ts`,
`weekly-report-stop.react-component.spec.tsx` and `pnpm sql`
(`weekly-report.mjs`).
