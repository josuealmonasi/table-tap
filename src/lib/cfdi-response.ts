import { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";

const privateHeaders = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };

export function cfdiJson(body: object): NextResponse {
  return NextResponse.json(body, { headers: privateHeaders });
}

export async function cfdiError(key: string, status: number, outcome?: "closed"): Promise<NextResponse> {
  const response = await apiError(key, status, undefined, outcome ? { status: outcome } : undefined);
  for (const [name, value] of Object.entries(privateHeaders)) response.headers.set(name, value);
  return response;
}
