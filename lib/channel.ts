/**
 * "Join our channel" task.
 * Set TELEGRAM_CHANNEL in Cloudflare (Worker > Settings > Variables and Secrets) to your PUBLIC channel,
 * e.g. "@gomecoin" or "https://t.me/gomecoin". Until it is set, the app shows the task as "Coming soon".
 * Your bot must be an ADMIN of the channel, otherwise Telegram won't tell it who has joined.
 */
export const CHANNEL_REWARD_CENTS = 5 * 100; // +5 Gome, once per player, ever
export const CHANNEL_TASK_KEY = "join_channel";

export function channelUsername(): string | null {
  const raw = (process.env.TELEGRAM_CHANNEL ?? "").trim();
  if (!raw) return null;
  const m = /^(?:https?:\/\/)?(?:t\.me\/|telegram\.me\/)?@?([A-Za-z][A-Za-z0-9_]{3,31})\/?$/.exec(raw);
  return m ? m[1] : null;
}

export function channelUrl(): string | null {
  const u = channelUsername();
  return u ? "https://t.me/" + u : null;
}

/** Ask Telegram whether the player is in the channel right now. */
export async function isChannelMember(telegramUserId: number): Promise<boolean> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const username = channelUsername();
  if (!token || !username) throw new Error("The channel task is not set up yet.");
  const r = await fetch(
    "https://api.telegram.org/bot" + token + "/getChatMember?chat_id=" + encodeURIComponent("@" + username) + "&user_id=" + telegramUserId
  );
  const d = (await r.json().catch(() => ({}))) as { ok?: boolean; description?: string; result?: { status?: string; is_member?: boolean } };
  if (!d.ok) {
    console.log("[channel-check] " + JSON.stringify({ status: r.status, description: d.description }));
    // Usually: the bot is not an admin of the channel, or the channel name is wrong.
    throw new Error("Couldn't check the channel right now. Please try again later.");
  }
  const s = d.result?.status;
  return s === "creator" || s === "administrator" || s === "member" || (s === "restricted" && d.result?.is_member === true);
}
