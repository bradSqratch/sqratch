/**
 * Read-only recovery lookup for a scan whose result the browser never saw (the connection dropped
 * after the request left).
 *
 * It answers one question and nothing else: "did THIS viewer's own scan of THIS code create the
 * viewer's unlock?" The answer comes only from the caller's own unlock row (matched by the caller's
 * account or by the caller's own browser session, and by that exact code). Everything else, an
 * unknown code, an unused code, a code someone else redeemed, a code that only belongs to a campaign
 * the viewer unlocked another way, gets the same "not confirmed" answer, so the endpoint cannot be
 * used to learn whether a code is valid, who owns it, or whether it was redeemed.
 *
 * It never creates or changes a session, an unlock, a point, an analytics event or a code, and a
 * caller must never retry the mutating scan on the strength of it.
 */
export type ScanStatusDb = {
  qRCode: {
    findUnique: (args: {
      where: { qrCodeData: string };
      select: { id: true; campaign: { select: { slug: true } } };
    }) => Promise<{ id: string; campaign: { slug: string } | null } | null>;
  };
  campaignUnlock: {
    findFirst: (args: {
      where: Record<string, unknown>;
      select: { id: true };
    }) => Promise<{ id: string } | null>;
  };
};

export type ScanStatus = { confirmed: true; campaignSlug: string } | { confirmed: false };

export const SCAN_STATUS_NOT_CONFIRMED: ScanStatus = { confirmed: false };

export async function lookupOwnScanStatus(
  db: ScanStatusDb,
  input: { qrCodeData: string; userId: string | null; sessionId: string | null },
): Promise<ScanStatus> {
  const code = input.qrCodeData.trim();
  if (!code || code.length > 128) return SCAN_STATUS_NOT_CONFIRMED;
  if (!input.userId && !input.sessionId) return SCAN_STATUS_NOT_CONFIRMED;

  const qr = await db.qRCode.findUnique({
    where: { qrCodeData: code },
    select: { id: true, campaign: { select: { slug: true } } },
  });
  if (!qr?.campaign) return SCAN_STATUS_NOT_CONFIRMED;

  const owners: Array<Record<string, unknown>> = [];
  if (input.userId) owners.push({ userId: input.userId });
  if (input.sessionId) owners.push({ anonKey: input.sessionId, userId: null });

  const unlock = await db.campaignUnlock.findFirst({
    where: { qrCodeId: qr.id, OR: owners },
    select: { id: true },
  });
  return unlock ? { confirmed: true, campaignSlug: qr.campaign.slug } : SCAN_STATUS_NOT_CONFIRMED;
}
