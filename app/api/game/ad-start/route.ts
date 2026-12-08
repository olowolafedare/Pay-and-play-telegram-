import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getInitData, verifyTelegramInitData } from "@/lib/telegram";
import { adLimitStatus } from "@/lib/ads";
import { adWatchConfig } from "@/lib/game";

export const runtime = "nodejs";

/**
 * The app calls this right before showing an ad. The server creates the ad reference (ymid) and starts
 * the watch timer, so the player can't make up their own reference or fake when the ad started.
 * Returns { ymid, minWatchSeconds }.
 */
export async function POST(req: Request) {
  try {
    const { user } = verifyTelegramInitData(getInitData(req));
    const cfg = adWatchConfig();
    const c = await db.connect();
    try {
      await c.query("BEGIN");
      const w = await c.query(
        "SELECT w.user_id FROM rewards_wallets w JOIN app_users u ON u.id = w.user_id WHERE u.telegram_id = $1 FOR UPDATE OF w",
        [user.id]
      );
      if (!w.rowCount) throw new Error("Complete Telegram sign-in first");
      const userId = w.rows[0].user_id;

      const claim = await c.query("SELECT 1 FROM daily_reward_claims WHERE user_id = $1 AND claim_date = CURRENT_DATE", [userId]);
      if (!claim.rowCount) {
        await c.query("ROLLBACK");
        return NextResponse.json({ error: "Claim your daily energy first. It unlocks ads for the day." }, { status: 409 });
      }
      const limit = await adLimitStatus(c, userId);
      if (limit.limited) {
        await c.query("ROLLBACK");
        return NextResponse.json({ error: "Ad limit reached.", adRetryInSeconds: limit.retryInSeconds }, { status: 429 });
      }
      const recent = await c.query(
        "SELECT 1 FROM ad_sessions WHERE user_id = $1 AND started_at > NOW() - make_interval(secs => $2)",
        [userId, cfg.minSecondsBetweenStarts]
      );
      if (recent.rowCount) {
        await c.query("ROLLBACK");
        return NextResponse.json({ error: "Please wait a moment before the next ad." }, { status: 429 });
      }

      const ymid = "gome_" + user.id + "_" + randomBytes(16).toString("hex");
      await c.query("INSERT INTO ad_sessions(ymid, user_id) VALUES($1, $2)", [ymid, userId]);
      await c.query("COMMIT");
      return NextResponse.json({ ymid, minWatchSeconds: cfg.minWatchSeconds });
    } catch (e) {
      await c.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      c.release();
    }
  } catch (e) {
    const m = e instanceof Error ? e.message : "Could not start the ad";
    return NextResponse.json({ error: m }, { status: m.includes("not configured") ? 503 : m.includes("signature") || m.includes("expired") ? 401 : 400 });
  }
}
