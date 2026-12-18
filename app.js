/* ============================================================================
   RITMO GAŽA v1 — Mobile Gig App Connected Live to RITMO Firebase
   ============================================================================ */

const PREFS_KEY = "ritmo_gaza_prefs_v1";

const PALETTES = {
  ritmo:   { name: "RITMO Crvena", accent: "#da3039", dark: "#b2272e" },
  ocean:   { name: "Modra",        accent: "#2563eb", dark: "#1d4ed8" },
  emerald: { name: "Smaragdna",    accent: "#059669", dark: "#047857" },
  amber:   { name: "Jantar",       accent: "#d97706", dark: "#b45309" },
  violet:  { name: "Ljubičasta",   accent: "#7c3aed", dark: "#6d28d9" }
};

// 5 slow auto-scroll speeds (px/sec) tuned for ~3 minute songs
const AUTOSCROLL_SPEEDS = [4.2, 7.5, 11.5, 16.5, 22.5];

const DEFAULT_PREFS = {
  theme: "light",
  palette: "ritmo",
  customAccent: "#da3039",
  zoom: 100,
  showChords: true,
  showNotes: true,
  showColors: true,
  compact: false,
  autoScrollSpeed: 2,
  metroBpm: 110,
  metroVol: 85,
  activeLiveSetId: ""
};

const state = {
  songs: [],
  songById: new Map(),
  songOrder: [],
  tagOrders: {},
  liveSets: {}, // { [id]: { id, name, songIds:[], updatedAt, deleted } }
  activeTab: "repertoar",
  activeTag: "__ALL__",
  searchQuery: "",
  activeLiveSetId: "",
  // Song view context
  svOpen: false,
  svSongId: null,
  svListIds: [],
  svTranspose: 0,
  svPopoverOpen: false
};

let prefs = loadPrefs();
let wakeLock = null;
let autoScrollOn = false;
let autoScrollRaf = null;
let autoScrollLastTs = 0;
let autoScrollFrac = 0;
let toastTimer = null;
let toastAction = null;
let metroMode = null; // "song" | "settings" | null

// Drag & Drop state (strictly cleaned up on any cancel/switch!)
let dragState = null;

/* ============================================================================
   HELPERS & PREFS
   ============================================================================ */
function uid(prefix = "id") {
  return prefix + "_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7);
}

function esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escJs(s) {
  return esc(String(s == null ? "" : s).replace(/\\/g, "\\\\").replace(/'/g, "\\'"));
}

function isSafeHttpUrl(u) {
  return /^https?:\/\/[^\s]+$/i.test(String(u || "").trim());
}

function hexToRgb(hex) {
  const m = String(hex || "#da3039").replace("#", "").match(/^([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [218, 48, 57];
}

function darkenHex(hex, factor = 0.82) {
  const [r, g, b] = hexToRgb(hex);
  const h = (v) => Math.max(0, Math.min(255, Math.round(v * factor))).toString(16).padStart(2, "0");
  return `#${h(r)}${h(g)}${h(b)}`;
}

function loadPrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) || "{}");
    return { ...DEFAULT_PREFS, ...raw };
  } catch (e) {
    return { ...DEFAULT_PREFS };
  }
}

function savePrefs() {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch (e) {}
}

function applyAppearance() {
  const isDark = prefs.theme === "dark";
  document.documentElement.setAttribute("data-theme", isDark ? "dark" : "light");

  // Dynamic iPhone/Android status bar theme-color
  const metaTc = document.getElementById("metaThemeColor");
  if (metaTc) metaTc.setAttribute("content", isDark ? "#151b26" : "#ffffff");

  let accent = "#da3039";
  let dark = "#b2272e";
  if (prefs.palette === "custom") {
    accent = prefs.customAccent || "#da3039";
    dark = darkenHex(accent, 0.82);
  } else if (PALETTES[prefs.palette]) {
    accent = PALETTES[prefs.palette].accent;
    dark = PALETTES[prefs.palette].dark;
  }
  const [r, g, b] = hexToRgb(accent);
  const root = document.documentElement.style;
  root.setProperty("--accent", accent);
  root.setProperty("--accent-dark", dark);
  root.setProperty("--accent-soft", isDark ? `rgba(${r},${g},${b},0.20)` : `rgba(${r},${g},${b},0.10)`);
  root.setProperty("--accent-border", isDark ? `rgba(${r},${g},${b},0.48)` : `rgba(${r},${g},${b},0.34)`);

  const z = Math.max(75, Math.min(150, Number(prefs.zoom) || 100));
  prefs.zoom = z;
  root.setProperty("--sv-zoom", String(z / 100));

  GazaAudio.setVolume((Number(prefs.metroVol) || 85) / 100);
}

/* ============================================================================
   EU (H/B) CHORD TRANSPOSER (FOR/REF SAFE)
   ============================================================================ */
const SHARP_SCALE = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "B", "H"];
const FLAT_SCALE  = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "B", "H"];
const NOTE_TO_SEMI = {
  C: 0, "C#": 1, Db: 1, D: 2, "D#": 3, Eb: 3, E: 4, F: 5,
  "F#": 6, Gb: 6, G: 7, "G#": 8, Ab: 8, A: 9,
  "A#": 10, B: 10, Bb: 10, H: 11
};
const PROTECTED_WORDS = new Set([
  "FOR", "REF", "REFREN", "UVOD", "INTRO", "SOLO", "BRIDGE", "STOP",
  "NC", "N.C.", "DUM", "END", "KRAJ", "OUTRO", "MOD", "MODULACIJA",
  "PRIJELAZ", "MEĐUIGRA", "MEDUIGRA", "STROFA", "KITICA", "PONOVI",
  "INSTRUMENTAL", "INSTRUMENTALNO", "AD", "LIB"
]);

function useFlatsForKey(keyStr) {
  const k = String(keyStr || "").trim();
  return /^(F|B|Bb|Eb|Ab|Db|Dm|Gm|Cm|Fm|Bm|Bbm|Ebm)$/.test(k);
}

function transposeRoot(rootStr, semis, prefFlat) {
  const idx = NOTE_TO_SEMI[rootStr];
  if (idx === undefined) return rootStr;
  const n = ((idx + semis) % 12 + 12) % 12;
  return (prefFlat ? FLAT_SCALE : SHARP_SCALE)[n];
}

function transposeSingleChord(token, semis, prefFlat) {
  if (!semis || !token) return token;
  const trimmed = token.trim();
  if (!trimmed || PROTECTED_WORDS.has(trimmed.toUpperCase())) return token;
  if (/^\d+X$/i.test(trimmed)) return token;

  // Match strict EU chord: Root (A-H + optional #/b) + quality + optional /Bass
  const m = trimmed.match(/^([A-H][#b]?)(m|maj|min|dim|aug|sus|add|\d|°|ø|\+|-)*(?:\/([A-H][#b]?))?$/);
  if (!m) return token;

  const root = m[1];
  const bass = m[3] || "";
  const slashIdx = trimmed.indexOf("/");
  const quality = slashIdx >= 0 ? trimmed.slice(root.length, slashIdx) : trimmed.slice(root.length);
  const newRoot = transposeRoot(root, semis, prefFlat);
  const newBass = bass ? "/" + transposeRoot(bass, semis, prefFlat) : "";
  return newRoot + quality + newBass;
}

function transposeChordString(str, semis, prefFlat) {
  if (!semis || !str) return str || "";
  return String(str).replace(/([A-Za-zČĆŽŠĐčćžšđ0-9#b/+.°ø-]+)/g, (tok) => {
    return transposeSingleChord(tok, semis, prefFlat);
  });
}

function getEffectiveKey(song, offset) {
  const base = String((song && song.key) || "C").trim();
  if (!offset) return base;
  const m = base.match(/^([A-H][#b]?)(m?)$/);
  if (!m) return base;
  const prefFlat = useFlatsForKey(base);
  const candidate = transposeRoot(m[1], offset, prefFlat) + m[2];
  return candidate;
}

/* ============================================================================
   DATA ACCESSORS (TAGS & LIVE SETS)
   ============================================================================ */
function rebuildSongIndex() {
  state.songById = new Map();
  state.songs.forEach((s) => state.songById.set(s.id, s));
}

function getAllTags() {
  const counts = new Map();
  state.songs.forEach((s) => {
    (s.tags || []).forEach((t) => {
      counts.set(t, (counts.get(t) || 0) + 1);
    });
  });
  return Array.from(counts.entries()).sort((a, b) => a[0].localeCompare(b[0], "hr"));
}

function getFilteredRepertoarSongs() {
  let list = state.songs;
  if (state.activeTag !== "__ALL__") {
    const tagSongs = list.filter((s) => (s.tags || []).includes(state.activeTag));
    // Respect RITMO's tagOrders if present
    const tOrder = GazaSync.toArr(state.tagOrders && state.tagOrders[state.activeTag]);
    if (tOrder.length) {
      const map = new Map(tagSongs.map((s) => [s.id, s]));
      const ordered = [];
      const seen = new Set();
      tOrder.forEach((id) => {
        if (map.has(id) && !seen.has(id)) { ordered.push(map.get(id)); seen.add(id); }
      });
      tagSongs.forEach((s) => { if (!seen.has(s.id)) ordered.push(s); });
      list = ordered;
    } else {
      list = tagSongs;
    }
  }
  const q = state.searchQuery.trim().toLowerCase();
  if (!q) return list;
  const words = q.split(/\s+/).filter(Boolean);
  return list.filter((s) => {
    const hay = s._search || `${s.title} ${s.artist}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

function getActiveLiveSets() {
  return Object.values(state.liveSets || {})
    .filter((st) => st && st.id && !st.deleted)
    .sort((a, b) => (Number(a.createdAt || 0) - Number(b.createdAt || 0)) || String(a.name).localeCompare(String(b.name), "hr"));
}

function getSelectedLiveSet() {
  const sets = getActiveLiveSets();
  if (!sets.length) {
    state.activeLiveSetId = "";
    return null;
  }
  const found = sets.find((s) => s.id === state.activeLiveSetId);
  if (found) return found;
  state.activeLiveSetId = sets[0].id;
  prefs.activeLiveSetId = sets[0].id;
  savePrefs();
  return sets[0];
}

function getLiveSetCountForSong(songId) {
  let c = 0;
  getActiveLiveSets().forEach((st) => {
    if ((st.songIds || []).includes(songId)) c++;
  });
  return c;
}

/* ============================================================================
   TAB SWITCHING & SWIPE (ONLY BETWEEN REPERTOAR <-> SETOVI!)
   ============================================================================ */
function switchTab(tab) {
  cleanupDrag();
  state.activeTab = tab;
  document.querySelectorAll(".tab-pane").forEach((p) => {
    p.classList.toggle("active", p.dataset.tab === tab);
  });
  document.querySelectorAll(".nav-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === tab);
  });
  if (tab === "repertoar") renderRepertoar();
  else if (tab === "setovi") renderSetovi();
  else if (tab === "postavke") renderSettings();
}

function initTabSwipe() {
  const vp = document.getElementById("tabViewport");
  let sx = 0, sy = 0, tracking = false;

  vp.addEventListener("touchstart", (e) => {
    if (dragState || state.svOpen || state.activeTab === "postavke") return;
    if (e.touches.length !== 1) return;
    // Ignore horizontal scrolls on tag/set strips or drag handles
    if (e.target.closest(".tag-strip, .sets-chips-scroll, .drag-handle, input")) return;
    sx = e.touches[0].clientX;
    sy = e.touches[0].clientY;
    tracking = true;
  }, { passive: true });

  vp.addEventListener("touchend", (e) => {
    if (!tracking || dragState || state.svOpen) return;
    tracking = false;
    const t = e.changedTouches[0];
    const dx = t.clientX - sx;
    const dy = t.clientY - sy;
    if (Math.abs(dx) < 64 || Math.abs(dx) < Math.abs(dy) * 1.4) return;
    // Swipe strictly between Repertoar <-> Setovi (Postavke is tap-only!)
    if (state.activeTab === "repertoar" && dx < 0) {
      switchTab("setovi");
    } else if (state.activeTab === "setovi" && dx > 0) {
      switchTab("repertoar");
    }
  }, { passive: true });
}

/* ============================================================================
   RENDER: TAB 1 — REPERTOAR (RITMO TAGS)
   ============================================================================ */
function renderRepertoar() {
  const tags = getAllTags();
  const strip = document.getElementById("tagStrip");
  if (state.activeTag !== "__ALL__" && !tags.some(([t]) => t === state.activeTag)) {
    state.activeTag = "__ALL__";
  }

  let th = `<button class="tag-pill ${state.activeTag === "__ALL__" ? "active" : ""}" onclick="setActiveTag('__ALL__')">
    Sve <span class="pill-cnt">(${state.songs.length})</span>
  </button>`;
  tags.forEach(([t, cnt]) => {
    th += `<button class="tag-pill ${state.activeTag === t ? "active" : ""}" onclick="setActiveTag('${escJs(t)}')">
      ${esc(t)} <span class="pill-cnt">(${cnt})</span>
    </button>`;
  });
  strip.innerHTML = th;

  const listEl = document.getElementById("repertoarList");
  const filtered = getFilteredRepertoarSongs();
  const q = state.searchQuery.trim();

  if (!state.songs.length) {
    const connected = !!GazaSync.getFirebaseUrl();
    listEl.innerHTML = `
      <div class="empty-box">
        <h4>${connected ? "Čekam pjesme iz RITMO-a…" : "Aplikacija nije povezana"}</h4>
        <p>${connected
          ? "Dodirni Osvježi ili provjeri da su pjesme spremljene u RITMO-u na Firebase."
          : "Poveži svoj privatni RITMO Firebase URL u Postavkama kako bi se automatski učitao repertoar."}</p>
        <button class="btn btn-primary btn-sm" onclick="${connected ? "manualSyncRefresh()" : "switchTab('postavke')"}">
          ${connected ? "🔄 Osvježi sada" : "⚙ Otvori Postavke"}
        </button>
      </div>`;
    return;
  }

  if (!filtered.length) {
    const chordifyUrl = `https://chordify.net/search/${encodeURIComponent(q)}`;
    const googleUrl = `https://www.google.com/search?q=${encodeURIComponent(q + " akordi tekst")}`;
    listEl.innerHTML = `
      <div class="empty-box">
        <h4>Nema pronađenih pjesama</h4>
        <p>${q ? `Pjesma „<b>${esc(q)}</b>” trenutno nije u RITMO repertoaru.` : "Nema pjesama u ovom tagu."}</p>
        ${q ? `
          <a class="btn btn-primary btn-sm" style="width:100%;text-decoration:none;" href="${chordifyUrl}" target="_blank" rel="noopener noreferrer">
            🎸 Traži „${esc(q)}” na Chordifyju
          </a>
          <a class="btn btn-sm" style="width:100%;text-decoration:none;" href="${googleUrl}" target="_blank" rel="noopener noreferrer">
            🔍 Traži tekst i akorde na Googleu
          </a>
        ` : ""}
      </div>`;
    return;
  }

  const ids = filtered.map((s) => s.id);
  let html = filtered.map((s) => {
    const inSets = getLiveSetCountForSong(s.id);
    const setBtnCls = inSets > 0 ? "song-card-setbtn in-set" : "song-card-setbtn";
    const setBtnTxt = inSets > 0 ? `Setovi (${inSets})` : "＋ Set";
    const tagsHtml = (s.tags || []).slice(0, 3).map((t) => `<span class="tag-mini">${esc(t)}</span>`).join("");
    return `
      <div class="song-card" onclick="openSongFromRepertoar('${escJs(s.id)}')">
        <div class="song-card-main">
          <div class="song-card-title">${esc(s.title)}</div>
          <div class="song-card-meta">
            ${s.artist ? `<span>${esc(s.artist)}</span>` : ""}
            ${s.key ? `<span class="key-chip">${esc(s.key)}</span>` : ""}
            ${s.bpm ? `<span>${esc(s.bpm)} BPM</span>` : ""}
            ${tagsHtml}
          </div>
        </div>
        <button class="${setBtnCls}" onclick="event.stopPropagation();openAssignSetsModal('${escJs(s.id)}')">${setBtnTxt}</button>
      </div>`;
  }).join("");

  if (q) {
    const chordifyUrl = `https://chordify.net/search/${encodeURIComponent(q)}`;
    html += `
      <div class="chordify-card">
        <div class="chordify-card-title">Tražiš drugu verziju ili pjesmu izvan repertoara?</div>
        <a class="btn btn-sm" style="text-decoration:none;" href="${chordifyUrl}" target="_blank" rel="noopener noreferrer">
          🎸 Traži „${esc(q)}” na Chordifyju
        </a>
      </div>`;
  }

  listEl.innerHTML = html;
  state._lastRepertoarIds = ids;
}

function setActiveTag(tag) {
  state.activeTag = tag;
  renderRepertoar();
  document.getElementById("repertoarScroll").scrollTop = 0;
}

function clearSearch() {
  state.searchQuery = "";
  const inp = document.getElementById("searchInput");
  inp.value = "";
  document.getElementById("searchClearBtn").style.display = "none";
  renderRepertoar();
}

function openSongFromRepertoar(songId) {
  const ids = (state._lastRepertoarIds && state._lastRepertoarIds.includes(songId))
    ? state._lastRepertoarIds
    : getFilteredRepertoarSongs().map((s) => s.id);
  openSongView(songId, ids);
}

/* ============================================================================
   RENDER: TAB 2 — LIVE SETOVI (AUTO-SYNCED ACROSS ALL BAND DEVICES)
   ============================================================================ */
function renderSetovi() {
  const sets = getActiveLiveSets();
  const activeSet = getSelectedLiveSet();
  const strip = document.getElementById("liveSetsStrip");
  const actionBar = document.getElementById("activeSetBar");
  const listEl = document.getElementById("liveSetSongsList");

  strip.innerHTML = sets.map((st) => {
    const validCount = (st.songIds || []).filter((id) => state.songById.has(id)).length;
    return `<button class="tag-pill ${activeSet && activeSet.id === st.id ? "active" : ""}" onclick="selectLiveSet('${escJs(st.id)}')">
      ${esc(st.name)} <span class="pill-cnt">(${validCount})</span>
    </button>`;
  }).join("");

  if (!activeSet) {
    actionBar.style.display = "none";
    listEl.innerHTML = `
      <div class="empty-box">
        <h4>Još nema živih setova</h4>
        <p>Napravi set za probu ili svirku (prazan ili iz bilo kojeg RITMO taga) — automatski se sinkronizira cijelom bendu.</p>
        <button class="btn btn-primary btn-sm" onclick="openCreateSetModal()">＋ Napravi prvi set</button>
      </div>`;
    return;
  }

  actionBar.style.display = "flex";
  const stStatus = GazaSync.getStatus();
  const badge = document.getElementById("setLiveBadge");
  if (stStatus.state === "live") {
    badge.textContent = "☁ Live bend";
    badge.classList.remove("offline");
  } else {
    badge.textContent = "💾 Lokalno";
    badge.classList.add("offline");
  }

  const validSongs = (activeSet.songIds || []).map((id) => state.songById.get(id)).filter(Boolean);
  document.getElementById("activeSetCount").textContent = `${validSongs.length} ${validSongs.length === 1 ? "pjesma" : "pjesama"}`;

  if (!validSongs.length) {
    listEl.innerHTML = `
      <div class="empty-box">
        <h4>Set „${esc(activeSet.name)}” je prazan</h4>
        <p>Dodaj pjesme iz Repertoara, kopiraj cijeli tag ili izgovori glasovnu naredbu (🎤 Glas).</p>
        <div class="btn-row" style="width:100%;">
          <button class="btn btn-primary btn-sm" onclick="openAddSongToSetModal()">＋ Dodaj pjesme</button>
          <button class="btn btn-sm" onclick="openVoiceModal()">🎤 Glas</button>
        </div>
      </div>`;
    return;
  }

  listEl.innerHTML = validSongs.map((s, idx) => `
    <div class="song-card set-song-card" data-song-id="${esc(s.id)}" data-idx="${idx}" onclick="openSongFromLiveSet('${escJs(s.id)}')">
      <span class="drag-handle" data-drag-idx="${idx}" onclick="event.stopPropagation()" title="Povuci za preslagivanje">☰</span>
      <span class="set-num">${idx + 1}.</span>
      <div class="song-card-main">
        <div class="song-card-title">${esc(s.title)}</div>
        <div class="song-card-meta">
          ${s.artist ? `<span>${esc(s.artist)}</span>` : ""}
          ${s.key ? `<span class="key-chip">${esc(s.key)}</span>` : ""}
          ${s.bpm ? `<span>${esc(s.bpm)} BPM</span>` : ""}
        </div>
      </div>
      <button class="set-del-btn" onclick="event.stopPropagation();removeSongFromActiveSet(${idx})" aria-label="Ukloni iz seta" title="Ukloni iz seta">✕</button>
    </div>
  `).join("");

  bindSetDragHandles();
}

function selectLiveSet(setId) {
  cleanupDrag();
  state.activeLiveSetId = setId;
  prefs.activeLiveSetId = setId;
  savePrefs();
  renderSetovi();
}

function openSongFromLiveSet(songId) {
  const st = getSelectedLiveSet();
  if (!st) return;
  const ids = (st.songIds || []).filter((id) => state.songById.has(id));
  openSongView(songId, ids);
}

async function saveAndSyncLiveSet(setObj) {
  state.liveSets[setObj.id] = setObj;
  renderSetovi();
  if (state.activeTab === "repertoar") renderRepertoar();
  await GazaSync.pushLiveSet(setObj, state.liveSets);
}

function removeSongFromActiveSet(idx) {
  const st = getSelectedLiveSet();
  if (!st || idx < 0 || idx >= st.songIds.length) return;
  const removedId = st.songIds[idx];
  const song = state.songById.get(removedId);
  const prevIds = [...st.songIds];

  st.songIds.splice(idx, 1);
  saveAndSyncLiveSet(st);

  showToast(`Uklonjeno: ${song ? song.title : "pjesma"}`, () => {
    st.songIds = prevIds;
    saveAndSyncLiveSet(st);
    showToast("Pjesma vraćena u set.");
  }, 4200);
}

/* ============================================================================
   TOUCH DRAG & DROP FOR LIVE SETS (FLOATING GHOST + rAF AUTO-SCROLL + CLEANUP)
   ============================================================================ */
function cleanupDrag() {
  if (!dragState) return;
  if (dragState.raf) cancelAnimationFrame(dragState.raf);
  if (dragState.ghost && dragState.ghost.parentNode) {
    dragState.ghost.parentNode.removeChild(dragState.ghost);
  }
  if (dragState.placeholderEl) {
    dragState.placeholderEl.classList.remove("drag-placeholder");
  }
  window.removeEventListener("touchmove", onDragMove);
  window.removeEventListener("touchend", onDragEnd);
  window.removeEventListener("touchcancel", onDragCancel);
  window.removeEventListener("mousemove", onDragMove);
  window.removeEventListener("mouseup", onDragEnd);
  dragState = null;
}

function bindSetDragHandles() {
  document.querySelectorAll("#liveSetSongsList .drag-handle").forEach((handle) => {
    handle.addEventListener("touchstart", startDragFromHandle, { passive: false });
    handle.addEventListener("mousedown", startDragFromHandle);
  });
}

function startDragFromHandle(e) {
  e.preventDefault();
  e.stopPropagation();
  cleanupDrag();

  const card = e.currentTarget.closest(".set-song-card");
  if (!card) return;
  const fromIdx = Number(card.dataset.idx);
  const pt = e.touches ? e.touches[0] : e;
  const rect = card.getBoundingClientRect();
  const scrollBox = document.getElementById("setoviScroll");

  const ghost = card.cloneNode(true);
  ghost.classList.add("drag-ghost");
  ghost.style.width = rect.width + "px";
  ghost.style.left = rect.left + "px";
  ghost.style.top = rect.top + "px";
  document.body.appendChild(ghost);

  card.classList.add("drag-placeholder");

  dragState = {
    fromIdx,
    currentIdx: fromIdx,
    offsetY: pt.clientY - rect.top,
    pointerY: pt.clientY,
    ghost,
    placeholderEl: card,
    scrollBox,
    raf: null
  };

  window.addEventListener("touchmove", onDragMove, { passive: false });
  window.addEventListener("touchend", onDragEnd);
  window.addEventListener("touchcancel", onDragCancel);
  window.addEventListener("mousemove", onDragMove);
  window.addEventListener("mouseup", onDragEnd);

  const tickScroll = () => {
    if (!dragState) return;
    const sb = dragState.scrollBox;
    const sbRect = sb.getBoundingClientRect();
    const edge = 68;
    let delta = 0;
    if (dragState.pointerY < sbRect.top + edge) {
      delta = -Math.max(3, Math.round(((sbRect.top + edge) - dragState.pointerY) / 5));
    } else if (dragState.pointerY > sbRect.bottom - edge) {
      delta = Math.max(3, Math.round((dragState.pointerY - (sbRect.bottom - edge)) / 5));
    }
    if (delta !== 0) {
      sb.scrollTop += delta;
      updateDragTargetIndex();
    }
    dragState.raf = requestAnimationFrame(tickScroll);
  };
  dragState.raf = requestAnimationFrame(tickScroll);
}

function onDragMove(e) {
  if (!dragState) return;
  e.preventDefault();
  const pt = e.touches ? e.touches[0] : e;
  dragState.pointerY = pt.clientY;
  dragState.ghost.style.top = (pt.clientY - dragState.offsetY) + "px";
  updateDragTargetIndex();
}

function updateDragTargetIndex() {
  if (!dragState) return;
  const list = document.getElementById("liveSetSongsList");
  const cards = Array.from(list.querySelectorAll(".set-song-card"));
  const y = dragState.pointerY;

  let targetIdx = dragState.currentIdx;
  for (let i = 0; i < cards.length; i++) {
    const r = cards[i].getBoundingClientRect();
    const mid = r.top + r.height / 2;
    if (y < mid) {
      targetIdx = i;
      break;
    }
    targetIdx = i;
  }

  if (targetIdx !== dragState.currentIdx) {
    const ph = dragState.placeholderEl;
    if (targetIdx < dragState.currentIdx) {
      list.insertBefore(ph, cards[targetIdx]);
    } else {
      list.insertBefore(ph, cards[targetIdx].nextSibling);
    }
    dragState.currentIdx = targetIdx;
    // Live re-number visible badges while dragging
    Array.from(list.querySelectorAll(".set-song-card .set-num")).forEach((el, i) => {
      el.textContent = (i + 1) + ".";
    });
  }
}

function onDragEnd() {
  if (!dragState) return;
  const st = getSelectedLiveSet();
  const list = document.getElementById("liveSetSongsList");
  const newOrder = Array.from(list.querySelectorAll(".set-song-card")).map((c) => c.dataset.songId);
  const changed = dragState.fromIdx !== dragState.currentIdx;
  cleanupDrag();

  if (st && changed && newOrder.length) {
    st.songIds = newOrder;
    saveAndSyncLiveSet(st);
  } else {
    renderSetovi();
  }
}

function onDragCancel() {
  cleanupDrag();
  renderSetovi();
}

/* ============================================================================
   SONG VIEW (1:1 RITMO GAŽA RENDERER + DISPLAY POPOVER + WAKE LOCK + SWIPE)
   ============================================================================ */
function openSongView(songId, contextListIds) {
  const song = state.songById.get(songId);
  if (!song) return;
  cleanupDrag();
  stopAutoScroll();
  if (metroMode === "song") stopAllMetronome();

  state.svOpen = true;
  state.svSongId = songId;
  state.svListIds = Array.isArray(contextListIds) && contextListIds.length ? contextListIds : [songId];
  state.svTranspose = 0;
  state.svPopoverOpen = false;
  document.getElementById("displayPopover").classList.remove("open");
  document.getElementById("svDisplayBtn").classList.remove("active");

  document.getElementById("songView").classList.add("open");
  renderSongView();
  document.getElementById("svScroll").scrollTop = 0;
  acquireWakeLock();
}

function closeSongView() {
  stopAutoScroll();
  if (metroMode === "song") stopAllMetronome();
  state.svOpen = false;
  state.svPopoverOpen = false;
  document.getElementById("displayPopover").classList.remove("open");
  document.getElementById("songView").classList.remove("open");
  releaseWakeLock();
}

function navigateSongCircular(delta) {
  if (!state.svOpen || state.svListIds.length <= 1) return;
  const idx = state.svListIds.indexOf(state.svSongId);
  const nextIdx = (idx + delta + state.svListIds.length) % state.svListIds.length;
  stopAutoScroll();
  if (metroMode === "song") stopAllMetronome();
  state.svSongId = state.svListIds[nextIdx];
  state.svTranspose = 0;
  renderSongView();
  document.getElementById("svScroll").scrollTop = 0;
}

function initSongSwipe() {
  const sc = document.getElementById("svScroll");
  let sx = 0, sy = 0, tracking = false;

  sc.addEventListener("touchstart", (e) => {
    if (!state.svOpen || e.touches.length !== 1) return;
    // Don't hijack horizontal scrolling of wide FOR/instrumental bars!
    if (e.target.closest(".inst-scroll-wrap")) return;
    sx = e.touches[0].clientX;
    sy = e.touches[0].clientY;
    tracking = true;
  }, { passive: true });

  sc.addEventListener("touchend", (e) => {
    if (!tracking || !state.svOpen) return;
    tracking = false;
    const t = e.changedTouches[0];
    const dx = t.clientX - sx;
    const dy = t.clientY - sy;
    if (Math.abs(dx) < 70 || Math.abs(dx) < Math.abs(dy) * 1.45) return;
    if (dx < 0) navigateSongCircular(1);
    else navigateSongCircular(-1);
  }, { passive: true });

  // Tap sheet closes display popover if open
  sc.addEventListener("click", () => {
    if (state.svPopoverOpen) toggleDisplayPopover(false);
  });
}

function changeSongTranspose(delta) {
  state.svTranspose = ((state.svTranspose + delta + 18) % 12) - 6;
  renderSongView();
}

function resetSongTranspose() {
  if (state.svTranspose === 0) return;
  state.svTranspose = 0;
  renderSongView();
}

function toggleDisplayPopover(forceVal) {
  const next = typeof forceVal === "boolean" ? forceVal : !state.svPopoverOpen;
  state.svPopoverOpen = next;
  document.getElementById("displayPopover").classList.toggle("open", next);
  document.getElementById("svDisplayBtn").classList.toggle("active", next);
  if (next) syncDisplayPopoverUI();
}

function syncDisplayPopoverUI() {
  document.getElementById("dpZoomVal").textContent = prefs.zoom + "%";
  document.getElementById("dpChipChords").classList.toggle("on", !!prefs.showChords);
  document.getElementById("dpChipNotes").classList.toggle("on", !!prefs.showNotes);
  document.getElementById("dpChipColors").classList.toggle("on", !!prefs.showColors);
  document.getElementById("dpChipCompact").classList.toggle("on", !!prefs.compact);
  document.getElementById("dpSpeedPills").innerHTML = [1, 2, 3, 4, 5].map((v) =>
    `<button class="dp-spd ${Number(prefs.autoScrollSpeed) === v ? "on" : ""}" onclick="setAutoScrollSpeed(${v})">${v}</button>`
  ).join("");
}

function changeZoom(delta) {
  prefs.zoom = Math.max(75, Math.min(150, (Number(prefs.zoom) || 100) + delta));
  savePrefs();
  applyAppearance();
  syncDisplayPopoverUI();
  const svz = document.getElementById("setZoomVal");
  if (svz) svz.textContent = prefs.zoom + "%";
}

function resetZoom() {
  prefs.zoom = 100;
  savePrefs();
  applyAppearance();
  syncDisplayPopoverUI();
  const svz = document.getElementById("setZoomVal");
  if (svz) svz.textContent = "100%";
}

function toggleDisplayFlag(flag, explicitBool) {
  const map = { chords: "showChords", notes: "showNotes", colors: "showColors", compact: "compact" };
  const key = map[flag];
  if (!key) return;
  prefs[key] = typeof explicitBool === "boolean" ? explicitBool : !prefs[key];
  savePrefs();
  syncDisplayPopoverUI();
  if (state.svOpen) renderSongView();
  if (state.activeTab === "postavke") renderSettings();
}

function formatModInterval(semis) {
  const n = Number(semis) || 0;
  const map = { 1: "+½ tona", 2: "+1 ton", 3: "+1½ tona", 4: "+2 tona", "-1": "−½ tona", "-2": "−1 ton", "-3": "−1½ tona", "-4": "−2 tona" };
  return map[n] || (n > 0 ? `+${n} polut.` : n < 0 ? `${n} polut.` : "");
}

function renderHighlightedSlice(text, startIdx, endIdx, highlights) {
  const slice = text.slice(startIdx, endIdx);
  if (!slice) return "";
  if (!prefs.showColors || !highlights || !highlights.length) return esc(slice);

  // Build per-character background color lookup for exact highlight preservation
  let html = "";
  let curColor = "";
  let buf = "";
  for (let i = startIdx; i < endIdx; i++) {
    let col = "";
    for (let h = 0; h < highlights.length; h++) {
      if (i >= highlights[h].start && i < highlights[h].end) {
        col = highlights[h].color || "#fef08a";
      }
    }
    if (col !== curColor) {
      if (buf) {
        html += curColor ? `<span class="cp-hl" style="background:${esc(curColor)};">${esc(buf)}</span>` : esc(buf);
        buf = "";
      }
      curColor = col;
    }
    buf += text[i];
  }
  if (buf) {
    html += curColor ? `<span class="cp-hl" style="background:${esc(curColor)};">${esc(buf)}</span>` : esc(buf);
  }
  return html;
}

function renderLyricLine(line, prefFlat) {
  const text = String(line.text || "");
  const chords = (line.chords || []).slice().sort((a, b) => a.pos - b.pos);
  const hls = line.highlights || [];
  const showChords = !!prefs.showChords;
  const hasVisibleChords = showChords && chords.length > 0;

  if (!hasVisibleChords) {
    const body = renderHighlightedSlice(text, 0, text.length, hls);
    const noteHtml = (prefs.showNotes && line.note) ? `<span class="cp-line-note-badge">${esc(line.note)}</span>` : "";
    return `<div class="cp-line no-chords"><span class="cp-lyric">${body || "&nbsp;"}</span>${noteHtml}</div>`;
  }

  // Group chords by character position (0 .. text.length)
  const posMap = new Map();
  chords.forEach((c) => {
    const p = Math.max(0, Math.min(text.length, Number(c.pos) || 0));
    if (!posMap.has(p)) posMap.set(p, []);
    posMap.get(p).push(c);
  });

  const breakPoints = Array.from(new Set([0, ...posMap.keys(), text.length])).sort((a, b) => a - b);
  let segsHtml = "";

  for (let i = 0; i < breakPoints.length; i++) {
    const p = breakPoints[i];
    const nextP = (i + 1 < breakPoints.length) ? breakPoints[i + 1] : text.length;
    const chHere = posMap.get(p) || [];
    const txtHtml = p < nextP ? renderHighlightedSlice(text, p, nextP, hls) : "";
    if (!chHere.length && !txtHtml) continue;

    const chordBadges = chHere.map((c) => {
      const disp = transposeChordString(c.chord, state.svTranspose, prefFlat);
      const qn = (prefs.showNotes && c.note) ? `<span class="cp-chord-note">${esc(c.note)}</span>` : "";
      return `<span class="cp-chord-chip">${esc(disp)}</span>${qn}`;
    }).join("");

    segsHtml += `<span class="cp-seg">
      <span class="cp-chord-slot">${chordBadges || "&nbsp;"}</span>
      <span class="cp-lyric">${txtHtml || (chHere.length ? "&nbsp;" : "")}</span>
    </span>`;
  }

  const lineNote = (prefs.showNotes && line.note) ? `<span class="cp-line-note-badge">${esc(line.note)}</span>` : "";
  return `<div class="cp-line">${segsHtml}${lineNote}</div>`;
}

function renderSongView() {
  const song = state.songById.get(state.svSongId);
  if (!song) return;

  const effKey = getEffectiveKey(song, state.svTranspose);
  const prefFlat = useFlatsForKey(effKey);
  const trBadge = state.svTranspose > 0 ? ` (+${state.svTranspose})` : state.svTranspose < 0 ? ` (${state.svTranspose})` : "";

  document.getElementById("svKeyPill").textContent = effKey + trBadge;

  const bpmNum = parseInt(song.bpm, 10) || 110;
  document.getElementById("svBpmText").textContent = String(bpmNum);
  document.getElementById("svBpmBtn").classList.toggle("playing", metroMode === "song" && GazaAudio.isRunning());

  const ytBtn = document.getElementById("svYtBtn");
  if (isSafeHttpUrl(song.yt)) {
    ytBtn.href = song.yt;
    ytBtn.style.display = "inline-flex";
  } else {
    ytBtn.style.display = "none";
  }

  const sheet = document.getElementById("svSheet");
  sheet.classList.toggle("compact", !!prefs.compact);

  let html = `
    <div class="sv-header">
      ${(song.tags || []).length ? `<div class="sv-tags">${song.tags.map((t) => `<span class="sv-tag-chip">${esc(t)}</span>`).join("")}</div>` : ""}
      <h1 class="sv-title">${esc(song.title)}</h1>
      <div class="sv-meta-line">
        ${song.artist ? `<strong>${esc(song.artist)}</strong>` : ""}
        ${song.meter ? `<span>• ${esc(song.meter)}</span>` : ""}
        ${song.bpm ? `<span>• ${esc(bpmNum)} BPM</span>` : ""}
      </div>
      ${(prefs.showNotes && song.notes) ? `<div class="sv-song-note">${esc(song.notes)}</div>` : ""}
    </div>
  `;

  (song.blocks || []).forEach((blk) => {
    if (blk.type === "lyric") {
      const isRef = /REF/i.test(blk.kind || blk.label || "");
      html += `<div class="pv-block ${isRef ? "is-refren" : ""}">
        <div class="pv-block-title">
          ${blk.repeat ? `<span class="pv-repeat-badge">${esc(blk.repeat)}</span>` : ""}
          <span>${esc(blk.label || blk.kind || "")}</span>
        </div>
        ${(prefs.showNotes && blk.note) ? `<div class="pv-block-note">${esc(blk.note)}</div>` : ""}
        <div class="pv-lines-col">
          ${(blk.lines || []).map((ln) => renderLyricLine(ln, prefFlat)).join("")}
        </div>
      </div>`;
    } else if (blk.type === "instrumental") {
      const bars = blk.bars || [];
      // Hide empty instrumental block if chords AND notes are both hidden
      if (!prefs.showChords && !(prefs.showNotes && blk.note)) {
        html += `<div class="pv-block">
          <div class="pv-block-title">
            ${blk.repeat ? `<span class="pv-repeat-badge">${esc(blk.repeat)}</span>` : ""}
            <span>${esc(blk.label || blk.kind || "FOR")}</span>
          </div>
        </div>`;
      } else {
        html += `<div class="pv-block">
          <div class="pv-block-title">
            ${blk.repeat ? `<span class="pv-repeat-badge">${esc(blk.repeat)}</span>` : ""}
            <span>${esc(blk.label || blk.kind || "FOR")}</span>
          </div>
          ${(prefs.showNotes && blk.note) ? `<div class="pv-block-note">${esc(blk.note)}</div>` : ""}
          ${(prefs.showChords && bars.length) ? `
            <div class="inst-scroll-wrap">
              <div class="inst-preview">
                ${bars.map((bar) => {
                  const cDisp = transposeChordString(bar.chord || "", state.svTranspose, prefFlat);
                  return `<div class="inst-bar-pv ${bar.repeatStart ? "rep-start" : ""} ${bar.repeatEnd ? "rep-end" : ""}">
                    ${bar.ending ? `<span class="inst-ending">${esc(bar.ending)}</span>` : ""}
                    <div class="inst-chord-txt">
                      <span>${esc(cDisp || "—")}</span>
                      ${(prefs.showNotes && bar.chordNote) ? `<span class="cp-chord-note">${esc(bar.chordNote)}</span>` : ""}
                    </div>
                  </div>`;
                }).join("")}
              </div>
            </div>` : ""}
        </div>`;
      }
    } else if (blk.type === "ref_link") {
      html += `<div class="pv-block" style="border-left-color:var(--accent);padding-top:2px;padding-bottom:2px;">
        <span class="pv-repeat-badge">${esc(blk.label || "PONOVI DIO")}</span>
        ${(prefs.showNotes && blk.detail) ? `<span style="margin-left:8px;font-weight:700;color:var(--text-muted);font-size:calc(13.5px * var(--sv-zoom));">${esc(blk.detail)}</span>` : ""}
      </div>`;
    } else if (blk.type === "modulation") {
      const tc = transposeChordString(blk.transitionChords || "", state.svTranspose, prefFlat);
      const iv = formatModInterval(blk.semitones);
      html += `<div class="pv-block" style="border-left-color:var(--accent);">
        <div class="mod-box">
          <span style="font-weight:900;color:var(--accent);">↗ ${esc(blk.label || "MODULACIJA")}</span>
          ${iv ? `<span class="mod-interval-badge">${esc(iv)}</span>` : ""}
          ${(prefs.showChords && tc) ? `<span class="mod-chord-badge">${esc(tc)}</span>` : ""}
          ${(prefs.showNotes && blk.transitionNote) ? `<span class="cp-chord-note">${esc(blk.transitionNote)}</span>` : ""}
        </div>
      </div>`;
    } else if (blk.type === "note") {
      if (prefs.showNotes && (blk.text || blk.label)) {
        html += `<div class="note-box">
          <div class="pv-block-title" style="margin-bottom:4px;">${esc(blk.label || "NAPOMENA")}</div>
          ${blk.text ? `<div class="note-box-body">${esc(blk.text)}</div>` : ""}
        </div>`;
      }
    }
  });

  sheet.innerHTML = html;
}

/* ============================================================================
   AUTO-SCROLL (5 SLOW SPEEDS) & SCREEN WAKE LOCK & METRONOME
   ============================================================================ */
function setAutoScrollSpeed(v) {
  prefs.autoScrollSpeed = Math.max(1, Math.min(5, Number(v) || 2));
  savePrefs();
  syncDisplayPopoverUI();
  const lbl = document.getElementById("setAutoScrollLabel");
  if (lbl) lbl.textContent = "Brzina " + prefs.autoScrollSpeed;
  const sl = document.getElementById("setAutoScrollSlider");
  if (sl) sl.value = String(prefs.autoScrollSpeed);
}

function toggleAutoScroll() {
  if (autoScrollOn) { stopAutoScroll(); return; }
  const sc = document.getElementById("svScroll");
  if (!sc) return;
  autoScrollOn = true;
  autoScrollLastTs = performance.now();
  autoScrollFrac = 0;
  document.getElementById("svScrollBtn").classList.add("active");

  const step = (ts) => {
    if (!autoScrollOn || !state.svOpen) return;
    const dt = Math.min(0.1, (ts - autoScrollLastTs) / 1000);
    autoScrollLastTs = ts;
    const spd = AUTOSCROLL_SPEEDS[(Number(prefs.autoScrollSpeed) || 2) - 1] || 7.5;
    autoScrollFrac += spd * dt;
    if (autoScrollFrac >= 1) {
      const px = Math.floor(autoScrollFrac);
      sc.scrollTop += px;
      autoScrollFrac -= px;
    }
    if (sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 2) {
      stopAutoScroll();
      return;
    }
    autoScrollRaf = requestAnimationFrame(step);
  };
  autoScrollRaf = requestAnimationFrame(step);
}

function stopAutoScroll() {
  autoScrollOn = false;
  if (autoScrollRaf) { cancelAnimationFrame(autoScrollRaf); autoScrollRaf = null; }
  const btn = document.getElementById("svScrollBtn");
  if (btn) btn.classList.remove("active");
}

async function acquireWakeLock() {
  try {
    if ("wakeLock" in navigator && !wakeLock) {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => { wakeLock = null; });
    }
  } catch (e) {}
}

function releaseWakeLock() {
  try { if (wakeLock) { wakeLock.release(); wakeLock = null; } } catch (e) {}
}

function stopAllMetronome() {
  GazaAudio.stop();
  metroMode = null;
  const svBtn = document.getElementById("svBpmBtn");
  if (svBtn) svBtn.classList.remove("playing");
  const stBtn = document.getElementById("settingsMetroBtn");
  if (stBtn) stBtn.textContent = "▶ Pokreni metronom";
  document.querySelectorAll("#settingsMetroDots .m-dot").forEach((d) => d.classList.remove("on"));
}

function toggleSongMetronome() {
  const song = state.songById.get(state.svSongId);
  if (!song) return;
  if (metroMode === "song" && GazaAudio.isRunning()) {
    stopAllMetronome();
    return;
  }
  stopAllMetronome();
  const bpm = parseInt(song.bpm, 10) || 110;
  metroMode = "song";
  document.getElementById("svBpmBtn").classList.add("playing");
  GazaAudio.start(bpm, song.meter || "4/4", (beat, total, active) => {
    const txt = document.getElementById("svBpmText");
    if (!txt) return;
    txt.textContent = active ? `${bpm} · ${beat + 1}/${total}` : String(bpm);
  });
}

function toggleSettingsMetronome() {
  if (metroMode === "settings" && GazaAudio.isRunning()) {
    stopAllMetronome();
    return;
  }
  stopAllMetronome();
  metroMode = "settings";
  document.getElementById("settingsMetroBtn").textContent = "⏹ Zaustavi metronom";
  GazaAudio.start(prefs.metroBpm || 110, "4/4", (beat, total, active) => {
    const dots = document.querySelectorAll("#settingsMetroDots .m-dot");
    dots.forEach((d, i) => {
      d.classList.toggle("accent-beat", i === 0);
      d.classList.toggle("on", active && i === beat % dots.length);
    });
  });
}

function setSettingsMetroBpm(val) {
  prefs.metroBpm = Math.max(40, Math.min(220, Number(val) || 110));
  savePrefs();
  document.getElementById("metroBpmDisplay").textContent = `${prefs.metroBpm} BPM`;
  document.getElementById("metroBpmSlider").value = String(prefs.metroBpm);
  if (metroMode === "settings" && GazaAudio.isRunning()) GazaAudio.setBpm(prefs.metroBpm);
}

function adjustSettingsMetroBpm(delta) {
  setSettingsMetroBpm((Number(prefs.metroBpm) || 110) + delta);
}

function setMetroVolume(val) {
  prefs.metroVol = Math.max(10, Math.min(100, Number(val) || 85));
  savePrefs();
  document.getElementById("metroVolVal").textContent = prefs.metroVol + "%";
  GazaAudio.setVolume(prefs.metroVol / 100);
}

/* ============================================================================
   TAB 3: SETTINGS & FIREBASE CONNECTION
   ============================================================================ */
function renderSettings() {
  const st = GazaSync.getStatus();
  const fbUrl = GazaSync.getFirebaseUrl();

  const pill = document.getElementById("settingsSyncPill");
  pill.textContent = st.state === "live" ? "☁ Povezano"
    : st.state === "syncing" ? "⏳ Sinkronizacija…"
    : st.state === "error" ? "⚠ Greška"
    : st.state === "offline" ? "📡 Offline"
    : "Nije spojeno";
  pill.className = "status-pill " + st.state;

  const tStr = st.lastSyncAt
    ? new Date(st.lastSyncAt).toLocaleTimeString("hr-HR", { hour: "2-digit", minute: "2-digit", second: "2-digit" })
    : "—";
  document.getElementById("settingsSyncMeta").textContent =
    `${st.message} • ${state.songs.length} pjesama • Zadnje: ${tStr}`;

  const fbInp = document.getElementById("fbUrlInput");
  if (document.activeElement !== fbInp) fbInp.value = fbUrl || "";
  document.getElementById("fbConnectedActions").style.display = fbUrl ? "flex" : "none";

  document.getElementById("setDarkToggle").checked = prefs.theme === "dark";
  document.getElementById("customColorPicker").value = prefs.customAccent || "#da3039";

  document.getElementById("paletteRow").innerHTML = Object.entries(PALETTES).map(([k, p]) => `
    <button class="pal-chip ${prefs.palette === k ? "active" : ""}" onclick="setPalette('${k}')">
      <span class="pal-swatch" style="background:${p.accent};"></span>
      <span>${esc(p.name)}</span>
    </button>
  `).join("");

  document.getElementById("setZoomVal").textContent = prefs.zoom + "%";
  document.getElementById("setShowChords").checked = !!prefs.showChords;
  document.getElementById("setShowNotes").checked = !!prefs.showNotes;
  document.getElementById("setShowColors").checked = !!prefs.showColors;
  document.getElementById("setCompact").checked = !!prefs.compact;

  document.getElementById("setAutoScrollLabel").textContent = "Brzina " + prefs.autoScrollSpeed;
  document.getElementById("setAutoScrollSlider").value = String(prefs.autoScrollSpeed);

  document.getElementById("metroBpmDisplay").textContent = `${prefs.metroBpm} BPM`;
  document.getElementById("metroBpmSlider").value = String(prefs.metroBpm);
  document.getElementById("metroVolVal").textContent = prefs.metroVol + "%";
  document.getElementById("metroVolSlider").value = String(prefs.metroVol);
}

function setTheme(mode) {
  prefs.theme = mode === "dark" ? "dark" : "light";
  savePrefs();
  applyAppearance();
}

function setPalette(key) {
  prefs.palette = key;
  savePrefs();
  applyAppearance();
  renderSettings();
}

function setCustomAccent(hex) {
  prefs.palette = "custom";
  prefs.customAccent = hex;
  savePrefs();
  applyAppearance();
  renderSettings();
}

async function onSaveFirebaseUrl() {
  const val = document.getElementById("fbUrlInput").value.trim();
  const res = await GazaSync.connectFirebaseUrl(val, state);
  if (!res.ok) {
    showToast(res.error || "Greška pri povezivanju na Firebase.");
  } else {
    showToast("☁ Povezano s RITMO bazom!");
  }
  renderSettings();
}

async function onboardConnect() {
  const inp = document.getElementById("onboardFbInput");
  const err = document.getElementById("onboardErr");
  err.textContent = "";
  const res = await GazaSync.connectFirebaseUrl(inp.value.trim(), state);
  if (!res.ok) {
    err.textContent = res.error || "Ne mogu se spojiti — provjeri Firebase URL i Rules.";
    return;
  }
  document.getElementById("onboardingOverlay").classList.remove("open");
  GazaSync.startPolling(() => state);
  showToast("☁ Povezano! Repertoar se učitava.");
  renderRepertoar();
}

async function manualSyncRefresh() {
  if (!GazaSync.getFirebaseUrl()) {
    switchTab("postavke");
    showToast("Prvo poveži Firebase URL u Postavkama.");
    return;
  }
  showToast("🔄 Osvježavam iz RITMO baze…");
  const r = await GazaSync.syncNow(state, { force: true, manual: true });
  if (r.ok) showToast(`✓ Ažurirano (${state.songs.length} pjesama).`);
  else if (r.status === 401 || r.status === 403) showToast(`⚠ Firebase greška pristupa (HTTP ${r.status}).`);
  else showToast("Offline — koristi se lokalna kopija.");
}

function copyPrivateInviteLink() {
  const link = GazaSync.buildPrivateInviteLink();
  if (!link) return;
  copyTextToClipboard(link, "🔗 Privatni link za bend kopiran! Pošalji ga isključivo u grupu benda.");
}

function confirmDisconnectFirebase() {
  openModal("Odspojiti RITMO bazu?", `
    <p style="margin:0;font-size:14px;color:var(--text-muted);line-height:1.45;">
      Aplikacija će prestati primati ažuriranja iz RITMO-a dok ponovno ne uneseš Firebase URL.
    </p>
  `, `
    <button class="btn btn-sm" onclick="closeModal()">Odustani</button>
    <button class="btn btn-sm btn-danger" onclick="doDisconnectFirebase()">Odspoji</button>
  `);
}

function doDisconnectFirebase() {
  GazaSync.disconnectFirebase();
  closeModal();
  renderSettings();
  showToast("Odspojeno od Firebasea.");
}

/* ============================================================================
   IN-APP MODALS (CREATE SET, ASSIGN SETS, ADD SONGS, SET MENU)
   ============================================================================ */
function openModal(title, bodyHtml, footHtml = "") {
  cleanupDrag();
  document.getElementById("modalTitle").textContent = title;
  document.getElementById("modalBody").innerHTML = bodyHtml;
  document.getElementById("modalFoot").innerHTML = footHtml;
  document.getElementById("appModal").classList.add("open");
}

function closeModal() {
  document.getElementById("appModal").classList.remove("open");
}

function openCreateSetModal() {
  const tags = getAllTags();
  const tagOpts = tags.map(([t, cnt]) =>
    `<button class="tag-pill" style="margin:2px;" onclick="document.getElementById('newSetCopyTag').value='${escJs(t)}';document.getElementById('newSetNameInput').value=document.getElementById('newSetNameInput').value||'${escJs(t)} (Live)';highlightCreateTagChip(this)">${esc(t)} (${cnt})</button>`
  ).join("");

  openModal("Novi živi set", `
    <label style="font-size:13px;font-weight:700;color:var(--text-muted);">Naziv seta (npr. Svatovi subota - 1. set):</label>
    <input id="newSetNameInput" class="modal-input" placeholder="Unesi naziv seta…" autocomplete="off">
    <input type="hidden" id="newSetCopyTag" value="">
    ${tags.length ? `
      <div style="margin-top:4px;">
        <div style="font-size:12.5px;font-weight:700;color:var(--text-muted);margin-bottom:6px;">Opcionalno — odmah napuni pjesmama iz RITMO taga:</div>
        <div id="createTagPicker" style="display:flex;flex-wrap:wrap;gap:4px;">
          <button class="tag-pill active" style="margin:2px;" onclick="document.getElementById('newSetCopyTag').value='';highlightCreateTagChip(this)">Prazan set</button>
          ${tagOpts}
        </div>
      </div>` : ""}
    <div style="font-size:12px;color:var(--text-muted);">☁ Set se automatski sinkronizira svim članovima benda.</div>
  `, `
    <button class="btn btn-sm" onclick="closeModal()">Odustani</button>
    <button class="btn btn-sm btn-primary" onclick="confirmCreateSet()">Kreiraj set</button>
  `);
  setTimeout(() => { const el = document.getElementById("newSetNameInput"); if (el) el.focus(); }, 60);
}

function highlightCreateTagChip(btn) {
  document.querySelectorAll("#createTagPicker .tag-pill").forEach((b) => b.classList.remove("active"));
  btn.classList.add("active");
}

function confirmCreateSet() {
  const name = (document.getElementById("newSetNameInput").value || "").trim();
  if (!name) { showToast("Upiši naziv seta."); return; }
  const copyTag = document.getElementById("newSetCopyTag").value || "";
  let songIds = [];
  if (copyTag) {
    const prevTag = state.activeTag;
    const prevQ = state.searchQuery;
    state.activeTag = copyTag;
    state.searchQuery = "";
    songIds = getFilteredRepertoarSongs().map((s) => s.id);
    state.activeTag = prevTag;
    state.searchQuery = prevQ;
  }

  const newSet = {
    id: uid("set"),
    name,
    songIds,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    deleted: false
  };
  state.activeLiveSetId = newSet.id;
  prefs.activeLiveSetId = newSet.id;
  savePrefs();
  closeModal();
  saveAndSyncLiveSet(newSet);
  showToast(`☁ Kreiran set „${name}” (${songIds.length} pjesama).`);
}

function openAssignSetsModal(songId) {
  const song = state.songById.get(songId);
  if (!song) return;
  const sets = getActiveLiveSets();
  if (!sets.length) {
    openModal("Dodaj u set", `
      <p style="margin:0;font-size:14px;color:var(--text-muted);">Trenutno nema kreiranih setova. Napravi novi živi set pa dodaj „<b>${esc(song.title)}</b>”.</p>
    `, `
      <button class="btn btn-sm" onclick="closeModal()">Zatvori</button>
      <button class="btn btn-sm btn-primary" onclick="closeModal();switchTab('setovi');openCreateSetModal()">＋ Novi set</button>
    `);
    return;
  }

  const rows = sets.map((st) => {
    const checked = (st.songIds || []).includes(songId);
    return `
      <div class="check-item ${checked ? "checked" : ""}" onclick="toggleSongInLiveSet('${escJs(st.id)}','${escJs(songId)}',this)">
        <div class="check-box">${checked ? "✓" : ""}</div>
        <div style="flex:1;min-width:0;">
          <div style="font-weight:800;font-size:14.5px;">${esc(st.name)}</div>
          <div style="font-size:12px;color:var(--text-muted);">${(st.songIds || []).length} pjesama</div>
        </div>
      </div>`;
  }).join("");

  openModal(`Setovi za: ${song.title}`, `<div class="check-list">${rows}</div>`, `
    <button class="btn btn-sm" onclick="closeModal();switchTab('setovi');openCreateSetModal()">＋ Novi set</button>
    <button class="btn btn-sm btn-primary" onclick="closeModal()">Gotovo</button>
  `);
}

function toggleSongInLiveSet(setId, songId, el) {
  const st = state.liveSets[setId];
  if (!st) return;
  const idx = st.songIds.indexOf(songId);
  const adding = idx < 0;
  if (adding) st.songIds.push(songId);
  else st.songIds.splice(idx, 1);

  el.classList.toggle("checked", adding);
  el.querySelector(".check-box").textContent = adding ? "✓" : "";
  saveAndSyncLiveSet(st);
  renderRepertoar();
}

function openAddSongToSetModal() {
  const st = getSelectedLiveSet();
  if (!st) return;
  openModal(`Dodaj pjesme u „${st.name}”`, `
    <input id="pickerSearch" class="modal-input" placeholder="Traži pjesmu po naslovu ili izvođaču…" oninput="renderSongPickerList()" autocomplete="off">
    <div id="songPickerList" class="check-list" style="margin-top:4px;"></div>
  `, `<button class="btn btn-sm btn-primary" onclick="closeModal()">Gotovo</button>`);
  renderSongPickerList();
}

function renderSongPickerList() {
  const st = getSelectedLiveSet();
  const host = document.getElementById("songPickerList");
  if (!st || !host) return;
  const q = (document.getElementById("pickerSearch").value || "").trim().toLowerCase();
  const list = state.songs.filter((s) => !q || (s._search || s.title.toLowerCase()).includes(q)).slice(0, 80);

  host.innerHTML = list.map((s) => {
    const checked = (st.songIds || []).includes(s.id);
    return `
      <div class="check-item ${checked ? "checked" : ""}" onclick="toggleSongInLiveSet('${escJs(st.id)}','${escJs(s.id)}',this)">
        <div class="check-box">${checked ? "✓" : ""}</div>
        <div style="flex:1;min-width:0;">
          <div style="font-weight:800;font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(s.title)}</div>
          <div style="font-size:11.5px;color:var(--text-muted);">${esc(s.artist || "")} ${s.key ? "· " + esc(s.key) : ""}</div>
        </div>
      </div>`;
  }).join("") || `<div style="text-align:center;color:var(--text-muted);padding:16px;">Nema rezultata.</div>`;
}

function openSetMenuModal() {
  const st = getSelectedLiveSet();
  if (!st) return;
  openModal(`Opcije seta: ${st.name}`, `
    <button class="btn" style="width:100%;justify-content:flex-start;" onclick="openRenameSetModal()">✎ Preimenuj set</button>
    <button class="btn" style="width:100%;justify-content:flex-start;" onclick="duplicateActiveSet()">⎘ Dupliciraj set</button>
    <button class="btn" style="width:100%;justify-content:flex-start;" onclick="shareActiveSetText();closeModal()">📤 Kopiraj tekst seta (WhatsApp)</button>
    <button class="btn btn-danger-outline" style="width:100%;justify-content:flex-start;" onclick="confirmDeleteActiveSet()">🗑 Obriši set za cijeli bend</button>
  `);
}

function openRenameSetModal() {
  const st = getSelectedLiveSet();
  if (!st) return;
  openModal("Preimenuj set", `
    <input id="renameSetInput" class="modal-input" value="${esc(st.name)}">
  `, `
    <button class="btn btn-sm" onclick="closeModal()">Odustani</button>
    <button class="btn btn-sm btn-primary" onclick="confirmRenameSet()">Spremi</button>
  `);
}

function confirmRenameSet() {
  const st = getSelectedLiveSet();
  const val = (document.getElementById("renameSetInput").value || "").trim();
  if (!st || !val) return;
  st.name = val;
  closeModal();
  saveAndSyncLiveSet(st);
  showToast(`Set preimenovan u „${val}”.`);
}

function duplicateActiveSet() {
  const st = getSelectedLiveSet();
  if (!st) return;
  const copy = {
    id: uid("set"),
    name: st.name + " (kopija)",
    songIds: [...(st.songIds || [])],
    createdAt: Date.now(),
    updatedAt: Date.now(),
    deleted: false
  };
  state.activeLiveSetId = copy.id;
  prefs.activeLiveSetId = copy.id;
  savePrefs();
  closeModal();
  saveAndSyncLiveSet(copy);
  showToast(`Kreirana kopija „${copy.name}”.`);
}

function confirmDeleteActiveSet() {
  const st = getSelectedLiveSet();
  if (!st) return;
  openModal("Obrisati set?", `
    <p style="margin:0;font-size:14px;color:var(--text-muted);line-height:1.45;">
      Set „<b>${esc(st.name)}</b>” bit će uklonjen s tvog mobitela i kod ostalih članova benda. Pjesme ostaju netaknute u RITMO Repertoaru.
    </p>
  `, `
    <button class="btn btn-sm" onclick="closeModal()">Odustani</button>
    <button class="btn btn-sm btn-danger" onclick="doDeleteActiveSet()">Obriši set</button>
  `);
}

function doDeleteActiveSet() {
  const st = getSelectedLiveSet();
  if (!st) return;
  st.deleted = true;
  st.songIds = [];
  closeModal();
  saveAndSyncLiveSet(st);
  showToast(`Set „${st.name}” obrisan.`);
}

function shareActiveSetText() {
  const st = getSelectedLiveSet();
  if (!st) return;
  const songs = (st.songIds || []).map((id) => state.songById.get(id)).filter(Boolean);
  const lines = [`*RITMO GAŽA — ${st.name}* (${songs.length})`, ""];
  songs.forEach((s, i) => {
    lines.push(`${i + 1}. ${s.title}${s.artist ? " — " + s.artist : ""}${s.key ? " [" + s.key + "]" : ""}`);
  });
  copyTextToClipboard(lines.join("\n"), "📤 Popis seta kopiran za WhatsApp!");
}

function copyTextToClipboard(text, successMsg) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(() => showToast(successMsg)).catch(() => fallbackCopy(text, successMsg));
  } else {
    fallbackCopy(text, successMsg);
  }
}

function fallbackCopy(text, successMsg) {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand("copy"); showToast(successMsg); } catch (e) { showToast("Kopiranje nije uspjelo."); }
  document.body.removeChild(ta);
}

/* ============================================================================
   VOICE COMMANDS UI & EXECUTION (CROATIAN, FUZZY MATCH, AUTO-STOP)
   ============================================================================ */
function openVoiceModal() {
  cleanupDrag();
  // Ensure there is at least one Live Set to target
  let sets = getActiveLiveSets();
  if (!sets.length) {
    const defSet = { id: uid("set"), name: "Svirka (Live)", songIds: [], createdAt: Date.now(), updatedAt: Date.now(), deleted: false };
    state.liveSets[defSet.id] = defSet;
    state.activeLiveSetId = defSet.id;
    prefs.activeLiveSetId = defSet.id;
    savePrefs();
    GazaSync.pushLiveSet(defSet, state.liveSets);
    sets = [defSet];
  }
  renderVoiceSetPills();
  document.getElementById("voiceTranscript").textContent = "";
  document.getElementById("voiceStatus").textContent = GazaVoice.isSupported()
    ? "Dodirni mikrofon i izgovori naredbu (mikrofon se sam gasi)."
    : "Preglednik ne podržava prepoznavanje govora (potreban HTTPS u Safari/Chromeu).";
  document.getElementById("voiceModal").classList.add("open");
}

function closeVoiceModal() {
  GazaVoice.stop();
  document.getElementById("voiceModal").classList.remove("open");
}

function renderVoiceSetPills() {
  const sets = getActiveLiveSets();
  const active = getSelectedLiveSet();
  document.getElementById("voiceSetPills").innerHTML = sets.map((st) => `
    <button class="tag-pill ${active && active.id === st.id ? "active" : ""}" onclick="selectLiveSet('${escJs(st.id)}');renderVoiceSetPills()">
      ${esc(st.name)} (${(st.songIds || []).length})
    </button>
  `).join("");
}

function toggleVoiceListening() {
  if (GazaVoice.isListening()) {
    GazaVoice.stop();
    return;
  }
  GazaVoice.start((finalText) => {
    executeVoiceCommand(finalText);
  });
}

function executeVoiceCommand(rawText) {
  const st = getSelectedLiveSet();
  if (!st) return;
  const cmd = GazaVoice.parseCommand(rawText);
  const statusEl = document.getElementById("voiceStatus");

  if (cmd.type === "unknown") {
    statusEl.textContent = `Nisam prepoznao naredbu: „${rawText}”`;
    return;
  }

  const song = GazaVoice.findBestSong(cmd.songQuery, state.songs);
  if (!song) {
    statusEl.textContent = `Pjesma „${cmd.songQuery}” nije pronađena u repertoaru.`;
    return;
  }

  const ids = [...(st.songIds || [])];
  const curIdx = ids.indexOf(song.id);
  let msg = "";

  if (cmd.type === "remove") {
    if (curIdx < 0) {
      statusEl.textContent = `„${song.title}” nije u setu „${st.name}”.`;
      return;
    }
    ids.splice(curIdx, 1);
    msg = `Izbacio „${song.title}” iz seta „${st.name}”.`;
  } else if (cmd.type === "add") {
    if (curIdx >= 0) ids.splice(curIdx, 1);
    ids.push(song.id);
    msg = `Dodao „${song.title}” na kraj seta „${st.name}”.`;
  } else if (cmd.type === "position") {
    if (curIdx >= 0) ids.splice(curIdx, 1);
    const targetIdx = Math.max(0, Math.min(ids.length, cmd.position - 1));
    ids.splice(targetIdx, 0, song.id);
    msg = `Ubaceno „${song.title}” na ${targetIdx + 1}. mjesto (${st.name}).`;
  } else if (cmd.type === "after" || cmd.type === "before") {
    const setSongs = ids.map((id) => state.songById.get(id)).filter(Boolean);
    const target = GazaVoice.findBestSong(cmd.targetQuery, setSongs);
    if (!target) {
      statusEl.textContent = `Ciljna pjesma „${cmd.targetQuery}” nije u setu „${st.name}”.`;
      return;
    }
    if (curIdx >= 0) ids.splice(curIdx, 1);
    let tIdx = ids.indexOf(target.id);
    if (cmd.type === "after") tIdx += 1;
    ids.splice(Math.max(0, tIdx), 0, song.id);
    msg = `Premješteno „${song.title}” ${cmd.type === "after" ? "poslije" : "prije"} „${target.title}”.`;
  } else if (cmd.type === "between") {
    const setSongs = ids.map((id) => state.songById.get(id)).filter(Boolean);
    const aSong = GazaVoice.findBestSong(cmd.aQuery, setSongs);
    const bSong = GazaVoice.findBestSong(cmd.bQuery, setSongs);
    if (!aSong || !bSong) {
      statusEl.textContent = `Nisam našao obje pjesme („${cmd.aQuery}” / „${cmd.bQuery}”) u setu „${st.name}”.`;
      return;
    }
    if (curIdx >= 0) ids.splice(curIdx, 1);
    const ai = ids.indexOf(aSong.id);
    const bi = ids.indexOf(bSong.id);
    const insertAt = Math.min(ai, bi) + 1;
    ids.splice(insertAt, 0, song.id);
    msg = `Ubaceno „${song.title}” između „${aSong.title}” i „${bSong.title}”.`;
  }

  st.songIds = ids;
  saveAndSyncLiveSet(st);
  renderVoiceSetPills();
  statusEl.textContent = "✓ " + msg;
  showToast("🎤 " + msg);
}

/* ============================================================================
   TOAST / UNDO SNACKBAR
   ============================================================================ */
function showToast(msg, undoFn = null, durationMs = 2800) {
  const bar = document.getElementById("toastBar");
  const txt = document.getElementById("toastMsg");
  const btn = document.getElementById("toastActionBtn");
  txt.textContent = msg;
  toastAction = undoFn;
  btn.style.display = undoFn ? "inline-flex" : "none";
  bar.classList.add("open");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    bar.classList.remove("open");
    toastAction = null;
  }, durationMs);
}

function triggerToastAction() {
  const fn = toastAction;
  toastAction = null;
  document.getElementById("toastBar").classList.remove("open");
  if (fn) fn();
}

/* ============================================================================
   BOOT & LIVE SYNC WIRING
   ============================================================================ */
function updateSyncIndicators(st) {
  const dot = document.getElementById("syncDot");
  if (dot) dot.className = "sync-dot " + st.state;
  if (state.activeTab === "postavke") renderSettings();
  if (state.activeTab === "setovi") {
    const b = document.getElementById("setLiveBadge");
    if (b) {
      b.textContent = st.state === "live" ? "☁ Live bend" : "💾 Lokalno";
      b.classList.toggle("offline", st.state !== "live");
    }
  }
}

async function boot() {
  applyAppearance();

  // Search input binding
  const sInp = document.getElementById("searchInput");
  sInp.addEventListener("input", () => {
    state.searchQuery = sInp.value;
    document.getElementById("searchClearBtn").style.display = sInp.value ? "block" : "none";
    renderRepertoar();
  });

  // Voice callbacks
  GazaVoice.setCallbacks({
    onStatus: (isOn, msg) => {
      const mBtn = document.getElementById("voiceMicBtn");
      const mLbl = document.getElementById("voiceMicLabel");
      const topBtn = document.getElementById("repVoiceBtn");
      if (mBtn) mBtn.classList.toggle("listening", isOn);
      if (mLbl) mLbl.textContent = isOn ? "Slušam… (dodirni za prekid)" : "Dodirni i izgovori naredbu";
      if (topBtn) topBtn.classList.toggle("listening", isOn);
      const stEl = document.getElementById("voiceStatus");
      if (stEl && msg) stEl.textContent = msg;
    },
    onTranscript: (txt) => {
      const tr = document.getElementById("voiceTranscript");
      if (tr) tr.textContent = txt ? `„${txt}”` : "";
    }
  });

  // Sync callbacks
  GazaSync.setListeners({
    onStatusChange: updateSyncIndicators,
    onSongsUpdate: ({ songs, songOrder, tagOrders }) => {
      state.songs = songs;
      state.songOrder = songOrder;
      state.tagOrders = tagOrders;
      rebuildSongIndex();
      renderRepertoar();
      if (state.activeTab === "setovi") renderSetovi();
      if (state.svOpen && state.svSongId && state.songById.has(state.svSongId)) {
        renderSongView();
      }
    },
    onLiveSetsUpdate: (mergedSets) => {
      state.liveSets = mergedSets;
      if (state.activeTab === "setovi") renderSetovi();
      if (state.activeTab === "repertoar") renderRepertoar();
    }
  });

  // Load instant offline cache from IndexedDB first
  const cached = await GazaSync.loadLocalCache();
  state.songs = cached.songs;
  state.songOrder = cached.songOrder;
  state.tagOrders = cached.tagOrders;
  state.liveSets = cached.liveSets;
  state.activeLiveSetId = prefs.activeLiveSetId || "";
  rebuildSongIndex();

  initTabSwipe();
  initSongSwipe();
  renderRepertoar();

  // Check Firebase URL (also consumes #fb= private invite hash if opened from WhatsApp!)
  const fbUrl = GazaSync.initUrl();
  if (!fbUrl && !state.songs.length) {
    document.getElementById("onboardingOverlay").classList.add("open");
  } else if (fbUrl) {
    GazaSync.syncNow(state, { force: false, manual: false });
    GazaSync.startPolling(() => state);
  }

  // Re-sync & re-acquire Wake Lock when returning to app
  document.addEventListener("visibilitychange", () => {
    cleanupDrag();
    if (!document.hidden) {
      if (state.svOpen) acquireWakeLock();
      if (GazaSync.getFirebaseUrl()) GazaSync.syncNow(state, { force: false, manual: false });
    }
  });

  // Register Service Worker (Network-First for app files)
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }
}

document.addEventListener("DOMContentLoaded", boot);
