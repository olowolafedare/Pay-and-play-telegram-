# Pay and Play Telegram Mini App (Gome Coin)

Separate pre-launch game for tapping, rewards points, daily claims, rewarded ads and leaderboard. It is not the Pay and Play financial wallet.

## Stack
Next.js + TypeScript, Telegram Mini Apps signed initData verification, Neon PostgreSQL, Cloudflare Workers (OpenNext adapter), Monetag rewarded ads.

## Game rules
- **Watch → tap → earn.** Gome coin is only earned by spending energy: **100 energy = 1 Gome**.
- **Energy refills three ways:**
  1. **By itself, slowly:** an empty bar is full again after **6 hours** at every level
     (Level 1: about 167 energy an hour; Level 10: 500 an hour). The app shows "Full in 3h 20m".
  2. **A confirmed Monetag ad:** instantly full.
  3. **The daily reward:** instantly full, once per day (claiming it also unlocks ads for the day).
  New players start with a full 1,000. The 6 hours is `ENERGY_REFILL_HOURS` in `lib/game.ts`.
- **Each tap spends energy equal to the tap power** (= level). Higher levels collect a bar faster,
  and their bigger bar is worth more Gome per ad.
- **Levels come from total confirmed ads watched:**

| Level | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 |
|---|---|---|---|---|---|---|---|---|---|---|
| Ads watched | 0 | 50 | 100 | 200 | 300 | 400 | 500 | 600 | 700 | 800 |
| Max energy | 1000 | 1000 | 1200 | 1400 | 1600 | 1800 | 2100 | 2400 | 2700 | 3000 |
| Tap power | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 |
| Gome per full bar | 10 | 10 | 12 | 14 | 16 | 18 | 21 | 24 | 27 | 30 |

- **Players see their own referrals:** tap "My referrals" under the Invite button for the list of friends who joined.
- **Referral:** +10 Gome to the inviter once a brand-new player who joined through their link has their
  **first paid ad confirmed by Monetag**. Until then the friend shows as "Pending". This stops fake or
  throwaway accounts from farming referral Gome (no self-invites; each player can only be referred once).
- **Ad limits (anti-spam):** at most `ADS_MAX_PER_HOUR` (default 20) and `ADS_MAX_PER_DAY` (default 100)
  ads per player refill energy and count toward levels. Past a limit the app tells the player when ads unlock
  again, and any extra postback is logged as `ad_limit_hour` / `ad_limit_day` and not rewarded.
- Rules live in `lib/game.ts` (level table, conversion, referral bonus).
- Balances are stored in hundredths of a Gome in `rewards_wallets.points` (1234 = 12.34 Gome).
- Every confirmed ad is stored in `rewarded_ad_events` with Monetag's `estimated_price`, so total ad revenue
  can be added up, e.g. `SELECT SUM(estimated_price), COUNT(*) FROM rewarded_ad_events;`

## Pages
The app has a bottom menu: **Play** (tap, energy, ads, daily), **Music** (Xedruo Music songs, tickets and beats), **Friends** (invite + referral list),
**Tasks** (Join our channel) and **Top** (leaderboard, top 20).

## Music tab (Xedruo Music)
The **Music** tab shows songs released through Xedruo Music Distribution, with artwork, artist,
producer and genre, and a player that keeps playing while you switch back to the game.
It also has **Tickets** (upcoming events, searchable by artist, event or city) and **Beats** (with previews).
Tapping an artist opens their page with their music, tickets and beats.

- Only songs **approved by the Xedruo team in Preflight QC** appear, and only from their release date.
- Buying a ticket or a beat opens the Xedruo Music website (Telegram's rules require Telegram Stars for
  digital goods sold inside a Mini App, so payment happens on the website).
- Pay and Play never connects to the distribution database. Its server reads the distribution app's
  read-only feed with a shared key (`app/api/music/route.ts`, `lib/music.ts`). Players must be signed in
  through Telegram, the same check the game uses.
- Songs stream from the distribution app through Cloudflare's cache, with links that last 6–12 hours
  (the tab refreshes them by itself).

To turn it on, add two runtime **Secrets** in Cloudflare (Worker > Settings > Variables and Secrets) and deploy:
- `MUSIC_API_URL`: the distribution app's address, e.g. `https://music.xedruo.com` (no trailing slash).
- `MUSIC_FEED_KEY`: the same value as `PAYANDPLAY_FEED_KEY` in the distribution app.
Until both are set, the tab says "Music is coming soon." The game is not affected either way.

## "Join our channel" link (no reward)
- Until `TELEGRAM_CHANNEL` is set, the task shows **Coming soon**.
- To turn it on: in Cloudflare (Worker > Settings > Variables and Secrets) add
  `TELEGRAM_CHANNEL` = `@yourchannel` (or `https://t.me/yourchannel`) and deploy.
- Tapping **Join** just opens the channel. No Gome is paid and the bot does not need to be a channel admin.

## Admin views (Neon)
Three read-only views show player data in the Neon console (Tables, or SQL Editor):
- `admin_player_overview`: every player with Gome coin, level, ads watched, country, who invited them, how many they invited, joined / last seen.
- `admin_referrals`: every referral: inviter, friend, both countries, bonus, date.
- `admin_country_stats`: players per country (most first), % share, new and active in the last 7 days, total Gome.

Country comes from Cloudflare's IP lookup when the player opens the game (Telegram doesn't share it).
Players on a VPN show the VPN's country. `country_code` keeps the first country seen; `last_country_code` the latest.
Players who joined before this update get a country the next time they open the game.

## How tapping works
Taps count instantly on the phone (floating +Gome and haptic buzz) and are sent to the server in batches
about once a second, plus when the app is closed or hidden. The server is the source of truth: it caps every
batch by the player's real energy, a human tap-rate limit (15/sec + burst of 30) and 300 taps per request.
Each batch has a unique id, so a retry after a dropped connection is never counted twice.

## Environment
See `.env.example`.
- `DATABASE_URL`: Neon connection string (dedicated Telegram branch).
- `TELEGRAM_BOT_TOKEN`: from @BotFather. Add as a Secret in Cloudflare. Never commit it.
- `NEXT_PUBLIC_TELEGRAM_BOT_USERNAME`: bot username without @.
- `MONETAG_POSTBACK_SECRET`: shared secret for the Monetag postback URL.
- `REWARDED_AD_WEBHOOK_SECRET`: optional, for a non-Monetag ad provider.
- `TELEGRAM_CHANNEL`: optional, your public channel, e.g. `@gomecoin`, for the Join channel task.
- `GAME_MAX_TAPS_PER_SECOND` (default 15), `GAME_TAP_BURST` (default 30): optional anti-cheat tuning.
- `ADS_MAX_PER_HOUR` (default 20), `ADS_MAX_PER_DAY` (default 100): optional limits on rewarded ads per player.
- `MUSIC_API_URL`, `MUSIC_FEED_KEY`: turn on the Music tab (see "Music tab" above).

## Go-live steps
1. **Database:** create a Neon project, open its SQL editor and run `db/schema.sql`.
   (If the tables already exist from an older version, run the files in `db/migrations/` in order
   instead. Existing player data is kept.) For a fresh database also run `db/admin_views.sql`. Before the public launch, run `db/reset_for_launch.sql`
   to set every player back to 0 Gome / Level 1 / full energy.
2. **Bot:** in Telegram, message @BotFather → `/newbot` → copy the token and username.
3. **Deploy:** push this repo to GitHub. In Cloudflare → Workers & Pages → Create → Import a repository,
   pick the repo and name the Worker `pay-and-play-telegram` (must match `wrangler.jsonc`).
   Build command: `npx opennextjs-cloudflare build` · Deploy command: `npx opennextjs-cloudflare deploy`.
   Add `NEXT_PUBLIC_TELEGRAM_BOT_USERNAME` as a **build** variable, and the other variables as runtime
   **Secrets** (Worker → Settings → Variables and Secrets).
   Check `https://pay-and-play-telegram.<your-subdomain>.workers.dev/api/health` returns `{"status":"ok"}`.
4. **Mini App:** in @BotFather → `/mybots` → your bot → Bot Settings → Configure Mini App →
   enable it and set the URL to `https://pay-and-play-telegram.<your-subdomain>.workers.dev`. Optionally set it as the menu button.
5. **Monetag:** in the Monetag dashboard for zone `12342383` (replace with your own zone in
   `app/layout.tsx`, `app/telegram-app.tsx` and `app/api/monetag/postback/route.ts` if different),
   set the postback URL to:
   `https://pay-and-play-telegram.<your-subdomain>.workers.dev/api/monetag/postback?secret=<MONETAG_POSTBACK_SECRET>&zone_id={zone_id}&event_type={event_type}&reward_event_type={reward_event_type}&ymid={ymid}&estimated_price={estimated_price}`
   (use the exact macro names Monetag shows in its postback settings).
6. Open the bot in Telegram and tap **Open** / the menu button to play.

Referral links look like `https://t.me/<bot>?startapp=ref_<telegramId>`.

## Run locally
`cp .env.example .env.local`, fill it in, then `npm install && npm run dev`.
The game only signs in inside Telegram (it needs signed `initData`), so test the real flow through
the bot, using a tunnel such as ngrok or a Cloudflare preview URL.
`npm run preview` runs the app locally in the real Workers runtime.

The server validates Telegram's HMAC-signed initData. It does not trust initDataUnsafe. Gome balances are in-app records only; this app has no deposits, withdrawals or crypto wallet. Launching Gome as a token with a real price will need published rules and a legal review of the countries it is offered in.
