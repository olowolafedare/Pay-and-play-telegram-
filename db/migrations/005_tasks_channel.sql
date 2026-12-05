-- "Join our channel" task (+5 Gome, once per player, ever).
-- Run this ONCE in Neon > SQL Editor BEFORE deploying the new app code. Safe to run again. Keeps all data.
BEGIN;

-- One row per player per task. UNIQUE(user_id, task_key) is what stops anyone claiming twice,
-- even if they leave the channel and join again.
CREATE TABLE IF NOT EXISTS task_claims (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  task_key TEXT NOT NULL,
  points_awarded BIGINT NOT NULL DEFAULT 0 CHECK (points_awarded >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, task_key)
);

-- Allow the new 'task_reward' type in the Gome history table.
-- (Removes the old list of allowed types whatever its name is, then adds the new list.)
DO $$
DECLARE c record;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint
            WHERE conrelid = 'rewards_transactions'::regclass AND contype = 'c'
              AND pg_get_constraintdef(oid) ILIKE '%type%' AND pg_get_constraintdef(oid) ILIKE '%referral_bonus%'
  LOOP
    EXECUTE format('ALTER TABLE rewards_transactions DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;
ALTER TABLE rewards_transactions ADD CONSTRAINT rewards_transactions_type_check
  CHECK (type IN ('tap','daily_reward','ad_reward','referral_bonus','admin_adjustment','task_reward')) NOT VALID;

-- Admin: who claimed the channel reward.
DROP VIEW IF EXISTS admin_task_claims;
CREATE VIEW admin_task_claims AS
SELECT t.created_at AS claimed_at, t.task_key, u.telegram_id,
       COALESCE('@' || u.username, u.first_name) AS player,
       COALESCE(u.country_name, 'Unknown') AS country,
       ROUND(t.points_awarded / 100.0, 2) AS gome
  FROM task_claims t JOIN app_users u ON u.id = t.user_id
 ORDER BY t.created_at DESC;

COMMIT;
