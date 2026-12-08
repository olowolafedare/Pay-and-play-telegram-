# Pay and Play — Anti-cheat update (December 2026)

Stops two kinds of cheating:
1. **Closing ads early but still getting the energy refill.** The server now times every ad. An ad refills
   energy only if Monetag confirms it was paid AND it stayed open at least 15 seconds (`AD_MIN_WATCH_SECONDS`).
2. **Auto-clicker apps.** Taps with a machine-perfect rhythm, on the same pixel, or made by a script are not
   counted. 3 strikes in an hour suspend the player from tapping for 12 hours. Nobody is banned for good,
   and an admin can remove a suspension early.

## Deploy in this order
1. **Neon > SQL Editor:** run `db/migrations/006_anti_cheat.sql` (safe to run twice, keeps all data).
2. **Deploy the code** as usual.
3. Optional: add any of the new variables in Cloudflare (Worker > Settings > Variables and Secrets):
   `AD_MIN_WATCH_SECONDS`, `BOT_FLAGS_BEFORE_LOCK`, `BOT_LOCK_MINUTES`, `BOT_MIN_RHYTHM_VARIATION_PCT`,
   `BOT_MAX_DISTINCT_SPOTS`, `BOT_MIN_SAMPLES`. The defaults work without them.
4. Nothing to change in Monetag: the postback URL stays the same.

Players who still have the old app open must close and reopen it once: until then their taps are refused
with "Please close and reopen the game to update it" and their ads don't refill.

## After 1-2 days, check
- `SELECT * FROM admin_ad_revenue_daily;` – `avg_watched_seconds` shows how long ads really stay open. If many
  honest players land just under 15 s (Monetag's ads are shorter than you expect), lower `AD_MIN_WATCH_SECONDS`.
- `SELECT * FROM admin_cheat_watch;` – suspected cheaters, worst first. `suspended_until` shows who is suspended now.
- To remove a suspension early: `SELECT admin_remove_suspension(<telegram_id>);`

## New files
- `app/api/game/ad-start/route.ts`, `app/api/game/ad-finish/route.ts`
- `db/migrations/006_anti_cheat.sql` (tables `ad_sessions`, `tap_flags`, column `rewards_wallets.tap_locked_until`, 3 admin views, function `admin_remove_suspension`)

## Changed files
- `lib/game.ts` – `adWatchConfig()`, `antiBotConfig()`, `analyzeTaps()`
- `lib/ads.ts` – `settleAdSession()`: refills only paid ads that were open long enough
- `app/api/monetag/postback/route.ts` – records the paid impression on the ad session; unknown references are ignored
- `app/api/game/tap/route.ts` – auto-clicker check, strikes and lock
- `app/api/telegram/auth/route.ts` – sends `tapLockedSeconds`
- `app/telegram-app.tsx` – new ad flow, sends per-tap samples, shows "closed too early" and lock messages
- `db/schema.sql`, `db/reset_for_launch.sql`, `README.md`

## Tasks: done tasks are greyed out
- After a player taps **Join** on "Join our Telegram channel", the task card turns grey and the button shows **Done ✓**.
  It is saved in `task_claims` (no Gome is paid), so it stays done when they reopen the game.
- New file `app/api/game/task/route.ts`; `app/api/telegram/auth/route.ts` now sends `tasksDone`. No database change needed.
