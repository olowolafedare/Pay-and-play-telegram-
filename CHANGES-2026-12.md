# Pay and Play — December 2026 changes

The **Music** tab has been removed for now (music will be added back in its proper place later).
The Gome game, balances, ads, referrals and database are unchanged. No database migration is needed.

## Removed files
- `app/music-tab.tsx`, `app/api/music/route.ts`, `lib/music.ts`

## Changed files
- `app/telegram-app.tsx` — Music tab entry and `<MusicTab />` removed (bottom menu is back to 4 buttons)
- `app/globals.css` — Music tab styles removed
- `README.md` — Music tab section and its variables removed

## After you deploy
You can delete the `MUSIC_API_URL` and `MUSIC_FEED_KEY` secrets in Cloudflare; nothing uses them any more.
