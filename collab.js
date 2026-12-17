/* ============================================================================
   RITMO v6 — OPTIMIZIRANI FIREBASE (ČVOR PO PJESMI), PROFILI, LOCKOVI I SINKRONIZACIJA
   (Bez ugrađenih osobnih podataka u kodu — profili i pjesme se učitavaju iz baze ili datoteke)
   ============================================================================ */

const RitmoCollab = (() => {
  const AVATAR_PALETTE = [
    { color: "#e11d48", bg: "#ffe4e6" },
    { color: "#9333ea", bg: "#f3e8ff" },
    { color: "#0284c7", bg: "#e0f2fe" },
    { color: "#059669", bg: "#d1fae5" },
    { color: "#d97706", bg: "#fef3c7" },
    { color: "#4f46e5", bg: "#e0e7ff" },
    { color: "#0d9488", bg: "#ccfbf1" },
    { color: "#c2410c", bg: "#ffedd5" }
  ];

  const PALETTES = {
    ritmo:   { name: "RITMO Crvena", accent: "#da3039", hover: "#b2272e", topbar: "#da3039" },
    ocean:   { name: "Plava",        accent: "#0284c7", hover: "#0369a1", topbar: "#0369a1" },
    emerald: { name: "Smaragdna",    accent: "#059669", hover: "#047857", topbar: "#047857" },
    amber:   { name: "Jantarna",     accent: "#d97706", hover: "#b45309", topbar: "#b45309" },
    violet:  { name: "Ljubičasta",   accent: "#7c3aed", hover: "#6d28d9", topbar: "#6d28d9" },
    custom:  { name: "Po želji",     accent: "#da3039", hover: "#b2272e", topbar: "#da3039" }
  };

  const DEFAULT_USER_PREFS = {
    theme: "light",
    palette: "ritmo",
    customColor: "#da3039",
    uiScale: 100,
    sidebarHidden: false,
    autosave: true,
    pvLyricSize: 16.5,
    pvChordSize: 15,
    pvLineGap: 7,
    pvBlockGap: 18,
    pvSpacingPreset: "normal",
    pvCompact: false,
    autoScrollSpeed: 3,
    notationSpeed: 1,
    songSortMode: "manual",
    previewLayers: { chords: true, melody: true, highlights: true, notes: true, notation: true, audio: true },
    quickNotes: ["na stih", "dum", "trz.", "prijelaz", "dva takta", "stop", "n.c.", "okt.", "arpeggio"]
  };

  const DB_NAME = "RitmoDB_v4";
  const DB_VERSION = 2;
  const STORE_DATA = "appData";
  const STORE_PROFILES = "userProfiles";
  const STORE_HANDLES = "fsHandles";
  const STORE_HISTORY = "historyStore";
  const STORE_SNAPSHOTS = "snapshotStore";
  const STORE_IMAGES = "imageStore";

  const SESSION_USER_KEY = "ritmo_session_user_v4";
  const CLIENT_ID_KEY = "ritmo_client_id_v4";
  const FIREBASE_URL_KEY = "ritmo_firebase_url_v4";
  const LOCK_TTL_MS = 22000;
  const PRESENCE_TTL_MS = 20000;

  let clientId = sessionStorage.getItem(CLIENT_ID_KEY);
  if (!clientId) {
    clientId = "tab_" + Math.random().toString(36).slice(2, 9);
    sessionStorage.setItem(CLIENT_ID_KEY, clientId);
  }

  let members = [];
  let currentUserId = sessionStorage.getItem(SESSION_USER_KEY) || null;
  let dirHandle = null;
  let firebaseUrl = (localStorage.getItem(FIREBASE_URL_KEY) || "").trim().replace(/\/+$/, "");
  let bc = null;
  let heartbeatTimer = null;
  let pollTimer = null;

  // Per-song & metadata revision trackers for delta Firebase sync!
  let knownSongRevs = {};      // { [songId]: revNum }
  let knownOrderRev = 0;
  let knownMembersRev = 0;
  let lastCloudRev = 0;
  let lastFolderMtime = 0;
  let lastSyncError = "";
  let uploadedImageIds = new Set();

  let presenceMap = new Map();
  let callbacks = {
    onRemoteState: null,
    onRemoteDelta: null,
    onPresenceChange: null,
    onSyncStatus: null
  };

  // Safe array coercion (Firebase strips empty arrays & can return integer-keyed objects)
  function toArr(v) {
    if (Array.isArray(v)) return v.filter(x => x !== undefined && x !== null);
    if (v && typeof v === "object") return Object.values(v).filter(x => x !== undefined && x !== null);
    return [];
  }

  function getMembers() { return members; }
  function setMembers(list) {
    members = toArr(list).filter(m => m && m.id && m.name);
  }
  function createMemberObj(name) {
    const clean = String(name || "").trim();
    const id = clean.toLowerCase()
      .replace(/[čć]/g, "c").replace(/š/g, "s").replace(/ž/g, "z").replace(/đ/g, "dj")
      .replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || ("u_" + Date.now().toString(36));
    const words = clean.split(/\s+/).filter(Boolean);
    const initials = words.length >= 2
      ? (words[0][0] + words[1][0]).toUpperCase()
      : clean.slice(0, 2).toUpperCase();
    const pal = AVATAR_PALETTE[members.length % AVATAR_PALETTE.length];
    return { id, name: clean, initials, color: pal.color, bg: pal.bg };
  }

  function getMember(id) { return members.find(m => m.id === id) || null; }
  function getCurrentUser() { return getMember(currentUserId); }
  function setCurrentUser(userId) {
    currentUserId = userId;
    if (userId) sessionStorage.setItem(SESSION_USER_KEY, userId);
    else sessionStorage.removeItem(SESSION_USER_KEY);
  }
  function getDefaultPrefs() { return JSON.parse(JSON.stringify(DEFAULT_USER_PREFS)); }

  /* --- INDEXEDDB (v2 with separate stores for history, snapshots, images) --- */
  function openDB() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) return reject(new Error("IndexedDB nije dostupan"));
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_DATA)) db.createObjectStore(STORE_DATA);
        if (!db.objectStoreNames.contains(STORE_PROFILES)) db.createObjectStore(STORE_PROFILES);
        if (!db.objectStoreNames.contains(STORE_HANDLES)) db.createObjectStore(STORE_HANDLES);
        if (!db.objectStoreNames.contains(STORE_HISTORY)) db.createObjectStore(STORE_HISTORY);
        if (!db.objectStoreNames.contains(STORE_SNAPSHOTS)) db.createObjectStore(STORE_SNAPSHOTS);
        if (!db.objectStoreNames.contains(STORE_IMAGES)) db.createObjectStore(STORE_IMAGES);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbGet(store, key) {
    try {
      const db = await openDB();
      return await new Promise((res, rej) => {
        const tx = db.transaction(store, "readonly");
        const r = tx.objectStore(store).get(key);
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
    } catch (e) { return null; }
  }

  async function idbPut(store, key, val) {
    try {
      const db = await openDB();
      await new Promise((res, rej) => {
        const tx = db.transaction(store, "readwrite");
        tx.objectStore(store).put(val, key);
        tx.oncomplete = () => res();
        tx.onerror = () => rej(tx.error);
      });
    } catch (e) {}
  }

  /* --- FIREBASE FETCH HELPERS WITH ERROR TRACKING --- */
  async function fbGet(path) {
    if (!firebaseUrl) return { ok: false, data: null };
    try {
      const r = await fetch(`${firebaseUrl}/${path}`);
      if (!r.ok) {
        lastSyncError = `Firebase HTTP ${r.status} (${path})`;
        notifySyncStatus();
        return { ok: false, status: r.status, data: null };
      }
      const data = await r.json();
      if (lastSyncError) { lastSyncError = ""; notifySyncStatus(); }
      return { ok: true, status: r.status, data };
    } catch (e) {
      lastSyncError = "Mrežna greška pri čitanju s Firebasea";
      notifySyncStatus();
      return { ok: false, error: e, data: null };
    }
  }

  async function fbPut(path, payload) {
    if (!firebaseUrl) return { ok: false };
    try {
      const r = await fetch(`${firebaseUrl}/${path}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      if (!r.ok) {
        lastSyncError = `Firebase greška spremanja (HTTP ${r.status})`;
        notifySyncStatus();
        return { ok: false, status: r.status };
      }
      if (lastSyncError) { lastSyncError = ""; notifySyncStatus(); }
      return { ok: true, status: r.status };
    } catch (e) {
      lastSyncError = "Offline — promjene spremljene lokalno";
      notifySyncStatus();
      return { ok: false, error: e };
    }
  }

  async function fbPatch(path, payload) {
    if (!firebaseUrl) return { ok: false };
    try {
      const r = await fetch(`${firebaseUrl}/${path}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      if (!r.ok) {
        lastSyncError = `Firebase greška (HTTP ${r.status})`;
        notifySyncStatus();
        return { ok: false, status: r.status };
      }
      if (lastSyncError) { lastSyncError = ""; notifySyncStatus(); }
      return { ok: true, status: r.status };
    } catch (e) {
      lastSyncError = "Offline — promjene spremljene lokalno";
      notifySyncStatus();
      return { ok: false, error: e };
    }
  }

  async function fbDelete(path) {
    if (!firebaseUrl) return { ok: false };
    try {
      const r = await fetch(`${firebaseUrl}/${path}`, { method: "DELETE" });
      return { ok: r.ok, status: r.status };
    } catch (e) { return { ok: false, error: e }; }
  }

  /* --- IMAGE EXTERNALIZATION (Separate /v6/images/{imgId} + IndexedDB cache!) --- */
  async function extractAndCacheSongImages(song) {
    const clone = JSON.parse(JSON.stringify(song));
    const imagesToUpload = [];
    const processNot = (n) => {
      if (n && n.imageDataUrl && n.imageDataUrl.startsWith("data:")) {
        const imgId = n.imageRef || ("img_" + n.id);
        n.imageRef = imgId;
        imagesToUpload.push({ imgId, dataUrl: n.imageDataUrl });
        n.imageDataUrl = ""; // Do NOT duplicate heavy base64 inside song node!
      }
    };
    (clone.blocks || []).forEach(b => {
      (b.notations || []).forEach(processNot);
      if (b.type === "lyric") (b.lines || []).forEach(l => { if (l.notation) processNot(l.notation); });
    });
    for (const item of imagesToUpload) {
      await idbPut(STORE_IMAGES, item.imgId, item.dataUrl);
      if (firebaseUrl && !uploadedImageIds.has(item.imgId)) {
        const res = await fbPut(`v6/images/${encodeURIComponent(item.imgId)}.json`, item.dataUrl);
        if (res.ok) uploadedImageIds.add(item.imgId);
      }
    }
    return clone;
  }

  async function hydrateSongImages(song) {
    if (!song) return song;
    const refs = [];
    const collectNot = (n) => {
      if (n && n.imageRef && !n.imageDataUrl) refs.push(n);
    };
    toArr(song.blocks).forEach(b => {
      toArr(b.notations).forEach(collectNot);
      if (b.type === "lyric") toArr(b.lines).forEach(l => { if (l.notation) collectNot(l.notation); });
    });
    for (const n of refs) {
      let cached = await idbGet(STORE_IMAGES, n.imageRef);
      if (!cached && firebaseUrl) {
        const r = await fbGet(`v6/images/${encodeURIComponent(n.imageRef)}.json`);
        if (r.ok && typeof r.data === "string") {
          cached = r.data;
          await idbPut(STORE_IMAGES, n.imageRef, cached);
          uploadedImageIds.add(n.imageRef);
        }
      }
      if (cached) n.imageDataUrl = cached;
    }
    return song;
  }

  /* --- USER PREFERENCES --- */
  function mergePrefs(def, src) {
    return {
      ...def,
      ...src,
      previewLayers: { ...def.previewLayers, ...(src.previewLayers || {}) },
      quickNotes: Array.isArray(src.quickNotes) ? src.quickNotes : [...def.quickNotes]
    };
  }

  async function loadUserPrefs(userId) {
    const def = getDefaultPrefs();
    if (!userId) return def;

    if (dirHandle) {
      const remoteP = await readFolderJson(["profiles", `profile_${userId}.json`]);
      if (remoteP && typeof remoteP === "object") {
        const merged = mergePrefs(def, remoteP);
        await idbPut(STORE_PROFILES, userId, merged);
        return merged;
      }
    }
    if (firebaseUrl) {
      const r = await fbGet(`profiles/${encodeURIComponent(userId)}.json`);
      if (r.ok && r.data && typeof r.data === "object") {
        const merged = mergePrefs(def, r.data);
        await idbPut(STORE_PROFILES, userId, merged);
        return merged;
      }
    }
    const localP = await idbGet(STORE_PROFILES, userId);
    if (localP && typeof localP === "object") return mergePrefs(def, localP);
    return def;
  }

  async function saveUserPrefs(userId, prefsObj) {
    if (!userId) return;
    await idbPut(STORE_PROFILES, userId, prefsObj);
    if (dirHandle) await writeFolderJson(["profiles", `profile_${userId}.json`], prefsObj);
    if (firebaseUrl) fbPut(`profiles/${encodeURIComponent(userId)}.json`, prefsObj);
    broadcast({ type: "profile_updated", userId, clientId });
  }

  /* --- BLOCK-LEVEL SONG MERGE (T1: Prevents overwriting concurrent edits!) --- */
  function mergeSingleSong(localSong, remoteSong) {
    if (!remoteSong) return localSong;
    if (!localSong) return remoteSong;
    const locBlocks = toArr(localSong.blocks);
    const remBlocks = toArr(remoteSong.blocks);
    const locMap = new Map(locBlocks.map(b => [b.id, b]));
    const remMap = new Map(remBlocks.map(b => [b.id, b]));
    const baseIsRemote = (remoteSong.updatedAt || 0) >= (localSong.updatedAt || 0);
    const primaryOrder = baseIsRemote ? remBlocks : locBlocks;
    const mergedBlocks = [];
    const seen = new Set();

    primaryOrder.forEach(pb => {
      seen.add(pb.id);
      const lb = locMap.get(pb.id);
      const rb = remMap.get(pb.id);
      if (lb && rb) {
        mergedBlocks.push((lb.updatedAt || 0) > (rb.updatedAt || 0) ? lb : rb);
      } else {
        mergedBlocks.push(pb);
      }
    });

    // Preserve brand-new blocks added on the other side after the older song timestamp
    const otherBlocks = baseIsRemote ? locBlocks : remBlocks;
    const baseTs = baseIsRemote ? (localSong.updatedAt || 0) : (remoteSong.updatedAt || 0);
    otherBlocks.forEach(ob => {
      if (!seen.has(ob.id) && (ob.updatedAt || 0) > baseTs) {
        mergedBlocks.push(ob);
      }
    });

    const base = baseIsRemote ? remoteSong : localSong;
    return {
      ...base,
      rev: Math.max(localSong.rev || 0, remoteSong.rev || 0),
      updatedAt: Math.max(localSong.updatedAt || 0, remoteSong.updatedAt || 0),
      blocks: mergedBlocks
    };
  }

  function mergeSharedStates(localState, incomingState) {
    if (!incomingState) return localState;
    if (!localState) return incomingState;

    const delMap = { ...(localState.deletedSongs || {}), ...(incomingState.deletedSongs || {}) };
    const memMap = new Map();
    [...toArr(localState.members), ...toArr(incomingState.members)].forEach(m => {
      if (m && m.id && m.name) memMap.set(m.id, m);
    });
    const mergedMembers = [...memMap.values()];
    setMembers(mergedMembers);

    const localById = new Map(toArr(localState.songs).map(s => [s.id, s]));
    const incById = new Map(toArr(incomingState.songs).map(s => [s.id, s]));
    const allIds = new Set([...incById.keys(), ...localById.keys()]);
    const mergedById = new Map();

    allIds.forEach(id => {
      const ls = localById.get(id);
      const rs = incById.get(id);
      const delTs = delMap[id] || 0;
      const latestUpd = Math.max(ls ? (ls.updatedAt || ls.rev || 0) : 0, rs ? (rs.updatedAt || rs.rev || 0) : 0);
      if (delTs && delTs >= latestUpd) return; // Respect tombstone deletion!
      if (ls && rs) mergedById.set(id, mergeSingleSong(ls, rs));
      else mergedById.set(id, rs || ls);
    });

    // Respect ordering from incoming or local
    const orderSrc = (incomingState.orderRev || incomingState.rev || 0) >= (localState.orderRev || localState.rev || 0)
      ? [...toArr(incomingState.songs).map(s => s.id), ...toArr(localState.songs).map(s => s.id)]
      : [...toArr(localState.songs).map(s => s.id), ...toArr(incomingState.songs).map(s => s.id)];

    const mergedSongs = [];
    const pushed = new Set();
    orderSrc.forEach(id => {
      if (!pushed.has(id) && mergedById.has(id)) {
        mergedSongs.push(mergedById.get(id));
        pushed.add(id);
      }
    });

    const tagOrders = { ...(localState.tagOrders || {}), ...(incomingState.tagOrders || {}) };

    return {
      version: 6,
      rev: Math.max(localState.rev || 0, incomingState.rev || 0),
      orderRev: Math.max(localState.orderRev || 0, incomingState.orderRev || 0),
      membersRev: Math.max(localState.membersRev || 0, incomingState.membersRev || 0),
      members: mergedMembers,
      songs: mergedSongs,
      tagOrders,
      deletedSongs: delMap,
      history: toArr(localState.history),
      snapshots: toArr(localState.snapshots)
    };
  }

  /* --- LOAD SHARED STATE (v6 per-song Firebase + legacy migration + IndexedDB) --- */
  async function loadSharedState(fallbackInitial) {
    // Load local cached history & snapshots separately (never bloats hot state!)
    const localHist = toArr(await idbGet(STORE_HISTORY, "main"));
    const localSnaps = toArr(await idbGet(STORE_SNAPSHOTS, "main"));

    if (firebaseUrl) {
      const [revsRes, orderRes, memRes] = await Promise.all([
        fbGet("v6/meta/songRevs.json"),
        fbGet("v6/meta/songOrder.json"),
        fbGet("v6/meta/members.json")
      ]);

      const hasV6 = (revsRes.ok && revsRes.data) || (orderRes.ok && orderRes.data) || (memRes.ok && memRes.data);
      if (hasV6) {
        const songRevs = (revsRes.data && typeof revsRes.data === "object") ? revsRes.data : {};
        const orderObj = (orderRes.data && typeof orderRes.data === "object") ? orderRes.data : {};
        const memObj = (memRes.data && typeof memRes.data === "object") ? memRes.data : {};

        const membersList = toArr(memObj.items);
        setMembers(membersList);
        knownMembersRev = memObj.rev || 0;
        knownOrderRev = orderObj.rev || 0;
        const deletedSongs = (orderObj.deletedSongs && typeof orderObj.deletedSongs === "object") ? orderObj.deletedSongs : {};
        const tagOrders = (orderObj.tagOrders && typeof orderObj.tagOrders === "object") ? orderObj.tagOrders : {};

        // Compare against local IndexedDB cache so we ONLY download songs that changed!
        const localCached = await idbGet(STORE_DATA, "main");
        const localById = new Map(toArr(localCached && localCached.songs).map(s => [s.id, s]));

        const songIds = Object.keys(songRevs).filter(id => {
          const delTs = deletedSongs[id] || 0;
          return !delTs || (songRevs[id] || 0) > delTs;
        });

        const toFetch = [];
        const finalById = new Map();
        songIds.forEach(id => {
          const loc = localById.get(id);
          if (loc && (loc.rev || 0) >= (songRevs[id] || 0)) {
            finalById.set(id, loc);
          } else {
            toFetch.push(id);
          }
        });

        // If >60% of songs need fetching and count > 20, fetch /v6/songs.json in one batch; else fetch individually!
        if (toFetch.length > 20 && toFetch.length > songIds.length * 0.6) {
          const allRes = await fbGet("v6/songs.json");
          if (allRes.ok && allRes.data && typeof allRes.data === "object") {
            Object.entries(allRes.data).forEach(([id, sg]) => {
              if (sg && sg.id) finalById.set(id, sg);
            });
          }
        } else if (toFetch.length > 0) {
          await Promise.all(toFetch.map(async (id) => {
            const sr = await fbGet(`v6/songs/${encodeURIComponent(id)}.json`);
            if (sr.ok && sr.data) finalById.set(id, sr.data);
          }));
        }

        // Order songs according to orderObj.order
        const orderArr = toArr(orderObj.order);
        const orderedSongs = [];
        const seen = new Set();
        orderArr.forEach(id => {
          if (finalById.has(id) && !seen.has(id)) {
            orderedSongs.push(finalById.get(id));
            seen.add(id);
          }
        });
        finalById.forEach((sg, id) => {
          if (!seen.has(id)) orderedSongs.push(sg);
        });

        knownSongRevs = { ...songRevs };
        const assembled = {
          version: 6,
          rev: Math.max(knownOrderRev, knownMembersRev, ...Object.values(songRevs), 0),
          orderRev: knownOrderRev,
          membersRev: knownMembersRev,
          members: membersList,
          songs: orderedSongs,
          tagOrders,
          deletedSongs,
          history: localHist,
          snapshots: localSnaps
        };
        await idbPut(STORE_DATA, "main", { ...assembled, history: [], snapshots: [] });
        return assembled;
      }

      // Legacy migration fallback: check old /sharedState.json (from v4/v5)
      const legacy = await fbGet("sharedState.json");
      if (legacy.ok && legacy.data && (legacy.data.songs || legacy.data.members)) {
        const d = legacy.data;
        const songsArr = toArr(d.songs);
        const memsArr = toArr(d.members);
        setMembers(memsArr);
        const migrated = {
          version: 6,
          rev: d.rev || Date.now(),
          orderRev: d.rev || Date.now(),
          membersRev: d.rev || Date.now(),
          members: memsArr,
          songs: songsArr,
          tagOrders: d.tagOrders || {},
          deletedSongs: d.deletedSongs || {},
          history: toArr(d.history).length ? toArr(d.history) : localHist,
          snapshots: toArr(d.snapshots).length ? toArr(d.snapshots) : localSnaps
        };
        await idbPut(STORE_DATA, "main", { ...migrated, history: [], snapshots: [] });
        // Automatically save into v6 node structure in background!
        saveSharedState(migrated, { forceFullSync: true }).catch(() => {});
        return migrated;
      }
    }

    if (dirHandle) {
      const fData = await readFolderJson(["ritmo-db.json"]);
      if (fData && (fData.songs || fData.members)) {
        lastCloudRev = fData.rev || Date.now();
        setMembers(toArr(fData.members));
        const res = {
          version: 6,
          rev: fData.rev || Date.now(),
          orderRev: fData.orderRev || fData.rev || 0,
          membersRev: fData.membersRev || fData.rev || 0,
          members: toArr(fData.members),
          songs: toArr(fData.songs),
          tagOrders: fData.tagOrders || {},
          deletedSongs: fData.deletedSongs || {},
          history: toArr(fData.history).length ? toArr(fData.history) : localHist,
          snapshots: toArr(fData.snapshots).length ? toArr(fData.snapshots) : localSnaps
        };
        await idbPut(STORE_DATA, "main", { ...res, history: [], snapshots: [] });
        return res;
      }
    }

    const local = await idbGet(STORE_DATA, "main");
    if (local && (local.songs || local.members)) {
      setMembers(toArr(local.members));
      const legacyHist = toArr(local.history);
      const legacySnaps = toArr(local.snapshots);
      const hist = localHist.length ? localHist : legacyHist;
      const snaps = localSnaps.length ? localSnaps : legacySnaps;
      if (legacyHist.length && !localHist.length) await idbPut(STORE_HISTORY, "main", hist);
      if (legacySnaps.length && !localSnaps.length) await idbPut(STORE_SNAPSHOTS, "main", snaps);
      return {
        version: 6,
        rev: local.rev || 0,
        orderRev: local.orderRev || 0,
        membersRev: local.membersRev || 0,
        members: toArr(local.members),
        songs: toArr(local.songs),
        tagOrders: local.tagOrders || {},
        deletedSongs: local.deletedSongs || {},
        history: hist,
        snapshots: snaps
      };
    }

    return {
      ...JSON.parse(JSON.stringify(fallbackInitial)),
      version: 6,
      tagOrders: {},
      deletedSongs: {},
      history: localHist,
      snapshots: localSnaps
    };
  }

  /* --- LAZY HISTORY & SNAPSHOTS (T2: Zero bloat on autosave!) --- */
  async function pushHistoryEntry(entry, allHistory) {
    await idbPut(STORE_HISTORY, "main", toArr(allHistory).slice(0, 250));
    if (firebaseUrl && entry && entry.id) {
      // Strip any base64 images from history beforeBlock/afterBlock to keep history ultra-light!
      const slim = JSON.parse(JSON.stringify(entry));
      const stripImg = (b) => {
        if (!b) return;
        toArr(b.notations).forEach(n => { if (n && n.imageDataUrl) n.imageDataUrl = ""; });
        toArr(b.lines).forEach(l => { if (l && l.notation && l.notation.imageDataUrl) l.notation.imageDataUrl = ""; });
      };
      stripImg(slim.beforeBlock);
      stripImg(slim.afterBlock);
      fbPut(`v6/history/${encodeURIComponent(entry.id)}.json`, slim);
    }
  }

  async function fetchRemoteHistory() {
    const localH = toArr(await idbGet(STORE_HISTORY, "main"));
    if (!firebaseUrl) return localH;
    const r = await fbGet("v6/history.json");
    if (r.ok && r.data && typeof r.data === "object") {
      const map = new Map();
      [...localH, ...Object.values(r.data)].forEach(h => { if (h && h.id) map.set(h.id, h); });
      const merged = [...map.values()].sort((a, b) => (b.ts || 0) - (a.ts || 0)).slice(0, 250);
      await idbPut(STORE_HISTORY, "main", merged);
      return merged;
    }
    return localH;
  }

  async function saveSnapshot(snapEntry, allSnapshots) {
    // Store metadata in snapshot list, heavy songs array in its own node!
    const metaList = toArr(allSnapshots).map(sn => ({
      id: sn.id, ts: sn.ts, userId: sn.userId, userName: sn.userName,
      label: sn.label, songCount: sn.songCount || toArr(sn.songs).length
    }));
    await idbPut(STORE_SNAPSHOTS, "main", toArr(allSnapshots).slice(0, 30));

    if (dirHandle && snapEntry) {
      const safeTs = new Date(snapEntry.ts).toISOString().replace(/[:.]/g, "-");
      await writeFolderJson(["snapshots", `ver_${safeTs}_${snapEntry.userId}.json`], snapEntry);
    }
    if (firebaseUrl && snapEntry) {
      // Strip inline base64 images from snapshot payload (they live in /v6/images!)
      const slimSongs = toArr(snapEntry.songs).map(sg => {
        const c = JSON.parse(JSON.stringify(sg));
        toArr(c.blocks).forEach(b => {
          toArr(b.notations).forEach(n => { if (n && n.imageDataUrl) { n.imageRef = n.imageRef || ("img_" + n.id); n.imageDataUrl = ""; } });
          toArr(b.lines).forEach(l => { if (l && l.notation && l.notation.imageDataUrl) { l.notation.imageRef = l.notation.imageRef || ("img_" + l.notation.id); l.notation.imageDataUrl = ""; } });
        });
        return c;
      });
      await fbPut(`v6/snapshots/${encodeURIComponent(snapEntry.id)}.json`, { ...snapEntry, songs: slimSongs });
      await fbPut("v6/meta/snapshots.json", metaList.slice(0, 30));
    }
  }

  async function fetchSnapshotList() {
    const localSnaps = toArr(await idbGet(STORE_SNAPSHOTS, "main"));
    if (!firebaseUrl) return localSnaps;
    const r = await fbGet("v6/meta/snapshots.json");
    if (r.ok && r.data) {
      const map = new Map();
      localSnaps.forEach(s => map.set(s.id, s));
      toArr(r.data).forEach(rm => {
        if (rm && rm.id && !map.has(rm.id)) map.set(rm.id, rm);
      });
      return [...map.values()].sort((a, b) => (b.ts || 0) - (a.ts || 0)).slice(0, 30);
    }
    return localSnaps;
  }

  async function fetchSnapshotFull(snapId) {
    const localSnaps = toArr(await idbGet(STORE_SNAPSHOTS, "main"));
    const loc = localSnaps.find(s => s.id === snapId);
    if (loc && Array.isArray(loc.songs) && loc.songs.length) return loc;
    if (firebaseUrl) {
      const r = await fbGet(`v6/snapshots/${encodeURIComponent(snapId)}.json`);
      if (r.ok && r.data) return r.data;
    }
    return loc || null;
  }

  /* --- SAVE SHARED STATE (Per-Song Delta Push to Firebase + Local IndexedDB!) --- */
  async function saveSharedState(stateObj, opts = {}) {
    const now = Date.now();
    stateObj.rev = now;
    stateObj.members = members;
    lastCloudRev = now;

    // 1. Always save slim main state to IndexedDB (excluding history & snapshots!)
    const slimLocal = {
      version: 6,
      rev: stateObj.rev,
      orderRev: stateObj.orderRev || now,
      membersRev: stateObj.membersRev || now,
      members: members,
      songs: toArr(stateObj.songs),
      tagOrders: stateObj.tagOrders || {},
      deletedSongs: stateObj.deletedSongs || {}
    };
    await idbPut(STORE_DATA, "main", slimLocal);

    // 2. Shared Folder sync (if connected)
    if (dirHandle) {
      try {
        const disk = await readFolderJson(["ritmo-db.json"]);
        const toWrite = (disk && (disk.rev || 0) > (opts.prevRev || 0) && !opts.forceOverwrite)
          ? mergeSharedStates(slimLocal, disk)
          : slimLocal;
        toWrite.rev = Date.now();
        lastCloudRev = toWrite.rev;
        await writeFolderJson(["ritmo-db.json"], { ...toWrite, history: [], snapshots: [] });
      } catch (e) { console.warn("Folder write error:", e); }
    }

    // 3. Optimized Per-Song Firebase Cloud Push!
    if (firebaseUrl) {
      try {
        const songList = toArr(stateObj.songs);
        const byId = new Map(songList.map(s => [s.id, s]));
        let dirtyIds = [];
        if (opts.forceFullSync || opts.forceOverwrite) {
          dirtyIds = songList.map(s => s.id);
        } else if (opts.dirtySongIds && opts.dirtySongIds.length) {
          dirtyIds = [...new Set(opts.dirtySongIds)].filter(id => byId.has(id));
        } else if (opts.activeSongId && byId.has(opts.activeSongId)) {
          dirtyIds = [opts.activeSongId];
        }

        // Check remote songRevs for conflict detection before pushing dirty songs
        let remoteRevs = {};
        if (dirtyIds.length && !opts.forceOverwrite) {
          const rr = await fbGet("v6/meta/songRevs.json");
          if (rr.ok && rr.data && typeof rr.data === "object") remoteRevs = rr.data;
        }

        const revPatch = {};
        for (const sid of dirtyIds) {
          let sg = byId.get(sid);
          if (!sg) continue;
          const remRev = remoteRevs[sid] || 0;
          const myKnown = knownSongRevs[sid] || 0;
          if (!opts.forceOverwrite && remRev > myKnown) {
            // Another user edited this exact song recently -> fetch & merge block-by-block!
            const rSong = await fbGet(`v6/songs/${encodeURIComponent(sid)}.json`);
            if (rSong.ok && rSong.data) {
              sg = mergeSingleSong(sg, rSong.data);
              const sIdx = stateObj.songs.findIndex(x => x.id === sid);
              if (sIdx >= 0) stateObj.songs[sIdx] = sg;
            }
          }
          const newSongRev = Date.now();
          sg.rev = newSongRev;
          const cloudSong = await extractAndCacheSongImages(sg);
          const putRes = await fbPut(`v6/songs/${encodeURIComponent(sid)}.json`, cloudSong);
          if (putRes.ok) {
            knownSongRevs[sid] = newSongRev;
            revPatch[sid] = newSongRev;
          }
        }

        if (Object.keys(revPatch).length) {
          await fbPatch("v6/meta/songRevs.json", revPatch);
        }

        // Handle deleted songs cleanly (delete node + tombstone + remove from songRevs)
        const delIds = toArr(opts.deletedSongIds);
        if (delIds.length) {
          const delRevPatch = {};
          for (const dId of delIds) {
            await fbDelete(`v6/songs/${encodeURIComponent(dId)}.json`);
            delete knownSongRevs[dId];
            delRevPatch[dId] = null;
          }
          await fbPatch("v6/meta/songRevs.json", delRevPatch);
        }

        // Push songOrder + tagOrders + deletedSongs when order/list/tags changed
        if (opts.orderDirty || opts.forceFullSync || opts.forceOverwrite || delIds.length || dirtyIds.some(id => !(id in remoteRevs))) {
          stateObj.orderRev = Date.now();
          knownOrderRev = stateObj.orderRev;
          await fbPut("v6/meta/songOrder.json", {
            rev: stateObj.orderRev,
            order: songList.map(s => s.id),
            tagOrders: stateObj.tagOrders || {},
            deletedSongs: stateObj.deletedSongs || {}
          });
        }

        // Push members only when members changed or full sync
        if (opts.membersDirty || opts.forceFullSync || opts.forceOverwrite) {
          stateObj.membersRev = Date.now();
          knownMembersRev = stateObj.membersRev;
          await fbPut("v6/meta/members.json", {
            rev: stateObj.membersRev,
            items: members
          });
        }

        // If forceOverwrite (e.g. Restore Snapshot / Replace JSON), prune orphaned songs in Firebase
        if (opts.forceOverwrite) {
          const allRemRevs = await fbGet("v6/meta/songRevs.json");
          if (allRemRevs.ok && allRemRevs.data && typeof allRemRevs.data === "object") {
            const prunePatch = {};
            for (const oldId of Object.keys(allRemRevs.data)) {
              if (!byId.has(oldId)) {
                await fbDelete(`v6/songs/${encodeURIComponent(oldId)}.json`);
                delete knownSongRevs[oldId];
                prunePatch[oldId] = null;
              }
            }
            if (Object.keys(prunePatch).length) await fbPatch("v6/meta/songRevs.json", prunePatch);
          }
        }
      } catch (e) {
        console.warn("Firebase save error:", e);
        lastSyncError = "Greška pri slanju na Firebase";
        notifySyncStatus();
      }
    }

    broadcast({ type: "state_updated", rev: stateObj.rev, userId: currentUserId, clientId });
    notifySyncStatus();
  }

  /* --- SHARED FOLDER HELPERS --- */
  function isFolderApiSupported() { return typeof window.showDirectoryPicker === "function"; }

  async function connectSharedFolder() {
    if (!isFolderApiSupported()) {
      throw new Error("Ovaj preglednik ne podržava izravno povezivanje mape (koristite Chrome/Edge na računalu ili Firebase Cloud Sync za tablet).");
    }
    const handle = await window.showDirectoryPicker({ mode: "readwrite", id: "ritmo-shared-folder" });
    dirHandle = handle;
    await idbPut(STORE_HANDLES, "sharedDir", handle);
    notifySyncStatus();
    return handle.name;
  }

  async function tryRestoreSharedFolder() {
    if (!isFolderApiSupported()) return false;
    const saved = await idbGet(STORE_HANDLES, "sharedDir");
    if (!saved) return false;
    try {
      const perm = await saved.queryPermission({ mode: "readwrite" });
      if (perm === "granted") {
        dirHandle = saved;
        notifySyncStatus();
        return true;
      }
      return false;
    } catch (e) { return false; }
  }

  async function disconnectSharedFolder() {
    dirHandle = null;
    await idbPut(STORE_HANDLES, "sharedDir", null);
    notifySyncStatus();
  }

  async function ensureSubDir(parts) {
    let cur = dirHandle;
    for (const p of parts) cur = await cur.getDirectoryHandle(p, { create: true });
    return cur;
  }

  async function readFolderJson(pathParts) {
    if (!dirHandle) return null;
    try {
      let cur = dirHandle;
      for (let i = 0; i < pathParts.length - 1; i++) cur = await cur.getDirectoryHandle(pathParts[i], { create: false });
      const fh = await cur.getFileHandle(pathParts[pathParts.length - 1], { create: false });
      const file = await fh.getFile();
      return JSON.parse(await file.text());
    } catch (e) { return null; }
  }

  async function writeFolderJson(pathParts, obj) {
    if (!dirHandle) return false;
    try {
      const dir = pathParts.length > 1 ? await ensureSubDir(pathParts.slice(0, -1)) : dirHandle;
      const fh = await dir.getFileHandle(pathParts[pathParts.length - 1], { create: true });
      const writable = await fh.createWritable();
      await writable.write(JSON.stringify(obj, null, 2));
      await writable.close();
      return true;
    } catch (e) { return false; }
  }

  function setFirebaseUrl(url) {
    firebaseUrl = (url || "").trim().replace(/\/+$/, "");
    lastSyncError = "";
    knownSongRevs = {};
    knownOrderRev = 0;
    knownMembersRev = 0;
    if (firebaseUrl) localStorage.setItem(FIREBASE_URL_KEY, firebaseUrl);
    else localStorage.removeItem(FIREBASE_URL_KEY);
    notifySyncStatus();
  }
  function getFirebaseUrl() { return firebaseUrl; }

  /* --- LIVE PRESENCE & BLOCK LOCKING --- */
  let myPresencePayload = null;

  async function publishPresence(info) {
    const user = getCurrentUser();
    if (!user) return;
    const payload = {
      userId: user.id,
      clientId,
      name: user.name,
      initials: user.initials,
      color: user.color,
      bg: user.bg,
      songId: info.songId || null,
      songTitle: info.songTitle || "",
      blockId: info.blockId || null,
      blockLabel: info.blockLabel || "",
      viewMode: info.viewMode || "edit",
      ts: Date.now()
    };
    myPresencePayload = payload;
    presenceMap.set(user.id + ":" + clientId, payload);

    broadcast({ type: "presence", payload });
    if (dirHandle) writeFolderJson(["presence", `presence_${user.id}.json`], payload).catch(() => {});
    if (firebaseUrl) {
      fetch(`${firebaseUrl}/presence/${encodeURIComponent(user.id)}.json`, {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      }).catch(() => {});
    }
    if (callbacks.onPresenceChange) callbacks.onPresenceChange(getActivePresenceList());
  }

  function clearMyPresence() {
    const user = getCurrentUser();
    if (!user) return;
    presenceMap.delete(user.id + ":" + clientId);
    broadcast({ type: "presence_leave", userId: user.id, clientId });
    if (dirHandle) writeFolderJson(["presence", `presence_${user.id}.json`], { userId: user.id, clientId, offline: true, ts: 0 }).catch(() => {});
    if (firebaseUrl) fetch(`${firebaseUrl}/presence/${encodeURIComponent(user.id)}.json`, { method: "DELETE" }).catch(() => {});
    myPresencePayload = null;
  }

  function prunePresence() {
    const now = Date.now();
    for (const [k, p] of presenceMap.entries()) {
      if (!p || p.offline || (now - (p.ts || 0)) > PRESENCE_TTL_MS) presenceMap.delete(k);
    }
  }

  function getActivePresenceList() {
    prunePresence();
    const byUser = new Map();
    for (const p of presenceMap.values()) {
      const prev = byUser.get(p.userId);
      if (!prev || (p.ts || 0) > (prev.ts || 0)) byUser.set(p.userId, p);
    }
    return [...byUser.values()].sort((a, b) => a.name.localeCompare(b.name, "hr"));
  }

  function getBlockLocker(songId, blockId) {
    prunePresence();
    const now = Date.now();
    for (const p of presenceMap.values()) {
      if (!p || p.offline || (now - (p.ts || 0)) > LOCK_TTL_MS) continue;
      if (p.songId === songId && p.blockId === blockId && p.viewMode === "edit") {
        if (p.userId !== currentUserId || p.clientId !== clientId) return p;
      }
    }
    return null;
  }

  function getSongViewers(songId) {
    return getActivePresenceList().filter(p => p.songId === songId && p.userId !== currentUserId);
  }

  function broadcast(msg) { try { if (bc) bc.postMessage(msg); } catch (e) {} }

  /* --- DELTA POLLING (Pauses when hidden/backgrounded, fetches ONLY changed songs!) --- */
  async function pollRemoteSources() {
    if (document.hidden) return; // Save bandwidth & battery when tab is in background!
    let presenceChanged = false;
    const now = Date.now();

    if (dirHandle) {
      try {
        for (const m of members) {
          if (m.id === currentUserId) continue;
          const p = await readFolderJson(["presence", `presence_${m.id}.json`]);
          if (p && !p.offline && (now - (p.ts || 0)) < PRESENCE_TTL_MS) {
            presenceMap.set(p.userId + ":" + (p.clientId || "folder"), p);
            presenceChanged = true;
          }
        }
        const fh = await dirHandle.getFileHandle("ritmo-db.json", { create: false }).catch(() => null);
        if (fh) {
          const f = await fh.getFile();
          if (f.lastModified > lastFolderMtime) {
            lastFolderMtime = f.lastModified;
            const parsed = JSON.parse(await f.text());
            if (parsed && (parsed.rev || 0) > lastCloudRev) {
              lastCloudRev = parsed.rev;
              setMembers(toArr(parsed.members));
              await idbPut(STORE_DATA, "main", parsed);
              if (callbacks.onRemoteState) callbacks.onRemoteState(parsed);
            }
          }
        }
      } catch (e) {}
    }

    if (firebaseUrl) {
      try {
        // 1. Poll lightweight presence + songRevs + orderRev + membersRev in parallel
        const [pRes, revsRes, ordRevRes, memRevRes] = await Promise.all([
          fbGet("presence.json"),
          fbGet("v6/meta/songRevs.json"),
          fbGet("v6/meta/songOrder/rev.json"),
          fbGet("v6/meta/members/rev.json")
        ]);

        if (pRes.ok && pRes.data && typeof pRes.data === "object") {
          Object.values(pRes.data).forEach(p => {
            if (p && p.userId && p.userId !== currentUserId && (now - (p.ts || 0)) < PRESENCE_TTL_MS) {
              presenceMap.set(p.userId + ":" + (p.clientId || "fb"), p);
              presenceChanged = true;
            }
          });
        }

        const delta = { updatedSongs: [], deletedSongIds: [], orderObj: null, membersObj: null };
        let hasDelta = false;

        if (revsRes.ok && revsRes.data && typeof revsRes.data === "object") {
          const remRevs = revsRes.data;
          const changedIds = Object.keys(remRevs).filter(id => (remRevs[id] || 0) > (knownSongRevs[id] || 0));
          const removedIds = Object.keys(knownSongRevs).filter(id => !(id in remRevs));

          if (changedIds.length) {
            await Promise.all(changedIds.map(async (id) => {
              const sr = await fbGet(`v6/songs/${encodeURIComponent(id)}.json`);
              if (sr.ok && sr.data) {
                delta.updatedSongs.push(sr.data);
                knownSongRevs[id] = remRevs[id];
              }
            }));
            hasDelta = delta.updatedSongs.length > 0;
          }
          if (removedIds.length) {
            removedIds.forEach(id => {
              delete knownSongRevs[id];
              delta.deletedSongIds.push(id);
            });
            hasDelta = true;
          }
        }

        if (ordRevRes.ok && typeof ordRevRes.data === "number" && ordRevRes.data > knownOrderRev) {
          const fullOrd = await fbGet("v6/meta/songOrder.json");
          if (fullOrd.ok && fullOrd.data) {
            knownOrderRev = fullOrd.data.rev || ordRevRes.data;
            delta.orderObj = fullOrd.data;
            hasDelta = true;
          }
        }

        if (memRevRes.ok && typeof memRevRes.data === "number" && memRevRes.data > knownMembersRev) {
          const fullMem = await fbGet("v6/meta/members.json");
          if (fullMem.ok && fullMem.data) {
            knownMembersRev = fullMem.data.rev || memRevRes.data;
            setMembers(toArr(fullMem.data.items));
            delta.membersObj = fullMem.data;
            hasDelta = true;
          }
        }

        if (hasDelta && callbacks.onRemoteDelta) {
          callbacks.onRemoteDelta(delta);
        }
      } catch (e) {}
    }

    prunePresence();
    if (presenceChanged && callbacks.onPresenceChange) callbacks.onPresenceChange(getActivePresenceList());
  }

  function getSyncStatus() {
    if (firebaseUrl) {
      if (lastSyncError) return { mode: "firebase", label: "⚠ Firebase (Offline/Greška)", detail: lastSyncError };
      return { mode: "firebase", label: "☁ Live Cloud v6 (po pjesmi)", detail: firebaseUrl };
    }
    if (dirHandle) return { mode: "folder", label: `📁 Mapa: ${dirHandle.name}`, detail: "Sinkronizirana lokalna mapa" };
    return { mode: "local", label: "💻 Lokalno + više kartica", detail: "IndexedDB + BroadcastChannel" };
  }

  function notifySyncStatus() { if (callbacks.onSyncStatus) callbacks.onSyncStatus(getSyncStatus()); }

  function init(cbs) {
    callbacks = { ...callbacks, ...cbs };
    if (typeof BroadcastChannel !== "undefined") {
      bc = new BroadcastChannel("ritmo_collab_v4");
      bc.onmessage = async (ev) => {
        const msg = ev.data || {};
        if (msg.clientId === clientId) return;
        if (msg.type === "presence" && msg.payload) {
          presenceMap.set(msg.payload.userId + ":" + msg.payload.clientId, msg.payload);
          if (callbacks.onPresenceChange) callbacks.onPresenceChange(getActivePresenceList());
        } else if (msg.type === "presence_leave") {
          presenceMap.delete(msg.userId + ":" + msg.clientId);
          if (callbacks.onPresenceChange) callbacks.onPresenceChange(getActivePresenceList());
        } else if (msg.type === "presence_ping") {
          if (myPresencePayload) broadcast({ type: "presence", payload: { ...myPresencePayload, ts: Date.now() } });
        } else if (msg.type === "state_updated") {
          const latest = await idbGet(STORE_DATA, "main");
          if (latest && callbacks.onRemoteState) callbacks.onRemoteState(latest);
        }
      };
      broadcast({ type: "presence_ping", clientId });
    }

    clearInterval(heartbeatTimer);
    heartbeatTimer = setInterval(() => {
      if (!document.hidden && myPresencePayload && currentUserId) publishPresence(myPresencePayload);
    }, 5500);

    clearInterval(pollTimer);
    pollTimer = setInterval(pollRemoteSources, 3500);

    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) {
        if (myPresencePayload && currentUserId) publishPresence(myPresencePayload);
        pollRemoteSources();
      }
    });

    window.addEventListener("beforeunload", clearMyPresence);
  }

  return {
    toArr,
    getMembers,
    setMembers,
    createMemberObj,
    PALETTES,
    getMember,
    getCurrentUser,
    setCurrentUser,
    getDefaultPrefs,
    loadUserPrefs,
    saveUserPrefs,
    loadSharedState,
    saveSharedState,
    mergeSingleSong,
    mergeSharedStates,
    hydrateSongImages,
    pushHistoryEntry,
    fetchRemoteHistory,
    saveSnapshot,
    fetchSnapshotList,
    fetchSnapshotFull,
    isFolderApiSupported,
    connectSharedFolder,
    tryRestoreSharedFolder,
    disconnectSharedFolder,
    setFirebaseUrl,
    getFirebaseUrl,
    publishPresence,
    clearMyPresence,
    getActivePresenceList,
    getBlockLocker,
    getSongViewers,
    getSyncStatus,
    init
  };
})();
