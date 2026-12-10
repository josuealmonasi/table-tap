// ============================================================================
// Apple's signature on a pass: a detached PKCS#7 (CMS) signature over
// manifest.json, made with the Pass Type ID certificate and carrying Apple's
// WWDR intermediate, so a phone can chain it to Apple's root.
//
// SERVER-ONLY. node-forge reads the .p12 Apple hands out (Node's crypto cannot)
// and writes the CMS structure; the same certificate and key also open the
// TLS connection to APNs (`apns.ts`).
// ============================================================================
import forge from "node-forge";

export interface PassSigner {
  certificatePem: string;
  privateKeyPem: string;
  wwdrPem: string;
}

/** The certificate and key inside a .p12, as PEM. Throws when it cannot be opened. */
export function signerFromP12(p12: Buffer, password: string, wwdrPem: string): PassSigner {
  const asn1 = forge.asn1.fromDer(forge.util.createBuffer(p12.toString("binary")));
  const pkcs12 = forge.pkcs12.pkcs12FromAsn1(asn1, password);
  const certBag = pkcs12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag]?.[0];
  const keyBag = pkcs12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag]?.[0]
    ?? pkcs12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag]?.[0];
  if (!certBag?.cert || !keyBag?.key) throw new Error("The pass certificate file holds no certificate and key");
  return {
    certificatePem: forge.pki.certificateToPem(certBag.cert),
    privateKeyPem: forge.pki.privateKeyToPem(keyBag.key),
    wwdrPem,
  };
}

/** The DER bytes of a detached signature over `manifest`. */
export function signManifest(manifest: Buffer, signer: PassSigner, now = new Date()): Buffer {
  const certificate = forge.pki.certificateFromPem(signer.certificatePem);
  const p7 = forge.pkcs7.createSignedData();
  p7.content = forge.util.createBuffer(manifest.toString("binary"));
  p7.addCertificate(certificate);
  p7.addCertificate(forge.pki.certificateFromPem(signer.wwdrPem));
  p7.addSigner({
    key: forge.pki.privateKeyFromPem(signer.privateKeyPem),
    certificate,
    digestAlgorithm: forge.pki.oids.sha256,
    authenticatedAttributes: [
      { type: forge.pki.oids.contentType, value: forge.pki.oids.data },
      { type: forge.pki.oids.messageDigest },
      // forge's typings say string; it encodes a Date.
      { type: forge.pki.oids.signingTime, value: now as unknown as string },
    ],
  });
  p7.sign({ detached: true });
  return Buffer.from(forge.asn1.toDer(p7.toAsn1()).getBytes(), "binary");
}
