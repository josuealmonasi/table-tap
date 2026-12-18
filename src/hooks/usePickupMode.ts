"use client";

import { useEffect, useState } from "react";
import { PICKUP_RETURN_PARAM, returnsToPickup, type PickupOffer } from "@/lib/pickup-mode";

/** The cart's pickup choice and the optional contact typed for it. */
export interface PickupState {
  offer: PickupOffer;
  active: boolean;
  setActive: (next: boolean) => void;
  email: string;
  setEmail: (next: string) => void;
  phone: string;
  setPhone: (next: string) => void;
}

/**
 * Pickup is chosen, never assumed: it starts off, and only comes back on by
 * itself when Stripe's cancel return says the diner chose it (`?pickup=1`).
 * The parameter is then taken out of the address, so a reload after
 * switching back to ordering here does not choose pickup again.
 *
 * Email and phone live in memory only: they are for this one order, and a
 * phone's storage outlives it.
 */
export function usePickupMode(offer: PickupOffer | null | undefined, onReturn?: () => void): PickupState | null {
  const [active, setActive] = useState(false);
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");

  useEffect(() => {
    if (!returnsToPickup(window.location.search, offer)) return;
    setActive(true);
    const url = new URL(window.location.href);
    url.searchParams.delete(PICKUP_RETURN_PARAM);
    window.history.replaceState(window.history.state, "", url.toString());
    onReturn?.();
    // Once, on arrival: the address is read before anything changes it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!offer) return null;
  return { offer, active, setActive, email, setEmail, phone, setPhone };
}
