-- 6-hour slow energy refill + player country + admin views.
-- Run this ONCE in Neon > SQL Editor BEFORE deploying the new app code. Keeps all data. (Running it again is harmless; it only restarts everyone's 6-hour refill clock.)
BEGIN;

-- Player country (from Cloudflare's IP lookup). country_code = first country seen, last_country_code = most recent.
ALTER TABLE app_users ADD COLUMN IF NOT EXISTS country_code TEXT;
ALTER TABLE app_users ADD COLUMN IF NOT EXISTS country_name TEXT;
ALTER TABLE app_users ADD COLUMN IF NOT EXISTS last_country_code TEXT;
CREATE INDEX IF NOT EXISTS idx_app_users_country ON app_users(country_code);

-- energy_updated_at is now the slow-refill clock. Start everyone's clock now,
-- so nobody gets a surprise full bar from old timestamps the first time they open the new version.
UPDATE rewards_wallets SET energy_updated_at = NOW();

-- Admin views (same as db/admin_views.sql).
DROP VIEW IF EXISTS admin_player_overview;
DROP VIEW IF EXISTS admin_referrals;
DROP VIEW IF EXISTS admin_country_stats;

-- One row per player: Gome coin, level, country, who invited them and how many people they invited.
CREATE VIEW admin_player_overview AS
SELECT
  u.id                                   AS player_id,
  u.telegram_id,
  u.first_name,
  u.last_name,
  u.username,
  COALESCE(u.country_name, 'Unknown')    AS country,
  u.country_code,
  u.last_country_code,
  ROUND(COALESCE(w.points, 0) / 100.0, 2)          AS gome_coin,
  ROUND(COALESCE(w.lifetime_earned, 0) / 100.0, 2) AS gome_earned_total,
  CASE WHEN w.ads_watched >= 800 THEN 10 WHEN w.ads_watched >= 700 THEN 9 WHEN w.ads_watched >= 600 THEN 8
       WHEN w.ads_watched >= 500 THEN 7 WHEN w.ads_watched >= 400 THEN 6 WHEN w.ads_watched >= 300 THEN 5
       WHEN w.ads_watched >= 200 THEN 4 WHEN w.ads_watched >= 100 THEN 3 WHEN w.ads_watched >= 50 THEN 2 ELSE 1 END AS level,
  COALESCE(w.ads_watched, 0)             AS ads_watched,
  (SELECT COUNT(*) FROM referrals r2 WHERE r2.referrer_user_id = u.id)::int AS referrals_count,
  inv.telegram_id                        AS invited_by_telegram_id,
  COALESCE('@' || inv.username, inv.first_name) AS invited_by,
  u.created_at                           AS joined_at,
  u.last_seen_at
FROM app_users u
LEFT JOIN rewards_wallets w ON w.user_id = u.id
LEFT JOIN referrals r ON r.referred_user_id = u.id
LEFT JOIN app_users inv ON inv.id = r.referrer_user_id
ORDER BY gome_coin DESC, u.created_at;

-- Every referral: who invited whom, when, and where each of them is.
CREATE VIEW admin_referrals AS
SELECT
  r.created_at                                AS referred_at,
  inv.telegram_id                             AS inviter_telegram_id,
  COALESCE('@' || inv.username, inv.first_name) AS inviter,
  COALESCE(inv.country_name, 'Unknown')       AS inviter_country,
  f.telegram_id                               AS friend_telegram_id,
  COALESCE('@' || f.username, f.first_name)   AS friend,
  COALESCE(f.country_name, 'Unknown')         AS friend_country,
  ROUND(r.bonus_awarded / 100.0, 2)           AS bonus_gome,
  r.status
FROM referrals r
JOIN app_users inv ON inv.id = r.referrer_user_id
JOIN app_users f   ON f.id = r.referred_user_id
ORDER BY r.created_at DESC;

-- Where players come from: countries with the most players first.
CREATE VIEW admin_country_stats AS
SELECT
  COALESCE(u.country_name, 'Unknown')            AS country,
  u.country_code,
  COUNT(*)::int                                  AS players,
  ROUND(100.0 * COUNT(*) / NULLIF(SUM(COUNT(*)) OVER (), 0), 1) AS percent_of_players,
  COUNT(*) FILTER (WHERE u.created_at   >= NOW() - INTERVAL '7 days')::int AS new_last_7_days,
  COUNT(*) FILTER (WHERE u.last_seen_at >= NOW() - INTERVAL '7 days')::int AS active_last_7_days,
  COUNT(r.id)::int                               AS joined_by_referral,
  ROUND(COALESCE(SUM(w.points), 0) / 100.0, 2)   AS total_gome_coin
FROM app_users u
LEFT JOIN rewards_wallets w ON w.user_id = u.id
LEFT JOIN referrals r ON r.referred_user_id = u.id
GROUP BY COALESCE(u.country_name, 'Unknown'), u.country_code
ORDER BY players DESC;

COMMIT;
