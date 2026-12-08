// Gome Coin game rules. All balances are stored as whole "energy units":
//   100 energy spent = 1 Gome coin, so the database stores Gome in hundredths (gomeCents).
//   e.g. points = 1234 in rewards_wallets means 12.34 Gome.

export const ENERGY_PER_GOME = 100;
/** Referral bonus: 10 Gome, paid to the inviter when the friend first opens the game. */
export const REFERRAL_BONUS_CENTS = 10 * ENERGY_PER_GOME;

/** Levels are reached by total confirmed ads watched. Tap power = level. */
export const LEVELS = [
  { level: 1, ads: 0, maxEnergy: 1000 },
  { level: 2, ads: 50, maxEnergy: 1000 },
  { level: 3, ads: 100, maxEnergy: 1200 },
  { level: 4, ads: 200, maxEnergy: 1400 },
  { level: 5, ads: 300, maxEnergy: 1600 },
  { level: 6, ads: 400, maxEnergy: 1800 },
  { level: 7, ads: 500, maxEnergy: 2100 },
  { level: 8, ads: 600, maxEnergy: 2400 },
  { level: 9, ads: 700, maxEnergy: 2700 },
  { level: 10, ads: 800, maxEnergy: 3000 },
] as const;

export const MAX_LEVEL = LEVELS[LEVELS.length - 1].level;

export type LevelInfo = {
  level: number;
  tapPower: number;
  maxEnergy: number;
  adsWatched: number;
  /** Total ads needed for the next level, or null at max level. */
  nextLevelAds: number | null;
  /** 0-99 progress towards the next level (100 at max level). */
  levelProgress: number;
};

export function levelInfo(adsWatched: number): LevelInfo {
  const ads = Math.max(0, Math.floor(Number(adsWatched) || 0));
  let idx = 0;
  for (let i = 1; i < LEVELS.length; i++) {
    if (ads >= LEVELS[i].ads) idx = i;
    else break;
  }
  const cur = LEVELS[idx];
  const next = LEVELS[idx + 1];
  const levelProgress = next
    ? Math.max(0, Math.min(99, Math.floor(((ads - cur.ads) / (next.ads - cur.ads)) * 100)))
    : 100;
  return { level: cur.level, tapPower: cur.level, maxEnergy: cur.maxEnergy, adsWatched: ads, nextLevelAds: next ? next.ads : null, levelProgress };
}

function envInt(name: string, fallback: number, min: number, max: number): number {
  const n = Math.floor(Number(process.env[name]));
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
}

/** Anti-cheat limits for tapping. */
export function tapConfig() {
  return {
    /** The most taps per second a human can sustain, plus a short burst allowance. */
    maxTapsPerSecond: envInt("GAME_MAX_TAPS_PER_SECOND", 15, 1, 100),
    tapBurst: envInt("GAME_TAP_BURST", 30, 1, 1000),
    /** Largest batch accepted in one request. */
    maxBatch: 300,
  };
}

/**
 * Work out what a batch of taps is worth.
 * Each tap spends `tapPower` energy (the last tap spends whatever is left). Energy spent = Gome cents earned.
 */
export function applyTaps(requested: number, energy: number, tapPower: number, secondsSinceLastBatch: number, cfg = tapConfig()) {
  const req = Math.max(0, Math.min(cfg.maxBatch, Math.floor(Number(requested) || 0)));
  const since = Math.max(0, Number.isFinite(secondsSinceLastBatch) ? secondsSinceLastBatch : 3600);
  const rateCap = Math.floor(since * cfg.maxTapsPerSecond) + cfg.tapBurst;
  const allowedTaps = Math.min(req, rateCap);
  const available = Math.max(0, Math.floor(Number(energy) || 0));
  const power = Math.max(1, Math.floor(tapPower));
  const energyUsed = Math.min(allowedTaps * power, available);
  const tapsUsed = energyUsed > 0 ? Math.ceil(energyUsed / power) : 0;
  return { tapsUsed, energyUsed, gomeCentsEarned: energyUsed };
}

/**
 * Anti-spam limits for rewarded ads. Ads past a limit still show, but give no refill and don't count
 * toward levels, so nobody can farm levels with a script that replays ads back to back.
 * Change them in Cloudflare (Worker > Settings > Variables and Secrets) without touching the code.
 */
export function adLimits() {
  return {
    maxPerHour: envInt("ADS_MAX_PER_HOUR", 20, 1, 1000),
    maxPerDay: envInt("ADS_MAX_PER_DAY", 100, 1, 10000),
  };
}

/**
 * Ad watch-time rule. Monetag reports a paid ("valued") impression as soon as the ad is shown, even if the
 * player closes it after one second. So the server times each ad itself: it starts the clock when the app asks
 * for an ad (/api/game/ad-start) and stops it when the ad closes (/api/game/ad-finish). Only ads that stayed
 * open at least this long refill energy. The time includes the 1-3 s the ad takes to load.
 * Tune in Cloudflare with AD_MIN_WATCH_SECONDS (see admin_ad_sessions to check how long real ads last).
 */
export function adWatchConfig() {
  return {
    minWatchSeconds: envInt("AD_MIN_WATCH_SECONDS", 15, 3, 120),
    /** A player can't ask for a new ad more often than this (stops scripts opening many ads at once). */
    minSecondsBetweenStarts: 5,
  };
}

/**
 * Auto-clicker detection. The app sends, for every tap, the milliseconds since the previous tap and where on the
 * coin the finger landed. Human fingers are irregular: the gap between taps varies a lot and no two taps land on
 * exactly the same spot. Auto-clicker apps tap the same pixel at the same rhythm.
 */
export function antiBotConfig() {
  return {
    /** Don't judge until a batch has at least this many taps. */
    minSamples: envInt("BOT_MIN_SAMPLES", 25, 10, 300),
    /** Rhythm too regular: spread of the gaps between taps (std dev / mean) below this is a machine. Humans are ~0.2-0.5. */
    minRhythmVariation: envInt("BOT_MIN_RHYTHM_VARIATION_PCT", 8, 1, 50) / 100,
    /** Same spot: if taps land on this few distinct spots (3 px grid) it's a machine. */
    maxDistinctSpots: envInt("BOT_MAX_DISTINCT_SPOTS", 3, 1, 50),
    /** Suspicious batches within an hour before tapping is locked. */
    flagsBeforeLock: envInt("BOT_FLAGS_BEFORE_LOCK", 3, 1, 100),
    /** How long the player is suspended from tapping after that. Never more than 12 hours: nobody is banned for good. */
    lockMinutes: envInt("BOT_LOCK_MINUTES", 12 * 60, 1, 12 * 60),
  };
}

/** One tap as sent by the app: [ms since previous tap (-1 = first/unknown), x, y] (x/y = -1 for keyboard taps). */
export type TapSample = [number, number, number];

export type TapVerdict = { robotic: false } | { robotic: true; reason: "untrusted_events" | "machine_rhythm" | "same_spot"; detail: Record<string, number> };

export function analyzeTaps(samples: TapSample[], untrusted: number, cfg = antiBotConfig()): TapVerdict {
  // Taps made by a script inside the page (not a real finger) are marked untrusted by the browser.
  if (untrusted > 0) return { robotic: true, reason: "untrusted_events", detail: { untrusted } };
  if (samples.length < cfg.minSamples) return { robotic: false };

  // Gaps between taps, ignoring pauses (> 1.5 s) where the player stopped and started again.
  const gaps = samples.map(s => s[0]).filter(g => g > 0 && g <= 1500);
  if (gaps.length >= cfg.minSamples - 5) {
    const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
    const sd = Math.sqrt(gaps.reduce((a, g) => a + (g - mean) ** 2, 0) / gaps.length);
    const variation = mean > 0 ? sd / mean : 0;
    if (variation < cfg.minRhythmVariation) {
      return { robotic: true, reason: "machine_rhythm", detail: { variation: Math.round(variation * 1000) / 1000, meanGapMs: Math.round(mean), taps: samples.length } };
    }
  }

  const touches = samples.filter(s => s[1] >= 0 && s[2] >= 0);
  if (touches.length >= cfg.minSamples) {
    const spots = new Set(touches.map(s => Math.round(s[1] / 3) + ":" + Math.round(s[2] / 3))).size;
    if (spots <= cfg.maxDistinctSpots) return { robotic: true, reason: "same_spot", detail: { spots, taps: touches.length } };
  }
  return { robotic: false };
}

/** Energy slowly refills by itself: an empty bar becomes full again in this many hours (any level). */
export const ENERGY_REFILL_HOURS = 6;
export const ENERGY_REFILL_SECONDS = ENERGY_REFILL_HOURS * 3600;

/**
 * Work out how much energy has refilled by itself since `energy_updated_at`.
 * The bar fills evenly: maxEnergy / 6 hours per second (Level 1: about 167 energy an hour).
 *
 * Returns the player's energy right now, and how to move `energy_updated_at` when saving it:
 *  - `advanceSeconds`: move it forward by exactly the time that was "used up" by whole energy points,
 *    so the leftover part-point keeps counting (taps every second never lose the slow refill);
 *  - `resetToNow`: the bar is full, so the refill clock restarts now.
 */
export function regenEnergy(storedEnergy: number, maxEnergy: number, secondsSinceUpdate: number) {
  const max = Math.max(1, Math.floor(maxEnergy));
  const stored = Math.max(0, Math.min(max, Math.floor(Number(storedEnergy) || 0)));
  const since = Math.max(0, Number.isFinite(secondsSinceUpdate) ? secondsSinceUpdate : 0);
  const perSecond = max / ENERGY_REFILL_SECONDS;
  const gained = Math.floor(since * perSecond);
  if (stored + gained >= max) return { energy: max, gained: max - stored, resetToNow: true, advanceSeconds: 0 };
  return { energy: stored + gained, gained, resetToNow: false, advanceSeconds: gained / perSecond };
}

/** Seconds until the bar is full again from `energy` (0 when already full). */
export function secondsUntilFull(energy: number, maxEnergy: number) {
  const missing = Math.max(0, maxEnergy - energy);
  return Math.ceil(missing / (maxEnergy / ENERGY_REFILL_SECONDS));
}

/** SQL fragment that moves energy_updated_at the way regenEnergy() says. $n = advanceSeconds, or NULL to reset to NOW(). */
export const ENERGY_CLOCK_SQL = (param: string) =>
  `CASE WHEN ${param}::float8 IS NULL THEN NOW() ELSE energy_updated_at + make_interval(secs => ${param}::float8) END`;
