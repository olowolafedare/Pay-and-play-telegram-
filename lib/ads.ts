import type { ClientBase } from "pg";
import { adLimits, adWatchConfig, levelInfo, REFERRAL_BONUS_CENTS } from "@/lib/game";

export type AdLimitStatus = {
  /** True when the player has used up their ads for this hour or today. */
  limited: boolean;
  /** Which limit was hit, if any. */
  reason: "hour" | "day" | null;
  /** Seconds until the player can earn from an ad again (0 when not limited). */
  retryInSeconds: number;
};

/** How many credited ads the player has had this hour / today, and whether they are at a limit. */
export async function adLimitStatus(c: ClientBase, userId: number | string): Promise<AdLimitStatus> {
  const { maxPerHour, maxPerDay } = adLimits();
  const r = await c.query(
    `SELECT COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '1 hour')::int AS hour_n,
            COUNT(*) FILTER (WHERE created_at >= CURRENT_DATE)::int AS day_n,
            EXTRACT(EPOCH FROM (MIN(created_at) FILTER (WHERE created_at > NOW() - INTERVAL '1 hour')
                                + INTERVAL '1 hour' - NOW()))::float8 AS hour_wait,
            EXTRACT(EPOCH FROM ((CURRENT_DATE + 1)::timestamptz - NOW()))::float8 AS day_wait
       FROM rewarded_ad_events
      WHERE user_id = $1 AND created_at >= LEAST(NOW() - INTERVAL '1 hour', CURRENT_DATE::timestamptz)`,
    [userId]
  );
  const row = r.rows[0] ?? {};
  const hourN = Number(row.hour_n) || 0;
  const dayN = Number(row.day_n) || 0;
  if (dayN >= maxPerDay) {
    return { limited: true, reason: "day", retryInSeconds: Math.max(1, Math.ceil(Number(row.day_wait) || 0)) };
  }
  if (hourN >= maxPerHour) {
    return { limited: true, reason: "hour", retryInSeconds: Math.max(1, Math.ceil(Number(row.hour_wait) || 0)) };
  }
  return { limited: false, reason: null, retryInSeconds: 0 };
}

export type CreditResult =
  | { status: "credited"; level: number; energy: number; adsWatched: number; referralPaid: boolean }
  | { status: "duplicate" }
  | { status: "limited"; reason: "hour" | "day" };

/**
 * Credit one confirmed rewarded-ad view: count it toward the player's level and refill energy
 * to the max for their (possibly new) level. Idempotent per provider event id.
 * Also enforces the hourly/daily ad limits, and on the player's first credited ad pays their
 * inviter's referral bonus (so fake accounts that never watch an ad earn the inviter nothing).
 * Must run inside a transaction.
 */
export async function creditAdView(
  c: ClientBase,
  userId: number | string,
  providerEventId: string,
  details: { estimatedPrice?: number | null; metadata?: Record<string, unknown> } = {}
): Promise<CreditResult> {
  // Locking the wallet makes two postbacks for the same player run one after the other,
  // so the limit check below can't be raced.
  const w = await c.query("SELECT ads_watched FROM rewards_wallets WHERE user_id = $1 FOR UPDATE", [userId]);
  if (!w.rowCount) throw new Error("Player wallet not found.");

  const seen = await c.query("SELECT 1 FROM rewarded_ad_events WHERE provider_event_id = $1", [providerEventId]);
  if (seen.rowCount) return { status: "duplicate" };

  const limit = await adLimitStatus(c, userId);
  if (limit.limited) return { status: "limited", reason: limit.reason ?? "day" };

  const before = Number(w.rows[0].ads_watched);
  const after = levelInfo(before + 1);

  const inserted = await c.query(
    `INSERT INTO rewarded_ad_events(provider_event_id, user_id, points_awarded, estimated_price, metadata)
     VALUES($1, $2, $3, $4, $5) ON CONFLICT(provider_event_id) DO NOTHING RETURNING provider_event_id`,
    [providerEventId, userId, after.maxEnergy, details.estimatedPrice ?? null, JSON.stringify(details.metadata ?? {})]
  );
  if (!inserted.rowCount) return { status: "duplicate" };

  await c.query(
    "UPDATE rewards_wallets SET ads_watched = $1, energy = $2, energy_updated_at = NOW(), updated_at = NOW() WHERE user_id = $3",
    [after.adsWatched, after.maxEnergy, userId]
  );

  const referralPaid = await payPendingReferral(c, userId);
  return { status: "credited", level: after.level, energy: after.maxEnergy, adsWatched: after.adsWatched, referralPaid };
}

/**
 * A referral is recorded as 'registered' when the friend first opens the game, and only becomes
 * 'qualified' (and pays the inviter) once the friend has a paid ad confirmed by the ad network.
 * Runs at most once per friend: the UPDATE only matches a still-'registered' row.
 */
async function payPendingReferral(c: ClientBase, referredUserId: number | string): Promise<boolean> {
  const ref = await c.query(
    `UPDATE referrals SET status = 'qualified', bonus_awarded = $2, qualified_at = NOW()
      WHERE referred_user_id = $1 AND status = 'registered'
      RETURNING referrer_user_id`,
    [referredUserId, REFERRAL_BONUS_CENTS]
  );
  if (!ref.rowCount) return false;
  const referrerId = ref.rows[0].referrer_user_id;
  const tx = await c.query(
    `INSERT INTO rewards_transactions(user_id, type, points, idempotency_key, metadata)
     VALUES($1, 'referral_bonus', $2, $3, $4) ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
    [referrerId, REFERRAL_BONUS_CENTS, "referral:" + referredUserId, JSON.stringify({ referredUserId: String(referredUserId), trigger: "first_paid_ad" })]
  );
  // The idempotency key guards against ever paying the same friend twice.
  if (!tx.rowCount) return false;
  await c.query(
    "UPDATE rewards_wallets SET points = points + $1, lifetime_earned = lifetime_earned + $1, updated_at = NOW() WHERE user_id = $2",
    [REFERRAL_BONUS_CENTS, referrerId]
  );
  return true;
}

export type AdSessionStatus =
  | "open"            // ad still showing (or the app hasn't reported it closed yet)
  | "waiting_postback" // closed after a long enough watch; waiting for Monetag's paid confirmation
  | "credited"        // energy refilled
  | "too_short"       // closed before AD_MIN_WATCH_SECONDS: no refill
  | "limited"         // hourly/daily ad limit reached: no refill
  | "daily_required"  // daily energy not claimed today: no refill
  | "not_found";

/**
 * Decide an ad session once we know enough. Called by both /api/game/ad-finish (the app says the ad closed)
 * and the Monetag postback (Monetag says the impression was paid), because either can arrive first.
 * A refill needs BOTH: a paid impression AND the ad open for at least AD_MIN_WATCH_SECONDS.
 * Must run inside a transaction. Locks the session row so the two callers can't both credit it.
 */
export async function settleAdSession(c: ClientBase, ymid: string): Promise<{ status: AdSessionStatus; watchedSeconds: number | null; minSeconds: number; energy?: number; level?: number; referralPaid?: boolean }> {
  const { minWatchSeconds } = adWatchConfig();
  const r = await c.query(
    `SELECT user_id, status, valued, estimated_price, closed_at IS NOT NULL AS closed,
            EXTRACT(EPOCH FROM (closed_at - started_at))::float8 AS watched
       FROM ad_sessions WHERE ymid = $1 FOR UPDATE`,
    [ymid]
  );
  if (!r.rowCount) return { status: "not_found", watchedSeconds: null, minSeconds: minWatchSeconds };
  const s = r.rows[0];
  const watched = s.closed ? Math.round(Number(s.watched) * 10) / 10 : null;
  const out = (status: AdSessionStatus, extra = {}) => ({ status, watchedSeconds: watched, minSeconds: minWatchSeconds, ...extra });
  const setStatus = (status: AdSessionStatus) =>
    c.query("UPDATE ad_sessions SET status = $2, settled_at = NOW() WHERE ymid = $1", [ymid, status]);

  // Already decided (credited, too short, ...): just report it.
  if (s.status !== "open") return out(s.status);
  if (!s.closed) return out("open");
  if (watched !== null && watched < minWatchSeconds) {
    await setStatus("too_short");
    return out("too_short");
  }
  if (s.valued !== true) return out("waiting_postback");

  const claim = await c.query("SELECT 1 FROM daily_reward_claims WHERE user_id = $1 AND claim_date = CURRENT_DATE", [s.user_id]);
  if (!claim.rowCount) {
    await setStatus("daily_required");
    return out("daily_required");
  }

  const price = s.estimated_price === null ? null : Number(s.estimated_price);
  const result = await creditAdView(c, s.user_id, ymid, {
    estimatedPrice: Number.isFinite(price) ? price : null,
    metadata: { provider: "monetag", watchedSeconds: watched },
  });
  if (result.status === "limited") {
    await setStatus("limited");
    return out("limited");
  }
  await setStatus("credited");
  if (result.status === "duplicate") return out("credited");
  return out("credited", { energy: result.energy, level: result.level, referralPaid: result.referralPaid });
}
