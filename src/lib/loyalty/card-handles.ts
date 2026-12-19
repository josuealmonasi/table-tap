import type { NextRequest, NextResponse } from "next/server";
import { openHandle, sealHandle } from "./sealed-handle";

const UUID = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const SHORT_HANDLE = /^[a-f0-9]{32}$/;
const LEGACY_SECONDS = 120;
const VIEW_SECONDS = 15 * 60;
const DEVICE_SECONDS = 365 * 24 * 60 * 60;

export interface CardHandle {
  id: string;
  digest: string;
}

function encodeCard({ id, digest }: CardHandle): string {
  return `${id}:${digest}`;
}

async function readCard(req: NextRequest, name: string): Promise<CardHandle | null> {
  const value = await openHandle(name, req.cookies.get(name)?.value);
  const [id, digest] = value?.split(":") ?? [];
  return id && UUID.test(id) && digest && /^[a-f0-9]{64}$/.test(digest) ? { id, digest } : null;
}

async function keep(response: NextResponse, name: string, path: string, cardId: string, maxAge: number) {
  response.cookies.set(name, await sealHandle(name, cardId, maxAge), {
    httpOnly: true, sameSite: "strict", secure: process.env.NODE_ENV === "production", path, maxAge,
  });
}

export function keepDeviceCard(response: NextResponse, restaurantId: string, card: CardHandle) {
  return keep(response, `tt-loyalty-device-${restaurantId}`, "/api", encodeCard(card), DEVICE_SECONDS);
}

export function clearDeviceCard(response: NextResponse, restaurantId: string): void {
  response.cookies.set(`tt-loyalty-device-${restaurantId}`, "", {
    httpOnly: true, sameSite: "strict", secure: process.env.NODE_ENV === "production", path: "/api", maxAge: 0,
  });
}

export function readDeviceCard(req: NextRequest, restaurantId: unknown) {
  if (typeof restaurantId !== "string" || !UUID.test(restaurantId)) return null;
  const name = `tt-loyalty-device-${restaurantId}`;
  return readCard(req, name);
}

export function keepLegacyCard(response: NextResponse, handle: string, code: string) {
  return keep(response, `tt-loyalty-legacy-${handle}`, "/api/rewards", code, LEGACY_SECONDS);
}

export function readLegacyCard(req: NextRequest, handle: unknown) {
  if (typeof handle !== "string" || !SHORT_HANDLE.test(handle)) return null;
  const name = `tt-loyalty-legacy-${handle}`;
  return openHandle(name, req.cookies.get(name)?.value);
}

export function keepCardView(response: NextResponse, view: string, card: CardHandle) {
  return keep(response, `tt-loyalty-view-${view}`, "/api/rewards", encodeCard(card), VIEW_SECONDS);
}

export function readCardView(req: NextRequest, view: unknown) {
  if (typeof view !== "string" || !SHORT_HANDLE.test(view)) return null;
  const name = `tt-loyalty-view-${view}`;
  return readCard(req, name);
}
