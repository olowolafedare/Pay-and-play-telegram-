# Pay and Play — December 2026 changes

Adds a **Music** tab (songs, tickets, beats from Xedruo Music Distribution). The Gome game, balances, ads,
referrals and database are unchanged. No database migration is needed.

## Before you deploy
In Cloudflare (Worker → Settings → Variables and Secrets) add two Secrets, then deploy:
- `MUSIC_API_URL` — the distribution app's address, e.g. `https://music.xedruo.com` (no trailing slash)
- `MUSIC_FEED_KEY` — the same value as `PAYANDPLAY_FEED_KEY` in the distribution app

Until both are set, the Music tab shows "Music is coming soon" and everything else works as before.

## New files
- `app/music-tab.tsx` — the Music tab (songs + player, artist pages, tickets, beats)
- `app/api/music/route.ts` — checks the Telegram sign-in, then reads the distribution feed
- `lib/music.ts` — talks to the distribution feed with the shared key (server only)

## Changed files
- `app/telegram-app.tsx` — four small additions: import, `openLink` type, "music" tab entry, `<MusicTab />`
- `app/globals.css` — Music tab styles added at the end (tab bar now has 5 buttons)
- `README.md` — Music tab section and the two new variables
