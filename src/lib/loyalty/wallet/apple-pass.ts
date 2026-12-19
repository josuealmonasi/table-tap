// ============================================================================
// The visit card as an Apple Wallet store card (.pkpass).
//
// SERVER-ONLY. pass.json + images, a manifest of their SHA-1 hashes, and the
// manifest's detached signature (`signing.ts`), zipped. The serial is the
// card's row id; the barcode carries the same `/rewards#c=<code>` link as the
// printed card, so every scanner keeps working; nothing a person reads on the
// pass — front, back or under the barcode — holds the code.
//
// `webServiceURL` and `authenticationToken` make the phone register for
// updates (`/api/passkit/v1/…`): every stamp changes the progress, and a
// reissued code would otherwise leave a dead credential in the wallet.
// ============================================================================
import { createHash } from "node:crypto";
import { storeZip, type ZipEntry } from "./zip";
import { signManifest, type PassSigner } from "./signing";
import { passText, type WalletCard } from "./pass-text";

export interface ApplePassIdentity {
  teamId: string;
  passTypeId: string;
}

export interface PassImages {
  /** 58 × 58 or larger; Apple scales it for notifications and the lock screen. */
  icon: Buffer;
  logo: Buffer;
}

/** The printed card's band: `--tt-accent` (#0e6e6e) behind `--tt-accent-ink`. */
const COLORS = { background: "rgb(14, 110, 110)", foreground: "rgb(255, 255, 255)", label: "rgb(207, 232, 232)" };

export function applePassJson(card: WalletCard, identity: ApplePassIdentity, authenticationToken: string): object {
  const text = passText(card);
  return {
    formatVersion: 1,
    passTypeIdentifier: identity.passTypeId,
    teamIdentifier: identity.teamId,
    serialNumber: card.cardId,
    organizationName: card.face.restaurantName,
    description: text.description,
    logoText: card.face.restaurantName,
    backgroundColor: COLORS.background,
    foregroundColor: COLORS.foreground,
    labelColor: COLORS.label,
    sharingProhibited: true,
    webServiceURL: `${card.origin}/api/passkit`,
    authenticationToken,
    barcodes: [{
      format: "PKBarcodeFormatQR",
      message: card.face.qrPayload,
      messageEncoding: "iso-8859-1",
      // Without altText the phone prints nothing under the code; with it, the label.
      altText: card.label,
    }],
    storeCard: {
      primaryFields: [{ key: "visits", label: text.visitsLabel, value: text.visitsValue }],
      secondaryFields: [{ key: "next", label: text.nextLabel, value: text.nextValue, changeMessage: "%@" }],
      auxiliaryFields: [{ key: "card", label: text.cardLabel, value: card.label }],
      backFields: [
        { key: "how", label: text.howLabel, value: text.howValue },
        { key: "check", label: text.cardLabel, value: text.checkAt },
        { key: "privacy", label: text.privacyLabel, value: text.privacyValue },
      ],
    },
  };
}

const sha1 = (data: Buffer): string => createHash("sha1").update(data).digest("hex");

/** The signed .pkpass bytes. */
export function buildApplePass(
  card: WalletCard,
  identity: ApplePassIdentity,
  authenticationToken: string,
  images: PassImages,
  signer: PassSigner,
): Buffer {
  const files: ZipEntry[] = [
    { name: "pass.json", data: Buffer.from(JSON.stringify(applePassJson(card, identity, authenticationToken))) },
    { name: "icon.png", data: images.icon },
    { name: "icon@2x.png", data: images.icon },
    { name: "logo.png", data: images.logo },
    { name: "logo@2x.png", data: images.logo },
  ];
  const manifest = Buffer.from(JSON.stringify(Object.fromEntries(files.map(f => [f.name, sha1(f.data)]))));
  return storeZip([
    ...files,
    { name: "manifest.json", data: manifest },
    { name: "signature", data: signManifest(manifest, signer) },
  ]);
}
