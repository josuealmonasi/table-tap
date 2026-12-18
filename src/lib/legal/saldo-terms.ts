import { createHash } from "node:crypto";

/**
 * Lo que el cliente acepta antes de su primera recarga de saldo. Borrador del
 * PR 3 de 6: el PR 6 publica los términos completos (límites, contacto del
 * emisor, pérdida, devoluciones y cierre) y sube la versión. Se guarda la
 * versión y el hash del texto exacto que se mostró.
 */
export const SALDO_TERMS_VERSION = "saldo-2026-12-borrador";

export const SALDO_TERMS_TEXT = [
  "El saldo es un pago anticipado en pesos mexicanos que solo se puede usar en este restaurante.",
  "Quien tenga esta tarjeta o una copia de su código puede gastar el saldo.",
  "El saldo no vence, no genera comisiones, no se transfiere y no se devuelve en efectivo.",
].join("\n");

export const saldoTermsHash = (): string => createHash("sha256").update(SALDO_TERMS_TEXT).digest("hex");
