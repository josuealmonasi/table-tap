import { SaxesParser } from "saxes";
import { canonicalUuid } from "@/lib/uuid";

const CFDI_NAMESPACES = new Set(["http://www.sat.gob.mx/cfd/3", "http://www.sat.gob.mx/cfd/4"]);
const STAMP_NAMESPACE = "http://www.sat.gob.mx/TimbreFiscalDigital";
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function readStampUuid(bytes: Uint8Array): string | null {
  const parser = new SaxesParser({ xmlns: true });
  let depth = 0;
  let namespace = "";
  let complement = false;
  let stamp: string | null = null;
  parser.on("doctype", () => { throw new Error("Document types are forbidden"); });
  parser.on("opentag", tag => {
    depth += 1;
    if (depth === 1) {
      if (tag.local !== "Comprobante" || !CFDI_NAMESPACES.has(tag.uri)) throw new Error("Invalid CFDI root");
      namespace = tag.uri;
    }
    if (depth === 2) complement = tag.local === "Complemento" && tag.uri === namespace;
    if (tag.local !== "TimbreFiscalDigital" || tag.uri !== STAMP_NAMESPACE) return;
    const uuid = tag.attributes.UUID?.value;
    if (depth !== 3 || !complement || stamp || !uuid || !UUID.test(uuid)) throw new Error("Invalid CFDI stamp");
    stamp = canonicalUuid(uuid);
  });
  parser.on("closetag", () => { depth -= 1; });
  try {
    parser.write(new TextDecoder("utf-8", { fatal: true }).decode(bytes)).close();
    return stamp;
  } catch {
    return null;
  }
}

/** Verify the PDF envelope and the cross-reference section without inflating streams. */
export function hasPdfStructure(bytes: Buffer): boolean {
  const pdf = bytes.toString("latin1");
  if (!/^%PDF-(?:1\.[0-7]|2\.0)(?:\r\n?|\n)/.test(pdf)) return false;
  const start = pdf.lastIndexOf("startxref");
  if (start < 0) return false;
  const end = /^startxref[ \t\r\n]+(\d+)[ \t\r\n]+%%EOF[ \t\r\n\f\0]*$/.exec(pdf.slice(start));
  if (!end) return false;
  const offset = Number(end[1]);
  if (offset < 9 || offset >= start) return false;
  const section = pdf.slice(offset, start);
  const trailer = section.lastIndexOf("trailer");
  if (trailer >= 0 && /^xref\s+\d+[ \t]+[1-9]\d*\s+\d{10}[ \t]+\d{5}[ \t]+[nf]\b/.test(section)) {
    return /\/Root\s+\d+\s+\d+\s+R\b/.test(section.slice(trailer))
      || /\/Prev\s+[1-9]\d*\b/.test(section.slice(trailer));
  }
  const streamStart = section.indexOf("stream");
  if (streamStart < 0 || !/endstream\s+endobj\s*$/.test(section)) return false;
  const dictionary = section.slice(0, streamStart);
  return /^\d+\s+\d+\s+obj\s*<</.test(dictionary) && /\/Type\s*\/XRef\b/.test(dictionary)
    && /\/W\s*\[\s*\d+\s+\d+\s+\d+\s*\]/.test(dictionary)
    && /\/(?:Root\s+\d+\s+\d+\s+R|Prev\s+[1-9]\d*)\b/.test(dictionary);
}
