import { FACTURAS_PATH, isFacturasOnlyRole } from "@/lib/facturas-access";
import { unwrap } from "@/lib/ordering-data";
import { redirect } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import ProfileForm from "@/components/dashboard/profile/ProfileForm.react-component";
import { getMember, MANAGES } from "@/lib/membership";
import { digestEnabled } from "@/lib/digest-preference";
import { readMyTips } from "@/lib/tip-split-server";
import { saveDigestPreference, saveWeeklyReport } from "./digest-actions";

export const dynamic = "force-dynamic";

// /dashboard/profile — every logged-in user (owner, manager, kitchen) edits
// their own name, email and password here.
export default async function ProfilePage() {
  const supabase = await createClient();
  const { user, membership } = await getMember();
  if (!user) redirect("/login");

  if (isFacturasOnlyRole(membership?.role)) redirect(FACTURAS_PATH);
  // No row is an answer (a login with no name yet); a failed read is not.
  const profile = unwrap<{ full_name: string | null }>(
    await supabase
      .from("profiles")
      .select("full_name")
      .eq("user_id", user.id)
      .single(),
    "your profile",
  );

  let initialDigest: boolean | null = null;
  let initialWeekly: boolean | null = null;
  if (membership && MANAGES(membership.role)) {
    const weekly = await createAdminClient().from("weekly_report_preferences").select("enabled")
      .eq("restaurant_id", membership.restaurant.id).eq("user_id", user.id).maybeSingle();
    if (weekly.error) throw new Error("Could not read the weekly report preference", { cause: weekly.error });
    // The same rule as the daily one: an owner until they stop it, a manager once they ask.
    initialWeekly = digestEnabled(membership.role, weekly.data?.enabled);
    initialDigest = digestEnabled(membership.role, user.user_metadata.digest);
    if (initialDigest) {
      const stopped = await createAdminClient().rpc("digest_staff_stopped_v1", {
        p_restaurant: membership.restaurant.id, p_user: user.id,
      });
      if (stopped.error) throw new Error("Could not read the digest preference", { cause: stopped.error });
      initialDigest = !stopped.data;
    }
  }

  // Scoped to the signed-in person: nobody reads a colleague's tips here.
  const tips = membership && membership.role !== "owner" ? await readMyTips(membership.restaurant.id, user.id) : [];

  return (
    <ProfileForm
      userId={user.id}
      initialName={profile?.full_name ?? ""}
      initialEmail={user.email ?? ""}
      initialDigest={initialDigest}
      initialWeekly={initialWeekly}
      tips={tips}
      timeZone={membership?.restaurant.timezone}
      saveDigestAction={saveDigestPreference}
      saveWeeklyAction={saveWeeklyReport}
    />
  );
}
