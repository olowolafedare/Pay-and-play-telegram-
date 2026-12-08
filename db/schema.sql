-- Points columns: rewards_wallets.points holds Gome coin in hundredths (100 energy spent = 1 Gome).
-- rewarded_ad_events.points_awarded = energy refilled by that ad; daily_reward_claims.points_awarded = energy refilled.
CREATE TABLE app_users (
 id BIGSERIAL PRIMARY KEY, telegram_id BIGINT NOT NULL UNIQUE, username TEXT, first_name TEXT NOT NULL, last_name TEXT,
 language_code TEXT, referred_by BIGINT REFERENCES app_users(telegram_id),
 country_code TEXT, country_name TEXT, last_country_code TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE rewards_wallets (
 user_id BIGINT PRIMARY KEY REFERENCES app_users(id) ON DELETE CASCADE, points BIGINT NOT NULL DEFAULT 0 CHECK(points>=0),
 lifetime_earned BIGINT NOT NULL DEFAULT 0 CHECK(lifetime_earned>=0),
 ad_points_earned BIGINT NOT NULL DEFAULT 0 CHECK(ad_points_earned>=0),
 ads_watched INTEGER NOT NULL DEFAULT 0 CHECK(ads_watched>=0),
 energy INTEGER NOT NULL DEFAULT 1000 CHECK(energy>=0), energy_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_tap_at TIMESTAMPTZ,
 tap_locked_until TIMESTAMPTZ,
 updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE rewards_transactions (
 id BIGSERIAL PRIMARY KEY, user_id BIGINT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
 type TEXT NOT NULL CHECK(type IN ('tap','daily_reward','ad_reward','referral_bonus','admin_adjustment','task_reward')),
 points BIGINT NOT NULL CHECK(points>0), idempotency_key TEXT NOT NULL UNIQUE, metadata JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE tap_sessions (
 id BIGSERIAL PRIMARY KEY,user_id BIGINT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
 tap_count INTEGER NOT NULL CHECK(tap_count>0),points_awarded BIGINT NOT NULL CHECK(points_awarded>=0),created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE daily_reward_claims (
 id BIGSERIAL PRIMARY KEY,user_id BIGINT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
 claim_date DATE NOT NULL DEFAULT CURRENT_DATE,points_awarded BIGINT NOT NULL CHECK(points_awarded>0),created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),UNIQUE(user_id,claim_date)
);
CREATE TABLE referrals (
 id BIGSERIAL PRIMARY KEY,referrer_user_id BIGINT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
 referred_user_id BIGINT NOT NULL UNIQUE REFERENCES app_users(id) ON DELETE CASCADE,
 status TEXT NOT NULL DEFAULT 'registered' CHECK(status IN ('registered','qualified','rejected')),bonus_awarded BIGINT NOT NULL DEFAULT 0 CHECK(bonus_awarded>=0),
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),qualified_at TIMESTAMPTZ
);
CREATE TABLE rewarded_ad_events (
 provider_event_id TEXT PRIMARY KEY, user_id BIGINT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
 points_awarded BIGINT NOT NULL CHECK(points_awarded>0), estimated_price NUMERIC, metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_rewarded_ad_events_user_created ON rewarded_ad_events(user_id,created_at DESC);
CREATE INDEX idx_rewards_transactions_user_created ON rewards_transactions(user_id,created_at DESC);
CREATE INDEX idx_tap_sessions_user_created ON tap_sessions(user_id,created_at DESC);
CREATE INDEX idx_referrals_referrer ON referrals(referrer_user_id,created_at DESC);
CREATE INDEX idx_app_users_country ON app_users(country_code);
CREATE TABLE task_claims (
 id BIGSERIAL PRIMARY KEY, user_id BIGINT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE, task_key TEXT NOT NULL,
 points_awarded BIGINT NOT NULL DEFAULT 0 CHECK(points_awarded>=0), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE(user_id, task_key)
);
-- Anti-cheat (see db/migrations/006_anti_cheat.sql for details).
CREATE TABLE ad_sessions (
 ymid TEXT PRIMARY KEY, user_id BIGINT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
 started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), closed_at TIMESTAMPTZ, valued BOOLEAN, postback_at TIMESTAMPTZ, estimated_price NUMERIC,
 status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','credited','too_short','limited','daily_required')),
 settled_at TIMESTAMPTZ, metadata JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX idx_ad_sessions_user_started ON ad_sessions(user_id, started_at DESC);
CREATE INDEX idx_ad_sessions_started ON ad_sessions(started_at DESC);
CREATE TABLE tap_flags (
 id BIGSERIAL PRIMARY KEY, user_id BIGINT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
 reason TEXT NOT NULL, taps INTEGER NOT NULL DEFAULT 0, detail JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_tap_flags_user_created ON tap_flags(user_id, created_at DESC);
-- Admin views: run db/admin_views.sql after this file, then db/migrations/006_anti_cheat.sql (adds the anti-cheat views).
