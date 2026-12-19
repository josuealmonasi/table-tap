import { createHash } from "node:crypto";
import type { Clause } from "./terms-es";

/**
 * Lo que el cliente acepta antes de recargar saldo. Con cada recarga se guarda
 * la versión y el hash de este texto exacto: quien lo cambie sube la versión.
 * Los topes son los que la base de datos no deja pasar (`SALDO_PILOT_CAPS`).
 */
export const SALDO_TERMS_VERSION = "saldo-2026-12-19";

export const SALDO_TERMS: Clause[] = [
  { title: "1. Qué es el saldo", paragraphs: [
    "El saldo es un pago anticipado en pesos mexicanos que solo se puede usar en el restaurante que lo recibió.",
    "Lo emite y lo debe el restaurante, no TableTap. No es una cuenta bancaria ni genera intereses.",
  ] },
  { title: "2. Quién puede usarlo", paragraphs: [
    "Quien tenga esta tarjeta o una copia de su código puede gastar el saldo. Cuídala como si fuera efectivo.",
  ] },
  { title: "3. Límites, vigencia y costo", paragraphs: [
    "Cada recarga es de $1,000 como máximo y la tarjeta puede tener hasta $2,000. El restaurante puede fijar límites menores.",
    "El saldo no vence y no se cobra comisión por tenerlo ni por usarlo.",
  ] },
  { title: "4. Devoluciones", paragraphs: [
    "Puedes pedir al restaurante que te devuelva lo que no has gastado de una recarga. Se devuelve por el medio con que pagaste; si eso no es posible, el restaurante te lo entrega por otro medio.",
    "El saldo de regalo no se devuelve en dinero. Si el banco cancela o disputa el pago de una recarga, ese saldo se congela o se retira.",
  ] },
  { title: "5. Tarjeta perdida o copiada", paragraphs: [
    "Avisa al restaurante de inmediato y lleva un comprobante de tu recarga. El restaurante puede congelar el saldo y darte otra tarjeta. Lo que se haya gastado antes de tu aviso no se repone.",
  ] },
  { title: "6. Si el restaurante cierra o deja de ofrecer saldo", paragraphs: [
    "Aunque el restaurante deje de vender recargas, el saldo que ya tienes se puede gastar o devolver. Si cierra, debe devolverte lo que no hayas gastado.",
  ] },
  { title: "7. Aclaraciones", paragraphs: [
    "Para cualquier duda o reclamo acude al restaurante, con el folio de tu recarga. También puedes acudir a la Profeco.",
  ] },
];

/** The exact text shown before a top-up, and the one the hash covers. */
export const SALDO_TERMS_TEXT = SALDO_TERMS.map(c => [c.title, ...c.paragraphs].join("\n")).join("\n\n");

export const saldoTermsHash = (): string => createHash("sha256").update(SALDO_TERMS_TEXT).digest("hex");
