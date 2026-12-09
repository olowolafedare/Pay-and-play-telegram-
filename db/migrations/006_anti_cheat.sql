-- Anti-cheat: ads must be watched long enough, and auto-clicker apps are detected.
-- NOTE: the auto-clicker parts were removed later. Always run 007_remove_autoclick_blocker.sql after this file.
-- Run this ONCE in Neon > SQL Editor BEFORE deploying the new app code. Safe to run again. Keeps all data.
BEGIN;

-- One row per ad the app asked for. The server starts the clock (started_at) and stops it when the ad
-- closes (closed_at). Monetag's paid confirmation lands in valued / postback_at / estimated_price.
-- Energy is refilled only when the ad was paid AND open for at least AD_MIN_WATCH_SECONDS.
CREATE TABLE IF NOT EXISTS ad_sessions (
  ymid TEXT PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at TIMESTAMPTZ,
  valued BOOLEAN,
  postback_at TIMESTAMPTZ,
  estimated_price NUMERIC,
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open','credited','too_short','limited','daily_required')),
  settled_at TIMESTAMPTZ,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_ad_sessions_user_started ON ad_sessions(user_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_ad_sessions_started ON ad_sessions(started_at DESC);

-- One row per batch of taps that looked automatic (machine rhythm, same spot, or script-made taps).
CREATE TABLE IF NOT EXISTS tap_flags (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  reason TEXT NOT NULL,
  taps INTEGER NOT NULL DEFAULT 0,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_tap_flags_user_created ON tap_flags(user_id, created_at DESC);

-- Suspension: after 3 auto-clicker batches in an hour the player can't tap until this time (12 hours later).
-- Nobody is banned for good. To remove a suspension early, see admin_remove_suspension below.
ALTER TABLE rewards_wallets ADD COLUMN IF NOT EXISTS tap_locked_until TIMESTAMPTZ;
-- Remove any permanent ban that may have been set by hand: the longest suspension is 12 hours from now.
UPDATE rewards_wallets SET tap_locked_until = NOW() + INTERVAL '12 hours' WHERE tap_locked_until > NOW() + INTERVAL '12 hours';

-- ADMIN: remove a player's suspension (use their Telegram ID from admin_cheat_watch):
--   SELECT admin_remove_suspension(123456789);
-- Also clears their auto-clicker strikes from the last hour, so the next tap doesn't suspend them again.
-- Returns true if the player was found.
CREATE OR REPLACE FUNCTION admin_remove_suspension(p_telegram_id BIGINT) RETURNS BOOLEAN
LANGUAGE plpgsql AS $$
DECLARE v_user BIGINT;
BEGIN
  SELECT id INTO v_user FROM app_users WHERE telegram_id = p_telegram_id;
  IF v_user IS NULL THEN RETURN FALSE; END IF;
  UPDATE rewards_wallets SET tap_locked_until = NULL WHERE user_id = v_user;
  DELETE FROM tap_flags WHERE user_id = v_user AND created_at > NOW() - INTERVAL '1 hour';
  RETURN TRUE;
END $$;

-- Admin: every ad, how long it was open, whether Monetag paid, and what happened.
DROP VIEW IF EXISTS admin_ad_sessions;
CREATE VIEW admin_ad_sessions AS
SELECT s.started_at, u.telegram_id, COALESCE('@' || u.username, u.first_name) AS player,
       ROUND(EXTRACT(EPOCH FROM (s.closed_at - s.started_at))::numeric, 1) AS watched_seconds,
       s.valued AS monetag_paid, s.estimated_price, s.status
  FROM ad_sessions s JOIN app_users u ON u.id = s.user_id
 ORDER BY s.started_at DESC;

-- Admin: per day, ads shown, how many were closed early, Monetag's estimated money, and Gome paid out.
-- Compare estimated_revenue with gome_from_taps to see whether ads pay for the Gome you give away.
DROP VIEW IF EXISTS admin_ad_revenue_daily;
CREATE VIEW admin_ad_revenue_daily AS
WITH ads AS (
  SELECT started_at::date AS day,
         COUNT(*)::int AS ads_started,
         COUNT(*) FILTER (WHERE valued)::int AS ads_paid_by_monetag,
         COUNT(*) FILTER (WHERE status = 'credited')::int AS ads_refilled_energy,
         COUNT(*) FILTER (WHERE status = 'too_short')::int AS ads_closed_too_early,
         ROUND(AVG(EXTRACT(EPOCH FROM (closed_at - started_at)))::numeric, 1) AS avg_watched_seconds,
         SUM(estimated_price) FILTER (WHERE valued) AS estimated_revenue
    FROM ad_sessions GROUP BY 1
), taps AS (
  SELECT created_at::date AS day, ROUND(SUM(points) / 100.0, 2) AS gome_from_taps
    FROM rewards_transactions WHERE type = 'tap' GROUP BY 1
)
SELECT COALESCE(a.day, t.day) AS day, a.ads_started, a.ads_paid_by_monetag, a.ads_refilled_energy,
       a.ads_closed_too_early, a.avg_watched_seconds, a.estimated_revenue, t.gome_from_taps
  FROM ads a FULL JOIN taps t ON t.day = a.day
 ORDER BY 1 DESC;

-- Admin: players most likely to be cheating (auto-clicker flags and ads closed early), worst first.
DROP VIEW IF EXISTS admin_cheat_watch;
CREATE VIEW admin_cheat_watch AS
SELECT u.id AS player_id, u.telegram_id, COALESCE('@' || u.username, u.first_name) AS player,
       COALESCE(u.country_name, 'Unknown') AS country,
       ROUND(COALESCE(w.points, 0) / 100.0, 2) AS gome_coin,
       COALESCE(f.flags_24h, 0) AS autoclick_flags_24h,
       COALESCE(f.flags_total, 0) AS autoclick_flags_total,
       f.last_flag_reason,
       COALESCE(a.too_short, 0) AS ads_closed_early,
       COALESCE(a.total, 0) AS ads_started,
       CASE WHEN COALESCE(a.total, 0) > 0 THEN ROUND(100.0 * a.too_short / a.total) END AS pct_ads_closed_early,
       CASE WHEN w.tap_locked_until > NOW() THEN w.tap_locked_until END AS suspended_until
  FROM app_users u
  JOIN rewards_wallets w ON w.user_id = u.id
  LEFT JOIN (
    SELECT user_id, COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '24 hours')::int AS flags_24h,
           COUNT(*)::int AS flags_total, (ARRAY_AGG(reason ORDER BY created_at DESC))[1] AS last_flag_reason
      FROM tap_flags GROUP BY user_id
  ) f ON f.user_id = u.id
  LEFT JOIN (
    SELECT user_id, COUNT(*)::int AS total, COUNT(*) FILTER (WHERE status = 'too_short')::int AS too_short
      FROM ad_sessions GROUP BY user_id
  ) a ON a.user_id = u.id
 WHERE COALESCE(f.flags_total, 0) > 0 OR COALESCE(a.too_short, 0) > 0 OR w.tap_locked_until > NOW()
 ORDER BY autoclick_flags_24h DESC, autoclick_flags_total DESC, ads_closed_early DESC;

COMMIT;
