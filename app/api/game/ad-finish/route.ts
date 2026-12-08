import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getInitData, verifyTelegramInitData } from "@/lib/telegram";
import { settleAdSession } from "@/lib/ads";

export const runtime = "nodejs";

/**
 * The app calls this when the ad closes (body: { ymid }). The first call stops the watch timer; calling
 * again later just reports the result, so the app also uses it to wait for Monetag's confirmation.
 * Returns { status, watchedSeconds, minSeconds } where status is one of:
 *   credited | waiting_postback | too_short | limited | daily_required | open | not_found
 */
export async function POST(req: Request) {
  try {
    const { user } = verifyTelegramInitData(getInitData(req));
    const body = await req.json().catch(() => ({}));
    const ymid = typeof body.ymid === "string" ? body.ymid : "";
    const match = /^gome_(\d{1,20})_([a-f0-9]{32})$/.exec(ymid);
    // A player can only close their own ads.
    if (!match || match[1] !== String(user.id)) return NextResponse.json({ error: "Invalid ad reference." }, { status: 400 });

    const c = await db.connect();
    try {
      await c.query("BEGIN");
      // Stop the timer only the first time; later calls keep the original close time.
      await c.query("UPDATE ad_sessions SET closed_at = NOW() WHERE ymid = $1 AND closed_at IS NULL", [ymid]);
      const result = await settleAdSession(c, ymid);
      await c.query("COMMIT");
      return NextResponse.json(result);
    } catch (e) {
      await c.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      c.release();
    }
  } catch (e) {
    const m = e instanceof Error ? e.message : "Could not check the ad";
    return NextResponse.json({ error: m }, { status: m.includes("not configured") ? 503 : m.includes("signature") || m.includes("expired") ? 401 : 400 });
  }
}
