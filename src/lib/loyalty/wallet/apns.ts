// ============================================================================
// Telling iPhones a pass changed: an empty push per registered device.
//
// SERVER-ONLY. Apple's pass updates use certificate auth: the TLS client
// certificate is the Pass Type ID certificate itself and the topic is the
// Pass Type ID — no separate APNs key. The phone then asks the update service
// (`/api/passkit/v1/…`) which passes changed and downloads them. The push
// carries no data; a token Apple answers 410 for is gone and is returned so
// the caller can forget it.
// ============================================================================
import http2 from "node:http2";
import type { PassSigner } from "./signing";

const APNS_HOST = "https://api.push.apple.com";
const TIMEOUT_MS = 8_000;

export interface PushOutcome {
  sent: number;
  /** Tokens Apple no longer knows: unregistered by the phone or uninstalled. */
  gone: string[];
  failed: number;
}

function pushOne(session: http2.ClientHttp2Session, topic: string, token: string): Promise<number> {
  return new Promise(resolve => {
    const req = session.request({
      ":method": "POST",
      ":path": `/3/device/${token}`,
      "apns-topic": topic,
      "content-type": "application/json",
    });
    const timer = setTimeout(() => { req.close(); resolve(0); }, TIMEOUT_MS);
    req.on("response", headers => {
      clearTimeout(timer);
      resolve(Number(headers[":status"] ?? 0));
      req.close();
    });
    req.on("error", () => { clearTimeout(timer); resolve(0); });
    req.end("{}");
  });
}

/** One push to each token, over one connection. Never throws. */
export async function pushPassUpdates(signer: PassSigner, topic: string, tokens: string[]): Promise<PushOutcome> {
  const outcome: PushOutcome = { sent: 0, gone: [], failed: 0 };
  if (tokens.length === 0) return outcome;
  let session: http2.ClientHttp2Session | null = null;
  try {
    session = http2.connect(APNS_HOST, { cert: signer.certificatePem, key: signer.privateKeyPem });
    session.on("error", () => undefined);
    for (const token of tokens) {
      const status = await pushOne(session, topic, token);
      if (status === 200) outcome.sent++;
      else if (status === 410) outcome.gone.push(token);
      else outcome.failed++;
    }
  } catch {
    outcome.failed += tokens.length - outcome.sent - outcome.gone.length;
  } finally {
    session?.close();
  }
  return outcome;
}
