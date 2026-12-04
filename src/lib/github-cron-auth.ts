import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { createAdminClient } from "@/lib/supabase/admin";

const ISSUER = "https://token.actions.githubusercontent.com";
const AUDIENCE = "https://tabletap.shop/api/cron/recover";
const REPOSITORY = "josuealmonasi/table-tap";
const WORKFLOW = `${REPOSITORY}/.github/workflows/recovery.yml@refs/heads/main`;
const githubKeys = createRemoteJWKSet(new URL(`${ISSUER}/.well-known/jwks`), {
  timeoutDuration: 3000, cooldownDuration: 30_000, cacheMaxAge: 3600_000,
});

type GitHubCronAuthorization =
  | { status: "authorized"; heartbeatAt: string | null }
  | { status: "unauthorized" | "unavailable" };

/** Only this repository's approved recovery job can authenticate, once per token. */
export async function githubCronAuthorized(
  request: Request, keys: JWTVerifyGetKey = githubKeys,
): Promise<GitHubCronAuthorization> {
  // A production identity must not start work on a preview or development DB.
  if (process.env.VERCEL_ENV !== "production") return { status: "unauthorized" };
  const authorization = request.headers.get("authorization") ?? "";
  if (authorization.length > 8192) return { status: "unauthorized" };
  const token = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/.exec(authorization)?.[1];
  if (!token) return { status: "unauthorized" };
  let claim: { jti: string; expiresAt: string };
  try {
    const { payload } = await jwtVerify(token, keys, {
      algorithms: ["RS256"], issuer: ISSUER, audience: AUDIENCE,
      subject: `repo:${REPOSITORY}:ref:refs/heads/main`,
      requiredClaims: ["exp", "iat", "nbf", "jti"], maxTokenAge: "5m", clockTolerance: 15,
    });
    // Names alone can be reclaimed after a rename or transfer. Pin both IDs,
    // and the workflow and branch: a fork or PR must never inherit this writer.
    const trusted = payload.aud === AUDIENCE && payload.repository === REPOSITORY
      && payload.repository_id === "1282544042" && payload.repository_owner_id === "5515242"
      && payload.ref === "refs/heads/main" && payload.workflow_ref === WORKFLOW
      && (!payload.job_workflow_ref || payload.job_workflow_ref === WORKFLOW)
      && payload.runner_environment === "github-hosted"
      && ["schedule", "workflow_dispatch"].includes(String(payload.event_name));
    const { jti, exp } = payload;
    if (!trusted || typeof jti !== "string" || !jti.trim() || typeof exp !== "number") {
      return { status: "unauthorized" };
    }
    claim = { jti, expiresAt: new Date(exp * 1000).toISOString() };
  } catch {
    // A failed signature, expired identity or unavailable key never opens a writer.
    return { status: "unauthorized" };
  }

  try {
    const { data, error } = await createAdminClient().rpc("claim_github_recovery_token_v1", {
      p_jti: claim.jti,
      p_expires_at: claim.expiresAt,
    });
    if (error || typeof data?.claimed !== "boolean") throw new Error("Unknown claim result");
    if (!data.claimed) return { status: "unauthorized" };
    return {
      status: "authorized",
      heartbeatAt: typeof data.heartbeat_at === "string" ? data.heartbeat_at : null,
    };
  } catch {
    console.error("Could not claim GitHub cron token");
    return { status: "unavailable" };
  }
}
