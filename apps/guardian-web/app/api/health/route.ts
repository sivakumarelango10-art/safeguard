import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const correlationId = request.headers.get("x-request-id")?.trim() || crypto.randomUUID();
  const hasSupabaseUrl = Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL?.trim());
  const hasPublicKey = Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim() ||
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim(),
  );

  return NextResponse.json(
    {
      ok: true,
      service: "safeguard-guardian-web",
      supabaseConfigured: hasSupabaseUrl && hasPublicKey,
      timestamp: new Date().toISOString(),
      correlationId,
    },
    {
      status: 200,
      headers: {
        "x-request-id": correlationId,
        "Cache-Control": "no-store",
      },
    },
  );
}
