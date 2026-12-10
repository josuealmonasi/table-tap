import { loyaltyCredentialKey } from "./credential-key";

const utf8 = new TextEncoder();

async function key() {
  const digest = await crypto.subtle.digest("SHA-256", utf8.encode(`loyalty-handle|${loyaltyCredentialKey()}`));
  return crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function sealHandle(scope: string, value: string, seconds: number): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = utf8.encode(JSON.stringify([value, Date.now() + seconds * 1000]));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({
    name: "AES-GCM", iv, additionalData: utf8.encode(scope),
  }, await key(), data));
  return btoa(String.fromCharCode(...iv, ...cipher)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export async function openHandle(scope: string, token: unknown): Promise<string | null> {
  if (typeof token !== "string" || !/^[\w-]{39,256}$/.test(token)) return null;
  try {
    const bytes = Uint8Array.from(atob(token.replaceAll("-", "+").replaceAll("_", "/")), c => c.charCodeAt(0));
    const data = await crypto.subtle.decrypt({
      name: "AES-GCM", iv: bytes.slice(0, 12), additionalData: utf8.encode(scope),
    }, await key(), bytes.slice(12));
    const [value, expires] = JSON.parse(new TextDecoder().decode(data));
    return typeof value === "string" && typeof expires === "number" && expires > Date.now() ? value : null;
  } catch {
    return null;
  }
}
