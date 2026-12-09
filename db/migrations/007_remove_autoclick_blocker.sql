-- Remove the auto-clicker blocker. Auto-clicker apps are allowed from now on.
-- Run this ONCE in Neon > SQL Editor (before or after deploying the new code). Safe to run again.
-- Keeps every player's Gome, energy, levels, ads and referrals. Only the auto-clicker data is removed.
-- The ad watch-time check (ad_sessions table) is NOT touched: closing ads early still gives no refill.
BEGIN;

-- 1. Free everyone who is suspended right now (runs only if the column exists).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_name = 'rewards_wallets' AND column_name = 'tap_locked_until') THEN
    UPDATE rewards_wallets SET tap_locked_until = NULL WHERE tap_locked_until IS NOT NULL;
  END IF;
END $$;

-- 2. Remove the admin view and function that use the auto-clicker data.
DROP VIEW IF EXISTS admin_cheat_watch;
DROP FUNCTION IF EXISTS admin_remove_suspension(BIGINT);

-- 3. Remove the auto-clicker strikes table and the suspension column.
DROP TABLE IF EXISTS tap_flags;
ALTER TABLE rewards_wallets DROP COLUMN IF EXISTS tap_locked_until;

-- 4. Bring back admin_cheat_watch with only the ad check: players who close ads early, worst first.
DO $$
BEGIN
  IF to_regclass('public.ad_sessions') IS NOT NULL THEN
    EXECUTE $v$
      CREATE VIEW admin_cheat_watch AS
      SELECT u.id AS player_id, u.telegram_id, COALESCE('@' || u.username, u.first_name) AS player,
             COALESCE(u.country_name, 'Unknown') AS country,
             ROUND(COALESCE(w.points, 0) / 100.0, 2) AS gome_coin,
             a.too_short AS ads_closed_early,
             a.total AS ads_started,
             ROUND(100.0 * a.too_short / a.total) AS pct_ads_closed_early
        FROM app_users u
        JOIN rewards_wallets w ON w.user_id = u.id
        JOIN (
          SELECT user_id, COUNT(*)::int AS total, COUNT(*) FILTER (WHERE status = 'too_short')::int AS too_short
            FROM ad_sessions GROUP BY user_id
        ) a ON a.user_id = u.id
       WHERE a.too_short > 0
       ORDER BY ads_closed_early DESC
    $v$;
  END IF;
END $$;

COMMIT;
