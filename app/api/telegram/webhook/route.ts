import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";

export const runtime = "nodejs";

/**
 * Telegram bot webhook: replies to /start (and any other message) with a button that opens the game.
 *
 * Set up once (see README "Bot /start"):
 *   1. In Cloudflare add a secret TELEGRAM_WEBHOOK_SECRET (any random letters/numbers, e.g. 40 characters).
 *   2. Open this in your browser (put in your token, Worker URL and the same secret):
 *      https://api.telegram.org/bot<TOKEN>/setWebhook?url=https://<your-worker-url>/api/telegram/webhook&secret_token=<SECRET>
 *
 * Referral links of the form t.me/<bot>?start=ref_123 still work: the button then opens the game with that code.
 */
type Update = {
  message?: { chat: { id: number; type: string }; text?: string; from?: { first_name?: string } };
};

export async function POST(req: Request) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return NextResponse.json({ error: "TELEGRAM_BOT_TOKEN is not configured" }, { status: 503 });

  // Only accept calls that come from Telegram (they carry the secret you gave setWebhook).
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET ?? "";
  const got = req.headers.get("x-telegram-bot-api-secret-token") ?? "";
  if (!secret || got.length !== secret.length || !timingSafeEqual(Buffer.from(got), Buffer.from(secret))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const update = (await req.json().catch(() => ({}))) as Update;
  const msg = update.message;
  // Only answer private chats with the bot. Always return 200 so Telegram doesn't resend the update.
  if (!msg || msg.chat.type !== "private") return NextResponse.json({ ok: true });

  const text = (msg.text ?? "").trim();
  const payload = /^\/start(?:@\w+)?\s+(\S+)$/.exec(text)?.[1] ?? "";
  const appUrl = new URL(req.url).origin; // the same Worker serves the game
  const bot = process.env.NEXT_PUBLIC_TELEGRAM_BOT_USERNAME;

  // With a referral code, open the game through the t.me link so the code reaches the app (start_param).
  // Otherwise open the game directly as a Mini App.
  const button = /^ref_\d+$/.test(payload) && bot
    ? { text: "🪙 Play Gome Coin", url: "https://t.me/" + bot + "?startapp=" + payload }
    : { text: "🪙 Play Gome Coin", web_app: { url: appUrl } };

  const name = msg.from?.first_name ? " " + msg.from.first_name : "";
  try {
    await fetch("https://api.telegram.org/bot" + token + "/sendMessage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: msg.chat.id,
        text: "Welcome to Gome Coin" + name + "! 🎉\n\nWatch, tap and earn Gome. Tap the button below to start playing.",
        reply_markup: { inline_keyboard: [[button]] },
      }),
    });
  } catch {
    // Telegram unreachable for a moment: nothing to do, the player can send /start again.
  }
  return NextResponse.json({ ok: true });
}
