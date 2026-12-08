/**
 * Music from Xedruo Music Distribution, shown in the Music tab.
 *
 * Pay and Play never touches the distribution database. Its server asks the distribution app's
 * read-only feed (/api/feed) with a shared key, and passes the answer to the phone.
 *   MUSIC_API_URL  = the distribution app's address, e.g. https://music.xedruo.com
 *   MUSIC_FEED_KEY = the same value as PAYANDPLAY_FEED_KEY in the distribution app
 * Until both are set, the Music tab shows "Coming soon".
 */

const ALLOWED_OPS = new Set(["releases", "events", "beats", "artists", "artist"]);
const ALLOWED_PARAMS = ["q", "id", "limit", "offset"];

export class MusicFeedError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

export function musicConfigured() {
  return Boolean(process.env.MUSIC_API_URL && process.env.MUSIC_FEED_KEY);
}

export async function fetchMusicFeed(input: URLSearchParams) {
  const base = (process.env.MUSIC_API_URL || "").replace(/\/+$/, "");
  const key = process.env.MUSIC_FEED_KEY || "";
  if (!base || !key) throw new MusicFeedError("Music is coming soon.", 503);

  const op = input.get("op") || "";
  if (!ALLOWED_OPS.has(op)) throw new MusicFeedError("Unknown request", 400);
  const url = new URL(base + "/api/feed");
  url.searchParams.set("op", op);
  for (const p of ALLOWED_PARAMS) {
    const v = input.get(p);
    if (v) url.searchParams.set(p, v.slice(0, 100));
  }

  let res: Response;
  try {
    res = await fetch(url, { headers: { "x-feed-key": key }, signal: AbortSignal.timeout(10000), cache: "no-store" });
  } catch {
    throw new MusicFeedError("Music is unavailable right now. Please try again.", 502);
  }
  const body = (await res.json().catch(() => null)) as { data?: unknown; error?: string } | null;
  if (!res.ok) {
    // 401/503 mean this server's setup is wrong; don't show the details to players.
    if (res.status === 401 || res.status === 503) throw new MusicFeedError("Music is coming soon.", 503);
    throw new MusicFeedError(body?.error || "Music is unavailable right now. Please try again.", res.status === 404 ? 404 : 502);
  }
  return body?.data ?? null;
}
