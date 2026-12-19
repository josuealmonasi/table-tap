import { createClient as createSupabaseClient, type Session, type SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";

const STAFF_INVITE_PROOF = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})_([A-Za-z0-9_-]{8,})$/;

export async function staffInviteMembership(db: SupabaseClient, userId: string): Promise<string | null> {
  const { data, error } = await db.from("staff").select("restaurant_id").eq("user_id", userId).maybeSingle();
  return error ? null : data?.restaurant_id ?? null;
}

export async function redeemStaffInvite(proof: string): Promise<Session | null> {
  const match = STAFF_INVITE_PROOF.exec(proof);
  if (!match) return null;
  const [, userId, tokenHash] = match;
  const db = createAdminClient();
  const restaurantId = await staffInviteMembership(db, userId);
  if (!restaurantId) return null;

  // Verify without writing browser cookies. The callback saves the session
  // only after the verified identity and the live membership both match.
  const verifier = createSupabaseClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } },
  );
  const { data, error } = await verifier.auth.verifyOtp({ type: "recovery", token_hash: tokenHash });
  if (error || data.user?.id !== userId || !data.session) return null;
  return await staffInviteMembership(db, userId) === restaurantId ? data.session : null;
}
