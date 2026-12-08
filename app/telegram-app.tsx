"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import { ENERGY_REFILL_SECONDS, secondsUntilFull, type TapSample } from "@/lib/game";

declare global {
  interface Window {
    Telegram?: {
      WebApp?: {
        initData: string;
        ready: () => void;
        expand: () => void;
        openTelegramLink?: (url: string) => void;
        HapticFeedback?: { impactOccurred: (style: "light" | "medium" | "heavy" | "rigid" | "soft") => void; notificationOccurred?: (type: "error" | "success" | "warning") => void };
      };
    };
    show_12342383?: (options?: { ymid?: string; requestVar?: string }) => Promise<{ reward_event_type?: "valued" | "non_valued"; variable2?: string } | undefined>;
  }
}

type Player = {
  user: { id: string; name: string; username?: string };
  /** Gome coin in hundredths (100 energy = 1 Gome). */
  gomeCents: number;
  energy: number;
  maxEnergy: number;
  tapPower: number;
  level: number;
  /** True at Level 10. The ad count itself is admin-only and not sent to the app. */
  atMaxLevel: boolean;
  /** When the last ad refill was credited (used only to detect a new refill). */
  lastAdAt: string | null;
  /** Seconds until ads can refill energy again (0 = available now). Anti-spam limit set on the server. */
  adRetryInSeconds?: number;
  levelProgress: number;
  /** Seconds until tapping unlocks after the server detected an auto-clicker (0 = not locked). */
  tapLockedSeconds?: number;
  dailyClaimed: boolean;
  friendsInvited: number;
  referralCode: string;
  /** "Join our channel" link. url is null until the channel is set up ("Coming soon"). */
  channel?: { url: string | null };
  /** Tasks this player has already done, e.g. ["join_channel"]. */
  tasksDone?: string[];
};
type Tab = "play" | "friends" | "tasks" | "top";
type Referral = { name: string; username: string | null; bonusCents: number; joinedAt: string; pending?: boolean };
type Leader = { rank: number; name: string; gomeCents: number };
type Float = { id: number; x: number; y: number; label: string };
type Batch = { taps: number; used: number; batchId: string; samples: TapSample[]; untrusted: number };

class ApiError extends Error {
  constructor(message: string, public status: number, public data: Record<string, unknown> = {}) { super(message); }
}

// Send queued taps every 3 seconds (was 1s). Taps still show instantly on screen; this just cuts
// server requests by about two-thirds. The server's anti-cheat cap (15 taps/s + burst) still allows this.
const FLUSH_INTERVAL_MS = 3000;
const MAX_BATCH = 300;
/** "5h 12m", "12m", or "<1m". */
const formatDuration = (sec: number) => {
  const m = Math.ceil(sec / 60);
  if (m < 1) return "<1m";
  const h = Math.floor(m / 60);
  return h > 0 ? h + "h " + (m % 60) + "m" : m + "m";
};
const formatGome = (cents: number) => (cents / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export default function TelegramApp() {
  const [initData, setInitData] = useState("");
  const [player, setPlayer] = useState<Player | null>(null);
  const [leaders, setLeaders] = useState<Leader[]>([]);
  const [busy, setBusy] = useState(false); // daily / ad actions only — never blocks tapping
  const [message, setMessage] = useState("Open this Mini App inside Telegram to play.");
  const [energy, setEnergy] = useState(0);
  const [unsentCents, setUnsentCents] = useState(0); // Gome shown on screen but not yet confirmed by the server
  const [floats, setFloats] = useState<Float[]>([]);
  const [tab, setTab] = useState<Tab>("play");
  const [taskMsg, setTaskMsg] = useState("");
  const [refs, setRefs] = useState<{ total: number; bonusCents: number; referrals: Referral[] } | null>(null);
  const [refsLoading, setRefsLoading] = useState(false);

  // Refs hold the live tap state so rapid taps never wait on React re-renders or the network.
  const energyRef = useRef(0);
  const pendingTapsRef = useRef(0);
  const pendingUsedRef = useRef(0);
  // One [ms since previous tap, x, y] per pending tap, plus whether each tap came from a real finger.
  // The server uses these to spot auto-clicker apps (same spot, machine-perfect rhythm).
  const pendingSamplesRef = useRef<TapSample[]>([]);
  const pendingTrustedRef = useRef<boolean[]>([]);
  const lastTapTimeRef = useRef(0);
  // When the server's auto-clicker lock ends (ms timestamp).
  const tapLockedUntilRef = useRef(0);
  const noteTapLock = (seconds: unknown) => {
    const s = Math.max(0, Number(seconds) || 0);
    tapLockedUntilRef.current = s > 0 ? Date.now() + s * 1000 : 0;
  };
  const inflightRef = useRef<Batch | null>(null);
  const sendingRef = useRef(false);
  const playerRef = useRef<Player | null>(null);
  const floatId = useRef(0);
  const coinRef = useRef<HTMLButtonElement>(null);
  const lastEmptyWarn = useRef(0);
  // Slow self-refill shown on screen between server updates (the server still decides the real amount).
  const regenAccRef = useRef(0);
  const regenTickRef = useRef(Date.now());
  // When the server's hourly/daily ad limit lifts (ms timestamp). Stops players watching an ad that can't refill.
  const adLockedUntilRef = useRef(0);
  const noteAdLimit = (p: Player) => {
    const s = Math.max(0, Number(p.adRetryInSeconds) || 0);
    adLockedUntilRef.current = s > 0 ? Date.now() + s * 1000 : 0;
  };

  useEffect(() => { playerRef.current = player; }, [player]);

  const unconfirmedUsed = () => pendingUsedRef.current + (inflightRef.current?.used ?? 0);
  const syncUnsent = () => setUnsentCents(unconfirmedUsed());
  const setEnergyBoth = (v: number) => { energyRef.current = v; setEnergy(v); };
  /** Energy just confirmed by the server: restart the on-screen refill counter from here. */
  const setServerEnergy = (v: number) => { regenAccRef.current = 0; regenTickRef.current = Date.now(); setEnergyBoth(v); };

  const api = useCallback(async (path: string, method: "GET" | "POST" = "GET", body?: unknown, keepalive = false) => {
    const r = await fetch(path, {
      method,
      keepalive,
      headers: { "x-telegram-init-data": initData, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new ApiError(d.error ?? "Request failed", r.status, d);
    return d;
  }, [initData]);

  const refresh = useCallback(async (afterAd = false) => {
    if (!initData) return;
    try {
      const before = playerRef.current;
      const p: Player = await api("/api/telegram/auth", "POST");
      setPlayer(p);
      noteAdLimit(p);
      noteTapLock(p.tapLockedSeconds);
      setServerEnergy(Math.max(0, p.energy - unconfirmedUsed()));
      const l = await api("/api/leaderboard");
      setLeaders(l.leaderboard);
      if (before && p.level > before.level) {
        setMessage("🎉 Level up! You're now Level " + p.level + ": " + p.tapPower + " energy per tap, " + p.maxEnergy.toLocaleString() + " max energy.");
        window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred?.("success");
      } else if (afterAd && before && p.lastAdAt !== before.lastAdAt) {
        setMessage("Energy refilled! Tap the coin to collect your Gome.");
      } else if (!afterAd) {
        setMessage(p.energy > 0 ? "Tap the Gome coin to turn your energy into Gome." : "Out of energy. It refills by itself, or watch an ad to refill now.");
      }
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Unable to connect.");
    }
  }, [api, initData]);

  /** Send queued taps as one batch. A failed network send is retried with the same batchId, so it can't be double-counted. */
  const flush = useCallback(async (keepalive = false) => {
    if (sendingRef.current || !playerRef.current) return;
    if (!inflightRef.current && pendingTapsRef.current > 0) {
      const taps = Math.min(MAX_BATCH, pendingTapsRef.current);
      const share = taps === pendingTapsRef.current ? pendingUsedRef.current : Math.round(pendingUsedRef.current * (taps / pendingTapsRef.current));
      pendingTapsRef.current -= taps;
      pendingUsedRef.current -= share;
      const samples = pendingSamplesRef.current.splice(0, taps);
      const untrusted = pendingTrustedRef.current.splice(0, taps).filter(t => !t).length;
      inflightRef.current = { taps, used: share, batchId: crypto.randomUUID(), samples, untrusted };
    }
    const batch = inflightRef.current;
    if (!batch) return;
    sendingRef.current = true;
    try {
      const d = await api("/api/game/tap", "POST", { taps: batch.taps, batchId: batch.batchId, samples: batch.samples, untrusted: batch.untrusted }, keepalive);
      inflightRef.current = null;
      setPlayer(p => (p ? { ...p, gomeCents: d.gomeCents, maxEnergy: d.maxEnergy ?? p.maxEnergy, tapPower: d.tapPower ?? p.tapPower } : p));
      setServerEnergy(Math.max(0, Number(d.energy) - pendingUsedRef.current));
      if (!d.duplicate && d.energyUsed < batch.used) setMessage("Some taps weren't counted. Slow down a little.");
    } catch (e) {
      if (e instanceof ApiError) {
        // The server rejected it (e.g. session expired, or auto-clicker detected): drop the batch instead of retrying forever.
        inflightRef.current = null;
        if (e.status === 422 || e.status === 423) {
          // Auto-clicker: these taps weren't counted. If tapping is now locked, drop the unsent taps too.
          noteTapLock(e.data.tapLockedSeconds);
          if (tapLockedUntilRef.current > Date.now()) {
            pendingTapsRef.current = 0; pendingUsedRef.current = 0;
            pendingSamplesRef.current = []; pendingTrustedRef.current = [];
          }
          window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred?.("error");
        }
        // Put the energy bar back to what the server says (the rejected taps didn't spend any).
        if (typeof e.data.energy === "number") setServerEnergy(Math.max(0, e.data.energy - pendingUsedRef.current));
        setMessage(e.status === 401 ? "Session expired. Close and reopen the Mini App." : e.message);
      }
      // Otherwise it's a network error: keep the batch and retry on the next tick.
    } finally {
      sendingRef.current = false;
      syncUnsent();
    }
  }, [api]);

  useEffect(() => {
    const w = window.Telegram?.WebApp;
    if (w) {
      w.ready();
      w.expand();
      setInitData(w.initData);
    }
  }, []);

  useEffect(() => {
    if (initData) void refresh();
  }, [initData, refresh]);

  // Background batching + send whatever is left when the app is hidden or closed.
  useEffect(() => {
    const t = setInterval(() => void flush(), FLUSH_INTERVAL_MS);
    const onHide = () => { if (document.visibilityState === "hidden") void flush(true); };
    const onPageHide = () => void flush(true);
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onPageHide);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", onHide); window.removeEventListener("pagehide", onPageHide); };
  }, [flush]);

  // Energy refills by itself: an empty bar is full again after 6 hours.
  useEffect(() => {
    const t = setInterval(() => {
      const now = Date.now();
      const dt = (now - regenTickRef.current) / 1000;
      regenTickRef.current = now;
      const p = playerRef.current;
      if (!p || energyRef.current >= p.maxEnergy) { regenAccRef.current = 0; return; }
      regenAccRef.current += dt * (p.maxEnergy / ENERGY_REFILL_SECONDS);
      const whole = Math.floor(regenAccRef.current);
      if (whole > 0) {
        regenAccRef.current -= whole;
        setEnergyBoth(Math.min(p.maxEnergy, energyRef.current + whole));
      }
    }, 1000);
    return () => clearInterval(t);
  }, []);

  function registerTap(clientX?: number, clientY?: number, trusted = true) {
    const p = playerRef.current;
    if (!p) return;
    if (tapLockedUntilRef.current > Date.now()) {
      const now = Date.now();
      if (now - lastEmptyWarn.current > 1500) {
        lastEmptyWarn.current = now;
        setMessage("Auto-clicker detected. You are suspended from tapping for " + formatDuration((tapLockedUntilRef.current - now) / 1000) + ". Only real taps earn Gome.");
      }
      return;
    }
    if (energyRef.current < 1) {
      const now = Date.now();
      if (now - lastEmptyWarn.current > 1500) {
        lastEmptyWarn.current = now;
        setMessage(p.dailyClaimed
          ? "Out of energy. It refills by itself (full in " + formatDuration(secondsUntilFull(energyRef.current, p.maxEnergy)) + "), or watch an ad to refill now."
          : "Out of energy. Claim your daily full energy, or wait: it refills by itself.");
        window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred?.("warning");
      }
      return;
    }
    const used = Math.min(p.tapPower, energyRef.current);
    setEnergyBoth(energyRef.current - used);
    pendingTapsRef.current += 1;
    pendingUsedRef.current += used;
    syncUnsent();
    window.Telegram?.WebApp?.HapticFeedback?.impactOccurred("light");

    const rect = coinRef.current?.getBoundingClientRect();
    const x = rect && clientX !== undefined ? clientX - rect.left : (rect?.width ?? 180) / 2;
    const y = rect && clientY !== undefined ? clientY - rect.top : (rect?.height ?? 180) / 2;

    const t = performance.now();
    const gap = lastTapTimeRef.current ? Math.round((t - lastTapTimeRef.current) * 10) / 10 : -1;
    lastTapTimeRef.current = t;
    const touched = rect && clientX !== undefined && clientY !== undefined;
    pendingSamplesRef.current.push([gap, touched ? Math.round(x * 10) / 10 : -1, touched ? Math.round(y * 10) / 10 : -1]);
    pendingTrustedRef.current.push(trusted);
    const id = ++floatId.current;
    setFloats(f => [...f.slice(-24), { id, x, y, label: "+" + (used / 100).toFixed(2) }]);
    setTimeout(() => setFloats(f => f.filter(item => item.id !== id)), 900);

    if (pendingTapsRef.current >= MAX_BATCH) void flush();
  }

  function onCoinPointerDown(e: PointerEvent<HTMLButtonElement>) {
    e.preventDefault(); // every finger counts; no double-firing from click
    registerTap(e.clientX, e.clientY, e.nativeEvent.isTrusted);
  }
  function onCoinKey(e: KeyboardEvent<HTMLButtonElement>) {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); if (!e.repeat) registerTap(undefined, undefined, e.nativeEvent.isTrusted); }
  }

  /**
   * After an ad closes, tell the server, then keep asking until it decides. The server times the ad itself
   * and also waits for Monetag's paid confirmation, which can arrive a few seconds after the ad closes.
   */
  async function finishAd(ymid: string, adFailed: boolean) {
    type AdResult = { status: string; watchedSeconds: number | null; minSeconds: number };
    let r: AdResult | null = null;
    for (const delay of [0, 3000, 5000, 8000, 12000, 15000]) {
      if (delay) await new Promise(res => setTimeout(res, delay));
      try {
        r = await api("/api/game/ad-finish", "POST", { ymid });
      } catch { continue; /* network hiccup: try again */ }
      if (r && r.status !== "waiting_postback" && r.status !== "open") break;
    }
    if (r?.status === "credited") {
      const before = playerRef.current;
      const p: Player = await api("/api/telegram/auth", "POST");
      setPlayer(p);
      noteAdLimit(p);
      setServerEnergy(Math.max(0, p.energy - unconfirmedUsed()));
      setMessage(before && p.level > before.level
        ? "🎉 Level up! You're now Level " + p.level + ": " + p.tapPower + " energy per tap, " + p.maxEnergy.toLocaleString() + " max energy."
        : "⚡ Energy refilled! Tap the coin to collect your Gome.");
      window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred?.("success");
      return;
    }
    window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred?.("warning");
    if (r?.status === "too_short") {
      setMessage(adFailed
        ? "The ad didn't play, so there's no refill. Please try again."
        : "You closed the ad too early" + (r.watchedSeconds !== null ? " (" + Math.floor(r.watchedSeconds) + "s)" : "") +
          ". Watch the whole ad (at least " + r.minSeconds + "s) to refill your energy.");
    } else if (r?.status === "limited") {
      void refresh(true);
      setMessage("You've reached the ad limit for now. Please try again later.");
    } else if (r?.status === "daily_required") {
      setMessage("Claim your daily energy first. It unlocks ads for the day.");
    } else {
      setMessage("No reward was confirmed for that ad. Only fully watched, paid ads refill energy. Please try another.");
    }
  }

  async function watchAd() {
    if (!player || !player.dailyClaimed || busy) return;
    const showAd = window.show_12342383;
    if (adLockedUntilRef.current > Date.now()) {
      setMessage("You've reached the ad limit for now. Ads can refill energy again in " + formatDuration((adLockedUntilRef.current - Date.now()) / 1000) + ".");
      return;
    }
    if (!showAd) { setMessage("Ad service is still loading. Please try again in a moment."); return; }
    setBusy(true);
    setMessage("Loading ad...");
    try {
      await flush(); // save taps first so the refill isn't overwritten on screen
      // The server creates the ad reference and starts the watch timer.
      let start: { ymid: string; minWatchSeconds: number };
      try {
        start = await api("/api/game/ad-start", "POST");
      } catch (e) {
        if (e instanceof ApiError && e.data.adRetryInSeconds) noteAdLimit({ adRetryInSeconds: Number(e.data.adRetryInSeconds) } as Player);
        setMessage(e instanceof ApiError && e.status === 429 && adLockedUntilRef.current > Date.now()
          ? "You've reached the ad limit for now. Ads can refill energy again in " + formatDuration((adLockedUntilRef.current - Date.now()) / 1000) + "."
          : e instanceof Error ? e.message : "Could not start the ad.");
        return;
      }
      let adFailed = false;
      try {
        // Resolves when the ad closes, including when the player closes it early; the server decides the reward.
        await showAd({ ymid: start.ymid, requestVar: "energy_refill_ad" });
      } catch {
        adFailed = true; // failed to load, or closed in a way the ad service reports as an error
      }
      setMessage("Checking your reward...");
      await finishAd(start.ymid, adFailed);
    } finally {
      setBusy(false);
    }
  }

  async function daily() {
    if (!player || busy) return;
    setBusy(true);
    try {
      await flush();
      const d = await api("/api/game/daily", "POST");
      setPlayer(p => (p ? { ...p, dailyClaimed: true, maxEnergy: d.maxEnergy } : p));
      setServerEnergy(Math.max(0, d.energy - unconfirmedUsed()));
      setMessage("Daily energy claimed: full " + Number(d.energy).toLocaleString() + " energy. Ads are now unlocked.");
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Claim failed.");
    } finally {
      setBusy(false);
    }
  }

  async function loadReferrals() {
    if (refsLoading) return;
    setRefsLoading(true);
    try {
      setRefs(await api("/api/game/referrals"));
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Could not load your referrals.");
    } finally {
      setRefsLoading(false);
    }
  }

  function openTab(t: Tab) {
    setTab(t);
    setTaskMsg("");
    window.Telegram?.WebApp?.HapticFeedback?.impactOccurred("light");
    if (t === "friends") void loadReferrals();
    if (t === "top" && initData) void api("/api/leaderboard").then(l => setLeaders(l.leaderboard)).catch(() => undefined);
  }

  function openChannel() {
    const url = player?.channel?.url;
    if (!url) return;
    const w = window.Telegram?.WebApp;
    if (w?.openTelegramLink) w.openTelegramLink(url);
    else window.open(url, "_blank");
    // Grey the button out straight away, and save it so it stays done next time the game opens.
    setPlayer(p => (p ? { ...p, tasksDone: [...new Set([...(p.tasksDone ?? []), "join_channel"])] } : p));
    void api("/api/game/task", "POST", { taskKey: "join_channel" })
      .then(d => setPlayer(p => (p ? { ...p, tasksDone: d.tasksDone } : p)))
      .catch(() => undefined);
  }

  function invite() {
    if (!player) return;
    const bot = process.env.NEXT_PUBLIC_TELEGRAM_BOT_USERNAME;
    if (!bot) {
      setTaskMsg("Bot username is not configured yet.");
      return;
    }
    const link = "https://t.me/" + bot + "?startapp=" + player.referralCode;
    const shareUrl = "https://t.me/share/url?url=" + encodeURIComponent(link) + "&text=" + encodeURIComponent("Join me on Gome Coin: watch, tap and earn Gome!");
    const webApp = window.Telegram?.WebApp;
    if (webApp?.openTelegramLink) webApp.openTelegramLink(shareUrl);
    else if (navigator.share) void navigator.share({ title: "Join Gome Coin", text: "Watch, tap and earn Gome!", url: link }).catch(() => undefined);
    else void navigator.clipboard.writeText(link).then(() => setTaskMsg("Referral link copied."));
  }

  const shownCents = player ? player.gomeCents + unsentCents : null;
  const maxEnergy = player?.maxEnergy ?? 1000;
  const energyPct = player ? Math.min(100, Math.round((energy / maxEnergy) * 100)) : 0;
  const empty = !!player && energy < 1;
  const atMax = !!player && player.atMaxLevel;
  const refillIn = player ? secondsUntilFull(energy, maxEnergy) : 0;

  const ch = player?.channel;
  const channelDone = !!player?.tasksDone?.includes("join_channel");
  const tabs: { key: Tab; icon: string; label: string }[] = [
    { key: "play", icon: "🪙", label: "Play" },
    { key: "friends", icon: "👥", label: "Friends" },
    { key: "tasks", icon: "✅", label: "Tasks" },
    { key: "top", icon: "🏆", label: "Top" },
  ];

  return (
    <main className="game-shell has-tabbar">
      <header className="game-header">
        <div className="brand"><span className="brand-mark">G</span><span>GOME <b>COIN</b></span></div>
        <span className="tag">{shownCents !== null ? formatGome(shownCents) + " GOME" : "MINI APP"}</span>
      </header>

      {tab === "play" ? (
        <section className="game-hero">
          <div className="eyebrow"><span className="pulse" /> WATCH • TAP • EARN</div>
          <div className="balance-card">
            <span>YOUR GOME COIN</span>
            <strong>{shownCents !== null ? formatGome(shownCents) : "—"}</strong>
            <small>100 energy = 1 Gome</small>
          </div>

          <div className="coin-wrap">
            <button
              ref={coinRef}
              className={"tap-coin" + (empty ? " is-empty" : "")}
              onPointerDown={onCoinPointerDown}
              onKeyDown={onCoinKey}
              onContextMenu={(e: { preventDefault: () => void }) => e.preventDefault()}
              disabled={!player}
              aria-label="Tap Gome coin to turn energy into Gome"
            >
              <span>G</span><small>GOME</small>
              {floats.map(f => <i key={f.id} className="tap-float" style={{ left: f.x, top: f.y }}>{f.label}</i>)}
            </button>
          </div>
          <div className="tap-power">{player ? player.tapPower : 1} <span>ENERGY PER TAP · +{((player?.tapPower ?? 1) / 100).toFixed(2)} GOME</span></div>

          <div className="energy-card" aria-label={"Energy " + energy + " of " + maxEnergy}>
            <div className="energy-heading"><span>⚡ ENERGY</span><b>{player ? energy.toLocaleString() : "—"} <small>/ {maxEnergy.toLocaleString()}</small></b></div>
            <div className="energy-track"><div className="energy-fill" style={{ width: energyPct + "%" }} /></div>
            <div className="energy-footer">{player ? (energy >= maxEnergy ? "FULL" : "REFILLING · FULL IN " + formatDuration(refillIn).toUpperCase() + " · OR WATCH AN AD") : ""}</div>
          </div>

          <div className="upgrade-card">
            <div className="upgrade-heading"><span>LEVEL {player?.level ?? 1}</span><b>{atMax ? "MAX" : (player?.levelProgress ?? 0) + "%"}</b></div>
            <div className="progress-track"><div className="progress-fill" style={{ width: (player?.levelProgress ?? 0) + "%" }} /></div>
            <div className="upgrade-footer">
              <span>UPGRADE PROGRESS</span>
              <strong>{atMax ? "MAX LEVEL" : "NEXT: LEVEL " + ((player?.level ?? 1) + 1)}</strong>
            </div>
          </div>

          <p className="game-message" role="status">{message}</p>
          <div className="game-actions">
            <button className="ad-button" onClick={watchAd} disabled={!player?.dailyClaimed || busy} title={!player?.dailyClaimed ? "Claim your daily energy first" : "Watch a rewarded ad to refill your energy"}>▶ Watch ad · Refill energy <small>{!player?.dailyClaimed ? "CLAIM DAILY ENERGY FIRST" : "WATCH TO THE END · COUNTS TOWARD NEXT LEVEL"}</small></button>
            <button className="wide" onClick={daily} disabled={!player || busy || player.dailyClaimed}>🎁 {player?.dailyClaimed ? "Daily claimed" : "Daily full energy"}</button>
          </div>
        </section>
      ) : null}

      {tab === "friends" ? (
        <section className="page">
          <span className="eyebrow">INVITE & EARN</span>
          <h2>Friends</h2>
          <p className="page-intro">Get <b>+10 Gome</b> for every new friend who joins through your link and watches their first ad.</p>
          <button className="primary-button" onClick={invite} disabled={!player}>↗ Invite friends</button>
          {taskMsg ? <p className="game-message" role="status">{taskMsg}</p> : null}
          <div className="refs-card">
            {refsLoading && !refs ? <p className="refs-empty">Loading…</p>
              : !refs || refs.referrals.length === 0 ? <p className="refs-empty">No friends invited yet. Tap Invite friends to share your link.</p>
              : <>
                  <p className="refs-summary">{refs.total} friend{refs.total === 1 ? "" : "s"} invited · {formatGome(refs.bonusCents)} Gome earned</p>
                  {refs.referrals.map((r, i) => (
                    <div className="refs-row" key={i}>
                      <span>{r.name}{r.username ? <small> @{r.username}</small> : null}</span>
                      <small>{new Date(r.joinedAt).toLocaleDateString()}</small>
                      <b>{r.bonusCents > 0 ? "+" + formatGome(r.bonusCents) : r.pending ? "Pending" : ""}</b>
                    </div>
                  ))}
                  {refs.total > refs.referrals.length ? <p className="refs-empty">Showing your newest {refs.referrals.length}.</p> : null}
                </>}
          </div>
        </section>
      ) : null}

      {tab === "tasks" ? (
        <section className="page">
          <span className="eyebrow">COMMUNITY</span>
          <h2>Tasks</h2>
          <p className="page-intro">Stay connected with Gome.</p>
          <div className={"task-card" + (channelDone ? " is-done" : "")}>
            <div className="task-icon">📢</div>
            <div className="task-body">
              <strong>Join our Telegram channel</strong>
              <small>News, updates and new features</small>
            </div>
            <div className="task-action">
              {!ch?.url ? <span className="task-soon">Coming soon</span>
                : channelDone ? <button className="is-done" disabled aria-label="Task done">Done ✓</button>
                : <button onClick={openChannel}>Join</button>}
            </div>
          </div>
          {taskMsg ? <p className="game-message" role="status">{taskMsg}</p> : null}
        </section>
      ) : null}

      {tab === "top" ? (
        <section className="leader-card page">
          <div className="leader-heading"><div><span className="eyebrow">COMMUNITY</span><h2>Leaderboard</h2></div><span className="tag">TOP 20</span></div>
          {leaders.length ? leaders.slice(0, 20).map(x => <div className="leader-row" key={x.rank}><span className="rank">{x.rank}</span><span>{x.name}</span><b>{formatGome(x.gomeCents)} GOME</b></div>) : <p className="leader-empty">Leaderboard appears when players join.</p>}
        </section>
      ) : null}

      <nav className="tabbar" aria-label="Pages">
        {tabs.map(t => (
          <button key={t.key} className={tab === t.key ? "active" : ""} onClick={() => openTab(t.key)} aria-current={tab === t.key ? "page" : undefined}>
            <span>{t.icon}</span><small>{t.label}</small>
          </button>
        ))}
      </nav>
    </main>
  );
}
