import type { Metadata } from "next";
import { notFound } from "next/navigation";
import FacturaIntake from "@/components/customer/FacturaIntake.react-component";
import { verifyCfdiTicketToken } from "@/lib/cfdi-ticket-token";
import { canonicalUuid } from "@/lib/uuid";

export const metadata: Metadata = { robots: { index: false, follow: false }, referrer: "no-referrer" };

export default async function FacturaPage({ params, searchParams }: {
  params: Promise<{ restaurantId: string }>;
  searchParams: Promise<{ t?: string | string[] }>;
}) {
  const [{ restaurantId: segment }, { t }] = await Promise.all([params, searchParams]);
  const restaurantId = canonicalUuid(segment);
  if (!restaurantId) notFound();

  // Bind the route to the signed restaurant before the browser can resolve it.
  let ticketToken: string | undefined;
  if (typeof t === "string") {
    try {
      if (verifyCfdiTicketToken(t)?.restaurantId === restaurantId) ticketToken = t;
    } catch {
      // A signing configuration problem must leave the manual page available.
    }
  }
  return <FacturaIntake key={ticketToken ?? restaurantId} restaurantId={restaurantId} ticketToken={ticketToken}
    invalidTicket={t !== undefined && !ticketToken} />;
}
