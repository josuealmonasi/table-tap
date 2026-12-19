import { cardEmailPending, emailForRole } from "@/lib/loyalty/card-email";
import { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { createAdminClient } from "@/lib/supabase/admin";
import { clientKey, isRateLimited } from "@/lib/rate-limit";
import { readCardCode, staleCardTab } from "@/lib/loyalty/request-code";
import { jsonBody } from "@/lib/json-body";
import { codeDigest } from "@/lib/loyalty/credential";
import { clearDeviceCard, keepCardView, keepDeviceCard, readCardView, readDeviceCard, readLegacyCard } from "@/lib/loyalty/card-handles";
import { normalizeCode } from "@/lib/loyalty/code";
import { hashOwnerSecret, keepOwnerSecret, matchesOwnerSecret, readOwnerSecret, refreshOwnerEmailAccess } from "@/lib/loyalty/owner-secret";
import { cardFace } from "@/lib/loyalty/face";
import { qrGrid } from "@/lib/loyalty/qr-grid";
import { CARD_COLUMNS, cardState, type CardRow } from "@/lib/loyalty/server";
import { ladderOf, sameLadder } from "@/lib/loyalty/ladder";
import { walletOffer } from "@/lib/loyalty/wallet/card";
import { anyWallet } from "@/lib/loyalty/wallet/config";
import { saldoBlocksCardDelete } from "@/lib/saldo/delete-refusal";
import { cardSaldo } from "@/lib/saldo/card-balance";

export const runtime = "nodejs";

const limited = (req: NextRequest, action: string, limit: number) =>
  isRateLimited(`rewards-${action}:${clientKey(req)}`, limit, 60, "refuse");

export const GET = staleCardTab;

export async function POST(req: NextRequest) {
  if (req.nextUrl.searchParams.has("code") || req.nextUrl.searchParams.has("c")) return staleCardTab();
  if (await limited(req, "read", 120)) return await apiError("apiErr.tooManyWait", 429);

  const body = await jsonBody<{ code?: unknown; legacy?: unknown; view?: unknown; device?: unknown; rememberFor?: unknown }>(req);
  const legacy = body?.legacy === undefined ? null : await readLegacyCard(req, body.legacy);
  const code = typeof body?.code === "string" ? normalizeCode(body.code) : legacy;
  const handle = code ? null : await (body?.view !== undefined ? readCardView(req, body.view) : readDeviceCard(req, body?.device));
  if (!code && !handle) return body?.view !== undefined || body?.device !== undefined
    ? await apiError("rewards.notFound", 404) : await apiError("rewards.invalid", 400);

  const db = createAdminClient();
  let query = db.from("loyalty_cards")
    .select(`${CARD_COLUMNS}, code, restaurant_id, created_at, ladder_at, saved_at, email, owner_secret_hash, pending_email_expires_at`);
  query = code ? query.eq("credential_digest", codeDigest(code)) : query.eq("id", handle!.id).eq("credential_digest", handle!.digest);
  if (!code && typeof body?.device === "string") query = query.eq("restaurant_id", body.device);
  const { data: card, error } = await query.maybeSingle<CardRow & {
    restaurant_id: string; code: string; created_at: string; ladder_at: string; saved_at: string;
    email?: string | null; owner_secret_hash: string | null; pending_email_expires_at: string | null;
  }>();
  if (error) {
    console.error("rewards: card read failed");
    return await apiError("apiErr.generic", 500);
  }
  if (!card) return await apiError("rewards.notFound", 404);

  const [restaurant, program, lastVisit, spent] = await Promise.all([
    db.from("restaurants").select("name, logo, logo_url").eq("id", card.restaurant_id).single(),
    db.from("loyalty_programs").select("active, reward, goal, steps").eq("restaurant_id", card.restaurant_id).maybeSingle(),
    db.from("loyalty_visits").select("visit_day").eq("card_id", card.id)
      .order("visit_day", { ascending: false }).limit(1).maybeSingle(),
    db.from("loyalty_redemptions").select("reward, created_at").eq("card_id", card.id)
      .order("created_at", { ascending: false }).limit(20),
  ]);
  const failed = [restaurant, program, lastVisit, spent].find(r => r.error);
  if (failed?.error || !restaurant.data) {
    console.error("rewards: related card data read failed");
    return await apiError("apiErr.generic", 500);
  }
  const state = await cardState(card, program.data?.reward ?? "");
  if (!state) return await apiError("apiErr.generic", 500);

  // The card's own face, so a diner who lost the image can save it again from
  // here — drawn from the same face as the first one, to the same QR.
  const currentCode = card.code ?? code;
  if (!currentCode) return await apiError("rewards.notFound", 404);
  const face = cardFace(restaurant.data, { code: currentCode, ...state }, req.nextUrl.origin);

  // A card keeps the rewards its round started with (terms), so rewards the
  // restaurant added since are the next round's. Said, rather than left for
  // the diner to wonder why the page and the menu disagree.
  const programLadder = program.data
    ? ladderOf(program.data.steps, program.data.goal, program.data.reward)
    : [];
  const upcoming =
    program.data?.active && programLadder.some(s => s.reward.trim()) && !sameLadder(programLadder, state.ladder)
      ? programLadder.map(s => ({ visits: s.visits, reward: s.reward.trim() }))
      : null;

  // Which wallets the diner may add the card to: absent unless the deployment
  // has the credentials and the restaurant switched them on.
  const wallet = await walletOffer(card.restaurant_id);
  // A balance that cannot be read is an error, never "no balance".
  const saldo = await cardSaldo(db, card.restaurant_id, card.id).catch(() => undefined);
  if (saldo === undefined) {
    console.error("rewards: card balance read failed");
    return await apiError("apiErr.generic", 500);
  }
  const secret = readOwnerSecret(req, currentCode, card.id);
  const owned = matchesOwnerSecret(secret, card.owner_secret_hash);
  const view = handle && typeof body?.view === "string" ? body.view : crypto.randomUUID().replaceAll("-", "");
  const response = NextResponse.json({
    view,
    remembered: body?.rememberFor === card.restaurant_id,
    canDelete: owned,
    ...(owned ? { emailPending: cardEmailPending(card.pending_email_expires_at) } : {}),
    // The address this card's tickets go to, masked, and only to the phone
    // holding the card's key: the printed code is copied by anyone who sees
    // the card, and even a masked address names a person (Codex bl40 #7).
    email: owned ? emailForRole((card as { email?: string | null }).email ?? null, false) : null,
    face,
    qr: qrGrid(face.qrPayload),
    restaurant: { id: card.restaurant_id, ...restaurant.data },
    upcoming,
    // The picture lists the card's rewards: saved before they last changed,
    // it shows rewards the card no longer has.
    saveAgain: new Date(card.ladder_at) > new Date(card.saved_at),
    // Paused means no new visits, not that the card stopped meaning anything:
    // a reward already earned is still honoured.
    active: program.data?.active ?? false,
    standing: face.standing,
    memberSince: card.created_at.slice(0, 10),
    lastVisit: lastVisit.data?.visit_day ?? null,
    redeemed: (spent.data ?? []).map(r => ({ day: r.created_at.slice(0, 10), reward: r.reward })),
    ...(anyWallet(wallet) ? { wallet } : {}),
    ...(saldo ? { saldo } : {}),
  });
  // Phones with the original rewards-only cookie can edit from this screen.
  const viewed = { id: card.id, digest: codeDigest(currentCode) };
  await keepCardView(response, view, viewed);
  if (body?.rememberFor === card.restaurant_id) await keepDeviceCard(response, card.restaurant_id, viewed);
  return owned && secret ? refreshOwnerEmailAccess(req, response, currentCode, secret, card.id) : response;
}

// Anyone with the printed code can save the picture, but only the phone
// holding the card's key records it: a copied code must not clear the owner's
// "save it again" prompt while their saved image is stale (Codex bl40 #7).
export async function PATCH(req: NextRequest) {
  return ownerWrite(req, false);
}

export async function DELETE(req: NextRequest) {
  return ownerWrite(req, true);
}

async function ownerWrite(req: NextRequest, remove: boolean) {
  if (req.nextUrl.searchParams.has("code") || req.nextUrl.searchParams.has("c")) return staleCardTab();
  if (await limited(req, "write", 120)) return await apiError("apiErr.tooManyWait", 429);
  const code = await readCardCode(req);
  if (!code) return await apiError("rewards.invalid", 400);
  const db = createAdminClient();
  const { data: card, error } = await db.from("loyalty_cards").select("id, restaurant_id, owner_secret_hash")
    .eq("credential_digest", codeDigest(code)).maybeSingle();
  if (error) return await apiError("apiErr.generic", 500);
  if (!card) return await apiError("rewards.notFound", 404);
  const secret = readOwnerSecret(req, code, card.id);
  if (!secret || !matchesOwnerSecret(secret, card.owner_secret_hash)) {
    return remove ? await apiError("rewards.askRestaurantToDelete", 403) : NextResponse.json({ ok: true, saved: false });
  }
  if (await isRateLimited(`rewards-owner:${card.id}`, 10, 60, "refuse")) return await apiError("apiErr.tooManyWait", 429);
  const { data: written, error: writeError } = await db.rpc("loyalty_owner_write_by_card", {
    p_card: card.id, p_owner_hash: hashOwnerSecret(secret), p_remove: remove,
  });
  if (writeError) return (await saldoBlocksCardDelete(writeError, "diner")) ?? await apiError("apiErr.generic", 500);
  if (!written) return await apiError("rewards.notFound", 404);
  const forgotDevice = remove && (await readDeviceCard(req, card.restaurant_id))?.id === card.id;
  const response = NextResponse.json(remove ? { ok: true, forgotDevice } : { ok: true, saved: true });
  if (forgotDevice) clearDeviceCard(response, card.restaurant_id);
  return keepOwnerSecret(response, code, remove ? null : secret, req, card.id);
}
