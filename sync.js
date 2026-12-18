/* RITMO GAŽA — Private Firebase Delta Sync + IndexedDB Offline Cache
   Zero personal/band data in source code. Read-only on RITMO songs/tags;
   Two-way live auto-sync exclusively on /v6/liveSets. */

const GazaSync = (() => {
  const DB_NAME = "RitmoGazaDB_v1";
  const DB_VER = 1;
  const STORE_CACHE = "cache";
  const FB_URL_KEY = "ritmo_gaza_firebase_url";
  const POLL_MS = 4500;

  let dbPromise = null;
  let firebaseUrl = "";
  let knownSongRevs = {};
  let knownOrderRev = 0;
  let lastLiveSetsHash = "";
  let pollTimer = null;
  let syncInProgress = false;
  let status = {
    state: "disconnected", // disconnected | syncing | live | offline | error
    message: "Nije povezano s RITMO bazom",
    lastSyncAt: 0
  };
  let listeners = {
    onSongsUpdate: null,
    onLiveSetsUpdate: null,
    onStatusChange: null
  };

  function toArr(v) {
    if (Array.isArray(v)) return v.filter((x) => x !== undefined && x !== null);
    if (v && typeof v === "object") return Object.values(v).filter((x) => x !== undefined && x !== null);
    return [];
  }

  function cleanFbUrl(raw) {
    let u = String(raw || "").trim();
    if (!u) return "";
    // Allow pasting full console path or trailing .json
    u = u.replace(/\.json(\?.*)?$/i, "").replace(/\/+$/, "");
    if (!/^https:\/\/[a-zA-Z0-9._-]+(\/.*)?$/i.test(u)) return "";
    return u;
  }

  // Support one-tap private invite link via URL hash (#fb=...) — hash is never sent to GitHub servers
  // and is immediately wiped from the browser address bar!
  function consumePrivateInviteHash() {
    try {
      const h = window.location.hash || "";
      const m = h.match(/[#&]fb=([^&]+)/i);
      if (m && m[1]) {
        const decoded = decodeURIComponent(m[1]);
        const cleaned = cleanFbUrl(decoded);
        if (cleaned) {
          localStorage.setItem(FB_URL_KEY, cleaned);
          firebaseUrl = cleaned;
        }
        try {
          history.replaceState(null, "", window.location.pathname + window.location.search);
        } catch (e) {}
        return !!cleaned;
      }
    } catch (e) {}
    return false;
  }

  function initUrl() {
    consumePrivateInviteHash();
    firebaseUrl = cleanFbUrl(localStorage.getItem(FB_URL_KEY) || "");
    if (!firebaseUrl) {
      setStatus("disconnected", "Poveži se na privatnu RITMO bazu");
    }
    return firebaseUrl;
  }

  function setStatus(state, message, touchTime = false) {
    status = {
      state,
      message,
      lastSyncAt: touchTime ? Date.now() : status.lastSyncAt
    };
    if (listeners.onStatusChange) listeners.onStatusChange({ ...status });
  }

  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VER);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_CACHE)) {
          db.createObjectStore(STORE_CACHE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }

  async function idbGet(key) {
    try {
      const db = await openDB();
      return await new Promise((res, rej) => {
        const tx = db.transaction(STORE_CACHE, "readonly");
        const r = tx.objectStore(STORE_CACHE).get(key);
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
    } catch (e) { return null; }
  }

  async function idbPut(key, val) {
    try {
      const db = await openDB();
      await new Promise((res, rej) => {
        const tx = db.transaction(STORE_CACHE, "readwrite");
        tx.objectStore(STORE_CACHE).put(val, key);
        tx.oncomplete = () => res();
        tx.onerror = () => rej(tx.error);
      });
    } catch (e) {}
  }

  async function fbGet(path) {
    if (!firebaseUrl) return { ok: false, status: 0, data: null };
    try {
      const r = await fetch(`${firebaseUrl}/${path}`, { cache: "no-store" });
      if (!r.ok) {
        return { ok: false, status: r.status, data: null };
      }
      const data = await r.json();
      return { ok: true, status: r.status, data };
    } catch (e) {
      return { ok: false, status: 0, offline: true, data: null };
    }
  }

  async function fbPut(path, payload) {
    if (!firebaseUrl) return { ok: false, status: 0 };
    try {
      const r = await fetch(`${firebaseUrl}/${path}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      if (!r.ok) return { ok: false, status: r.status };
      return { ok: true, status: r.status };
    } catch (e) {
      return { ok: false, status: 0, offline: true };
    }
  }

  // Strip heavy Proba-only data (sheet music images, notation vectors, audio links) so mobile IndexedDB stays tiny & fast!
  function slimSongForGaza(raw) {
    if (!raw || typeof raw !== "object" || !raw.id) return null;
    const blocks = toArr(raw.blocks).filter((b) => b && b.type !== "notation").map((b) => {
      const base = {
        id: b.id || "",
        type: b.type || "lyric",
        kind: b.kind || "",
        label: b.label || "",
        repeat: b.repeat || "",
        note: b.note || ""
      };
      if (base.type === "lyric") {
        base.lines = toArr(b.lines).map((ln) => {
          if (!ln || typeof ln !== "object") return { id: "", text: "", chords: [], highlights: [], note: "" };
          const hls = toArr(ln.highlights).map((h) => ({
            start: Number(h.start) || 0,
            end: Number(h.end) || 0,
            color: h.color || "#fef08a"
          }));
          if (!hls.length && ln.highlight && typeof ln.highlight.start === "number") {
            hls.push({ start: ln.highlight.start, end: ln.highlight.end, color: ln.highlight.color || "#fef08a" });
          }
          const chords = toArr(ln.chords).map((c) => ({
            pos: Number(c.pos ?? c.charPos ?? c.index ?? 0),
            chord: String(c.chord ?? c.name ?? c.label ?? ""),
            note: String(c.note ?? c.quickNote ?? "")
          })).filter((c) => c.chord);
          return {
            id: ln.id || "",
            text: String(ln.text || ""),
            chords,
            highlights: hls,
            note: String(ln.note || "")
          };
        });
      } else if (base.type === "instrumental") {
        base.bars = toArr(b.bars).map((bar) => ({
          id: (bar && bar.id) || "",
          chord: String((bar && bar.chord) || ""),
          chordNote: String((bar && bar.chordNote) || ""),
          repeatStart: !!(bar && bar.repeatStart),
          repeatEnd: !!(bar && bar.repeatEnd),
          ending: String((bar && bar.ending) || "")
        }));
      } else if (base.type === "ref_link") {
        base.detail = String(b.detail || "");
      } else if (base.type === "modulation") {
        base.semitones = Number(b.semitones) || 0;
        base.transitionChords = String(b.transitionChords || "");
        base.transitionNote = String(b.transitionNote || "");
      } else if (base.type === "note") {
        base.text = String(b.text || "");
      }
      return base;
    });

    return {
      id: String(raw.id),
      title: String(raw.title || "Bez naslova"),
      artist: String(raw.artist || ""),
      key: String(raw.key || "C"),
      meter: String(raw.meter || "4/4"),
      bpm: String(raw.bpm || "110"),
      tags: toArr(raw.tags).map((t) => String(t).trim()).filter(Boolean),
      yt: String(raw.yt || ""),
      notes: String(raw.notes || ""),
      updatedAt: Number(raw.updatedAt) || 0,
      blocks
    };
  }

  function buildSearchBlob(song) {
    const parts = [song.title, song.artist, (song.tags || []).join(" ")];
    (song.blocks || []).forEach((b) => {
      if (b.type === "lyric") {
        (b.lines || []).forEach((l) => { if (l.text) parts.push(l.text); });
      }
    });
    return parts.join(" ").toLowerCase();
  }

  function orderSongs(songMap, orderIds) {
    const used = new Set();
    const out = [];
    toArr(orderIds).forEach((id) => {
      if (songMap.has(id) && !used.has(id)) {
        out.push(songMap.get(id));
        used.add(id);
      }
    });
    songMap.forEach((s, id) => {
      if (!used.has(id)) out.push(s);
    });
    return out;
  }

  async function loadLocalCache() {
    const cached = (await idbGet("ritmo_songs_v1")) || {};
    const liveSets = (await idbGet("ritmo_livesets_v1")) || {};
    knownSongRevs = (cached.songRevs && typeof cached.songRevs === "object") ? { ...cached.songRevs } : {};
    knownOrderRev = Number(cached.orderRev) || 0;
    const songs = toArr(cached.songs);
    songs.forEach((s) => { s._search = buildSearchBlob(s); });
    return {
      songs,
      songOrder: toArr(cached.songOrder),
      tagOrders: (cached.tagOrders && typeof cached.tagOrders === "object") ? cached.tagOrders : {},
      liveSets: (liveSets && typeof liveSets === "object") ? liveSets : {}
    };
  }

  async function saveSongsCache(songs, songOrder, tagOrders, songRevs, orderRev) {
    const clean = songs.map((s) => {
      const copy = { ...s };
      delete copy._search;
      return copy;
    });
    await idbPut("ritmo_songs_v1", {
      songs: clean,
      songOrder,
      tagOrders,
      songRevs,
      orderRev,
      savedAt: Date.now()
    });
  }

  async function saveLiveSetsCache(liveSetsObj) {
    await idbPut("ritmo_livesets_v1", liveSetsObj || {});
  }

  // Merge local & remote liveSets per setId using updatedAt (last-write-wins per set)
  function mergeLiveSets(localMap, remoteMap) {
    const merged = {};
    const allIds = new Set([
      ...Object.keys(localMap || {}),
      ...Object.keys(remoteMap || {})
    ]);
    allIds.forEach((id) => {
      const loc = localMap && localMap[id];
      const rem = remoteMap && remoteMap[id];
      if (!loc && rem) {
        merged[id] = { ...rem, songIds: toArr(rem.songIds) };
      } else if (loc && !rem) {
        merged[id] = { ...loc, songIds: toArr(loc.songIds) };
      } else if (loc && rem) {
        const useRem = (Number(rem.updatedAt) || 0) >= (Number(loc.updatedAt) || 0);
        const pick = useRem ? rem : loc;
        merged[id] = { ...pick, songIds: toArr(pick.songIds) };
      }
    });
    return merged;
  }

  // Pull delta changes from RITMO (/v6/songs + /v6/meta) and Live Sets (/v6/liveSets)
  async function syncNow(currentState, opts = {}) {
    if (!firebaseUrl) {
      setStatus("disconnected", "Poveži se na privatnu RITMO bazu");
      return { ok: false };
    }
    if (syncInProgress && !opts.force) return { ok: false, skipped: true };
    syncInProgress = true;
    if (opts.manual || !currentState.songs.length) {
      setStatus("syncing", "Sinkronizacija s RITMO bazom…");
    }

    try {
      const [revsRes, orderRes, setsRes] = await Promise.all([
        fbGet("v6/meta/songRevs.json"),
        fbGet("v6/meta/songOrder.json"),
        fbGet("v6/liveSets.json")
      ]);

      // Check auth / network errors
      const anyAuthErr = [revsRes, orderRes, setsRes].find((r) => r.status === 401 || r.status === 403);
      if (anyAuthErr) {
        setStatus("error", `Firebase greška pristupa (HTTP ${anyAuthErr.status}) — provjeri Rules`);
        syncInProgress = false;
        return { ok: false, status: anyAuthErr.status };
      }
      if (revsRes.offline && orderRes.offline && setsRes.offline) {
        setStatus("offline", "Offline način (lokalna predmemorija aktivna)");
        syncInProgress = false;
        return { ok: false, offline: true };
      }

      let songsChanged = false;
      let nextSongs = currentState.songs;
      let nextOrder = currentState.songOrder || [];
      let nextTagOrders = currentState.tagOrders || {};

      const hasV6Songs = revsRes.ok && revsRes.data && typeof revsRes.data === "object" && Object.keys(revsRes.data).length > 0;

      if (hasV6Songs) {
        const remoteRevs = revsRes.data;
        const orderObj = (orderRes.ok && orderRes.data && typeof orderRes.data === "object") ? orderRes.data : {};
        const deletedSongs = (orderObj.deletedSongs && typeof orderObj.deletedSongs === "object") ? orderObj.deletedSongs : {};
        const remoteOrderIds = toArr(orderObj.ids || orderObj.order || orderObj.songOrder);
        const remoteTagOrders = (orderObj.tagOrders && typeof orderObj.tagOrders === "object") ? orderObj.tagOrders : {};
        const remoteOrderRev = Number(orderObj.rev) || 0;

        const existingMap = new Map(currentState.songs.map((s) => [s.id, s]));
        const activeIds = Object.keys(remoteRevs).filter((id) => {
          const delTs = Number(deletedSongs[id]) || 0;
          return !delTs || (Number(remoteRevs[id]) || 0) > delTs;
        });

        const activeSet = new Set(activeIds);
        const toDownload = [];
        activeIds.forEach((id) => {
          const rRev = Number(remoteRevs[id]) || 0;
          const kRev = Number(knownSongRevs[id]) || 0;
          if (opts.force || !existingMap.has(id) || rRev > kRev) {
            toDownload.push(id);
          }
        });

        // Remove songs deleted in RITMO
        let removedAny = false;
        existingMap.forEach((_, id) => {
          if (!activeSet.has(id)) {
            existingMap.delete(id);
            delete knownSongRevs[id];
            removedAny = true;
          }
        });

        // Download changed songs in polite parallel batches of 12
        if (toDownload.length) {
          const BATCH = 12;
          for (let i = 0; i < toDownload.length; i += BATCH) {
            const slice = toDownload.slice(i, i + BATCH);
            if (toDownload.length > 15) {
              setStatus("syncing", `Preuzimam pjesme (${Math.min(i + BATCH, toDownload.length)}/${toDownload.length})…`);
            }
            const results = await Promise.all(slice.map((id) => fbGet(`v6/songs/${encodeURIComponent(id)}.json`)));
            results.forEach((res, idx) => {
              const id = slice[idx];
              if (res.ok && res.data) {
                const slim = slimSongForGaza(res.data);
                if (slim) {
                  slim._search = buildSearchBlob(slim);
                  existingMap.set(slim.id, slim);
                  knownSongRevs[slim.id] = Number(remoteRevs[id]) || Date.now();
                }
              }
            });
          }
          songsChanged = true;
        }

        if (removedAny || remoteOrderRev > knownOrderRev || opts.force) {
          songsChanged = true;
          knownOrderRev = remoteOrderRev || Date.now();
          nextOrder = remoteOrderIds;
          nextTagOrders = remoteTagOrders;
        }

        if (songsChanged) {
          nextSongs = orderSongs(existingMap, nextOrder);
          await saveSongsCache(nextSongs, nextOrder, nextTagOrders, knownSongRevs, knownOrderRev);
          if (listeners.onSongsUpdate) {
            listeners.onSongsUpdate({
              songs: nextSongs,
              songOrder: nextOrder,
              tagOrders: nextTagOrders,
              downloadedCount: toDownload.length
            });
          }
        }
      } else if (!currentState.songs.length) {
        // Fallback: check legacy sharedState.json in case RITMO hasn't pushed v6 yet
        const leg = await fbGet("sharedState.json");
        if (leg.ok && leg.data && leg.data.songs) {
          const list = toArr(leg.data.songs).map(slimSongForGaza).filter(Boolean);
          list.forEach((s) => { s._search = buildSearchBlob(s); });
          nextSongs = list;
          nextTagOrders = leg.data.tagOrders || {};
          await saveSongsCache(nextSongs, list.map((s) => s.id), nextTagOrders, knownSongRevs, Date.now());
          if (listeners.onSongsUpdate) {
            listeners.onSongsUpdate({
              songs: nextSongs,
              songOrder: list.map((s) => s.id),
              tagOrders: nextTagOrders,
              downloadedCount: list.length
            });
          }
        }
      }

      // Live Sets two-way merge!
      if (setsRes.ok) {
        const remoteSets = (setsRes.data && typeof setsRes.data === "object") ? setsRes.data : {};
        const merged = mergeLiveSets(currentState.liveSets, remoteSets);

        // Push any purely local / newer sets back to Firebase (e.g. edited offline during a gig!)
        const toPush = [];
        Object.values(merged).forEach((ms) => {
          const rem = remoteSets[ms.id];
          if (!rem || (Number(ms.updatedAt) || 0) > (Number(rem.updatedAt) || 0)) {
            toPush.push(ms);
          }
        });
        if (toPush.length) {
          await Promise.all(toPush.map((st) => fbPut(`v6/liveSets/${encodeURIComponent(st.id)}.json`, st)));
        }

        const newHash = JSON.stringify(merged);
        if (newHash !== lastLiveSetsHash) {
          lastLiveSetsHash = newHash;
          await saveLiveSetsCache(merged);
          if (listeners.onLiveSetsUpdate) {
            listeners.onLiveSetsUpdate(merged);
          }
        }
      }

      setStatus("live", "☁ Povezano s RITMO bazom", true);
      syncInProgress = false;
      return { ok: true };
    } catch (e) {
      setStatus("offline", "Offline način (lokalna predmemorija)");
      syncInProgress = false;
      return { ok: false, error: e };
    }
  }

  async function pushLiveSet(setObj, allLiveSetsMap) {
    if (!setObj || !setObj.id) return { ok: false };
    setObj.updatedAt = Date.now();
    await saveLiveSetsCache(allLiveSetsMap);
    lastLiveSetsHash = JSON.stringify(allLiveSetsMap);
    if (!firebaseUrl) return { ok: false, offline: true };
    const r = await fbPut(`v6/liveSets/${encodeURIComponent(setObj.id)}.json`, setObj);
    if (r.ok) {
      setStatus("live", "☁ Set sinkroniziran s bendom", true);
    } else if (r.status === 401 || r.status === 403) {
      setStatus("error", `Firebase greška spremanja seta (HTTP ${r.status})`);
    } else {
      setStatus("offline", "Spremljeno lokalno — sinkronizirat će se na mreži");
    }
    return r;
  }

  async function connectFirebaseUrl(rawUrl, currentState) {
    const cleaned = cleanFbUrl(rawUrl);
    if (!cleaned) return { ok: false, error: "Unesi ispravan Firebase URL (https://...firebasedatabase.app)" };
    firebaseUrl = cleaned;
    localStorage.setItem(FB_URL_KEY, cleaned);
    knownSongRevs = {};
    knownOrderRev = 0;
    lastLiveSetsHash = "";
    const res = await syncNow(currentState, { force: true, manual: true });
    return res;
  }

  function disconnectFirebase() {
    firebaseUrl = "";
    localStorage.removeItem(FB_URL_KEY);
    stopPolling();
    setStatus("disconnected", "Odspojeno od Firebase baze");
  }

  function buildPrivateInviteLink() {
    if (!firebaseUrl) return "";
    const base = window.location.origin + window.location.pathname;
    return `${base}#fb=${encodeURIComponent(firebaseUrl)}`;
  }

  function startPolling(getStateFn) {
    stopPolling();
    pollTimer = setInterval(() => {
      if (!document.hidden && firebaseUrl) {
        syncNow(getStateFn(), { force: false, manual: false });
      }
    }, POLL_MS);
  }

  function stopPolling() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  }

  function setListeners(cbs) {
    listeners = { ...listeners, ...cbs };
  }

  return {
    initUrl,
    getFirebaseUrl: () => firebaseUrl,
    getStatus: () => ({ ...status }),
    loadLocalCache,
    syncNow,
    pushLiveSet,
    connectFirebaseUrl,
    disconnectFirebase,
    buildPrivateInviteLink,
    startPolling,
    stopPolling,
    setListeners,
    toArr
  };
})();
