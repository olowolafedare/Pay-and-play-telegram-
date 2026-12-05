import { getCloudflareContext } from "@opennextjs/cloudflare";

/**
 * The player's country, from Cloudflare's IP lookup (Telegram itself does not share a country).
 * Players on a VPN show the VPN's country. Returns null when unknown (e.g. local development).
 */
export function requestCountry(req: Request): { code: string; name: string } | null {
  let code = req.headers.get("cf-ipcountry") ?? "";
  if (!code) {
    try {
      const cf = getCloudflareContext().cf as { country?: string } | undefined;
      code = cf?.country ?? "";
    } catch {
      // Not running inside a Worker.
    }
  }
  code = code.trim().toUpperCase();
  // XX = unknown, T1 = Tor network: not a real country.
  if (!/^[A-Z]{2}$/.test(code) || code === "XX" || code === "T1") return null;
  let name = code;
  try {
    name = new Intl.DisplayNames(["en"], { type: "region" }).of(code) ?? code;
  } catch {
    // Keep the code if country names are not available.
  }
  return { code, name };
}
