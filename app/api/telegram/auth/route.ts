import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getInitData, verifyTelegramInitData } from "@/lib/telegram";
import { levelInfo, regenEnergy, secondsUntilFull } from "@/lib/game";
import { adLimitStatus } from "@/lib/ads";
import { requestCountry } from "@/lib/country";
import { channelUrl } from "@/lib/channel";

export const runtime = "nodejs";

export async function POST(req: Request) {
  try {
    const { user, startParam } = verifyTelegramInitData(getInitData(req));
    const country = requestCountry(req);
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      const rawReferrerId = startParam?.startsWith("ref_") ? Number(startParam.slice(4)) : null;
      let referrerDbId: number | null = null;
      if (Number.isSafeInteger(rawReferrerId) && rawReferrerId !== user.id) {
        const referrer = await client.query("SELECT id FROM app_users WHERE telegram_id = $1", [rawReferrerId]);
        if (referrer.rowCount) referrerDbId = Number(referrer.rows[0].id);
      }
      const saved = await client.query(
        `INSERT INTO app_users (telegram_id, username, first_name, last_name, language_code, referred_by,
                                country_code, country_name, last_country_code)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $7)
         ON CONFLICT (telegram_id) DO UPDATE SET username = EXCLUDED.username, first_name = EXCLUDED.first_name,
          last_name = EXCLUDED.last_name, language_code = EXCLUDED.language_code, last_seen_at = NOW(),
          -- country_code = the first country we saw the player in (kept); last_country_code = where they opened it most recently.
          country_code = COALESCE(app_users.country_code, EXCLUDED.country_code),
          country_name = COALESCE(app_users.country_name, EXCLUDED.country_name),
          last_country_code = COALESCE(EXCLUDED.last_country_code, app_users.last_country_code)
         RETURNING id, telegram_id, username, first_name, (xmax = 0) AS inserted`,
        // referred_by references app_users(telegram_id), so store the referrer's Telegram ID, not the internal row id.
        [user.id, user.username ?? null, user.first_name, user.last_name ?? null, user.language_code ?? null, referrerDbId ? rawReferrerId : null,
         country?.code ?? null, country?.name ?? null]
      );
      const account = saved.rows[0];
      // New wallets start with full Level 1 energy (column default 1000).
      await client.query("INSERT INTO rewards_wallets (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING", [account.id]);

      // Referral: recorded now as 'registered' (pending). The inviter's 10 Gome is paid only when this
      // friend's first paid ad is confirmed by Monetag (see lib/ads.ts), so fake accounts earn nothing.
      // Only for brand-new players who have never been referred before; no self-invites.
      if (referrerDbId && account.inserted === true) {
        await client.query(
          `INSERT INTO referrals (referrer_user_id, referred_user_id, status, bonus_awarded)
           VALUES ($1, $2, 'registered', 0) ON CONFLICT (referred_user_id) DO NOTHING`,
          [referrerDbId, account.id]
        );
      }

      const wallet = await client.query(
        `SELECT points, ads_watched, energy, EXTRACT(EPOCH FROM (NOW() - energy_updated_at))::float8 AS since_energy,
                GREATEST(0, EXTRACT(EPOCH FROM (tap_locked_until - NOW())))::float8 AS locked_seconds
           FROM rewards_wallets WHERE user_id = $1`,
        [account.id]
      );
      const dailyClaim = await client.query("SELECT 1 FROM daily_reward_claims WHERE user_id = $1 AND claim_date = CURRENT_DATE", [account.id]);
      const invited = await client.query("SELECT COUNT(*)::int AS n FROM referrals WHERE referrer_user_id = $1", [account.id]);
      // Time of the last credited ad: lets the app notice a new refill without revealing how many ads were watched.
      const lastAd = await client.query("SELECT MAX(created_at)::text AS at FROM rewarded_ad_events WHERE user_id = $1", [account.id]);
      const adLimit = await adLimitStatus(client, account.id);
      const tasks = await client.query("SELECT task_key FROM task_claims WHERE user_id = $1", [account.id]);
      await client.query("COMMIT");

      const info = levelInfo(Number(wallet.rows[0].ads_watched));
      // Include the energy that has slowly refilled since it was last saved (empty to full in 6 hours).
      const energyNow = regenEnergy(Number(wallet.rows[0].energy), info.maxEnergy, Number(wallet.rows[0].since_energy)).energy;
      return NextResponse.json({
        user: { id: String(account.telegram_id), name: account.first_name, username: account.username },
        gomeCents: Number(wallet.rows[0].points),
        energy: energyNow,
        maxEnergy: info.maxEnergy,
        /** Seconds until the bar is full again by itself. */
        refillSeconds: secondsUntilFull(energyNow, info.maxEnergy),
        tapPower: info.tapPower,
        level: info.level,
        // The ad count and level thresholds are admin-only and never sent to the phone.
        atMaxLevel: info.nextLevelAds === null,
        lastAdAt: lastAd.rows[0]?.at ?? null,
        /** Seconds until ads can refill energy again (0 = ads available now). The ad count itself stays hidden. */
        adRetryInSeconds: adLimit.retryInSeconds,
        levelProgress: info.levelProgress,
        /** Seconds until tapping unlocks after an auto-clicker was detected (0 = not locked). */
        tapLockedSeconds: Math.ceil(Number(wallet.rows[0].locked_seconds) || 0),
        dailyClaimed: dailyClaim.rows.length > 0,
        friendsInvited: Number(invited.rows[0].n),
        referralCode: "ref_" + account.telegram_id,
        /** "Join our channel" link (no reward). url is null until TELEGRAM_CHANNEL is set (app shows "Coming soon"). */
        channel: { url: channelUrl() },
        /** Tasks this player has already done (their buttons show greyed out as "Done ✓"). */
        tasksDone: tasks.rows.map(r => String(r.task_key)),
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Authentication failed";
    return NextResponse.json({ error: message }, { status: message.includes("not configured") ? 503 : 401 });
  }
}
