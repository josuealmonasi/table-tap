# Turning on "Agregar a Wallet" for the visit card

The code is already in production and does nothing until you do the steps
below. Each wallet appears on its own: Apple once its six values are set,
Google once its two are. Until then there is no button, no switch and no route
answers. You can do Google first: it is free.

## 1. Apple Wallet (US$99 a year)

1. **Join the Apple Developer Program** at developer.apple.com/programs.
   As a company you need a free D-U-N-S number first (Apple links to the
   request form; it can take a few days). Note your **Team ID** (Membership
   page, 10 characters, e.g. `A1B2C3D4E5`).
2. **Create a Pass Type ID**: Certificates, Identifiers & Profiles →
   Identifiers → "+" → Pass Type IDs. Use `pass.shop.tabletap.visits`. It can
   never be renamed.
3. **Create its certificate**: open the Pass Type ID → Create Certificate.
   Make the request on a Mac (Keychain Access → Certificate Assistant →
   Request a Certificate from a Certificate Authority → saved to disk), upload
   it, download `pass.cer`, double-click it to add it to Keychain.
4. **Export it as .p12**: in Keychain Access → My Certificates, right-click
   "Pass Type ID: pass.shop.tabletap.visits" → Export → `.p12`, with a
   password you choose.
5. **Download Apple's WWDR intermediate (G4)**: apple.com/certificateauthority
   → "Worldwide Developer Relations - G4". Convert it to PEM:
   `openssl x509 -inform der -in AppleWWDRCAG4.cer -out wwdr.pem`
6. **Make the token secret**: `openssl rand -base64 48`

## 2. Google Wallet (free)

1. **Issuer account**: pay.google.com/business/console → Google Wallet API →
   create the issuer. Note the **Issuer ID** (a long number).
2. **Cloud project**: console.cloud.google.com → new project → APIs & Services
   → enable "Google Wallet API".
3. **Service account**: IAM & Admin → Service Accounts → Create (no roles
   needed) → Keys → Add key → JSON. Download the file.
4. **Let it issue**: back in the Pay & Wallet Console → Users → invite the
   service account's email (`…@….iam.gserviceaccount.com`) as **Developer**.
5. Until Google approves publishing access, passes say "[TEST ONLY]" and only
   accounts you add as testers can save them. Request publishing access in the
   console when you are ready.

## 3. Vercel environment variables

Vercel → the project → Settings → Environment Variables → **Production**
(and Preview if you test there). All are server-only; never add
`NEXT_PUBLIC_`.

| Variable | Value | How to get it in one line |
| --- | --- | --- |
| `APPLE_TEAM_ID` | `A1B2C3D4E5` | Membership page |
| `APPLE_PASS_TYPE_ID` | `pass.shop.tabletap.visits` | Step 1.2 |
| `APPLE_PASS_P12` | base64 of the .p12 | `base64 -i pass.p12 \| tr -d '\n' \| pbcopy` |
| `APPLE_PASS_P12_PASSWORD` | the export password | Step 1.4 |
| `APPLE_WWDR_PEM` | base64 of wwdr.pem (or the PEM itself) | `base64 -i wwdr.pem \| tr -d '\n' \| pbcopy` |
| `WALLET_TOKEN_SECRET` | 32+ random characters | Step 1.6 |
| `GOOGLE_WALLET_ISSUER_ID` | `3388000000012345678` | Step 2.1 |
| `GOOGLE_WALLET_SA_JSON` | base64 of the JSON key (or the JSON itself) | `base64 -i key.json \| tr -d '\n' \| pbcopy` |

Optional: `NEXT_PUBLIC_SITE_URL=https://tabletap.shop` fixes the address the
pass points to; without it the request's own host is used.

Redeploy after saving (Deployments → … → Redeploy). Changing
`WALLET_TOKEN_SECRET` later disconnects every Apple pass already installed
from its updates, so set it once.

The Apple certificate expires after a year: renew it (steps 1.3–1.4) and
replace `APPLE_PASS_P12` before then, or passes stop updating.

## 4. Switch it on per restaurant

The database change ships with the code (`loyalty_programs.wallet_enabled`,
`wallet_passes`, `wallet_registrations`). Then, as the restaurant's owner or a
manager: Lealtad → **Tarjeta en Wallet** → on. It needs a plan with the visit
card and the program running. Off by default for every restaurant.

**Turning the switch off hides the button; it does not take back passes
already in phones.** Those keep showing the card and keep updating, because
the card itself is still valid. To cut off one card's wallet copies (a stolen
or shared card), reissue its code (`loyalty_reissue_card` in the SQL editor,
as for a printed card): every Apple copy is unregistered and refused from
then on, and the Google copy is switched to inactive with its QR removed. The
diner adds the card again from `/rewards` to get the new code in a wallet.

## 5. Test on a phone

1. On the restaurant's menu, make a visit card (or open an existing one at
   `/rewards`).
2. **iPhone (Safari)**: "Agregar a Apple Wallet" under the card → the pass
   opens → Add. Ask a waiter to stamp the card: within seconds the pass shows
   the new visit count (pull down on the pass's back to refresh by hand).
3. **Android (Chrome)**: "Agregar a Google Wallet" → Google's page → Save.
   Stamp the card: the pass updates within a minute or so.
4. Scan the pass's QR from Lealtad's camera: it opens the same card as the
   printed one.
5. If the button says "No se pudo crear el pase": check Vercel → Logs for
   "apple wallet pass failed" / "google wallet pass failed"; the usual causes
   are a wrong .p12 password, the Pass Type ID not matching the certificate,
   or the service account not added as Developer.

## Still to do before the button is public

- The privacy notice (`src/lib/legal/*`, then regenerate the PDFs with
  `scripts/legal-pdf.mjs`) must say that adding the card to a wallet gives
  Apple or Google the card's data. The pass itself already says it on its back.
- Replace the text buttons with Apple's and Google's official localized badges
  ("Agregar a Apple Wallet", "Agregar a Google Wallet"), following each
  brand's guidelines.
- Optional: a dedicated pass logo; today the pass uses the app icon and the
  restaurant's name.
