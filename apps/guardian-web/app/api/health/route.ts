export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const correlationId = request.headers.get("x-request-id")?.trim() || crypto.randomUUID();
  const hasSupabaseUrl = Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL?.trim());
  const hasPublicKey = Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim() ||
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim(),
  );
  const webDispatchSwitchEnabled = process.env.SAFEGUARD_LIVE_WHATSAPP_ENABLED === "true";

  return Response.json(
    {
      ok: true,
      service: "safeguard-guardian-web",
      supabaseConfigured: hasSupabaseUrl && hasPublicKey,
      webDispatchSwitchEnabled,
      whatsappReadinessSource: "authenticated_edge_function",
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
