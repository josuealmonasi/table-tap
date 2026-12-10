export function loyaltyCredentialKey(): string {
  const key = process.env.LOYALTY_CREDENTIAL_KEY;
  if (key && key.length >= 32) return key;
  if (process.env.NODE_ENV === "test") return "loyalty-credential-test-key";
  throw new Error("LOYALTY_CREDENTIAL_KEY must be at least 32 characters");
}
