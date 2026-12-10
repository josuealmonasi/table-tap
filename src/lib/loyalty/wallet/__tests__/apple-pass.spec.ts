import { createHash, verify, X509Certificate } from "node:crypto";
import forge from "node-forge";
import { describe, expect, it } from "vitest";
import { buildApplePass } from "../apple-pass";
import { signerFromP12 } from "../signing";
import { readStoredZip } from "../zip";
import { rewardsLink } from "@/lib/loyalty/code";
import { CARD_ID, CODE, formattedCode, ORIGIN, throwawayApple, walletCard } from "./wallet-fixture";

const ICON = Buffer.from("89504e470d0a1a0a", "hex");
const identity = { teamId: "TEAM123456", passTypeId: "pass.test.tabletap" };
const sha1 = (data: Buffer) => createHash("sha1").update(data).digest("hex");

function build() {
  const apple = throwawayApple();
  const signer = signerFromP12(apple.p12, apple.password, apple.wwdrPem);
  const zip = buildApplePass(walletCard(), identity, "token-token-token-token", { icon: ICON, logo: ICON }, signer);
  const files = Object.fromEntries(readStoredZip(zip).map(f => [f.name, f.data]));
  return { apple, files };
}

/** The signer's signed attributes, its signature and the certificates the CMS carries. */
function readSignature(der: Buffer) {
  const content = forge.asn1.fromDer(forge.util.createBuffer(der.toString("binary")));
  const signedData = (content.value as forge.asn1.Asn1[])[1].value[0] as forge.asn1.Asn1;
  const parts = signedData.value as forge.asn1.Asn1[];
  const encapsulated = parts[2].value as forge.asn1.Asn1[];
  const certificates = parts.find(p => p.tagClass === forge.asn1.Class.CONTEXT_SPECIFIC && p.type === 0)!.value as forge.asn1.Asn1[];
  const signerInfo = ((parts[parts.length - 1].value as forge.asn1.Asn1[])[0]).value as forge.asn1.Asn1[];
  const attributes = signerInfo.find(p => p.tagClass === forge.asn1.Class.CONTEXT_SPECIFIC && p.type === 0)!;
  const signed = forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.SET, true, attributes.value as forge.asn1.Asn1[]);
  const digestAttribute = (attributes.value as forge.asn1.Asn1[]).find(a =>
    forge.asn1.derToOid((a.value as forge.asn1.Asn1[])[0].value as string) === forge.pki.oids.messageDigest)!;
  const digest = ((digestAttribute.value as forge.asn1.Asn1[])[1].value as forge.asn1.Asn1[])[0].value as string;
  return {
    detached: encapsulated.length === 1,
    certificates: certificates.length,
    signedAttributes: Buffer.from(forge.asn1.toDer(signed).getBytes(), "binary"),
    messageDigest: Buffer.from(digest, "binary"),
    signature: Buffer.from(signerInfo[signerInfo.length - 1].value as string, "binary"),
  };
}

describe("the Apple Wallet pass", () => {
  it("lists every file in the manifest with its SHA-1", () => {
    const { files } = build();
    const manifest = JSON.parse(files["manifest.json"].toString()) as Record<string, string>;
    expect(Object.keys(manifest).sort()).toEqual(["icon.png", "icon@2x.png", "logo.png", "logo@2x.png", "pass.json"]);
    for (const [name, hash] of Object.entries(manifest)) expect(hash).toBe(sha1(files[name]));
  });

  it("signs the manifest with the pass certificate, detached, carrying the intermediate", () => {
    const { apple, files } = build();
    const cms = readSignature(files.signature);
    expect(cms.detached).toBe(true);
    expect(cms.certificates).toBe(2);
    expect(cms.messageDigest.equals(createHash("sha256").update(files["manifest.json"]).digest())).toBe(true);
    const publicKey = new X509Certificate(apple.passCertPem).publicKey;
    expect(verify("sha256", cms.signedAttributes, publicKey, cms.signature)).toBe(true);
    // A changed manifest no longer matches what was signed.
    expect(cms.messageDigest.equals(createHash("sha256").update(Buffer.concat([files["manifest.json"], Buffer.from(" ")])).digest())).toBe(false);
  });

  it("carries the printed card's link in the barcode and the code nowhere else", () => {
    const { files } = build();
    const pass = JSON.parse(files["pass.json"].toString());
    expect(pass.serialNumber).toBe(CARD_ID);
    expect(pass.passTypeIdentifier).toBe(identity.passTypeId);
    expect(pass.webServiceURL).toBe(`${ORIGIN}/api/passkit`);
    expect(pass.barcodes).toHaveLength(1);
    expect(pass.barcodes[0].message).toBe(rewardsLink(ORIGIN, CODE));
    expect(pass.barcodes[0].altText).toBe(CARD_ID.replaceAll("-", "").slice(0, 8).toUpperCase());
    const visible = JSON.stringify({ ...pass, barcodes: pass.barcodes.map((b: object) => ({ ...b, message: "" })) });
    expect(visible).not.toContain(CODE);
    expect(visible).not.toContain(formattedCode(CODE));
    expect(pass.storeCard.primaryFields[0]).toMatchObject({ label: "Visitas", value: "3 / 8" });
    expect(pass.storeCard.secondaryFields[0]).toMatchObject({ label: "Próxima recompensa", value: "Café" });
  });

  it("refuses a .p12 opened with the wrong password", () => {
    const apple = throwawayApple();
    expect(() => signerFromP12(apple.p12, "wrong", apple.wwdrPem)).toThrow();
  });
});
