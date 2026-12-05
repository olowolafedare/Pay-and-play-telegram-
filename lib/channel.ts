/**
 * "Join our channel" task.
 * Set TELEGRAM_CHANNEL in Cloudflare (Worker > Settings > Variables and Secrets) to your PUBLIC channel,
 * e.g. "@gomecoin" or "https://t.me/gomecoin". Until it is set, the app shows the task as "Coming soon".
 * Joining is a plain link: there is no reward and no membership check.
 */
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
