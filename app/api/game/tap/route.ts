import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getInitData, verifyTelegramInitData } from "@/lib/telegram";
import { analyzeTaps, antiBotConfig, applyTaps, ENERGY_CLOCK_SQL, levelInfo, regenEnergy, secondsUntilFull, tapConfig, type TapSample } from "@/lib/game";

export const runtime = "nodejs";

/**
 * Batched taps.
 * Body: { taps: number, batchId: string, samples: [msSincePrevTap, x, y][], untrusted: number }
 *   batchId = client UUID; retries reuse it so a batch is never credited twice.
 *   samples = one entry per tap, used to spot auto-clickers (see analyzeTaps in lib/game.ts).
 * Each tap spends `tapPower` energy; energy spent becomes Gome (100 energy = 1 Gome). Energy also refills slowly by itself (empty to full in 6 hours).
 */
export async function POST(req: Request) {
  try {
    const { user } = verifyTelegramInitData(getInitData(req));
    const body = await req.json().catch(() => ({}));
    const requested = Math.floor(Number(body.taps ?? 0));
    const batchId = typeof body.batchId === "string" && /^[a-zA-Z0-9-]{8,64}$/.test(body.batchId) ? body.batchId : null;
    if (!batchId) return NextResponse.json({ error: "Missing batch id." }, { status: 400 });
    if (!Number.isFinite(requested) || requested < 0) return NextResponse.json({ error: "Invalid tap count." }, { status: 400 });
    const samples = parseSamples(body.samples, requested);
    // Old copies of the app don't send tap samples: ask the player to reload instead of trusting the batch.
    if (!samples) return NextResponse.json({ error: "Please close and reopen the game to update it." }, { status: 426 });
    const untrusted = Math.max(0, Math.floor(Number(body.untrusted) || 0));

    const idempotencyKey = "tap:" + user.id + ":" + batchId;
    const c = await db.connect();
    try {
      await c.query("BEGIN");
      const w = await c.query(
        `SELECT w.user_id, w.points, w.ads_watched, w.energy,
                EXTRACT(EPOCH FROM (NOW() - COALESCE(w.last_tap_at, NOW() - INTERVAL '1 hour')))::float8 AS since_last,
                EXTRACT(EPOCH FROM (NOW() - w.energy_updated_at))::float8 AS since_energy,
                GREATEST(0, EXTRACT(EPOCH FROM (w.tap_locked_until - NOW())))::float8 AS locked_seconds
           FROM rewards_wallets w JOIN app_users u ON u.id = w.user_id
          WHERE u.telegram_id = $1 FOR UPDATE OF w`,
        [user.id]
      );
      if (!w.rowCount) throw new Error("Complete Telegram sign-in first");
      const row = w.rows[0];
      const userId = row.user_id;
      const info = levelInfo(Number(row.ads_watched));
      // Stored energy plus whatever has slowly refilled since it was last saved.
      const regen = regenEnergy(Number(row.energy), info.maxEnergy, Number(row.since_energy));
      const energy = regen.energy;

      // Same batch retried after a network error: don't credit again, just return current state.
      const dup = await c.query("SELECT 1 FROM rewards_transactions WHERE idempotency_key = $1", [idempotencyKey]);
      if (dup.rowCount) {
        await c.query("ROLLBACK");
        return NextResponse.json({ gomeCents: Number(row.points), energy, maxEnergy: info.maxEnergy, tapPower: info.tapPower, refillSeconds: secondsUntilFull(energy, info.maxEnergy), tapsUsed: 0, energyUsed: 0, duplicate: true });
      }

      // Tapping locked for using an auto-clicker: nothing is counted until the lock ends.
      const lockedSeconds = Math.ceil(Number(row.locked_seconds) || 0);
      if (lockedSeconds > 0) {
        await c.query("ROLLBACK");
        return NextResponse.json({ error: lockMessage(lockedSeconds), tapLockedSeconds: lockedSeconds, energy }, { status: 423 });
      }

      // Auto-clicker check: robotic batches earn nothing and spend no energy. Repeat offenders get locked.
      const verdict = analyzeTaps(samples, untrusted);
      if (verdict.robotic) {
        const bot = antiBotConfig();
        await c.query("INSERT INTO tap_flags(user_id, reason, taps, detail) VALUES($1, $2, $3, $4)",
          [userId, verdict.reason, requested, JSON.stringify(verdict.detail)]);
        const recent = await c.query("SELECT COUNT(*)::int AS n FROM tap_flags WHERE user_id = $1 AND created_at > NOW() - INTERVAL '1 hour'", [userId]);
        let locked = 0;
        if (Number(recent.rows[0].n) >= bot.flagsBeforeLock) {
          await c.query("UPDATE rewards_wallets SET tap_locked_until = NOW() + make_interval(mins => $2) WHERE user_id = $1", [userId, bot.lockMinutes]);
          locked = bot.lockMinutes * 60;
        }
        await c.query("COMMIT");
        return NextResponse.json({
          error: locked ? lockMessage(locked) : "Those taps looked automatic, so they weren't counted. Auto-clicker apps aren't allowed: tap with your finger, or you will be suspended for 12 hours.",
          tapLockedSeconds: locked, energy,
        }, { status: 422 });
      }

      const result = applyTaps(requested, energy, info.tapPower, Number(row.since_last), tapConfig());
      const newEnergy = energy - result.energyUsed;

      if (result.energyUsed > 0) {
        await c.query(
          `UPDATE rewards_wallets
              SET points = points + $1, lifetime_earned = lifetime_earned + $1, energy = $2,
                  energy_updated_at = ${ENERGY_CLOCK_SQL("$4")}, last_tap_at = NOW(), updated_at = NOW()
            WHERE user_id = $3`,
          // Full bar: the refill clock restarts now. Otherwise keep the part-point already refilled.
          [result.gomeCentsEarned, newEnergy, userId, regen.resetToNow ? null : regen.advanceSeconds]
        );
        await c.query("INSERT INTO tap_sessions(user_id, tap_count, points_awarded) VALUES($1, $2, $3)", [userId, result.tapsUsed, result.gomeCentsEarned]);
        await c.query(
          "INSERT INTO rewards_transactions(user_id, type, points, idempotency_key, metadata) VALUES($1, 'tap', $2, $3, $4)",
          [userId, result.gomeCentsEarned, idempotencyKey, JSON.stringify({ requested, tapsUsed: result.tapsUsed, tapPower: info.tapPower })]
        );
      }
      const updated = await c.query("SELECT points FROM rewards_wallets WHERE user_id = $1", [userId]);
      await c.query("COMMIT");
      return NextResponse.json({
        gomeCents: Number(updated.rows[0].points),
        energy: newEnergy,
        maxEnergy: info.maxEnergy,
        tapPower: info.tapPower,
        refillSeconds: secondsUntilFull(newEnergy, info.maxEnergy),
        tapsUsed: result.tapsUsed,
        energyUsed: result.energyUsed,
      });
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  } catch (e) {
    const m = e instanceof Error ? e.message : "Tap failed";
    return NextResponse.json({ error: m }, { status: m.includes("not configured") ? 503 : m.includes("signature") || m.includes("expired") ? 401 : 400 });
  }
}

function lockMessage(seconds: number) {
  const m = Math.ceil(seconds / 60);
  return "Auto-clicker detected. You are suspended from tapping for " + (m >= 60 ? Math.floor(m / 60) + "h " + (m % 60) + "m" : m + "m") + ". Only real taps earn Gome.";
}

/** Validate the per-tap samples: exactly one [gapMs, x, y] of finite numbers per tap. */
function parseSamples(raw: unknown, taps: number): TapSample[] | null {
  if (taps === 0) return [];
  if (!Array.isArray(raw) || raw.length !== taps) return null;
  const out: TapSample[] = [];
  for (const s of raw) {
    if (!Array.isArray(s) || s.length !== 3) return null;
    const [g, x, y] = s.map(Number);
    if (![g, x, y].every(Number.isFinite)) return null;
    out.push([g, x, y]);
  }
  return out;
}
