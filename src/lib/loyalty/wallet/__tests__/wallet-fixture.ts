// A throwaway certificate, .p12 and card for the wallet tests. Nothing here is
// Apple's or Google's: the tests prove the shape and the signature, not trust.
import { createPublicKey, generateKeyPairSync } from "node:crypto";
import forge from "node-forge";
import { cardFace } from "@/lib/loyalty/face";
import { cardLabel } from "@/lib/loyalty/credential";
import type { WalletCard } from "../pass-text";

export const CARD_ID = "1f0c2d3e-4a5b-4c6d-8e7f-90a1b2c3d4e5";
export const RESTAURANT_ID = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
export const CODE = "0123456789ABCDEF0123456789ABCDEF";
export const ORIGIN = "https://tabletap.test";
export const DIGEST = "d".repeat(64);

function selfSigned(commonName: string, issuer?: { cert: forge.pki.Certificate; key: forge.pki.rsa.PrivateKey }) {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const key = forge.pki.privateKeyFromPem(privateKey.export({ type: "pkcs8", format: "pem" }).toString()) as forge.pki.rsa.PrivateKey;
  const publicPem = createPublicKey(privateKey).export({ type: "spki", format: "pem" }).toString();
  const cert = forge.pki.createCertificate();
  cert.publicKey = forge.pki.publicKeyFromPem(publicPem);
  cert.serialNumber = "01";
  cert.validity.notBefore = new Date(Date.now() - 60_000);
  cert.validity.notAfter = new Date(Date.now() + 86_400_000);
  const name = [{ name: "commonName", value: commonName }];
  cert.setSubject(name);
  cert.setIssuer(issuer ? issuer.cert.subject.attributes : name);
  cert.sign(issuer?.key ?? key, forge.md.sha256.create());
  return { cert, key };
}

export function throwawayApple() {
  const wwdr = selfSigned("Throwaway WWDR");
  const pass = selfSigned("Pass Type ID: pass.test.tabletap", wwdr);
  const p12 = forge.pkcs12.toPkcs12Asn1(pass.key, [pass.cert], "secret", { algorithm: "3des" });
  return {
    p12: Buffer.from(forge.asn1.toDer(p12).getBytes(), "binary"),
    password: "secret",
    wwdrPem: forge.pki.certificateToPem(wwdr.cert),
    passCertPem: forge.pki.certificateToPem(pass.cert),
  };
}

export function walletCard(progress = 3): WalletCard {
  return {
    cardId: CARD_ID,
    restaurantId: RESTAURANT_ID,
    label: cardLabel(CARD_ID),
    credentialDigest: DIGEST,
    locale: "es",
    origin: ORIGIN,
    face: cardFace(
      { name: "Café Prueba", logo: null, logo_url: null },
      { code: CODE, progress, ladder: [{ visits: 4, reward: "Café" }, { visits: 8, reward: "Postre" }] },
      ORIGIN,
    ),
  };
}

/** Every visible string: the code must be in none of them. */
export const formattedCode = (code: string) => code.match(/.{1,4}/g)!.join("-");
