export const DELETE_CONFIRMATION_PHRASE = "DELETE MY SAFEGUARD ACCOUNT";

export function validateDeleteConfirmation(payload: unknown): { ok: true } | { ok: false; error: string } {
  if (!payload || typeof payload !== "object") {
    return { ok: false, error: "Request body must be a JSON object" };
  }
  const confirmation = (payload as { confirmation?: unknown }).confirmation;
  if (confirmation !== DELETE_CONFIRMATION_PHRASE) {
    return {
      ok: false,
      error: `Confirmation phrase must exactly match "${DELETE_CONFIRMATION_PHRASE}"`,
    };
  }
  return { ok: true };
}
