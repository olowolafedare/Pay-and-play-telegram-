import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { settleAdSession } from "@/lib/ads";

export const runtime = "nodejs";

/**
 * Monetag postback. Monetag calls this URL from its servers after each ad event:
 *   /api/monetag/postback?secret=...&zone_id={zone_id}&event_type={event_type}
 *     &reward_event_type={reward_event_type}&ymid={ymid}&estimated_price={estimated_price}
 * A paid ("valued") impression refills the player's energy and counts toward their level, but only if the
 * player also kept the ad open for AD_MIN_WATCH_SECONDS (timed by the server: see settleAdSession in lib/ads.ts).
 * Every call is logged (without the secret) so it can be checked in Cloudflare > Workers > pay-and-play-telegram > Logs.
 */
type Result = { status: number; body: Record<string, unknown>; outcome: string };

function log(outcome: string, p: URLSearchParams, extra: Record<string, unknown> = {}) {
  const ymid = p.get("ymid") ?? "";
  console.log("[monetag-postback] " + JSON.stringify({
    outcome,
    zone_id: p.get("zone_id"),
    event_type: p.get("event_type"),
    reward_event_type: p.get("reward_event_type"),
    estimated_price: p.get("estimated_price"),
    ymid: ymid.slice(0, 40),
    has_secret: p.has("secret"),
    ...extra,
  }));
}

async function handle(params: URLSearchParams): Promise<Result> {
  const expectedSecret = process.env.MONETAG_POSTBACK_SECRET;
  const suppliedSecret = params.get("secret") ?? "";
  if (!expectedSecret) return { status: 503, outcome: "not_configured", body: { error: "Postback is not configured." } };
  const a = Buffer.from(suppliedSecret);
  const b = Buffer.from(expectedSecret);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { status: 401, outcome: "wrong_secret", body: { error: "Unauthorized." } };
  }

  const zoneId = params.get("zone_id");
  const eventType = params.get("event_type");
  const rewardType = params.get("reward_event_type");
  const ymid = params.get("ymid") ?? "";

  // Monetag sends both impression and click callbacks. Only a paid impression refills,
  // so one ad show can never be credited twice.
  if (eventType !== "impression" || rewardType !== "valued") {
    return { status: 200, outcome: "ignored_not_valued_impression", body: { ok: true, awarded: 0 } };
  }

  // The server creates ymid in /api/game/ad-start as gome_<Telegram user ID>_<unique 32-hex id>.
  const match = /^gome_(\d{1,20})_([a-f0-9]{32})$/.exec(ymid);
  if (!match) return { status: 400, outcome: "bad_ymid", body: { error: "Invalid ad reference." } };
  const telegramId = match[1];

  const client = await db.connect();
  try {
    await client.query("BEGIN");
    // The app asks the server for every ad first (/api/game/ad-start), so a real ad always has a session.
    const session = await client.query(
      "SELECT s.user_id FROM ad_sessions s JOIN app_users u ON u.id = s.user_id WHERE s.ymid = $1 AND u.telegram_id = $2 FOR UPDATE OF s",
      [ymid, telegramId]
    );
    if (!session.rowCount) {
      // Unknown reference (made up, or from an old copy of the app): never rewarded. 200 so Monetag doesn't retry.
      await client.query("ROLLBACK");
      return { status: 200, outcome: "unknown_ad_session", body: { ok: true, awarded: 0, reason: "unknown_ad_session" } };
    }

    // Record Monetag's paid confirmation and price on the session, even if the player closed the ad too early,
    // so admin_ad_sessions shows all the ad money, not only the ads that refilled energy.
    const rawPrice = Number(params.get("estimated_price"));
    await client.query(
      `UPDATE ad_sessions SET valued = TRUE, postback_at = COALESCE(postback_at, NOW()), estimated_price = $2,
              metadata = metadata || $3::jsonb WHERE ymid = $1`,
      [ymid, Number.isFinite(rawPrice) && rawPrice >= 0 ? rawPrice : null, JSON.stringify({ zoneId, eventType, rewardType })]
    );

    // Refill only if the ad was also open long enough (the app may not have reported the close yet).
    const result = await settleAdSession(client, ymid);
    await client.query("COMMIT");
    const outcome = result.status === "credited" ? (result.referralPaid ? "credited_referral_paid" : "credited") : result.status;
    return { status: 200, outcome, body: { ok: true, status: result.status, watchedSeconds: result.watchedSeconds } };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    return { status: 500, outcome: "server_error:" + (e instanceof Error ? e.message.slice(0, 120) : "unknown"), body: { error: "Unable to process reward." } };
  } finally {
    client.release();
  }
}

async function respond(params: URLSearchParams) {
  const r = await handle(params);
  log(r.outcome, params, { status: r.status });
  return NextResponse.json(r.body, { status: r.status });
}

export async function GET(req: Request) {
  return respond(new URL(req.url).searchParams);
}

/** Some ad networks send postbacks as POST; accept query string and/or form/JSON body. */
export async function POST(req: Request) {
  const params = new URL(req.url).searchParams;
  const text = await req.text().catch(() => "");
  if (text) {
    try {
      const json = JSON.parse(text) as Record<string, unknown>;
      for (const [k, v] of Object.entries(json)) if (!params.has(k) && v != null) params.set(k, String(v));
    } catch {
      for (const [k, v] of new URLSearchParams(text)) if (!params.has(k)) params.set(k, v);
    }
  }
  return respond(params);
}
