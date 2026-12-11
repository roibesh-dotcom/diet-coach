import { after } from "next/server";
import { serverDeps } from "@/lib/server";
import { handleWebhook } from "@/lib/webhook";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Room for the debounce, a model call with photos, and sending (Vercel Fluid compute allows 300 s on Hobby).
export const maxDuration = 300;

export async function POST(request: Request) {
  const raw = await request.text(); // the signature covers the exact text, so read it raw
  const deps = serverDeps();
  const result = await handleWebhook(deps, raw, request.headers.get("x-hub-timestamp"), request.headers.get("x-hub-signature"));
  if (result.background) {
    const work = result.background;
    after(() => work().catch((err) => deps.log("background failed", String(err))));
  }
  return Response.json(result.body, { status: result.status });
}
