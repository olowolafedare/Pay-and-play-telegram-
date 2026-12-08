import { NextResponse } from "next/server";
import { getInitData, verifyTelegramInitData } from "@/lib/telegram";
import { fetchMusicFeed, MusicFeedError } from "@/lib/music";

export const runtime = "nodejs";

/**
 * Music tab data: songs, artists, tickets and beats from Xedruo Music Distribution.
 * GET /api/music?op=releases|events|beats|artists|artist&q=…&id=…&offset=…
 * Players must be signed in through Telegram (same check as the game).
 */
export async function GET(req: Request) {
  const headers = { "Cache-Control": "no-store" };
  try {
    verifyTelegramInitData(getInitData(req));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Authentication failed";
    return NextResponse.json({ error: message }, { status: message.includes("not configured") ? 503 : 401, headers });
  }
  try {
    const data = await fetchMusicFeed(new URL(req.url).searchParams);
    return NextResponse.json({ data }, { headers });
  } catch (error) {
    if (error instanceof MusicFeedError) return NextResponse.json({ error: error.message }, { status: error.status, headers });
    console.error("[api/music] failed:", error);
    return NextResponse.json({ error: "Music is unavailable right now. Please try again." }, { status: 500, headers });
  }
}
