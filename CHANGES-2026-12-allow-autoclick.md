# Pay and Play — Auto-clickers allowed, tapping fixed (December 2026)

## What changed
- The auto-clicker blocker is gone. Taps are no longer checked for rhythm, position or "script" taps,
  nobody gets "Taps looked automatic" or a 12-hour suspension, and everyone suspended now is freed.
- Tapping fixed. The tap check could refuse every tap ("Please close and reopen the game to update it",
  false auto-clicker flags, or 12-hour locks), and if `006_anti_cheat.sql` was never run in Neon, sign-in and
  every tap failed with `column "tap_locked_until" does not exist`. The new code no longer uses that column.
- Tap speed limit raised from 15 to 40 taps per second (burst 60) so auto-clicker apps are counted.
  Energy is still the real limit. Change it with `GAME_MAX_TAPS_PER_SECOND` / `GAME_TAP_BURST` in Cloudflare.
- Kept: the ad watch-time check (ads closed early still give no refill).

## Deploy
1. Neon > SQL Editor: paste and run `db/migrations/007_remove_autoclick_blocker.sql`.
2. Deploy the code as usual.
3. Cloudflare (Worker > Settings > Variables and Secrets): delete `BOT_FLAGS_BEFORE_LOCK`, `BOT_LOCK_MINUTES`,
   `BOT_MIN_RHYTHM_VARIATION_PCT`, `BOT_MAX_DISTINCT_SPOTS`, `BOT_MIN_SAMPLES` if you added them (they do nothing now).

## Bot now answers /start
The project had no code for bot messages, so /start got no reply. New file `app/api/telegram/webhook/route.ts`
replies with a "Play Gome Coin" button. Set it up once (README, Go-live step 6): add the Cloudflare secret
`TELEGRAM_WEBHOOK_SECRET`, then open the setWebhook link in your browser.
