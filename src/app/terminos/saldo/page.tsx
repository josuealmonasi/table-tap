import type { Metadata } from "next";
import LegalDoc from "@/components/legal/LegalDoc.react-component";
import { SALDO_TERMS, SALDO_TERMS_VERSION } from "@/lib/legal/saldo-terms";

export const metadata: Metadata = { title: "Términos del saldo · TableTap" };

// /terminos/saldo: public, so a customer can read them before topping up and
// again later, without the card.
export default function SaldoTermsPage() {
  return (
    <LegalDoc
      title="Términos del saldo"
      intro="Esto aceptas cuando recargas saldo en la tarjeta de un restaurante."
      version={`Versión vigente: ${SALDO_TERMS_VERSION}`}
      clauses={SALDO_TERMS}
    />
  );
}
