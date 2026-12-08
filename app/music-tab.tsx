"use client";
import { useCallback, useEffect, useRef, useState } from "react";

/*
 * Music tab: songs released through Xedruo Music Distribution (approved in Preflight QC),
 * artist search, event tickets and beats. Data comes from /api/music (our server), which reads
 * the distribution app's feed. Buying tickets or beats opens the Xedruo Music website.
 *
 * The tab stays mounted when hidden, so a song keeps playing while the player taps the coin.
 */

type Track = { id: string; title: string; track_number: number; featured_artist: string; explicit: boolean; duration_seconds: number | null; stream_url: string };
type Release = { id: string; title: string; release_type: string; artist: string; artist_id: string; featured_artist: string; producer: string; genre: string; release_date: string | null; artwork_url: string | null; tracks: Track[] };
type Event = { id: string; title: string; artist: string; artist_id: string | null; venue: string; city: string; starts_at: string; image_url: string | null; from_price_ngn: number | null; buy_url: string };
type Beat = { id: string; title: string; producer: string; artist_id: string | null; bpm: number | null; key: string; genre: string; image_url: string | null; preview_url: string | null; from_price_ngn: number | null; sold_out: boolean; buy_url: string };
type Artist = { id: string; name: string; releases: number; events: number; beats: number; store_url: string | null };
type ArtistPage = { artist: { id: string; name: string; store_url: string | null }; releases: Release[]; events: Event[]; beats: Beat[] };
type Section = "songs" | "tickets" | "beats";
/** One playable item in the queue (a song, or a beat preview). */
type QueueItem = { key: string; title: string; artist: string; artwork: string | null; src: string };

const ngn = (n: number | null) => (n == null ? "" : "₦" + Math.round(n).toLocaleString("en-NG"));
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const credit = (r: Release) => [r.featured_artist && "ft. " + r.featured_artist, r.producer && "Prod. " + r.producer, r.genre].filter(Boolean).join(" · ");
const songItems = (r: Release): QueueItem[] => r.tracks.map(t => ({
  key: "t:" + t.id,
  title: r.tracks.length > 1 ? t.title : r.title,
  artist: r.artist + (t.featured_artist ? " ft. " + t.featured_artist : ""),
  artwork: r.artwork_url,
  src: t.stream_url,
}));
const beatItem = (b: Beat): QueueItem | null => (b.preview_url ? { key: "b:" + b.id, title: b.title, artist: "Beat by " + b.producer, artwork: b.image_url, src: b.preview_url } : null);

function openExternal(url: string) {
  if (!/^https?:\/\//i.test(url)) return;
  const w = window.Telegram?.WebApp;
  if (w?.openLink) w.openLink(url);
  else window.open(url, "_blank", "noopener");
}

export default function MusicTab({ initData, visible }: { initData: string; visible: boolean }) {
  const [section, setSection] = useState<Section>("songs");
  const [query, setQuery] = useState("");
  const [releases, setReleases] = useState<Release[]>([]);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [artists, setArtists] = useState<Artist[]>([]);
  const [events, setEvents] = useState<Event[]>([]);
  const [beats, setBeats] = useState<Beat[]>([]);
  const [artistPage, setArtistPage] = useState<ArtistPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [started, setStarted] = useState(false);

  // Player
  const audioRef = useRef<HTMLAudioElement>(null);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [playError, setPlayError] = useState("");
  const current = queue[index] ?? null;

  const get = useCallback(async (params: Record<string, string>) => {
    const r = await fetch("/api/music?" + new URLSearchParams(params).toString(), { headers: { "x-telegram-init-data": initData } });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error ?? "Music is unavailable right now.");
    return d.data;
  }, [initData]);

  // Song and picture links from the feed last at least 6 hours; reload the list before they run out.
  const loadedAt = useRef(0);
  const load = useCallback(async (s: Section, q: string) => {
    if (!initData) return;
    loadedAt.current = Date.now();
    setLoading(true);
    setError("");
    try {
      if (s === "songs") {
        const [rel, art] = await Promise.all([get({ op: "releases", q }), q ? get({ op: "artists", q }) : Promise.resolve({ artists: [] })]);
        setReleases(rel.releases);
        setNextOffset(rel.next_offset);
        setArtists(art.artists);
      } else if (s === "tickets") {
        setEvents((await get({ op: "events", q })).events);
      } else {
        setBeats((await get({ op: "beats", q })).beats);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Music is unavailable right now.");
    } finally {
      setLoading(false);
    }
  }, [get, initData]);

  // First load happens the first time the tab is opened.
  useEffect(() => { if (visible && initData && !started) { setStarted(true); void load("songs", ""); } }, [visible, initData, started, load]);
  // Coming back to the tab after a long time: refresh so the links work.
  useEffect(() => {
    if (visible && started && Date.now() - loadedAt.current > 5 * 3600 * 1000) {
      setArtistPage(null);
      void load(section, query.trim());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  // Search as you type (short pause first).
  useEffect(() => {
    if (!started) return;
    const t = setTimeout(() => void load(section, query.trim()), 400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, section]);

  async function loadMore() {
    if (nextOffset == null || loading) return;
    setLoading(true);
    try {
      const rel = await get({ op: "releases", q: query.trim(), offset: String(nextOffset) });
      setReleases(list => [...list, ...rel.releases.filter((r: Release) => !list.some(x => x.id === r.id))]);
      setNextOffset(rel.next_offset);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load more songs.");
    } finally {
      setLoading(false);
    }
  }

  async function openArtist(id: string | null) {
    if (!id) return;
    setLoading(true);
    setError("");
    try {
      setArtistPage(await get({ op: "artist", id }));
      window.scrollTo({ top: 0 });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't open this artist.");
    } finally {
      setLoading(false);
    }
  }

  // ── player ──────────────────────────────────────────────────────────────
  function play(items: QueueItem[], start = 0) {
    if (!items.length) return;
    const item = items[start];
    if (current && item && current.key === item.key && !playError) { toggle(); return; }
    setQueue(items);
    setIndex(start);
    setPlayError("");
  }

  function toggle() {
    const a = audioRef.current;
    if (!a || !current) return;
    if (a.paused) void a.play().catch(() => setPlayError("Tap play again to start the music."));
    else a.pause();
  }

  const next = useCallback(() => setIndex(i => (i + 1 < queue.length ? i + 1 : i)), [queue.length]);
  const prev = () => {
    const a = audioRef.current;
    if (a && a.currentTime > 3) { a.currentTime = 0; return; }
    setIndex(i => Math.max(0, i - 1));
  };

  // Load and start the selected item.
  useEffect(() => {
    const a = audioRef.current;
    if (!a || !current) return;
    a.src = current.src;
    void a.play().catch(() => setPlayError("Tap play to start the music."));
    if ("mediaSession" in navigator && typeof MediaMetadata !== "undefined") {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: current.title, artist: current.artist, album: "Pay and Play",
        artwork: current.artwork ? [{ src: current.artwork, sizes: "512x512" }] : [],
      });
    }
  }, [current]);

  useEffect(() => {
    if (!("mediaSession" in navigator)) return;
    try {
      navigator.mediaSession.setActionHandler("nexttrack", next);
      navigator.mediaSession.setActionHandler("previoustrack", () => setIndex(i => Math.max(0, i - 1)));
    } catch { /* not supported */ }
  }, [next]);

  // Leave room above the tab bar for the mini player on every tab.
  useEffect(() => {
    document.body.classList.toggle("has-music-player", Boolean(current));
    return () => document.body.classList.remove("has-music-player");
  }, [current]);

  const isCurrent = (key: string) => current?.key === key;

  // ── pieces ──────────────────────────────────────────────────────────────
  const releaseCard = (r: Release) => {
    const items = songItems(r);
    return (
      <div className="music-card" key={r.id}>
        <div className="music-card-top">
          {r.artwork_url ? <img src={r.artwork_url} alt="" className="music-art" loading="lazy" /> : <div className="music-art music-art-empty">♪</div>}
          <div className="music-meta">
            <strong>{r.title}</strong>
            <button className="music-link" onClick={() => void openArtist(r.artist_id)}>{r.artist}</button>
            {credit(r) ? <small>{credit(r)}</small> : null}
          </div>
          {items.length === 1 ? (
            <button className="music-play" onClick={() => play(items, 0)} aria-label={isCurrent(items[0].key) && playing ? "Pause" : "Play"}>{isCurrent(items[0].key) && playing ? "❚❚" : "▶"}</button>
          ) : null}
        </div>
        {items.length > 1 ? (
          <div className="music-tracks">
            {r.tracks.map((t, i) => (
              <button key={t.id} className={"music-track" + (isCurrent(items[i].key) ? " active" : "")} onClick={() => play(items, i)}>
                <span>{isCurrent(items[i].key) && playing ? "❚❚" : t.track_number}</span>
                <span>{t.title}{t.explicit ? <em> E</em> : null}</span>
              </button>
            ))}
          </div>
        ) : null}
      </div>
    );
  };

  const eventCard = (e: Event) => (
    <div className="music-card" key={e.id}>
      <div className="music-card-top">
        {e.image_url ? <img src={e.image_url} alt="" className="music-art" loading="lazy" /> : <div className="music-art music-art-empty">🎟</div>}
        <div className="music-meta">
          <strong>{e.title}</strong>
          <button className="music-link" onClick={() => void openArtist(e.artist_id)}>{e.artist}</button>
          <small>{when(e.starts_at)}{e.venue || e.city ? " · " + [e.venue, e.city].filter(Boolean).join(", ") : ""}</small>
        </div>
      </div>
      <button className="music-buy" onClick={() => openExternal(e.buy_url)}>Buy ticket{e.from_price_ngn != null ? " · from " + ngn(e.from_price_ngn) : ""}</button>
    </div>
  );

  const beatCard = (b: Beat) => {
    const item = beatItem(b);
    return (
      <div className="music-card" key={b.id}>
        <div className="music-card-top">
          {b.image_url ? <img src={b.image_url} alt="" className="music-art" loading="lazy" /> : <div className="music-art music-art-empty">🎛</div>}
          <div className="music-meta">
            <strong>{b.title}</strong>
            <button className="music-link" onClick={() => void openArtist(b.artist_id)}>{b.producer}</button>
            <small>{[b.bpm && b.bpm + " BPM", b.key, b.genre].filter(Boolean).join(" · ")}</small>
          </div>
          {item ? <button className="music-play" onClick={() => play([item])} aria-label="Play preview">{isCurrent(item.key) && playing ? "❚❚" : "▶"}</button> : null}
        </div>
        <button className="music-buy" onClick={() => openExternal(b.buy_url)} disabled={b.sold_out}>
          {b.sold_out ? "Sold out" : "Buy on Xedruo Music" + (b.from_price_ngn != null ? " · from " + ngn(b.from_price_ngn) : "")}
        </button>
      </div>
    );
  };

  const empty = (text: string) => <p className="refs-empty">{text}</p>;

  return (
    <>
      <section className="page music-page" style={visible ? undefined : { display: "none" }} aria-hidden={!visible}>
        {artistPage ? (
          <>
            <button className="music-back" onClick={() => setArtistPage(null)}>← Back</button>
            <span className="eyebrow">ARTIST</span>
            <h2>{artistPage.artist.name}</h2>
            {artistPage.artist.store_url ? <button className="music-link" onClick={() => openExternal(artistPage.artist.store_url!)}>Visit their store ↗</button> : null}
            {artistPage.releases.length ? <><h3 className="music-h3">Music</h3>{artistPage.releases.map(releaseCard)}</> : null}
            {artistPage.events.length ? <><h3 className="music-h3">Tickets</h3>{artistPage.events.map(eventCard)}</> : null}
            {artistPage.beats.length ? <><h3 className="music-h3">Beats</h3>{artistPage.beats.map(beatCard)}</> : null}
            {!artistPage.releases.length && !artistPage.events.length && !artistPage.beats.length ? empty("Nothing here yet.") : null}
          </>
        ) : (
          <>
            <span className="eyebrow">XEDRUO MUSIC</span>
            <h2>Music</h2>
            <p className="page-intro">New songs from Xedruo Music artists, event tickets and beats.</p>
            <div className="music-sections" role="tablist">
              {(["songs", "tickets", "beats"] as Section[]).map(s => (
                <button key={s} role="tab" aria-selected={section === s} className={section === s ? "active" : ""} onClick={() => setSection(s)}>
                  {s === "songs" ? "Songs" : s === "tickets" ? "Tickets" : "Beats"}
                </button>
              ))}
            </div>
            <input className="music-search" type="search" value={query} onChange={e => setQuery(e.target.value)} maxLength={80}
              placeholder={section === "songs" ? "Search songs, artists or producers" : section === "tickets" ? "Search an artist, event or city" : "Search beats or producers"} />

            {error ? <p className="game-message" role="status">{error}</p> : null}

            {section === "songs" ? (
              <>
                {artists.length ? (
                  <div className="music-artists">
                    {artists.map(a => <button key={a.id} onClick={() => void openArtist(a.id)}>{a.name}</button>)}
                  </div>
                ) : null}
                {releases.map(releaseCard)}
                {!loading && !error && !releases.length ? empty(query ? "No songs match your search." : "No songs yet. Check back soon.") : null}
                {nextOffset != null ? <button className="primary-button music-more" onClick={() => void loadMore()} disabled={loading}>Load more</button> : null}
              </>
            ) : null}
            {section === "tickets" ? (
              <>{events.map(eventCard)}{!loading && !error && !events.length ? empty(query ? "No events match your search." : "No upcoming events yet.") : null}</>
            ) : null}
            {section === "beats" ? (
              <>{beats.map(beatCard)}{!loading && !error && !beats.length ? empty(query ? "No beats match your search." : "No beats for sale yet.") : null}</>
            ) : null}
          </>
        )}
        {loading ? <p className="refs-empty">Loading…</p> : null}
      </section>

      <audio
        ref={audioRef}
        preload="none"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => { if (index + 1 < queue.length) next(); else setPlaying(false); }}
        onError={() => { if (current) { setPlaying(false); setPlayError("This song couldn't load. Check your connection and tap it again."); } }}
      />

      {current ? (
        <div className="music-player" role="region" aria-label="Now playing">
          {current.artwork ? <img src={current.artwork} alt="" /> : <div className="music-art-empty">♪</div>}
          <div className="music-player-meta">
            <strong>{current.title}</strong>
            <small>{playError || current.artist}</small>
          </div>
          <button onClick={prev} aria-label="Previous" disabled={index === 0}>⏮</button>
          <button onClick={toggle} aria-label={playing ? "Pause" : "Play"}>{playing ? "❚❚" : "▶"}</button>
          <button onClick={next} aria-label="Next" disabled={index + 1 >= queue.length}>⏭</button>
        </div>
      ) : null}
    </>
  );
}
