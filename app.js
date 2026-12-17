/* ============================================================================
   RITMO — SURADNIČKI UREĐIVAČ PJESAMA, LOCK SEGMENATA, POVIJEST I OPCIJE
   ============================================================================ */

const INITIAL_SHARED = {"version": 6, "rev": 0, "orderRev": 0, "membersRev": 0, "members": [], "songs": [], "tagOrders": {}, "deletedSongs": {}, "history": [], "snapshots": []};

const EU_SHARPS = ["C","C#","D","D#","E","F","F#","G","G#","A","B","H"];
const EU_FLATS  = ["C","Db","D","Eb","E","F","Gb","G","Ab","A","B","H"];
const NOTE_TO_SEMI = {
  "C":0, "C#":1, "Db":1, "D":2, "D#":3, "Eb":3, "E":4, "Fb":4, "E#":5,
  "F":5, "F#":6, "Gb":6, "G":7, "G#":8, "Ab":8, "A":9, "A#":10, "Bb":10, "B":10, "H":11, "Cb":11
};
const FLAT_KEYS = new Set(["F","B","Eb","Ab","Db","Gb","Dm","Gm","Cm","Fm","Bm","Ebm"]);
const HIGHLIGHT_PRESETS = ["#fef08a","#bbf7d0","#bae6fd","#fbcfe8","#fed7aa","#e9d5ff"];
const PV_SPACING_PRESETS = {
  ultra:   { label: "Zbijeno",   lineGap: 1,  blockGap: 8,  lineHeight: 1.08, chordMult: 0.92 },
  compact: { label: "Kompaktno", lineGap: 3,  blockGap: 12, lineHeight: 1.16, chordMult: 1.00 },
  normal:  { label: "Normalno",  lineGap: 7,  blockGap: 18, lineHeight: 1.30, chordMult: 1.18 },
  relaxed: { label: "Prozračno", lineGap: 12, blockGap: 24, lineHeight: 1.44, chordMult: 1.32 },
  wide:    { label: "Široko",    lineGap: 18, blockGap: 30, lineHeight: 1.58, chordMult: 1.46 }
};
const REMOVED_DEMO_NOTE_RE = /^Primjer s dionicama .+ notnim zapisom .+ zvukom gitare\.?$/i;

const BLOCK_TEMPLATES = [
  { id: "STROFA",      icon: "📝", label: "STROFA" },
  { id: "REFREN",      icon: "🔁", label: "REFREN" },
  { id: "UVOD",        icon: "🎬", label: "UVOD" },
  { id: "FOR",         icon: "🎻", label: "FOR" },
  { id: "PONOVI DIO",  icon: "↪",  label: "PONOVI DIO" },
  { id: "MODULACIJA",  icon: "↗",  label: "MODULACIJA" },
  { id: "PRIJELAZ",    icon: "⚡", label: "PRIJELAZ" },
  { id: "MEĐUIGRA",    icon: "🎸", label: "MEĐUIGRA" },
  { id: "NAPOMENA",    icon: "📌", label: "NAPOMENA" }
];

let state = JSON.parse(JSON.stringify(INITIAL_SHARED));
let prefs = RitmoCollab.getDefaultPrefs();
let activeSongId = state.songs[0] ? state.songs[0].id : null;
let activeTagFilter = "__ALL__";
let searchQuery = "";
let viewMode = "edit";
let transposeOffset = 0;
let activeQuickNote = "";
let activeHighlightColor = "#fef08a";
let expandedLineIds = new Set();
let openPopoverCtx = null;
let dragPayload = null;

// Whole-song paste staging
let stagingOpen = false;
let stagingChunks = [];
let stagingSelectedIds = new Set();

// Notation editor
const notationUi = {};
let focusedNotationId = null;
let notationKeyTranspose = true;
let collapsedNotationIds = new Set();

// Left sidebar delete undo/redo & multi-select
let libraryUndoStack = [];
let libraryRedoStack = [];
let sidebarSelectMode = false;
let selectedSongIds = new Set();

// Proba & Gaža view controls undo/redo
let pvUndoStack = [];
let pvRedoStack = [];

// Edit mode song-level undo/redo (per song)
const editHistoryBySong = new Map();
let lastEditSnapshot = null;
let editTypingBurst = false;
let editTypingEl = null;
let editTypingTimer = null;
let suppressEditUndoCapture = false;

// Dirty tracking for per-song delta Firebase sync (T1/T2)
let dirtySongIds = new Set();
let pendingDeletedSongIds = new Set();
let orderDirtyFlag = false;
let membersDirtyFlag = false;
let cloudSaveTimer = null;

// Stage Fullscreen, Auto-scroll & Touch Swipe (F2/F3)
let stageFullscreen = false;
let autoScrollRunning = false;
let autoScrollRaf = null;
let autoScrollLastTs = 0;
let autoScrollFrac = 0;
let songDragId = null;
let toastActionFn = null;

// Collaboration, locks, autosave & modal tabs
let activeEditBlockId = null;
let hasUnsavedChanges = false;
let lastSavedAt = null;
let optionsActiveTab = "appearance";
let historyActiveTab = "changes";
let historySongFilter = "current";
let historyUserFilter = "__ALL__";
let pendingBeforeBlocks = new Map(); // blockId -> deep clone captured before a burst of edits
let pendingHistoryTimers = new Map();
let wakeLockSentinel = null;
let metroBeatDisplay = "";

// Reference pointer to active user's previewLayers (stays synced with prefs.previewLayers!)
let previewLayers = prefs.previewLayers;

function uid(prefix = "id") {
  return prefix + "_" + Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-3);
}

function hexToRgb(hex) {
  const m = String(hex || "#da3039").replace("#", "").match(/^([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if (!m) return [218, 48, 57];
  return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
}

function darkenHex(hex, factor = 0.82) {
  const [r, g, b] = hexToRgb(hex);
  const toH = v => Math.max(0, Math.min(255, Math.round(v * factor))).toString(16).padStart(2, "0");
  return `#${toH(r)}${toH(g)}${toH(b)}`;
}

function savePrefs() {
  const user = RitmoCollab.getCurrentUser();
  prefs.previewLayers = previewLayers;
  if (user) {
    RitmoCollab.saveUserPrefs(user.id, prefs);
  }
}

function applyThemeAndTypography() {
  const isDark = prefs.theme === "dark";
  document.documentElement.setAttribute("data-theme", prefs.theme || "light");

  // Palette colors per active user profile
  const palKey = prefs.palette || "ritmo";
  const pal = RitmoCollab.PALETTES[palKey] || RitmoCollab.PALETTES.ritmo;
  const accent = palKey === "custom" ? (prefs.customColor || "#da3039") : pal.accent;
  const hover = palKey === "custom" ? darkenHex(accent, 0.82) : pal.hover;
  const topbar = palKey === "custom" ? accent : pal.topbar;
  const [r, g, b] = hexToRgb(accent);

  const root = document.documentElement.style;
  root.setProperty("--accent", accent);
  root.setProperty("--accent-hover", hover);
  root.setProperty("--accent-soft", isDark ? `rgba(${r},${g},${b},0.18)` : `rgba(${r},${g},${b},0.09)`);
  root.setProperty("--accent-border", isDark ? `rgba(${r},${g},${b},0.46)` : `rgba(${r},${g},${b},0.32)`);
  root.setProperty("--topbar-bg", isDark ? "#171e29" : topbar);
  root.setProperty("--topbar-dark", isDark ? accent : hover);

  // Entire app & icon scale (80% - 130%)
  const sc = Math.max(80, Math.min(130, Number(prefs.uiScale) || 100)) / 100;
  root.setProperty("--ui-scale", String(sc));

  // Proba & Gaža typography + spacing preset
  const spKey = (prefs.pvSpacingPreset && PV_SPACING_PRESETS[prefs.pvSpacingPreset])
    ? prefs.pvSpacingPreset
    : (prefs.pvCompact ? "compact" : "normal");
  prefs.pvSpacingPreset = spKey;
  const sp = PV_SPACING_PRESETS[spKey];
  root.setProperty("--pv-lyric-size", (prefs.pvLyricSize || 16.5) + "px");
  root.setProperty("--pv-chord-size", (prefs.pvChordSize || 15) + "px");
  root.setProperty("--pv-line-gap", (typeof prefs.pvLineGap === "number" ? prefs.pvLineGap : sp.lineGap) + "px");
  root.setProperty("--pv-block-gap", (typeof prefs.pvBlockGap === "number" ? prefs.pvBlockGap : sp.blockGap) + "px");
  root.setProperty("--pv-line-height", String(sp.lineHeight));
  root.setProperty("--pv-chord-mult", String(sp.chordMult));

  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", isDark ? "#171e29" : topbar);
}

function makeEmptyNotation(song, opts = {}) {
  return {
    id: opts.id || uid("not"),
    label: opts.label || "NOTNI ZAPIS",
    position: opts.position || "after", // "before" | "part" | "after"
    lineId: opts.lineId || null,
    anchorText: opts.anchorText || "",
    linkedVoice: opts.linkedVoice || "",
    key: opts.key || (song && song.key) || "C",
    meter: opts.meter || (song && song.meter) || "4/4",
    tempo: Number(opts.tempo || (song && song.bpm) || 115),
    items: Array.isArray(opts.items) ? opts.items : [],
    imageDataUrl: opts.imageDataUrl || "",
    imageRef: opts.imageRef || "",
    imageChords: Array.isArray(opts.imageChords) ? opts.imageChords : [],
    note: opts.note || ""
  };
}

function normalizeSong(song) {
  const toArr = RitmoCollab.toArr;
  if (!song || typeof song !== "object") return null;
  song.id = song.id || uid("song");
  song.title = song.title || "";
  song.artist = song.artist || "";
  song.key = song.key || "G";
  song.meter = song.meter || "4/4";
  song.bpm = song.bpm != null ? String(song.bpm) : "115";
  song.tags = toArr(song.tags).map(String).filter(Boolean);
  song.yt = song.yt || "";
  song.audioLinks = toArr(song.audioLinks).filter(a => a && a.name);
  song.notes = song.notes || "";

  // Strip removed demo note text if present in existing storage
  if (song.notes && REMOVED_DEMO_NOTE_RE.test(song.notes.trim())) {
    song.notes = "";
  }

  const migratedBlocks = [];
  toArr(song.blocks).forEach(blk => {
    if (!blk || typeof blk !== "object") return;
    blk.id = blk.id || uid("b");
    if (blk.type === "notation") {
      const items = toArr(blk.items).length ? toArr(blk.items) : RitmoNotation.parseAbcToItems(blk.abc || "");
      let targetBlk = migratedBlocks.length ? migratedBlocks[migratedBlocks.length - 1] : null;
      if (!targetBlk) {
        targetBlk = { id: uid("b"), type: "note", kind: "NAPOMENA", label: blk.label || "NAPOMENA", text: "", notations: [] };
        migratedBlocks.push(targetBlk);
      }
      if (!Array.isArray(targetBlk.notations)) targetBlk.notations = [];
      let linkedVoice = "";
      if (targetBlk.type === "instrumental" && toArr(targetBlk.voiceNames).length) {
        const foundV = toArr(targetBlk.voiceNames).find(vn => (blk.label || "").toLowerCase().includes(vn.toLowerCase()));
        if (foundV) linkedVoice = foundV;
      }
      targetBlk.notations.push(makeEmptyNotation(song, {
        id: blk.id && blk.id.startsWith("not_") ? blk.id : uid("not"),
        label: blk.label || "NOTNI ZAPIS",
        position: "after",
        linkedVoice,
        key: blk.key || song.key || "C",
        meter: blk.meter || song.meter || "4/4",
        tempo: Number(blk.tempo || song.bpm || 115),
        items,
        imageDataUrl: blk.imageDataUrl || "",
        imageRef: blk.imageRef || "",
        imageChords: toArr(blk.imageChords),
        note: blk.note || ""
      }));
      return;
    }

    blk.notations = toArr(blk.notations).map(n => makeEmptyNotation(song, {
      ...n,
      items: toArr(n && n.items),
      imageChords: toArr(n && n.imageChords),
      imageRef: (n && n.imageRef) || ""
    }));

    if (blk.type === "lyric") {
      blk.lines = toArr(blk.lines).map(ln => {
        if (!ln || typeof ln !== "object") return mk_line_js("");
        ln.id = ln.id || uid("l");
        ln.text = ln.text || "";
        ln.chords = toArr(ln.chords);
        ln.tones = toArr(ln.tones);
        if (ln.fill && !ln.tones.length) {
          ln.tones.push({ id: uid("t"), pos: ln.text.length, text: ln.fill });
          ln.fill = "";
        }
        ln.highlights = toArr(ln.highlights);
        if (!ln.highlights.length && ln.highlight && typeof ln.highlight.start === "number") {
          ln.highlights.push({ id: uid("h"), start: ln.highlight.start, end: ln.highlight.end, color: "#fef08a" });
        }
        if (ln.notation && typeof ln.notation === "object") {
          ln.notation = makeEmptyNotation(song, {
            ...ln.notation,
            items: toArr(ln.notation.items),
            imageChords: toArr(ln.notation.imageChords),
            imageRef: ln.notation.imageRef || ""
          });
        } else {
          ln.notation = null;
        }
        return ln;
      });
    } else if (blk.type === "instrumental") {
      blk.voiceNames = toArr(blk.voiceNames);
      if (!blk.voiceNames.length) blk.voiceNames = ["Melodija"];
      blk.bars = toArr(blk.bars).map(bar => ({
        id: (bar && bar.id) || uid("bar"),
        chord: (bar && bar.chord) || "",
        chordNote: (bar && bar.chordNote) || "",
        repeatStart: !!(bar && bar.repeatStart),
        repeatEnd: !!(bar && bar.repeatEnd),
        ending: (bar && bar.ending) || "",
        voices: (bar && bar.voices && typeof bar.voices === "object") ? bar.voices : {}
      }));
    }
    migratedBlocks.push(blk);
  });
  song.blocks = migratedBlocks;
  return song;
}

function normalizeState(raw) {
  const toArr = RitmoCollab.toArr;
  const s = raw || {};
  s.version = 6;
  s.members = toArr(s.members).filter(m => m && m.id && m.name);
  RitmoCollab.setMembers(s.members);
  s.songs = toArr(s.songs).map(normalizeSong).filter(Boolean);
  s.tagOrders = (s.tagOrders && typeof s.tagOrders === "object") ? s.tagOrders : {};
  s.deletedSongs = (s.deletedSongs && typeof s.deletedSongs === "object") ? s.deletedSongs : {};
  s.history = toArr(s.history);
  s.snapshots = toArr(s.snapshots);
  return s;
}

/* --- AUTOSAVE, CHANGE AUDIT LOG & MANUAL SAVE --- */
function updateAutosavePill() {
  const pill = document.getElementById("autosavePill");
  if (!pill) return;
  const user = RitmoCollab.getCurrentUser();
  if (!user) {
    pill.textContent = "Niste prijavljeni";
    pill.classList.remove("dirty");
    return;
  }
  if (hasUnsavedChanges) {
    pill.textContent = "💾 Spremi promjene";
    pill.classList.add("dirty");
  } else {
    const tStr = lastSavedAt ? new Date(lastSavedAt).toLocaleTimeString("hr-HR", { hour: "2-digit", minute: "2-digit" }) : "";
    pill.textContent = prefs.autosave ? `✓ Autosave${tStr ? " · " + tStr : ""}` : `✓ Spremljeno${tStr ? " · " + tStr : ""}`;
    pill.classList.remove("dirty");
  }
}

function onAutosavePillClick() {
  if (hasUnsavedChanges) {
    commitSaveNow(false, "Ručno spremljene promjene.");
  } else {
    openOptionsModal("files");
  }
}

function formatDateTime(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  return d.toLocaleDateString("hr-HR", { day: "2-digit", month: "2-digit" }) + " " +
         d.toLocaleTimeString("hr-HR", { hour: "2-digit", minute: "2-digit" });
}

// Capture a block's clean state right BEFORE a user edits it, so we can surgically undo just that edit!
function captureBlockBefore(blkId) {
  const s = getSong(); if (!s || !blkId) return;
  if (pendingBeforeBlocks.has(blkId)) return;
  const blk = s.blocks.find(b => b.id === blkId);
  if (blk) pendingBeforeBlocks.set(blkId, JSON.parse(JSON.stringify(blk)));
}

function recordBlockMutation(blkId, actionDesc) {
  const user = RitmoCollab.getCurrentUser();
  const s = getSong();
  if (!s) return;
  const now = Date.now();
  s.updatedAt = now;
  if (user) { s.updatedBy = user.id; s.updatedByName = user.name; }

  const blk = blkId ? s.blocks.find(b => b.id === blkId) : null;
  if (blk) {
    blk.updatedAt = now;
    if (user) { blk.updatedBy = user.id; blk.updatedByName = user.name; }
  }

  // Debounce history entry per block (2.2s) so continuous typing becomes 1 clean revision
  if (user && blk) {
    clearTimeout(pendingHistoryTimers.get(blkId));
    const t = setTimeout(() => {
      const beforeBlock = pendingBeforeBlocks.get(blkId) || null;
      pendingBeforeBlocks.delete(blkId);
      const latestSong = state.songs.find(x => x.id === s.id);
      const latestBlk = latestSong && latestSong.blocks.find(b => b.id === blkId);
      if (!latestBlk) return;
      const hEntry = {
        id: uid("hist"),
        ts: Date.now(),
        userId: user.id,
        userName: user.name,
        songId: latestSong.id,
        songTitle: latestSong.title,
        blockId: latestBlk.id,
        blockLabel: latestBlk.label || latestBlk.kind || "Segment",
        action: actionDesc || "Uređen segment",
        beforeBlock,
        afterBlock: JSON.parse(JSON.stringify(latestBlk))
      };
      state.history.unshift(hEntry);
      if (state.history.length > 250) state.history.length = 250;
      RitmoCollab.pushHistoryEntry(hEntry, state.history);
    }, 1800);
    pendingHistoryTimers.set(blkId, t);
  } else if (user && actionDesc) {
    const hEntry2 = {
      id: uid("hist"),
      ts: now,
      userId: user.id,
      userName: user.name,
      songId: s.id,
      songTitle: s.title,
      blockId: null,
      blockLabel: "Pjesma",
      action: actionDesc,
      beforeBlock: null,
      afterBlock: null
    };
    state.history.unshift(hEntry2);
    if (state.history.length > 250) state.history.length = 250;
    RitmoCollab.pushHistoryEntry(hEntry2, state.history);
  }
}

function getEditHist(songId) {
  if (!editHistoryBySong.has(songId)) {
    editHistoryBySong.set(songId, { undo: [], redo: [] });
  }
  return editHistoryBySong.get(songId);
}

function canonicalSongJson(song) {
  return JSON.stringify(song, (k, v) => {
    if (k === "updatedAt" || k === "updatedBy" || k === "updatedByName" || k === "rev") return undefined;
    if (k === "imageDataUrl" && typeof v === "string" && v.length > 64) return "img:" + v.length + ":" + v.slice(-16);
    return v;
  });
}

function syncEditBaseline() {
  clearTimeout(editTypingTimer);
  editTypingBurst = false;
  editTypingEl = null;
  const s = getSong();
  if (!s) { lastEditSnapshot = null; updateEditUndoButtons(); return; }
  lastEditSnapshot = {
    songId: s.id,
    songJson: JSON.stringify(s),
    canonJson: canonicalSongJson(s),
    transposeOffset
  };
  updateEditUndoButtons();
}

function updateEditUndoButtons() {
  const s = getSong();
  const hist = s ? getEditHist(s.id) : { undo: [], redo: [] };
  const uBtn = document.getElementById("editUndoBtn");
  const rBtn = document.getElementById("editRedoBtn");
  if (uBtn) uBtn.disabled = hist.undo.length === 0;
  if (rBtn) rBtn.disabled = hist.redo.length === 0;
}

function captureEditUndoStep(forceNewStep = false) {
  if (suppressEditUndoCapture || viewMode !== "edit") return;
  const s = getSong();
  if (!s) return;
  const curJson = JSON.stringify(s);
  const curCanon = canonicalSongJson(s);

  if (!lastEditSnapshot || lastEditSnapshot.songId !== s.id) {
    lastEditSnapshot = { songId: s.id, songJson: curJson, canonJson: curCanon, transposeOffset };
    updateEditUndoButtons();
    return;
  }

  if (curCanon === lastEditSnapshot.canonJson && transposeOffset === lastEditSnapshot.transposeOffset) {
    return;
  }

  const hist = getEditHist(s.id);
  const ae = document.activeElement;
  const isTextInput = !!(ae && (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA") &&
    !["checkbox", "radio", "color", "range", "file"].includes((ae.type || "").toLowerCase()));
  const isContinuation = !forceNewStep && editTypingBurst && isTextInput && ae === editTypingEl;

  if (!isContinuation) {
    hist.undo.push({ songJson: lastEditSnapshot.songJson, transposeOffset: lastEditSnapshot.transposeOffset });
    if (hist.undo.length > 80) hist.undo.shift();
    hist.redo = [];
  }

  if (!forceNewStep && isTextInput) {
    editTypingBurst = true;
    editTypingEl = ae;
    clearTimeout(editTypingTimer);
    editTypingTimer = setTimeout(() => {
      editTypingBurst = false;
      editTypingEl = null;
    }, 750);
  } else {
    editTypingBurst = false;
    editTypingEl = null;
    clearTimeout(editTypingTimer);
  }

  lastEditSnapshot = { songId: s.id, songJson: curJson, canonJson: curCanon, transposeOffset };
  updateEditUndoButtons();
}

function applyEditSnapshot(songId, snap, toastMsg) {
  const idx = state.songs.findIndex(s => s.id === songId);
  if (idx < 0) return;
  const restored = JSON.parse(snap.songJson);
  state.songs[idx] = restored;
  transposeOffset = snap.transposeOffset || 0;
  lastEditSnapshot = {
    songId,
    songJson: JSON.stringify(restored),
    canonJson: canonicalSongJson(restored),
    transposeOffset
  };
  suppressEditUndoCapture = true;
  try {
    saveState(toastMsg, null, false);
  } finally {
    suppressEditUndoCapture = false;
  }
  closeChordPopover();
  renderAll();
  showToast(toastMsg);
}

function undoEditAction() {
  const s = getSong(); if (!s) return;
  const hist = getEditHist(s.id);
  if (!hist.undo.length) return;
  clearTimeout(editTypingTimer); editTypingBurst = false; editTypingEl = null;
  hist.redo.push({ songJson: JSON.stringify(s), transposeOffset });
  const prev = hist.undo.pop();
  applyEditSnapshot(s.id, prev, "↶ Poništena zadnja izmjena (Undo)");
}

function redoEditAction() {
  const s = getSong(); if (!s) return;
  const hist = getEditHist(s.id);
  if (!hist.redo.length) return;
  clearTimeout(editTypingTimer); editTypingBurst = false; editTypingEl = null;
  hist.undo.push({ songJson: JSON.stringify(s), transposeOffset });
  const next = hist.redo.pop();
  applyEditSnapshot(s.id, next, "↷ Ponovljena izmjena (Redo)");
}

let saveDebounce = null;
function markSongDirty(songId = null, meta = {}) {
  const sid = songId || (getSong() && getSong().id);
  if (sid) dirtySongIds.add(sid);
  if (meta.orderDirty) orderDirtyFlag = true;
  if (meta.membersDirty) membersDirtyFlag = true;
  if (meta.deletedIds) meta.deletedIds.forEach(d => pendingDeletedSongIds.add(d));
}

function saveState(actionDesc = "", blkId = null, forceImmediate = false, meta = {}) {
  captureEditUndoStep(false);
  const s = getSong();
  if (s && !meta.skipSongDirty) dirtySongIds.add(s.id);
  if (meta.songId) dirtySongIds.add(meta.songId);
  if (meta.dirtySongIds) meta.dirtySongIds.forEach(id => dirtySongIds.add(id));
  if (meta.orderDirty) orderDirtyFlag = true;
  if (meta.membersDirty) membersDirtyFlag = true;
  if (meta.deletedIds) meta.deletedIds.forEach(d => pendingDeletedSongIds.add(d));

  const user = RitmoCollab.getCurrentUser();
  if (blkId || actionDesc) {
    recordBlockMutation(blkId, actionDesc);
  } else if (s) {
    s.updatedAt = Date.now();
    if (user) { s.updatedBy = user.id; s.updatedByName = user.name; }
  }

  if (!user) {
    hasUnsavedChanges = true;
    updateAutosavePill();
    return;
  }

  if (prefs.autosave || forceImmediate) {
    // Fast local IndexedDB save; slightly longer cloud debounce (1400ms) while typing to minimize Firebase writes!
    const isFb = !!RitmoCollab.getFirebaseUrl();
    const delay = forceImmediate ? 40 : (isFb ? 1400 : 280);
    clearTimeout(saveDebounce);
    saveDebounce = setTimeout(() => commitSaveNow(true, "", meta), delay);
  } else {
    hasUnsavedChanges = true;
    updateAutosavePill();
  }
}

async function commitSaveNow(silent = false, toastMsg = "Promjene spremljene.", extraOpts = {}) {
  const user = RitmoCollab.getCurrentUser();
  if (!user) { openLoginModal(); return; }
  const prevRev = state.rev || 0;
  const dirtyList = [...dirtySongIds];
  const delList = [...pendingDeletedSongIds];
  const ordDirty = orderDirtyFlag || !!extraOpts.orderDirty;
  const memDirty = membersDirtyFlag || !!extraOpts.membersDirty;

  dirtySongIds.clear();
  pendingDeletedSongIds.clear();
  orderDirtyFlag = false;
  membersDirtyFlag = false;

  await RitmoCollab.saveSharedState(state, {
    prevRev,
    activeSongId,
    dirtySongIds: dirtyList,
    deletedSongIds: delList,
    orderDirty: ordDirty,
    membersDirty: memDirty,
    ...extraOpts
  });
  hasUnsavedChanges = false;
  lastSavedAt = Date.now();
  updateAutosavePill();
  if (!silent && toastMsg) showToast(toastMsg);
}

/* --- LIVE PRESENCE & BLOCK LOCKING --- */
function syncMyPresence() {
  const user = RitmoCollab.getCurrentUser();
  if (!user) return;
  const s = getSong();
  const blk = (s && activeEditBlockId && viewMode === "edit")
    ? s.blocks.find(b => b.id === activeEditBlockId)
    : null;
  RitmoCollab.publishPresence({
    songId: s ? s.id : null,
    songTitle: s ? s.title : "",
    blockId: blk ? blk.id : null,
    blockLabel: blk ? (blk.label || blk.kind || "") : "",
    viewMode
  });
}

function acquireBlockLock(blkId) {
  if (viewMode !== "edit") return true;
  const s = getSong(); if (!s) return true;
  const locker = RitmoCollab.getBlockLocker(s.id, blkId);
  if (locker) {
    showToast(`🔒 ${locker.name} trenutno uređuje ovaj segment.`);
    return false;
  }
  if (activeEditBlockId !== blkId) {
    activeEditBlockId = blkId;
    captureBlockBefore(blkId);
    syncMyPresence();
    // Lightweight class update so inputs don't lose focus
    document.querySelectorAll(".block-card").forEach(el => {
      el.classList.toggle("is-mine-editing", el.id === "blk_" + blkId);
    });
  }
  return true;
}

function releaseBlockLock() {
  if (!activeEditBlockId) return;
  activeEditBlockId = null;
  syncMyPresence();
  renderWorkspace();
}

function forceTakeoverBlock(blkId) {
  const s = getSong(); if (!s) return;
  const locker = RitmoCollab.getBlockLocker(s.id, blkId);
  const who = locker ? locker.name : "drugi član";
  if (!confirm(`Preuzeti uređivanje ovog segmenta od ${who}? Koristite samo ako je ${who} zaboravio zatvoriti uređivanje.`)) return;
  activeEditBlockId = blkId;
  captureBlockBefore(blkId);
  syncMyPresence();
  renderWorkspace();
  showToast("Preuzeli ste uređivanje segmenta.");
}

function renderTopbarPresence() {
  const list = RitmoCollab.getActivePresenceList();
  const strip = document.getElementById("presenceStrip");
  if (strip) {
    if (!list.length) {
      strip.innerHTML = `<span style="font-size:0.75rem;color:rgba(255,255,255,0.8);padding:0 4px;">0 online</span>`;
    } else {
      strip.innerHTML = list.map(p => `
        <span class="avatar-sm" style="background:${esc(p.color)};" title="${esc(p.name)} — ${esc(p.songTitle || 'Biblioteka')}${p.blockLabel ? ' → ' + esc(p.blockLabel) : ''}">
          ${esc(p.initials)}
        </span>
      `).join("");
    }
  }
  // Update active user pill
  const u = RitmoCollab.getCurrentUser();
  const btn = document.getElementById("activeUserBtn");
  if (btn) {
    if (u) {
      btn.innerHTML = `<span class="avatar-xs" style="background:${esc(u.color)};">${esc(u.initials)}</span><span>${esc(u.name)} ▾</span>`;
    } else {
      btn.innerHTML = `<span class="avatar-xs" style="background:#334155;">?</span><span>Prijava</span>`;
    }
  }
  // Refresh presence popover if open
  const pop = document.getElementById("presencePopover");
  if (pop && pop.classList.contains("open")) renderPresencePopoverBody();
}

function togglePresencePopover(e) {
  e.stopPropagation();
  const pop = document.getElementById("presencePopover");
  if (pop.classList.contains("open")) { pop.classList.remove("open"); return; }
  renderPresencePopoverBody();
  pop.classList.add("open");
}

function renderPresencePopoverBody() {
  const list = RitmoCollab.getActivePresenceList();
  const pop = document.getElementById("presencePopover");
  const modeMap = { edit: "Uređivanje", proba: "Proba", gaza: "Gaža" };
  let html = `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
    <strong style="font-size:0.9rem;">👥 Prijavljeni članovi (${list.length})</strong>
    <button class="btn btn-xs" onclick="document.getElementById('presencePopover').classList.remove('open')">✕</button>
  </div>`;
  if (!list.length) {
    html += `<div style="font-size:0.84rem;color:var(--text-muted);">Trenutno nema prijavljenih članova.</div>`;
  } else {
    html += list.map(p => `
      <div class="presence-row">
        <span class="avatar-sm" style="background:${esc(p.color)};border-color:${esc(p.bg)};">${esc(p.initials)}</span>
        <div style="flex:1;min-width:0;">
          <div style="font-weight:800;font-size:0.88rem;">${esc(p.name)} ${p.userId === (RitmoCollab.getCurrentUser()?.id) ? '<span style="font-size:0.72rem;color:var(--accent);">(Vi)</span>' : ''}</div>
          <div style="font-size:0.78rem;color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
            ${p.songTitle ? esc(p.songTitle) : "Biblioteka"}${p.blockLabel ? " → <b>" + esc(p.blockLabel) + "</b>" : ""} · ${modeMap[p.viewMode] || p.viewMode}
          </div>
        </div>
        ${p.songId && p.songId !== activeSongId ? `<button class="btn btn-xs" onclick="selectSong('${p.songId}');document.getElementById('presencePopover').classList.remove('open');">Otvori</button>` : ""}
      </div>
    `).join("");
  }
  pop.innerHTML = html;
}

/* --- PROFILE LOGIN / SWITCHING --- */
function openLoginModal() {
  const members = RitmoCollab.getMembers();
  const onlineIds = new Set(RitmoCollab.getActivePresenceList().map(p => p.userId));
  const curId = RitmoCollab.getCurrentUser()?.id;
  const grid = document.getElementById("loginProfileGrid");
  const setupBox = document.getElementById("loginSetupBox");

  if (!members.length) {
    grid.innerHTML = `<div style="grid-column:1/-1;text-align:center;padding:8px 0;color:var(--text-muted);font-size:0.9rem;">
      Ova aplikacija ne sadrži ugrađene podatke ni profile.<br>
      Povežite svoju privatnu bazu ili učitajte privatnu datoteku za pokretanje:
    </div>`;
  } else {
    grid.innerHTML = members.map(m => `
      <button class="profile-card-btn" onclick="loginAsMember('${escJsArg(m.id)}')" style="${curId === m.id ? 'border-color:' + m.color + ';background:var(--surface);' : ''}">
        <div class="profile-avatar-lg" style="background:${m.color};">
          ${esc(m.initials)}
          ${onlineIds.has(m.id) ? '<span class="online-dot-ring" title="Trenutno aktivan"></span>' : ''}
        </div>
        <span>${esc(m.name)}</span>
        <span style="font-size:0.72rem;font-weight:600;color:var(--text-muted);">
          ${curId === m.id ? "Trenutni profil" : onlineIds.has(m.id) ? "● Online" : "Odaberi profil"}
        </span>
      </button>
    `).join("");
  }

  if (setupBox) {
    const fbUrl = RitmoCollab.getFirebaseUrl();
    setupBox.innerHTML = `
      <div style="border-top:1px solid var(--border);padding-top:12px;display:flex;flex-direction:column;gap:8px;">
        <div style="font-size:0.8rem;font-weight:800;color:var(--text-muted);text-transform:uppercase;">Povezivanje privatne baze / profila</div>
        <div style="display:flex;gap:6px;">
          <input id="loginFbInput" value="${esc(fbUrl)}" placeholder="Zalijepi privatni Firebase URL..."
                 style="flex:1;padding:7px 9px;border:1px solid var(--border-strong);border-radius:7px;background:var(--surface);color:var(--text);font-family:var(--font-mono);font-size:0.8rem;">
          <button class="btn btn-sm btn-primary" onclick="connectFirebaseFromLogin()">☁ Poveži</button>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button class="btn btn-xs" onclick="document.getElementById('hiddenJsonFileInput').click()">📂 Učitaj privatni .json</button>
          <button class="btn btn-xs" onclick="promptAddMemberProfile()">+ Dodaj profil ručno</button>
        </div>
      </div>
    `;
  }
  document.getElementById("loginOverlay").classList.add("open");
}

async function connectFirebaseFromLogin() {
  const val = (document.getElementById("loginFbInput")?.value || "").trim();
  if (!val) { showToast("Zalijepite Firebase URL."); return; }
  RitmoCollab.setFirebaseUrl(val);
  showToast("Povezujem se s bazom...");
  const loaded = await RitmoCollab.loadSharedState(INITIAL_SHARED);
  state = normalizeState(RitmoCollab.mergeSharedStates(state, loaded));
  activeSongId = state.songs[0] ? state.songs[0].id : null;
  renderAll();
  openLoginModal();
  const cnt = RitmoCollab.getMembers().length;
  showToast(cnt ? `Učitano ${cnt} profila i ${state.songs.length} pjesama iz baze!` : "Baza je povezana (trenutno prazna — učitajte privatni .json ili dodajte profile).");
}

function promptAddMemberProfile() {
  const name = prompt("Unesite ime novog profila:");
  if (!name || !name.trim()) return;
  const obj = RitmoCollab.createMemberObj(name);
  if (state.members.some(m => m.id === obj.id)) {
    showToast("Profil s tim imenom već postoji.");
    return;
  }
  state.members.push(obj);
  RitmoCollab.setMembers(state.members);
  RitmoCollab.saveSharedState(state, { membersDirty: true });
  if (document.getElementById("loginOverlay").classList.contains("open")) openLoginModal();
  if (document.getElementById("optionsModal").classList.contains("open")) renderOptionsModalBody();
  showToast(`Dodan profil "${obj.name}".`);
}

function removeMemberProfile(memberId) {
  const m = RitmoCollab.getMember(memberId);
  if (!m) return;
  if (!confirm(`Ukloniti profil "${m.name}"?`)) return;
  state.members = state.members.filter(x => x.id !== memberId);
  RitmoCollab.setMembers(state.members);
  if (RitmoCollab.getCurrentUser()?.id === memberId) {
    RitmoCollab.clearMyPresence();
    RitmoCollab.setCurrentUser(null);
  }
  RitmoCollab.saveSharedState(state, { membersDirty: true });
  renderAll();
  if (document.getElementById("optionsModal").classList.contains("open")) renderOptionsModalBody();
}

async function loginAsMember(memberId) {
  // Release old presence first if switching profiles
  if (RitmoCollab.getCurrentUser() && RitmoCollab.getCurrentUser().id !== memberId) {
    RitmoCollab.clearMyPresence();
  }
  RitmoCollab.setCurrentUser(memberId);
  activeEditBlockId = null;

  // Load THIS member's own private UI preferences!
  prefs = await RitmoCollab.loadUserPrefs(memberId);
  previewLayers = prefs.previewLayers;

  document.getElementById("loginOverlay").classList.remove("open");
  applyThemeAndTypography();
  syncMyPresence();
  renderAll();
  updateAutosavePill();
  const u = RitmoCollab.getCurrentUser();
  showToast(`Prijavljeni ste kao ${u.name}. Učitane su vaše osobne postavke.`);
}

/* --- OPTIONS MODAL (IZGLED, SPREMANJE & .MD, ZAJEDNIČKI RAD) --- */
function openOptionsModal(tab = null) {
  if (tab) optionsActiveTab = tab;
  const u = RitmoCollab.getCurrentUser();
  document.getElementById("optionsModalTitle").textContent = `⚙ Opcije${u ? " — Profil: " + u.name : ""}`;
  renderOptionsModalBody();
  document.getElementById("optionsModal").classList.add("open");
}
function closeOptionsModal() {
  document.getElementById("optionsModal").classList.remove("open");
}
function switchOptionsTab(tab) {
  optionsActiveTab = tab;
  renderOptionsModalBody();
}

function renderOptionsModalBody() {
  document.querySelectorAll("#optionsModal .opt-tab-btn").forEach(b => b.classList.toggle("active", b.dataset.otab === optionsActiveTab));
  const body = document.getElementById("optTabBody");
  const u = RitmoCollab.getCurrentUser();

  if (optionsActiveTab === "appearance") {
    const palChips = Object.entries(RitmoCollab.PALETTES).map(([k, p]) => {
      const col = k === "custom" ? (prefs.customColor || "#da3039") : p.accent;
      return `<button class="palette-chip-btn ${prefs.palette === k ? 'active' : ''}" onclick="setUserPalette('${k}')">
        <span class="palette-swatch-dot" style="background:${esc(col)};"></span>
        <span>${esc(p.name)}</span>
      </button>`;
    }).join("");

    body.innerHTML = `
      <div class="opt-section">
        <div class="opt-row">
          <div>
            <strong>Način prikaza (Svijetli / Tamni)</strong>
            <div style="font-size:0.8rem;color:var(--text-muted);">Sprema se isključivo na profil <b>${esc(u ? u.name : '')}</b>.</div>
          </div>
          <label class="switch">
            <input type="checkbox" ${prefs.theme === "dark" ? "checked" : ""} onchange="setUserTheme(this.checked ? 'dark' : 'light')">
            <span class="slider-sw"></span>
          </label>
        </div>
      </div>

      <div class="opt-section">
        <strong>Paleta boja aplikacije</strong>
        <div style="display:flex;flex-wrap:wrap;gap:7px;">${palChips}</div>
        <div class="opt-row" style="margin-top:4px;">
          <span style="font-size:0.84rem;color:var(--text-muted);">Vlastita boja po želji:</span>
          <div style="display:flex;align-items:center;gap:8px;">
            <input type="color" value="${esc(prefs.customColor || '#da3039')}" oninput="setUserCustomColor(this.value)"
                   style="width:44px;height:30px;border:1px solid var(--border-strong);border-radius:6px;padding:0;cursor:pointer;">
            <span style="font-family:var(--font-mono);font-size:0.82rem;font-weight:700;">${esc(prefs.customColor || '#da3039')}</span>
          </div>
        </div>
      </div>

      <div class="opt-section">
        <div class="opt-row">
          <div>
            <strong>Veličina aplikacije i ikona</strong>
            <div style="font-size:0.8rem;color:var(--text-muted);">Smanji ili povećaj cijelo sučelje i ikone (${prefs.uiScale || 100}%).</div>
          </div>
          <div style="display:flex;align-items:center;gap:6px;">
            <button class="btn btn-sm" onclick="adjustUiScale(-5)">−</button>
            <strong style="min-width:44px;text-align:center;font-family:var(--font-mono);">${prefs.uiScale || 100}%</strong>
            <button class="btn btn-sm" onclick="adjustUiScale(5)">+</button>
            <button class="btn btn-xs" onclick="setUiScale(100)">100%</button>
          </div>
        </div>
        <input type="range" min="80" max="130" step="5" value="${prefs.uiScale || 100}" oninput="setUiScale(Number(this.value))" style="width:100%;accent-color:var(--accent);">
      </div>
    `;
  } else if (optionsActiveTab === "files") {
    body.innerHTML = `
      <div class="opt-section">
        <div class="opt-row">
          <div>
            <strong>Autosave (Automatsko spremanje)</strong>
            <div style="font-size:0.8rem;color:var(--text-muted);">Automatski sprema svaku promjenu dok ste prijavljeni.</div>
          </div>
          <label class="switch">
            <input type="checkbox" ${prefs.autosave ? "checked" : ""} onchange="setUserAutosave(this.checked)">
            <span class="slider-sw"></span>
          </label>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:4px;">
          <button class="btn btn-sm btn-primary" onclick="commitSaveNow(false,'Trenutno stanje spremljeno.')">💾 Spremi promjene sada</button>
          <button class="btn btn-sm" onclick="promptSaveManualSnapshot()">📸 Spremi trenutnu verziju (Snapshot)</button>
          <button class="btn btn-sm" onclick="closeOptionsModal();openHistoryModal('snapshots')">📦 Pregledaj spremljene verzije</button>
        </div>
      </div>

      <div class="opt-section">
        <strong>Backup i učitavanje (dodavanje bez promjene postojećeg rasporeda)</strong>
        <div style="font-size:0.8rem;color:var(--text-muted);">
          <b>Učitaj</b> dodaje nove pjesme i profile iz <code>.json</code> ili <code>.md</code> datoteke isključivo na <b>kraj postojeće liste</b> bez narušavanja trenutnog rasporeda.
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn btn-sm btn-primary" onclick="exportStudioJson()">💾 Backup (.json)</button>
          <button class="btn btn-sm btn-primary" onclick="document.getElementById('hiddenJsonFileInput').click()">📂 Učitaj (dodaj na kraj)</button>
          <button class="btn btn-sm" onclick="document.getElementById('hiddenReplaceJsonInput').click()" title="Potpuno zamjenjuje trenutnu bazu sadržajem backup datoteke">↺ Zamijeni sve iz .json</button>
          <button class="btn btn-sm btn-danger" onclick="resetDemoData()">🗑 Očisti lokalnu bazu</button>
        </div>
      </div>

      <div class="opt-section">
        <strong>Uvoz i izvoz Markdown (.md)</strong>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn btn-sm" onclick="closeOptionsModal();openImportModal()">📥 Uvezi .md / tekst pjesme</button>
          <button class="btn btn-sm btn-primary" onclick="closeOptionsModal();openExportModal()">📤 Izvezi .md</button>
        </div>
      </div>
    `;
  } else {
    const sync = RitmoCollab.getSyncStatus();
    const fbUrl = RitmoCollab.getFirebaseUrl();
    const fsOk = RitmoCollab.isFolderApiSupported();
    body.innerHTML = `
      <div class="opt-section">
        <div class="opt-row">
          <div>
            <strong>Aktivni način sinkronizacije</strong>
            <div style="font-size:0.84rem;color:var(--accent);font-weight:800;margin-top:2px;">${esc(sync.label)}</div>
            <div style="font-size:0.78rem;color:var(--text-muted);">${esc(sync.detail)}</div>
          </div>
          <button class="btn btn-sm" onclick="closeOptionsModal();openLoginModal()">👤 Promijeni profil</button>
        </div>
      </div>

      <div class="opt-section">
        <div class="opt-row">
          <strong>Profili korisnika (${RitmoCollab.getMembers().length})</strong>
          <button class="btn btn-xs btn-primary" onclick="promptAddMemberProfile()">+ Dodaj profil</button>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;">
          ${RitmoCollab.getMembers().map(m => `
            <span class="quick-note-chip" style="border-color:${esc(m.color)};">
              <span class="avatar-xs" style="background:${esc(m.color)};width:18px;height:18px;font-size:10px;">${esc(m.initials)}</span>
              <span>${esc(m.name)}</span>
              <button class="qn-del" onclick="removeMemberProfile('${escJsArg(m.id)}')" title="Ukloni profil">×</button>
            </span>
          `).join("") || `<span style="font-size:0.82rem;color:var(--text-muted);">Nema dodanih profila.</span>`}
        </div>
      </div>

      <div class="opt-section">
        <strong>1. Zajednička Google Drive mapa (Računalo — Chrome / Edge)</strong>
        <div style="font-size:0.82rem;color:var(--text-muted);">
          Ako je zajednička mapa sinkronizirana na računalo putem <b>Google Drive for Desktop</b>, povežite je ovdje. RITMO stvara zasebne datoteke prisutnosti i profila po članu (<code>presence_[profil].json</code>, <code>profile_[profil].json</code>…) te spaja izmjene po segmentima kako bi izbjegao konflikte.
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn btn-sm btn-primary" ${!fsOk ? "disabled" : ""} onclick="onConnectSharedFolder()">📁 Poveži zajedničku mapu</button>
          ${sync.mode === "folder" ? `<button class="btn btn-sm btn-danger" onclick="onDisconnectSharedFolder()">Odspoji mapu</button>` : ""}
        </div>
        ${!fsOk ? `<div style="font-size:0.78rem;color:var(--accent);">Ovaj preglednik (npr. Safari/iPad) ne podržava izravan pristup mapi — koristite opciju 2 (Firebase) za istovremeni rad na tabletima i računalima.</div>` : ""}
      </div>

      <div class="opt-section">
        <strong>2. Instant Live Sinkronizacija za više korisnika (računala + tableti)</strong>
        <div style="font-size:0.82rem;color:var(--text-muted);">
          Za trenutno zaključavanje segmenata i live prikaz gdje tko uređuje u &lt;1 sekundi (radi i na iPadu/tabletu i na laptopima bez Google Drive kašnjenja), upišite URL svoje besplatne <b>Firebase Realtime Database</b> baze:
        </div>
        <div style="display:flex;gap:6px;">
          <input id="optFirebaseInput" value="${esc(fbUrl)}" placeholder="https://projekt-default-rtdb.europe-west1.firebasedatabase.app"
                 style="flex:1;padding:6px 9px;border:1px solid var(--border-strong);border-radius:7px;background:var(--surface);color:var(--text);font-family:var(--font-mono);font-size:0.82rem;">
          <button class="btn btn-sm btn-primary" onclick="saveFirebaseSyncUrl()">Spremi URL</button>
        </div>
      </div>
    `;
  }
}

function setUserTheme(t) { prefs.theme = t; savePrefs(); applyThemeAndTypography(); renderWorkspace(); renderOptionsModalBody(); }
function setUserPalette(p) { prefs.palette = p; savePrefs(); applyThemeAndTypography(); renderOptionsModalBody(); }
function setUserCustomColor(hex) { prefs.customColor = hex; prefs.palette = "custom"; savePrefs(); applyThemeAndTypography(); renderOptionsModalBody(); }
function setUiScale(val) { prefs.uiScale = Math.max(80, Math.min(130, val)); savePrefs(); applyThemeAndTypography(); renderOptionsModalBody(); }
function adjustUiScale(delta) { setUiScale((prefs.uiScale || 100) + delta); }
function setUserAutosave(on) {
  prefs.autosave = !!on;
  savePrefs();
  updateAutosavePill();
  if (prefs.autosave && hasUnsavedChanges) commitSaveNow(false, "Autosave uključen — promjene spremljene.");
  renderOptionsModalBody();
}

async function onConnectSharedFolder() {
  try {
    const name = await RitmoCollab.connectSharedFolder();
    const loaded = await RitmoCollab.loadSharedState(state);
    state = normalizeState(RitmoCollab.mergeSharedStates(state, loaded));
    await commitSaveNow(true);
    const u = RitmoCollab.getCurrentUser();
    if (u) {
      prefs = await RitmoCollab.loadUserPrefs(u.id);
      previewLayers = prefs.previewLayers;
      applyThemeAndTypography();
    }
    syncMyPresence();
    renderAll();
    renderOptionsModalBody();
    showToast(`Povezana zajednička mapa "${name}"!`);
  } catch (e) {
    if (e && e.name !== "AbortError") showToast(e.message || "Povezivanje mape nije uspjelo.");
  }
}

async function onDisconnectSharedFolder() {
  await RitmoCollab.disconnectSharedFolder();
  renderOptionsModalBody();
  showToast("Zajednička mapa odspojena.");
}

async function saveFirebaseSyncUrl() {
  const val = document.getElementById("optFirebaseInput")?.value.trim() || "";
  RitmoCollab.setFirebaseUrl(val);
  if (val) {
    const loaded = await RitmoCollab.loadSharedState(state);
    state = normalizeState(RitmoCollab.mergeSharedStates(state, loaded));
    await commitSaveNow(true, "", { forceFullSync: true, orderDirty: true, membersDirty: true });
    syncMyPresence();
    renderAll();
    showToast("Live Firebase v6 sinkronizacija povezana (optimizirano po pjesmi)!");
  } else {
    showToast("Firebase sinkronizacija isključena.");
  }
  renderOptionsModalBody();
}

/* --- HISTORY & VERSIONS MODAL (SURGICAL REVERT + FULL SNAPSHOTS) --- */
async function openHistoryModal(tab = null) {
  if (tab) historyActiveTab = tab;
  renderHistoryModalBody();
  document.getElementById("historyModal").classList.add("open");
  // Lazily fetch cloud history & snapshot metadata ONLY when user opens Povijest (T2)
  const [remHist, remSnaps] = await Promise.all([
    RitmoCollab.fetchRemoteHistory(),
    RitmoCollab.fetchSnapshotList()
  ]);
  if (Array.isArray(remHist)) state.history = remHist;
  if (Array.isArray(remSnaps)) state.snapshots = remSnaps;
  if (document.getElementById("historyModal").classList.contains("open")) renderHistoryModalBody();
}
function closeHistoryModal() { document.getElementById("historyModal").classList.remove("open"); }
function switchHistoryTab(tab) { historyActiveTab = tab; renderHistoryModalBody(); }

async function promptSaveManualSnapshot() {
  const user = RitmoCollab.getCurrentUser();
  if (!user) { openLoginModal(); return; }
  const label = prompt("Naziv verzije (npr. 'Prije probe'):", "Verzija " + formatDateTime(Date.now()));
  if (!label) return;
  const snap = {
    id: uid("snap"),
    ts: Date.now(),
    userId: user.id,
    userName: user.name,
    label: label.trim(),
    songCount: state.songs.length,
    songs: JSON.parse(JSON.stringify(state.songs))
  };
  state.snapshots.unshift(snap);
  if (state.snapshots.length > 30) state.snapshots.length = 30;
  await RitmoCollab.saveSnapshot(snap, state.snapshots);
  showToast(`Spremljena verzija "${snap.label}" (odvojeno od redovnog autosavea).`);
  if (document.getElementById("historyModal").classList.contains("open")) renderHistoryModalBody();
}

function renderHistoryModalBody() {
  document.querySelectorAll("#historyModal .opt-tab-btn").forEach(b => b.classList.toggle("active", b.dataset.htab === historyActiveTab));
  const body = document.getElementById("historyTabBody");
  const curSong = getSong();

  if (historyActiveTab === "changes") {
    const list = (state.history || []).filter(h => {
      if (historySongFilter === "current" && curSong && h.songId !== curSong.id) return false;
      if (historyUserFilter !== "__ALL__" && h.userId !== historyUserFilter) return false;
      return true;
    });

    let html = `
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
        <select style="padding:5px 8px;border:1px solid var(--border-strong);border-radius:6px;background:var(--surface);color:var(--text);"
                onchange="historySongFilter=this.value;renderHistoryModalBody()">
          <option value="current" ${historySongFilter === "current" ? "selected" : ""}>Samo trenutna pjesma (${esc(curSong ? curSong.title : "")})</option>
          <option value="all" ${historySongFilter === "all" ? "selected" : ""}>Sve pjesme</option>
        </select>
        <select style="padding:5px 8px;border:1px solid var(--border-strong);border-radius:6px;background:var(--surface);color:var(--text);"
                onchange="historyUserFilter=this.value;renderHistoryModalBody()">
          <option value="__ALL__" ${historyUserFilter === "__ALL__" ? "selected" : ""}>Svi profili</option>
          ${RitmoCollab.getMembers().map(m => `<option value="${m.id}" ${historyUserFilter === m.id ? "selected" : ""}>${esc(m.name)}</option>`).join("")}
        </select>
      </div>
      <div class="helper-tip">
        Gumb <b>↩ Poništi samo ovu izmjenu</b> vraća isključivo taj pojedini segment na stanje prije promjene — svi ostali dijelovi pjesme (npr. tuđe dobre note u forspilu) ostaju netaknuti!
      </div>
    `;

    if (!list.length) {
      html += `<div style="padding:20px;text-align:center;color:var(--text-muted);">Još nema zabilježenih promjena za odabrani filter.</div>`;
    } else {
      html += list.slice(0, 80).map(h => {
        const mem = RitmoCollab.getMember(h.userId) || { initials: "?", color: "#64748b", name: h.userName || "?" };
        return `
          <div class="history-item">
            <div style="flex:1;min-width:220px;">
              <div class="history-meta">
                <span class="avatar-xs" style="background:${esc(mem.color)};">${esc(mem.initials)}</span>
                <strong>${esc(mem.name)}</strong>
                <span style="color:var(--text-muted);">· ${esc(formatDateTime(h.ts))}</span>
                <span class="mini-tag">${esc(h.songTitle || "")}</span>
                <span class="block-type-pill">${esc(h.blockLabel || "")}</span>
              </div>
              <div class="history-sub">${esc(h.action || "Izmjena")}</div>
            </div>
            <div style="display:flex;gap:5px;align-items:center;">
              ${h.beforeBlock ? `<button class="btn btn-xs" onclick="revertSingleHistoryItem('${h.id}')">↩ Poništi samo ovu izmjenu</button>` : ""}
            </div>
          </div>
        `;
      }).join("");
    }
    body.innerHTML = html;
  } else {
    const snaps = state.snapshots || [];
    let html = `<div class="helper-tip">Spremljene verzije čuvaju kompletno stanje svih pjesama. Prije vraćanja starije verzije RITMO automatski sprema sigurnosnu verziju trenutnog stanja.</div>`;
    if (!snaps.length) {
      html += `<div style="padding:20px;text-align:center;color:var(--text-muted);">Još nema ručno spremljenih verzija. Kliknite <b>📸 Spremi trenutnu verziju</b> dolje.</div>`;
    } else {
      html += snaps.map(sn => {
        const mem = RitmoCollab.getMember(sn.userId) || { initials: "?", color: "#64748b", name: sn.userName || "?" };
        return `
          <div class="history-item">
            <div>
              <div class="history-meta">
                <span class="avatar-xs" style="background:${esc(mem.color)};">${esc(mem.initials)}</span>
                <strong>${esc(sn.label)}</strong>
              </div>
              <div class="history-sub">Spremio/la ${esc(mem.name)} · ${esc(formatDateTime(sn.ts))} · ${sn.songCount || (sn.songs ? sn.songs.length : 0)} pjesama</div>
            </div>
            <button class="btn btn-sm btn-primary" onclick="restoreSnapshot('${sn.id}')">⏮ Vrati verziju</button>
          </div>
        `;
      }).join("");
    }
    body.innerHTML = html;
  }
}

function revertSingleHistoryItem(histId) {
  const h = (state.history || []).find(x => x.id === histId);
  if (!h || !h.beforeBlock) return;
  const song = state.songs.find(s => s.id === h.songId);
  if (!song) { showToast("Pjesma više ne postoji."); return; }
  const locker = RitmoCollab.getBlockLocker(song.id, h.blockId);
  if (locker) { showToast(`🔒 ${locker.name} trenutno uređuje taj segment — pričekajte trenutak.`); return; }
  if (!confirm(`Vratiti samo segment "${h.blockLabel}" u pjesmi "${song.title}" na stanje prije izmjene korisnika ${h.userName}? Ostali segmenti ostaju nepromijenjeni.`)) return;

  const idx = song.blocks.findIndex(b => b.id === h.blockId);
  const restored = JSON.parse(JSON.stringify(h.beforeBlock));
  const u = RitmoCollab.getCurrentUser();
  restored.updatedAt = Date.now();
  if (u) { restored.updatedBy = u.id; restored.updatedByName = u.name; }

  const prevState = idx >= 0 ? JSON.parse(JSON.stringify(song.blocks[idx])) : null;
  if (idx >= 0) song.blocks[idx] = restored;
  else song.blocks.push(restored);

  if (u) {
    state.history.unshift({
      id: uid("hist"), ts: Date.now(), userId: u.id, userName: u.name,
      songId: song.id, songTitle: song.title, blockId: restored.id,
      blockLabel: restored.label || restored.kind || "Segment",
      action: `Poništena izmjena (${h.userName} · ${formatDateTime(h.ts)})`,
      beforeBlock: prevState, afterBlock: JSON.parse(JSON.stringify(restored))
    });
  }
  syncEditBaseline();
  commitSaveNow(false, `Segment "${restored.label || restored.kind}" vraćen!`, { forceOverwrite: true });
  renderWorkspace();
  renderHistoryModalBody();
}

async function restoreSnapshot(snapId) {
  const sn = await RitmoCollab.fetchSnapshotFull(snapId);
  if (!sn || !Array.isArray(sn.songs)) { showToast("Verzija nije pronađena."); return; }
  if (!confirm(`Vratiti sve pjesme na verziju "${sn.label}" (${formatDateTime(sn.ts)})? Trenutno stanje bit će automatski spremljeno kao sigurnosna verzija.`)) return;

  const u = RitmoCollab.getCurrentUser();
  const autoSnap = {
    id: uid("snap"), ts: Date.now(),
    userId: u ? u.id : "system", userName: u ? u.name : "Sustav",
    label: "Auto-backup prije vraćanja (" + sn.label + ")",
    songCount: state.songs.length,
    songs: JSON.parse(JSON.stringify(state.songs))
  };
  state.snapshots.unshift(autoSnap);
  await RitmoCollab.saveSnapshot(autoSnap, state.snapshots);

  state.songs = JSON.parse(JSON.stringify(sn.songs)).map(normalizeSong).filter(Boolean);
  state.deletedSongs = {};
  if (!state.songs.some(s => s.id === activeSongId)) activeSongId = state.songs[0] ? state.songs[0].id : null;
  syncEditBaseline();
  await commitSaveNow(false, `Vraćena verzija "${sn.label}".`, { forceOverwrite: true, orderDirty: true });
  renderAll();
  renderHistoryModalBody();
}

function getSong() {
  return state.songs.find(s => s.id === activeSongId) || state.songs[0] || null;
}

function esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function escJsArg(s) {
  return esc(String(s == null ? "" : s)
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\\'")
    .replace(/\n/g, "\\n")
    .replace(/\r/g, ""));
}

async function manageWakeLock(active) {
  try {
    if (active && "wakeLock" in navigator) {
      if (!wakeLockSentinel) {
        wakeLockSentinel = await navigator.wakeLock.request("screen");
        wakeLockSentinel.addEventListener("release", () => { wakeLockSentinel = null; });
      }
    } else if (!active && wakeLockSentinel) {
      await wakeLockSentinel.release();
      wakeLockSentinel = null;
    }
  } catch (e) {}
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && viewMode !== "edit") manageWakeLock(true);
});

function onToastActionClick() {
  const fn = toastActionFn;
  toastActionFn = null;
  const t = document.getElementById("toast");
  if (t) { t.classList.remove("show", "has-action"); }
  if (typeof fn === "function") fn();
}

function showToast(msg, actionObj = null) {
  const t = document.getElementById("toast");
  if (!t) return;
  toastActionFn = actionObj && typeof actionObj.onClick === "function" ? actionObj.onClick : null;
  if (toastActionFn) {
    t.innerHTML = `<span>${esc(msg)}</span><button class="toast-action-btn" onclick="onToastActionClick()">${esc(actionObj.label || "Poništi")}</button>`;
    t.classList.add("has-action");
  } else {
    t.textContent = msg;
    t.classList.remove("has-action");
  }
  t.classList.add("show");
  clearTimeout(t._timer);
  t._timer = setTimeout(() => {
    t.classList.remove("show", "has-action");
    toastActionFn = null;
  }, toastActionFn ? 5200 : 2600);
}

/* ============================================================================
   PURE EU MUSIC THEORY (H / B) & TRANSPOSITION
   ============================================================================ */
function useFlatsForKey(keyStr) { return FLAT_KEYS.has(keyStr || ""); }

function formatPitchEU(semi, preferFlat) {
  const s = ((semi % 12) + 12) % 12;
  return preferFlat ? EU_FLATS[s] : EU_SHARPS[s];
}

function transposeChordToken(chordStr, semis, preferFlat) {
  if (!chordStr) return "";
  if (/^n\.?c\.?$/i.test(chordStr.trim())) return chordStr.trim();
  if (chordStr.includes(" ")) {
    return chordStr.split(/\s+/).map(tok => transposeChordToken(tok, semis, preferFlat)).join(" ");
  }
  const m = chordStr.match(/^([A-H](?:#|b)?)([^\/]*)(?:\/([A-H](?:#|b)?))?$/);
  if (!m) return chordStr;
  const root = m[1], qual = m[2] || "", bass = m[3];
  const rSemi = NOTE_TO_SEMI[root];
  if (rSemi === undefined) return chordStr;
  let res = formatPitchEU(rSemi + semis, preferFlat) + qual;
  if (bass && NOTE_TO_SEMI[bass] !== undefined) {
    res += "/" + formatPitchEU(NOTE_TO_SEMI[bass] + semis, preferFlat);
  }
  return res;
}

function transposeMelodyString(str, semis, preferFlat) {
  if (!str || semis === 0) return str || "";
  return str.replace(/(\{[^}]*\})|(\b[A-H](?:#|b)?(?=(?:[\s\|\:\-\/\.\,\)]|$|[hp][A-H])))/g, (m, brace, note) => {
    if (brace) return brace;
    const s = NOTE_TO_SEMI[note];
    if (s === undefined) return m;
    return formatPitchEU(s + semis, preferFlat);
  });
}

function getEffectiveKey(song) {
  const baseKey = (song && song.key) ? song.key : "G";
  if (transposeOffset === 0) return baseKey;
  return RitmoNotation.transposeKeyName(baseKey, transposeOffset);
}

function getDiatonicChordsForKey(keyStr) {
  const m = (keyStr || "G").match(/^([A-H][#b]?)(m?)$/);
  const root = m ? m[1] : "G";
  const isMinor = m ? m[2] === "m" : false;
  const rSemi = NOTE_TO_SEMI[root] ?? 7;
  const prefFlat = useFlatsForKey(keyStr);
  const intervals = isMinor
    ? [[0,"m"],[2,"dim"],[3,""],[5,"m"],[7,"m"],[7,"7"],[8,""],[10,""]]
    : [[0,""],[2,"m"],[4,"m"],[5,""],[7,""],[7,"7"],[9,"m"],[11,"dim"]];
  const primary = intervals.map(([st, q]) => formatPitchEU(rSemi + st, prefFlat) + q);
  const extras = [
    formatPitchEU(rSemi + 0, prefFlat) + "7",
    formatPitchEU(rSemi + 2, prefFlat) + "7",
    formatPitchEU(rSemi + 4, prefFlat) + "7",
    formatPitchEU(rSemi + 9, prefFlat) + "7",
    formatPitchEU(rSemi + 5, prefFlat) + "m",
    formatPitchEU(rSemi + 1, prefFlat) + (isMinor ? "m" : ""),
    "n.c."
  ];
  return [...new Set([...primary, ...extras])];
}

/* ============================================================================
   UI GLOBAL CONTROLS (SIDEBAR, THEME, MODES, METRONOME, TYPOGRAPHY)
   ============================================================================ */
function toggleSidebar() {
  prefs.sidebarHidden = !prefs.sidebarHidden;
  savePrefs();
  updateShellClasses();
}

function toggleTheme() { setUserTheme(prefs.theme === "dark" ? "light" : "dark"); }

function updateShellClasses() {
  const shell = document.getElementById("studioShell");
  shell.classList.toggle("sidebar-hidden", !!prefs.sidebarHidden);
  shell.classList.toggle("preview-wide", viewMode !== "edit");
  const lp = document.querySelector(".left-panel");
  if (lp) lp.classList.toggle("readonly", viewMode !== "edit");
}

function setViewMode(mode) {
  viewMode = mode;
  stopAutoScroll(false);
  if (mode === "edit") {
    if (stageFullscreen) toggleStageFullscreen(false);
    RitmoAudio.stopMetronome();
    metroBeatDisplay = "";
    manageWakeLock(false);
  } else if (mode === "gaza") {
    manageWakeLock(true);
    previewLayers.chords = true; previewLayers.melody = false; previewLayers.highlights = true;
    previewLayers.notes = true; previewLayers.notation = false; previewLayers.audio = false;
  } else if (mode === "proba") {
    Object.keys(previewLayers).forEach(k => previewLayers[k] = true);
    manageWakeLock(true);
  }
  if (mode !== "edit") activeEditBlockId = null;
  if (mode === "edit") syncEditBaseline();
  syncMyPresence();
  closeChordPopover();
  renderAll();
}

/* --- F2: PREV / NEXT SONG NAVIGATION IN CURRENT SET / FILTER --- */
function getActiveSongNavInfo() {
  const list = getFilteredSongs();
  const idx = list.findIndex(s => s.id === activeSongId);
  return { list, idx, total: list.length };
}

function navigateSong(delta) {
  const { list, idx, total } = getActiveSongNavInfo();
  if (total <= 1) return;
  const nextIdx = idx < 0 ? 0 : (idx + delta + total) % total;
  selectSong(list[nextIdx].id);
  const sc = document.querySelector(".workspace-scroll");
  if (sc) sc.scrollTop = 0;
}

/* --- F3: AUTO-SCROLL & STAGE FULLSCREEN --- */
function stopAutoScroll(refreshUi = true) {
  autoScrollRunning = false;
  if (autoScrollRaf) { cancelAnimationFrame(autoScrollRaf); autoScrollRaf = null; }
  autoScrollLastTs = 0;
  autoScrollFrac = 0;
  if (refreshUi) { renderSongToolbar(); renderStageFloatBar(); }
}

function toggleAutoScroll() {
  if (autoScrollRunning) { stopAutoScroll(true); return; }
  const sc = document.querySelector(".workspace-scroll");
  if (!sc) return;
  autoScrollRunning = true;
  autoScrollLastTs = performance.now();
  autoScrollFrac = 0;
  renderSongToolbar();
  renderStageFloatBar();
  const step = (ts) => {
    if (!autoScrollRunning) return;
    const dt = Math.min(0.1, (ts - autoScrollLastTs) / 1000);
    autoScrollLastTs = ts;
    const spd = Math.max(1, Math.min(10, Number(prefs.autoScrollSpeed) || 3));
    const pxPerSec = 5 + (spd - 1) * 5.8; // 5 px/s (slow) to ~57 px/s
    autoScrollFrac += pxPerSec * dt;
    if (autoScrollFrac >= 1) {
      const whole = Math.floor(autoScrollFrac);
      sc.scrollTop += whole;
      autoScrollFrac -= whole;
    }
    if (sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 2) {
      stopAutoScroll(true);
      showToast("Kraj pjesme — Auto-scroll zaustavljen.");
      return;
    }
    autoScrollRaf = requestAnimationFrame(step);
  };
  autoScrollRaf = requestAnimationFrame(step);
}

function setAutoScrollSpeed(val) {
  prefs.autoScrollSpeed = Math.max(1, Math.min(10, Number(val) || 3));
  savePrefs();
  renderSongToolbar();
  renderStageFloatBar();
}

function toggleStageFullscreen(forceState = null) {
  stageFullscreen = (forceState === null) ? !stageFullscreen : !!forceState;
  document.body.classList.toggle("stage-fullscreen", stageFullscreen);
  renderStageFloatBar();
  renderSongToolbar();
}

function renderStageFloatBar() {
  const bar = document.getElementById("stageFloatBar");
  if (!bar) return;
  if (!stageFullscreen || viewMode === "edit") { bar.innerHTML = ""; return; }
  const nav = getActiveSongNavInfo();
  const s = getSong();
  const bpmNum = parseInt((s && s.bpm) || 110, 10) || 110;
  const metroOn = RitmoAudio.isMetronomeRunning();
  bar.innerHTML = `
    <button class="btn btn-xs" onclick="navigateSong(-1)" ${nav.total <= 1 ? "disabled" : ""} title="Prethodna pjesma">◀</button>
    <span style="font-size:0.78rem;font-weight:800;min-width:34px;text-align:center;">${nav.idx >= 0 ? (nav.idx + 1) : 0}/${nav.total}</span>
    <button class="btn btn-xs" onclick="navigateSong(1)" ${nav.total <= 1 ? "disabled" : ""} title="Sljedeća pjesma">▶</button>
    <button class="btn btn-xs ${autoScrollRunning ? 'btn-primary' : ''}" onclick="toggleAutoScroll()" title="Auto-scroll">${autoScrollRunning ? "⏸ Scroll" : "⏬ Scroll"}</button>
    <button class="btn btn-xs ${metroOn ? 'btn-primary' : ''}" onclick="toggleSongMetronome()" title="Metronom">${bpmNum} BPM</button>
    <button class="btn btn-xs btn-primary" onclick="toggleStageFullscreen(false)" title="Izađi iz punog ekrana (Esc)">✕ Izađi</button>
  `;
}

/* --- F5: CLEAN PRINT / PDF --- */
function printActiveSong() {
  stopAutoScroll(false);
  if (stageFullscreen) toggleStageFullscreen(false);
  window.print();
}

/* --- F6: NOTATION PLAYBACK SPEED --- */
function setNotationSpeed(val) {
  prefs.notationSpeed = Number(val) || 1;
  savePrefs();
  renderWorkspace();
}

function capturePvSnapshot() {
  return {
    pvLyricSize: prefs.pvLyricSize,
    pvChordSize: prefs.pvChordSize,
    pvLineGap: prefs.pvLineGap,
    pvBlockGap: prefs.pvBlockGap,
    pvSpacingPreset: prefs.pvSpacingPreset || "normal",
    transposeOffset,
    previewLayers: { ...previewLayers }
  };
}

function pushPvUndo() {
  pvUndoStack.push(capturePvSnapshot());
  if (pvUndoStack.length > 60) pvUndoStack.shift();
  pvRedoStack = [];
}

function applyPvSnapshot(snap) {
  prefs.pvLyricSize = snap.pvLyricSize;
  prefs.pvChordSize = snap.pvChordSize;
  prefs.pvLineGap = snap.pvLineGap;
  prefs.pvBlockGap = snap.pvBlockGap;
  prefs.pvSpacingPreset = snap.pvSpacingPreset || "normal";
  prefs.pvCompact = (prefs.pvSpacingPreset === "compact" || prefs.pvSpacingPreset === "ultra");
  transposeOffset = snap.transposeOffset || 0;
  Object.keys(previewLayers).forEach(k => {
    if (snap.previewLayers && typeof snap.previewLayers[k] === "boolean") {
      previewLayers[k] = snap.previewLayers[k];
    }
  });
  savePrefs();
  applyThemeAndTypography();
  renderSongToolbar();
  renderWorkspace();
}

function undoPvSettings() {
  if (!pvUndoStack.length) return;
  pvRedoStack.push(capturePvSnapshot());
  const prev = pvUndoStack.pop();
  applyPvSnapshot(prev);
}

function redoPvSettings() {
  if (!pvRedoStack.length) return;
  pvUndoStack.push(capturePvSnapshot());
  const next = pvRedoStack.pop();
  applyPvSnapshot(next);
}

function togglePreviewLayer(k) {
  if (viewMode !== "edit") pushPvUndo();
  previewLayers[k] = !previewLayers[k];
  savePrefs();
  renderSongToolbar();
  renderWorkspace();
}

function adjustPvSize(prop, delta, min, max) {
  pushPvUndo();
  prefs[prop] = Math.max(min, Math.min(max, Math.round(((prefs[prop] ?? 7) + delta) * 2) / 2));
  savePrefs();
  applyThemeAndTypography();
  renderSongToolbar();
}

function setPvSpacingPreset(presetKey) {
  const sp = PV_SPACING_PRESETS[presetKey];
  if (!sp) return;
  pushPvUndo();
  prefs.pvSpacingPreset = presetKey;
  prefs.pvLineGap = sp.lineGap;
  prefs.pvBlockGap = sp.blockGap;
  prefs.pvCompact = (presetKey === "compact" || presetKey === "ultra");
  savePrefs();
  applyThemeAndTypography();
  renderSongToolbar();
  renderWorkspace();
}

function toggleSongMetronome() {
  const s = getSong();
  if (!s) return;
  if (RitmoAudio.isMetronomeRunning()) {
    RitmoAudio.stopMetronome();
    metroBeatDisplay = "";
    updateMetronomeVisuals(false, false);
    return;
  }
  const bpm = parseInt(s.bpm, 10) || 110;
  RitmoAudio.startMetronome(bpm, s.meter || "4/4", (beatIdx, totalBeats, running) => {
    metroBeatDisplay = (running && beatIdx >= 0) ? ` · ${beatIdx + 1}/${totalBeats}` : "";
    updateMetronomeVisuals(running, beatIdx >= 0, bpm);
  });
  showToast(`Metronom uključen: ${bpm} BPM (${s.meter || "4/4"})`);
}

function updateMetronomeVisuals(running, flash, bpmOverride = null) {
  const s = getSong();
  const bpmNum = bpmOverride || (s ? (parseInt(s.bpm, 10) || 110) : 110);
  document.querySelectorAll(".bpm-btn").forEach(btn => {
    btn.classList.toggle("playing", running);
    const lbl = btn.querySelector(".bpm-label");
    if (lbl) lbl.textContent = `${bpmNum} BPM${running ? metroBeatDisplay : ""}`;
    if (flash) {
      btn.classList.add("beat-flash");
      setTimeout(() => btn.classList.remove("beat-flash"), 90);
    } else {
      btn.classList.remove("beat-flash");
    }
  });
}

/* ============================================================================
   RENDERING — SIDEBAR, RIGHT PALETTE, TOOLBAR, WORKSPACE
   ============================================================================ */
function getAllTags() {
  const map = new Map();
  state.songs.forEach(s => {
    (s.tags || []).forEach(tg => {
      const k = tg.trim();
      if (k) map.set(k, (map.get(k) || 0) + 1);
    });
  });
  return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0], "hr"));
}

function pushLibraryUndo(desc = "") {
  libraryUndoStack.push({
    songs: JSON.parse(JSON.stringify(state.songs)),
    tagOrders: JSON.parse(JSON.stringify(state.tagOrders || {})),
    deletedSongs: JSON.parse(JSON.stringify(state.deletedSongs || {})),
    activeSongId,
    desc
  });
  if (libraryUndoStack.length > 30) libraryUndoStack.shift();
  libraryRedoStack = [];
}

function undoLibraryAction() {
  if (!libraryUndoStack.length) return;
  libraryRedoStack.push({
    songs: JSON.parse(JSON.stringify(state.songs)),
    tagOrders: JSON.parse(JSON.stringify(state.tagOrders || {})),
    deletedSongs: JSON.parse(JSON.stringify(state.deletedSongs || {})),
    activeSongId
  });
  const snap = libraryUndoStack.pop();
  state.songs = snap.songs;
  state.tagOrders = snap.tagOrders || {};
  state.deletedSongs = snap.deletedSongs || {};
  activeSongId = snap.activeSongId && state.songs.some(s => s.id === snap.activeSongId)
    ? snap.activeSongId
    : (state.songs[0] ? state.songs[0].id : null);
  selectedSongIds.clear();
  syncEditBaseline();
  saveState("Undo brisanja pjesme", null, true, { forceFullSync: true, orderDirty: true });
  renderAll();
  showToast("↶ Vraćeno prethodno stanje popisa pjesama.");
}

function redoLibraryAction() {
  if (!libraryRedoStack.length) return;
  libraryUndoStack.push({
    songs: JSON.parse(JSON.stringify(state.songs)),
    tagOrders: JSON.parse(JSON.stringify(state.tagOrders || {})),
    deletedSongs: JSON.parse(JSON.stringify(state.deletedSongs || {})),
    activeSongId
  });
  const snap = libraryRedoStack.pop();
  state.songs = snap.songs;
  state.tagOrders = snap.tagOrders || {};
  state.deletedSongs = snap.deletedSongs || {};
  activeSongId = snap.activeSongId && state.songs.some(s => s.id === snap.activeSongId)
    ? snap.activeSongId
    : (state.songs[0] ? state.songs[0].id : null);
  selectedSongIds.clear();
  syncEditBaseline();
  saveState("Redo brisanja pjesme", null, true, { forceFullSync: true, orderDirty: true });
  renderAll();
  showToast("↷ Ponovljena radnja na popisu pjesama.");
}

function toggleSidebarSelectMode() {
  sidebarSelectMode = !sidebarSelectMode;
  selectedSongIds.clear();
  renderSidebar();
}

function toggleSongSelection(e, songId) {
  e.stopPropagation();
  if (selectedSongIds.has(songId)) selectedSongIds.delete(songId);
  else selectedSongIds.add(songId);
  renderSidebar();
}

function setSongSortMode(mode) {
  prefs.songSortMode = mode || "manual";
  savePrefs();
  renderSidebar();
  if (viewMode !== "edit") { renderSongToolbar(); renderStageFloatBar(); }
}

function songLyricsBlob(s) {
  const parts = [];
  if (s.notes) parts.push(s.notes);
  (s.blocks || []).forEach(b => {
    if (b.label) parts.push(b.label);
    if (b.note) parts.push(b.note);
    if (b.text) parts.push(b.text);
    if (b.type === "lyric") (b.lines || []).forEach(l => { if (l.text) parts.push(l.text); });
  });
  return parts.join(" ").toLowerCase();
}

function getFilteredSongs() {
  const q = searchQuery.trim().toLowerCase();
  const mode = prefs.songSortMode || "manual";

  let list = state.songs.filter(s => {
    if (activeTagFilter !== "__ALL__" && !(s.tags || []).includes(activeTagFilter)) return false;
    s._lyricMatch = false;
    if (!q) return true;
    const metaHay = [s.title, s.artist, (s.tags || []).join(" "), s.key].join(" ").toLowerCase();
    if (metaHay.includes(q)) return true;
    // F8: Full-text lyric search!
    if (songLyricsBlob(s).includes(q)) {
      s._lyricMatch = true;
      return true;
    }
    return false;
  });

  if (mode === "manual") {
    if (activeTagFilter !== "__ALL__" && state.tagOrders && Array.isArray(state.tagOrders[activeTagFilter])) {
      const ord = state.tagOrders[activeTagFilter];
      const rank = new Map(ord.map((id, i) => [id, i]));
      list = [...list].sort((a, b) => {
        const ra = rank.has(a.id) ? rank.get(a.id) : 999999;
        const rb = rank.has(b.id) ? rank.get(b.id) : 999999;
        return ra - rb;
      });
    }
  } else if (mode === "alpha") {
    list = [...list].sort((a, b) => (a.title || "").localeCompare(b.title || "", "hr"));
  } else if (mode === "artist") {
    list = [...list].sort((a, b) => (a.artist || "žžž").localeCompare(b.artist || "žžž", "hr") || (a.title || "").localeCompare(b.title || "", "hr"));
  } else if (mode === "updated") {
    list = [...list].sort((a, b) => (b.updatedAt || b.rev || 0) - (a.updatedAt || a.rev || 0));
  } else if (mode === "key") {
    list = [...list].sort((a, b) => (a.key || "").localeCompare(b.key || "", "hr") || (a.title || "").localeCompare(b.title || "", "hr"));
  }
  return list;
}

function selectAllFilteredSongs() {
  const filtered = getFilteredSongs();
  const allSel = filtered.length > 0 && filtered.every(s => selectedSongIds.has(s.id));
  if (allSel) filtered.forEach(s => selectedSongIds.delete(s.id));
  else filtered.forEach(s => selectedSongIds.add(s.id));
  renderSidebar();
}

function deleteSongFromSidebar(e, songId) {
  e.stopPropagation();
  const s = state.songs.find(x => x.id === songId);
  if (!s) return;
  if (!confirm(`Želite li obrisati pjesmu "${s.title || 'NOVA PJESMA'}"?`)) return;
  pushLibraryUndo(`Obrisana pjesma: ${s.title}`);
  state.songs = state.songs.filter(x => x.id !== songId);
  if (!state.deletedSongs) state.deletedSongs = {};
  state.deletedSongs[songId] = Date.now();
  selectedSongIds.delete(songId);
  if (activeSongId === songId) {
    activeSongId = state.songs[0] ? state.songs[0].id : null;
  }
  syncEditBaseline();
  saveState(`Obrisana pjesma "${s.title}"`, null, true, { skipSongDirty: true, deletedIds: [songId], orderDirty: true });
  renderAll();
  showToast(`Pjesma "${s.title}" obrisana.`, { label: "↶ Poništi", onClick: undoLibraryAction });
}

function deleteSelectedSongs() {
  if (!selectedSongIds.size) return;
  const count = selectedSongIds.size;
  if (!confirm(`Želite li trajno ukloniti ${count} označenih pjesama s popisa?`)) return;
  pushLibraryUndo(`Obrisano ${count} pjesama`);
  const delIds = [...selectedSongIds];
  if (!state.deletedSongs) state.deletedSongs = {};
  const now = Date.now();
  delIds.forEach(id => { state.deletedSongs[id] = now; });
  state.songs = state.songs.filter(s => !selectedSongIds.has(s.id));
  if (!state.songs.some(s => s.id === activeSongId)) {
    activeSongId = state.songs[0] ? state.songs[0].id : null;
  }
  selectedSongIds.clear();
  sidebarSelectMode = false;
  syncEditBaseline();
  saveState(`Obrisano ${count} označenih pjesama`, null, true, { skipSongDirty: true, deletedIds: delIds, orderDirty: true });
  renderAll();
  showToast(`Obrisano ${count} pjesama.`, { label: "↶ Poništi", onClick: undoLibraryAction });
}

/* --- F2: DRAG & DROP REORDERING OF SONGS (GLOBAL OR PER-TAG ORDER!) --- */
function onSongDragStart(e, songId) {
  songDragId = songId;
  e.dataTransfer.setData("text/plain", "song:" + songId);
  e.dataTransfer.effectAllowed = "move";
  e.currentTarget.classList.add("song-dragging");
}
function onSongDragEnd() {
  songDragId = null;
  document.querySelectorAll(".song-item").forEach(el => el.classList.remove("song-dragging", "song-drop-above", "song-drop-below"));
}
function onSongDragOver(e, targetId) {
  if (!songDragId || songDragId === targetId) return;
  e.preventDefault();
  const rect = e.currentTarget.getBoundingClientRect();
  const above = (e.clientY - rect.top) < rect.height / 2;
  e.currentTarget.classList.toggle("song-drop-above", above);
  e.currentTarget.classList.toggle("song-drop-below", !above);
}
function onSongDragLeave(e) {
  e.currentTarget.classList.remove("song-drop-above", "song-drop-below");
}
function onSongDrop(e, targetId) {
  e.preventDefault();
  const rect = e.currentTarget.getBoundingClientRect();
  const above = (e.clientY - rect.top) < rect.height / 2;
  e.currentTarget.classList.remove("song-drop-above", "song-drop-below");
  if (!songDragId || songDragId === targetId) return;

  if (activeTagFilter !== "__ALL__") {
    // Reorder within THIS tag/set without disturbing global song order!
    const currentOrder = getFilteredSongs().map(s => s.id);
    const fromIdx = currentOrder.indexOf(songDragId);
    if (fromIdx >= 0) currentOrder.splice(fromIdx, 1);
    let toIdx = currentOrder.indexOf(targetId);
    if (toIdx < 0) toIdx = currentOrder.length;
    else if (!above) toIdx += 1;
    currentOrder.splice(toIdx, 0, songDragId);
    if (!state.tagOrders) state.tagOrders = {};
    state.tagOrders[activeTagFilter] = currentOrder;
    saveState(`Promijenjen redoslijed seta "${activeTagFilter}"`, null, true, { skipSongDirty: true, orderDirty: true });
    showToast(`Redoslijed seta "${activeTagFilter}" ažuriran.`);
  } else {
    // Reorder global state.songs
    const fromIdx = state.songs.findIndex(s => s.id === songDragId);
    if (fromIdx < 0) return;
    const [moved] = state.songs.splice(fromIdx, 1);
    let toIdx = state.songs.findIndex(s => s.id === targetId);
    if (toIdx < 0) toIdx = state.songs.length;
    else if (!above) toIdx += 1;
    state.songs.splice(toIdx, 0, moved);
    saveState("Promijenjen redoslijed pjesama", null, true, { skipSongDirty: true, orderDirty: true });
  }
  songDragId = null;
  renderSidebar();
  if (viewMode !== "edit") { renderSongToolbar(); renderStageFloatBar(); }
}

function renderSidebar() {
  const undoBtn = document.getElementById("sidebarUndoBtn");
  if (undoBtn) undoBtn.disabled = libraryUndoStack.length === 0;
  const redoBtn = document.getElementById("sidebarRedoBtn");
  if (redoBtn) redoBtn.disabled = libraryRedoStack.length === 0;
  const selBtn = document.getElementById("sidebarSelectBtn");
  if (selBtn) selBtn.classList.toggle("btn-primary", sidebarSelectMode);
  const sortSel = document.getElementById("sidebarSortSelect");
  if (sortSel) sortSel.value = prefs.songSortMode || "manual";

  const tags = getAllTags();
  const tagBar = document.getElementById("tagFilterBar");
  let th = `<button class="tag-pill ${activeTagFilter === '__ALL__' ? 'active' : ''}" onclick="setTagFilter('__ALL__')">Sve (${state.songs.length})</button>`;
  tags.forEach(([t, cnt]) => {
    th += `<button class="tag-pill ${activeTagFilter === t ? 'active' : ''}" onclick="setTagFilter('${escJsArg(t)}')">${esc(t)} (${cnt})</button>`;
  });
  tagBar.innerHTML = th;

  const filtered = getFilteredSongs();
  const canDragOrder = (prefs.songSortMode || "manual") === "manual" && !searchQuery.trim();

  const batchHost = document.getElementById("sidebarBatchBar");
  if (batchHost) {
    if (sidebarSelectMode && viewMode === "edit") {
      const allSel = filtered.length > 0 && filtered.every(s => selectedSongIds.has(s.id));
      batchHost.innerHTML = `
        <div class="sidebar-batch-bar">
          <button class="btn btn-xs" onclick="selectAllFilteredSongs()">${allSel ? "Odznači sve" : "Označi sve"}</button>
          <button class="btn btn-xs btn-danger" ${selectedSongIds.size ? "" : "disabled"} onclick="deleteSelectedSongs()">🗑 Obriši (${selectedSongIds.size})</button>
        </div>
      `;
    } else {
      batchHost.innerHTML = "";
    }
  }

  const listEl = document.getElementById("songList");
  if (!filtered.length) {
    listEl.innerHTML = `<div style="padding:16px;text-align:center;color:var(--text-muted);font-size:12.5px;">Nema pjesama za ovaj filter.</div>`;
    return;
  }
  listEl.innerHTML = filtered.map(s => {
    const viewers = RitmoCollab.getSongViewers(s.id);
    const dots = viewers.length ? `<span class="song-presence-dots">${viewers.map(v => `<span class="avatar-xs" style="background:${esc(v.color)};" title="${esc(v.name)} je na ovoj pjesmi">${esc(v.initials)}</span>`).join("")}</span>` : "";
    const isSel = selectedSongIds.has(s.id);
    const dragAttrs = canDragOrder
      ? `draggable="true" ondragstart="onSongDragStart(event,'${s.id}')" ondragend="onSongDragEnd()" ondragover="onSongDragOver(event,'${s.id}')" ondragleave="onSongDragLeave(event)" ondrop="onSongDrop(event,'${s.id}')"`
      : "";
    return `
    <div class="song-item ${s.id === activeSongId ? 'active' : ''} ${isSel ? 'is-selected' : ''}" ${dragAttrs} onclick="selectSong('${s.id}')">
      <div style="display:flex;align-items:center;gap:6px;">
        ${canDragOrder ? `<span class="song-drag-handle" title="Povuci za promjenu redoslijeda${activeTagFilter !== '__ALL__' ? ' u setu ' + esc(activeTagFilter) : ''}">⠿</span>` : ""}
        ${(sidebarSelectMode && viewMode === "edit") ? `<input type="checkbox" class="song-sel-chk" ${isSel ? "checked" : ""} onclick="toggleSongSelection(event,'${s.id}')">` : ""}
        <div class="song-item-title" style="flex:1;margin-bottom:0;">${esc(s.title || "NOVA PJESMA")}</div>
        ${dots}
        <button class="song-del-btn readonly-hide" onclick="deleteSongFromSidebar(event,'${s.id}')" title="Obriši pjesmu">×</button>
      </div>
      <div class="song-item-sub" style="margin-top:4px;">
        <span class="key-badge">${esc(s.key || "?")}</span>
        <span>${esc(s.artist || "")}</span>
        ${s._lyricMatch ? `<span class="lyric-match-pill" title="Pronađeno u tekstu pjesme">stih</span>` : ""}
        ${(s.tags || []).map(t => `<span class="mini-tag">${esc(t)}</span>`).join("")}
      </div>
    </div>`;
  }).join("");
}

function renderRightPalette() {
  const song = getSong();
  const effKey = getEffectiveKey(song);
  const chords = getDiatonicChordsForKey(effKey);

  document.getElementById("paletteKeyLabel").textContent = "Tonalitet: " + effKey;
  document.getElementById("chordPaletteGrid").innerHTML = chords.map(ch => `
    <div class="palette-chord" draggable="true"
         ondragstart="onPaletteChordDragStart(event, '${escJsArg(ch)}')"
         onclick="quickTipChord('${escJsArg(ch)}')"
         title="Povuci na bilo koje slovo u stihu">
      ${esc(ch)}
    </div>
  `).join("");

  // Quick notes — CLEAN TEXT (no curly braces!) + delete × + custom creator
  document.getElementById("paletteNotePills").innerHTML = (prefs.quickNotes || []).map((n, idx) => `
    <span class="quick-note-chip ${activeQuickNote === n ? 'active' : ''}" onclick="toggleQuickNote('${escJsArg(n)}')">
      <span>${esc(n)}</span>
      <button class="qn-del" onclick="deleteQuickNote(event, ${idx})" title="Ukloni oznaku">×</button>
    </span>
  `).join("");

  // Text background highlight marker colors (any color!)
  document.getElementById("markerPaletteRow").innerHTML = HIGHLIGHT_PRESETS.map(col => `
    <button class="hl-dot ${activeHighlightColor.toLowerCase() === col ? 'active' : ''}"
            style="background:${col};" onclick="setActiveHighlightColor('${col}')" title="Odaberi boju markera"></button>
  `).join("") + `
    <input type="color" value="${esc(activeHighlightColor)}" onchange="setActiveHighlightColor(this.value)"
           style="width:28px;height:24px;border:1px solid var(--border-strong);border-radius:5px;padding:0;cursor:pointer;"
           title="Odaberi bilo koju boju">
    <button class="btn btn-xs btn-primary" onclick="highlightCurrentTextSelection()" title="Označi mišem dio teksta u stihu pa klikni">🖍 Oboji označeno</button>
  `;

  // 10 exact structure blocks
  document.getElementById("paletteBlocksGrid").innerHTML = BLOCK_TEMPLATES.map(bt => `
    <div class="palette-block" draggable="true"
         ondragstart="onPaletteBlockDragStart(event,'${escJsArg(bt.id)}')"
         onclick="appendBlock('${escJsArg(bt.id)}')"
         title="Povuci na željeno mjesto u pjesmi ili klikni">
      <span>${bt.icon} ${esc(bt.label)}</span>
    </div>
  `).join("");
}

function renderAll() {
  applyThemeAndTypography();
  updateShellClasses();
  document.querySelectorAll(".top-mode-btn").forEach(b => b.classList.toggle("active", b.dataset.mode === viewMode));
  renderTopbarPresence();
  updateAutosavePill();
  const sm = document.getElementById("syncStatusMini");
  if (sm) sm.textContent = RitmoCollab.getSyncStatus().label;
  renderSidebar();
  renderRightPalette();
  renderSongToolbar();
  renderWorkspace();
}

function renderSongToolbar() {
  const song = getSong();
  const tb = document.getElementById("songToolbar");
  if (!song) { tb.innerHTML = ""; return; }
  const effKey = getEffectiveKey(song);
  const trSign = transposeOffset > 0 ? "+" + transposeOffset : "" + transposeOffset;
  const bpmNum = parseInt(song.bpm, 10) || 110;
  const metroOn = RitmoAudio.isMetronomeRunning();

  if (viewMode === "edit") {
    const editHist = getEditHist(song.id);
    tb.innerHTML = `
      <div class="toolbar-group">
        <button class="btn btn-xs" id="editUndoBtn" onclick="undoEditAction()" ${editHist.undo.length ? "" : "disabled"} title="Poništi zadnju izmjenu u uređivanju (Ctrl/⌘+Z)">↶ Undo</button>
        <button class="btn btn-xs" id="editRedoBtn" onclick="redoEditAction()" ${editHist.redo.length ? "" : "disabled"} title="Ponovi poništenu izmjenu (Ctrl/⌘+Shift+Z)">↷ Redo</button>
        <div class="toolbar-sep"></div>
        <span style="font-size:12px;font-weight:700;color:var(--text-muted);">Transpozicija:</span>
        <button class="btn btn-sm" onclick="changeTranspose(-1)">−½</button>
        <span class="key-badge" style="font-size:12.5px;padding:3px 9px;">${esc(effKey)} (${trSign})</span>
        <button class="btn btn-sm" onclick="changeTranspose(1)">+½</button>
        ${transposeOffset !== 0 ? `<button class="btn btn-xs" onclick="resetTranspose()">Reset</button>` : ""}
        <div class="toolbar-sep"></div>
        <button class="btn btn-sm ${stagingOpen ? 'btn-primary' : ''}" onclick="toggleWholeTextStaging()">📋 Zalijepi cijeli tekst (Drag &amp; Drop)</button>
      </div>
      <div class="toolbar-group">
        <button class="btn btn-sm" onclick="duplicateActiveSong()">⎘ Dupliciraj</button>
        <button class="btn btn-sm btn-danger" onclick="deleteActiveSong()">✕ Obriši</button>
      </div>
    `;
    return;
  }

  // READ-ONLY PROBA & GAŽA TOOLBAR: Undo/Redo, Prev/Next (F2), Auto-scroll & Fullscreen (F3), Print/PDF (F5), Spacing, Transpose, BPM, Layers
  const toggleBtn = (key, label) => `
    <button class="layer-toggle ${previewLayers[key] ? 'on' : ''}" onclick="togglePreviewLayer('${key}')">
      ${previewLayers[key] ? '☑' : '☐'} ${label}
    </button>`;
  const curSpKey = (prefs.pvSpacingPreset && PV_SPACING_PRESETS[prefs.pvSpacingPreset]) ? prefs.pvSpacingPreset : "normal";
  const nav = getActiveSongNavInfo();
  const scrollSpd = Number(prefs.autoScrollSpeed) || 3;

  tb.innerHTML = `
    <div class="toolbar-group">
      <button class="btn btn-xs" onclick="navigateSong(-1)" ${nav.total <= 1 ? "disabled" : ""} title="Prethodna pjesma u trenutnom setu (ili swipe udesno)">◀</button>
      <span style="font-size:11.5px;font-weight:800;min-width:34px;text-align:center;color:var(--text-muted);" title="Pozicija u trenutnom popisu / setu">${nav.idx >= 0 ? (nav.idx + 1) : 0}/${nav.total}</span>
      <button class="btn btn-xs" onclick="navigateSong(1)" ${nav.total <= 1 ? "disabled" : ""} title="Sljedeća pjesma u trenutnom setu (ili swipe ulijevo)">▶</button>
      <div class="toolbar-sep"></div>
      <button class="btn btn-xs" onclick="undoPvSettings()" ${pvUndoStack.length ? "" : "disabled"} title="Poništi zadnju promjenu prikaza (Undo)">↶ Undo</button>
      <button class="btn btn-xs" onclick="redoPvSettings()" ${pvRedoStack.length ? "" : "disabled"} title="Ponovi poništenu promjenu (Redo)">↷ Redo</button>
      <div class="toolbar-sep"></div>
      <button class="btn btn-sm" onclick="changeTranspose(-1)" title="Pola tona dolje">−½</button>
      <span class="key-badge" style="font-size:12.5px;padding:3px 9px;">${esc(effKey)} (${trSign})</span>
      <button class="btn btn-sm" onclick="changeTranspose(1)" title="Pola tona gore">+½</button>
      ${transposeOffset !== 0 ? `<button class="btn btn-xs" onclick="resetTranspose()">Reset</button>` : ""}
      <div class="toolbar-sep"></div>
      <button class="bpm-btn ${metroOn ? 'playing' : ''}" onclick="toggleSongMetronome()" title="Klikni za pokretanje / zaustavljanje metronoma">
        <span class="bpm-dot"></span>
        <span class="bpm-label">${bpmNum} BPM${metroOn ? metroBeatDisplay : ""}</span>
      </button>
    </div>

    <div class="toolbar-group">
      <button class="btn btn-xs autoscroll-btn ${autoScrollRunning ? 'running' : ''}" onclick="toggleAutoScroll()" title="Lagano automatsko pomicanje pjesme (Auto-scroll)">${autoScrollRunning ? "⏸ Stop scroll" : "⏬ Auto-scroll"}</button>
      <select class="autoscroll-speed" onchange="setAutoScrollSpeed(this.value)" title="Brzina auto-scrolla (1 = najsporije, 10 = najbrže)">
        ${[1,2,3,4,5,6,7,8,9,10].map(v => `<option value="${v}" ${scrollSpd === v ? "selected" : ""}>Brzina ${v}</option>`).join("")}
      </select>
      <button class="btn btn-xs" onclick="toggleStageFullscreen(true)" title="Sakrij gornje trake za puni prikaz na bini / tabletu">⛶ Puni ekran</button>
      <button class="btn btn-xs" onclick="printActiveSong()" title="Ispiši ili spremi čist A4 PDF pjesme">🖨 PDF</button>
      <div class="toolbar-sep"></div>
      <span style="font-size:11.5px;font-weight:700;color:var(--text-muted);">Tekst:</span>
      <button class="btn btn-xs" onclick="adjustPvSize('pvLyricSize', -1, 12, 28)">A−</button>
      <span style="font-size:11.5px;font-weight:700;min-width:24px;text-align:center;">${prefs.pvLyricSize}</span>
      <button class="btn btn-xs" onclick="adjustPvSize('pvLyricSize', 1, 12, 28)">A+</button>

      <div class="toolbar-sep"></div>
      <span style="font-size:11.5px;font-weight:700;color:var(--text-muted);">Akordi:</span>
      <button class="btn btn-xs" onclick="adjustPvSize('pvChordSize', -1, 11, 26)">−</button>
      <span style="font-size:11.5px;font-weight:700;min-width:26px;text-align:center;">${prefs.pvChordSize}</span>
      <button class="btn btn-xs" onclick="adjustPvSize('pvChordSize', 1, 11, 26)">+</button>

      <div class="toolbar-sep"></div>
      <span style="font-size:11.5px;font-weight:700;color:var(--text-muted);">Prored:</span>
      <select class="pv-spacing-select" onchange="setPvSpacingPreset(this.value)" title="Odaberi vrstu proreda (akordi ostaju vidljivi)">
        ${Object.entries(PV_SPACING_PRESETS).map(([k, v]) => `<option value="${k}" ${curSpKey === k ? "selected" : ""}>${v.label}</option>`).join("")}
      </select>
      <button class="btn btn-xs" onclick="adjustPvSize('pvLineGap', -2, 0, 28)" title="Smanji razmak između redaka">−</button>
      <span style="font-size:11.5px;font-weight:700;min-width:22px;text-align:center;">${prefs.pvLineGap}</span>
      <button class="btn btn-xs" onclick="adjustPvSize('pvLineGap', 2, 0, 28)" title="Povećaj razmak između redaka">+</button>
    </div>

    <div class="toolbar-group">
      ${toggleBtn("chords", "Akordi")}
      ${toggleBtn("melody", "Tonovi")}
      ${toggleBtn("highlights", "Boje teksta")}
      ${toggleBtn("notes", "Napomene")}
      ${toggleBtn("notation", "Note")}
      ${toggleBtn("audio", "Audio")}
    </div>
  `;
  renderStageFloatBar();
}

function renderWorkspace() {
  const song = getSong();
  const host = document.getElementById("workspaceInner");
  if (!song) {
    host.innerHTML = `<div class="card" style="padding:36px;text-align:center;">
      <h3>Nema odabrane pjesme</h3>
      <p style="color:var(--text-muted);">Kliknite <b>+ Nova pjesma</b> ili <b>Uvezi .md</b> u gornjem izborniku.</p>
    </div>`;
    return;
  }
  if (viewMode !== "edit") {
    host.innerHTML = renderPreviewSheet(song);
    return;
  }

  const allTags = getAllTags().map(x => x[0]);
  let html = `
    <div class="card song-header-card">
      <div class="header-grid">
        <div class="field">
          <label>Naslov pjesme</label>
          <input class="title-input" value="${esc(song.title)}" oninput="updateSongField('title', this.value)" placeholder="Naziv pjesme">
        </div>
        <div class="field">
          <label>Izvođač / Verzija</label>
          <input value="${esc(song.artist || '')}" oninput="updateSongField('artist', this.value)" placeholder="Izvođač / Verzija">
        </div>
        <div class="field">
          <label>Tonalitet</label>
          <select onchange="updateSongField('key', this.value)">
            ${RitmoNotation.ALL_KEYS.map(k => `<option value="${k}" ${song.key === k ? "selected" : ""}>${k}</option>`).join("")}
          </select>
        </div>
        <div class="field">
          <label>Mjera</label>
          <select onchange="updateSongField('meter', this.value)">
            ${["4/4","2/4","3/4","6/8","7/8","9/8"].map(m => `<option value="${m}" ${song.meter === m ? "selected" : ""}>${m}</option>`).join("")}
          </select>
        </div>
        <div class="field">
          <label>Tempo (BPM)</label>
          <input type="number" min="40" max="240" value="${esc(song.bpm || '')}" oninput="updateSongField('bpm', this.value)" placeholder="120">
        </div>
      </div>

      <div class="field">
        <label>Tagovi → automatski grupiraju pjesme u setove (Enter ili zarez za dodavanje)</label>
        <div class="tags-editor">
          ${(song.tags || []).map((t, i) => `
            <span class="tag-chip">${esc(t)} <button onclick="removeSongTag(${i})" title="Ukloni tag">×</button></span>
          `).join("")}
          <input id="tagInputBox" list="existingTagsList" placeholder="npr. set1, set2…" onkeydown="onTagInputKey(event)">
          <datalist id="existingTagsList">
            ${allTags.map(t => `<option value="${esc(t)}"></option>`).join("")}
          </datalist>
        </div>
      </div>

      <div class="header-row2">
        <div class="field">
          <label>YouTube poveznica</label>
          <div class="yt-wrap">
            <input value="${esc(song.yt || '')}" oninput="updateSongField('yt', this.value)" placeholder="https://youtu.be/...">
            ${song.yt ? `<a class="btn btn-sm" href="${esc(song.yt)}" target="_blank" rel="noopener">▶ YT</a>` : ""}
          </div>
        </div>
        <div class="field">
          <label>Opća napomena za pjesmu</label>
          <input value="${esc(song.notes || '')}" oninput="updateSongField('notes', this.value)" placeholder="npr. ponoviti od žutog dijela, bez uvoda…">
        </div>
      </div>

      <div style="margin-top:10px;">
        <div style="display:flex;align-items:center;justify-content:space-between;">
          <span style="font-size:11px;font-weight:700;text-transform:uppercase;color:var(--text-muted);">Audio snimke za probe (.m4a / Drive linkovi)</span>
          <button class="btn btn-xs" onclick="addSongAudio()">+ Dodaj audio link</button>
        </div>
        <div class="audio-list">
          ${(song.audioLinks || []).map((a, idx) => `
            <span class="audio-pill">
              🎵 <a href="${esc(a.url || '#')}" target="_blank" rel="noopener">${esc(a.name)}</a>
              <button style="border:none;background:none;color:var(--accent);font-weight:800;padding:0 2px;" onclick="removeSongAudio(${idx})">×</button>
            </span>
          `).join("")}
          ${!(song.audioLinks || []).length ? `<span style="font-size:11.5px;color:var(--text-muted);">Nema dodanih snimki.</span>` : ""}
        </div>
      </div>
    </div>
  `;

  // Whole-song paste & Drag-and-Drop staging panel
  if (stagingOpen) {
    html += renderWholeTextStagingPanel();
  }

  html += `<div class="helper-tip">
    💡 <b>Brzi savjeti:</b> Povuci <b>akord</b> s desne palete na slovo ili klikni na slovo za dodavanje <b>akorda</b> ili <b>tonova/nota</b> unutar stiha. Označi dio teksta mišem i klikni <b>🖍 Oboji označeno</b> s desna za pozadinsku boju teksta.
  </div>`;

  html += renderDropZone(0);
  (song.blocks || []).forEach((blk, bIdx) => {
    html += renderBlockCard(blk, bIdx, song.blocks.length);
    html += renderDropZone(bIdx + 1);
  });

  if (!(song.blocks || []).length) {
    html += `<div class="card" style="padding:26px;text-align:center;color:var(--text-muted);">
      Pjesma je prazna. Kliknite <b>📋 Zalijepi cijeli tekst</b> iznad ili povucite blokove s desne palete (<b>STROFA</b>, <b>REFREN</b>, <b>UVOD</b>, <b>FOR</b>…).
    </div>`;
  }

  host.innerHTML = html;
}

/* --- WHOLE-SONG TEXT PASTE & DRAG-AND-DROP INTO BLOCKS --- */
function toggleWholeTextStaging() {
  stagingOpen = !stagingOpen;
  renderSongToolbar();
  renderWorkspace();
}

function detectChunkKind(text) {
  const fl = (text.split("\n")[0] || "").trim();
  if (/^(?:(\d+X)\s+)?(REF|REFREN|CHORUS)\b/i.test(fl)) return "REFREN";
  if (/^(?:(\d+X)\s+)?(UVOD|INTRO)\b/i.test(fl)) return "UVOD";
  if (/^(?:(\d+X)\s+)?FOR\b/i.test(fl)) return "FOR";
  if (/^(?:(\d+X)\s+)?(MEĐUIGRA|MEDUIGRA|SOLO|INSTRUMENTAL)\b/i.test(fl)) return "MEĐUIGRA";
  if (/^(?:(\d+X)\s+)?PRIJELAZ\b/i.test(fl)) return "PRIJELAZ";
  if (/^MODULACIJA\b/i.test(fl)) return "MODULACIJA";
  return "STROFA";
}

function renderWholeTextStagingPanel() {
  const selCount = stagingSelectedIds.size;
  return `
    <div class="staging-card">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
        <strong style="font-size:13.5px;color:var(--accent);">📋 Radni prostor — zalijepi cijeli tekst pa Drag &amp; Dropom složi blokove</strong>
        <button class="btn btn-xs" onclick="toggleWholeTextStaging()">Sakrij</button>
      </div>
      ${!stagingChunks.length ? `
        <textarea id="wholeSongPasteBox" rows="7" style="width:100%;font-family:var(--font-mono);font-size:12.5px;padding:10px;border:1px solid var(--border-strong);border-radius:7px;background:var(--surface-2);color:var(--text);"
          placeholder="Zalijepi cijeli tekst pjesme (sa ili bez akorda iznad stihova). Podijeli po odlomcima ili retcima pa povuci ili grupiraj u blokove…"></textarea>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn btn-sm btn-primary" onclick="splitWholeTextIntoChunks('paragraphs')">Podijeli po odlomcima (prazan red)</button>
          <button class="btn btn-sm" onclick="splitWholeTextIntoChunks('lines')">Podijeli po svakom retku</button>
        </div>
      ` : `
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;">
          <span style="font-size:12px;color:var(--text-muted);">Povuci odlomak na crtkane linije između blokova, povuci blok s desne palete na odlomak, ili označi više redaka:</span>
          <div style="display:flex;gap:5px;">
            <button class="btn btn-xs" onclick="selectAllStagingChunks()">${selCount === stagingChunks.length ? "Odznači sve" : "Označi sve"}</button>
            <button class="btn btn-xs btn-primary" onclick="convertAllStagingToBlocks()">Ubaci sve kao STROFE</button>
            <button class="btn btn-xs" onclick="clearStagingChunks()">Zalijepi novi tekst</button>
          </div>
        </div>
        ${selCount > 0 ? `
          <div class="staging-batch-bar">
            <strong style="font-size:12px;color:var(--accent);">Označeno (${selCount}) → spoji u blok:</strong>
            ${["STROFA","REFREN","UVOD","FOR","PRIJELAZ","MEĐUIGRA","PONOVI DIO","NAPOMENA"].map(k => `
              <button class="btn btn-xs btn-primary" onclick="convertSelectedStagingToBlock('${k}')">${k}</button>
            `).join("")}
          </div>
        ` : ""}
        <div class="staging-chunks">
          ${stagingChunks.map((ch, idx) => {
            const isSel = stagingSelectedIds.has(ch.id);
            return `
            <div class="staging-chunk ${isSel ? 'selected' : ''}" draggable="true"
                 ondragstart="onStagingChunkDragStart(event,'${ch.id}')"
                 ondragover="event.preventDefault()"
                 ondrop="onDropBlockTypeOntoChunk(event,'${ch.id}')">
              <input type="checkbox" class="staging-chunk-chk" ${isSel ? "checked" : ""}
                     onchange="toggleStagingSelect('${ch.id}', this.checked)" title="Označi za spajanje u jedan blok">
              <div class="staging-chunk-text">${esc(ch.text)}</div>
              <div class="staging-chunk-actions">
                ${["STROFA","REFREN","UVOD","FOR","PRIJELAZ","MEĐUIGRA","PONOVI DIO","MODULACIJA","NAPOMENA"].map(k => `
                  <button class="btn btn-xs" onclick="convertChunkToBlock('${ch.id}','${k}')">→ ${k}</button>
                `).join("")}
                <button class="btn btn-xs btn-danger" onclick="removeStagingChunk(${idx})">✕</button>
              </div>
            </div>`;
          }).join("")}
        </div>
      `}
    </div>
  `;
}

function splitWholeTextIntoChunks(mode) {
  const box = document.getElementById("wholeSongPasteBox");
  const raw = (box ? box.value : "").replace(/\r/g, "").trim();
  if (!raw) { showToast("Prvo zalijepite tekst pjesme."); return; }
  const parts = mode === "lines"
    ? raw.split("\n").map(x => x.trim()).filter(Boolean)
    : raw.split(/\n\s*\n+/).map(x => x.trim()).filter(Boolean);
  stagingChunks = parts.map(text => ({ id: uid("st"), text }));
  stagingSelectedIds.clear();
  renderWorkspace();
  showToast(`Pripremljeno ${stagingChunks.length} dijelova — povuci ih ili označi više i spoji u blok!`);
}

function toggleStagingSelect(chunkId, checked) {
  if (checked) stagingSelectedIds.add(chunkId);
  else stagingSelectedIds.delete(chunkId);
  renderWorkspace();
}

function selectAllStagingChunks() {
  if (stagingSelectedIds.size === stagingChunks.length) stagingSelectedIds.clear();
  else stagingChunks.forEach(c => stagingSelectedIds.add(c.id));
  renderWorkspace();
}

function clearStagingChunks() { stagingChunks = []; stagingSelectedIds.clear(); renderWorkspace(); }
function removeStagingChunk(idx) {
  const [rem] = stagingChunks.splice(idx, 1);
  if (rem) stagingSelectedIds.delete(rem.id);
  renderWorkspace();
}

function onStagingChunkDragStart(e, chunkId) {
  dragPayload = { kind: "staging_chunk", chunkId };
  e.dataTransfer.setData("text/plain", "staging:" + chunkId);
  e.dataTransfer.effectAllowed = "move";
}

function onDropBlockTypeOntoChunk(e, chunkId) {
  if (!dragPayload || dragPayload.kind !== "new_block") return;
  e.preventDefault();
  e.stopPropagation();
  convertChunkToBlock(chunkId, dragPayload.templateType);
  dragPayload = null;
}

function buildBlockFromChunkText(kind, chunkText) {
  const rawLines = chunkText.replace(/\r/g, "").split("\n").map(x => x.trim()).filter(Boolean);
  if (kind === "NAPOMENA") {
    return { id: uid("b"), type: "note", kind: "NAPOMENA", label: "NAPOMENA", text: chunkText, notations: [] };
  }
  if (kind === "PONOVI DIO") {
    return { id: uid("b"), type: "ref_link", kind: "PONOVI DIO", label: rawLines[0] || "2X REF", detail: rawLines.slice(1).join(" "), notations: [] };
  }
  if (kind === "MODULACIJA") {
    return { id: uid("b"), type: "modulation", kind: "MODULACIJA", label: rawLines.join(" ") || "Modulacija pol tona gore", transitionChords: "", transitionNote: "prijelaz", semitones: 1, notations: [] };
  }

  // Smart chords-only instrumental detection for UVOD / FOR / MEĐUIGRA
  if ((kind === "UVOD" || kind === "FOR" || kind === "MEĐUIGRA") && rawLines.length > 0) {
    let label = kind, repeat = "", bodyLines = [...rawLines];
    const mHead = bodyLines[0].match(/^(?:(\d+X)\s+)?(UVOD|INTRO|FOR|MEĐUIGRA|MEDUIGRA|SOLO)\b(.*)$/i);
    if (mHead) {
      repeat = (mHead[1] || "").toUpperCase();
      label = kind;
      if (mHead[3] && mHead[3].trim()) bodyLines[0] = mHead[3].trim();
      else bodyLines.shift();
    }
    const allChordsOnly = bodyLines.length > 0 && bodyLines.every(l => isChordOnlyLine(l));
    if (allChordsOnly) {
      const bars = [];
      bodyLines.join(" | ").split("|").map(x => x.trim()).filter(Boolean).forEach(seg => {
        const repS = seg.includes("||:");
        const repE = seg.includes(":||");
        const cleanChord = seg.replace(/\|\|:|:\|\|/g, "").trim();
        if (cleanChord) bars.push({ id: uid("bar"), chord: cleanChord, chordNote: "", repeatStart: repS, repeatEnd: repE, ending: "", voices: { "Melodija": "" } });
      });
      if (bars.length) {
        return { id: uid("b"), type: "instrumental", kind, label, repeat, note: "", audio: null, notations: [], voiceNames: ["Melodija"], bars };
      }
    }
  }
  // Remove redundant heading line if identical to block kind
  let bodyStr = chunkText, label = kind, repeat = "";
  const fl = rawLines[0] || "";
  const hm = fl.match(/^(?:(\d+X)\s+)?(STROFA|KITICA|REFREN|REF|UVOD|INTRO|FOR|PRIJELAZ|MEĐUIGRA|MEDUIGRA|SOLO)\s*(\d*)$/i);
  if (hm && rawLines.length > 1) {
    repeat = (hm[1] || "").toUpperCase();
    label = (kind + (hm[3] ? " " + hm[3] : "")).trim();
    bodyStr = chunkText.split("\n").slice(1).join("\n");
  }
  const lines = parseRawChordLyricBlock(bodyStr);
  return {
    id: uid("b"), type: "lyric", kind, label,
    repeat: repeat || (kind === "REFREN" ? "2X" : ""), note: "", audio: null, notations: [], lines
  };
}

function convertChunkToBlock(chunkId, kind, insertIdx = null) {
  const s = getSong(); if (!s) return;
  const idx = stagingChunks.findIndex(c => c.id === chunkId);
  if (idx < 0) return;
  const [ch] = stagingChunks.splice(idx, 1);
  stagingSelectedIds.delete(ch.id);
  const blk = buildBlockFromChunkText(kind, ch.text);
  if (insertIdx === null) s.blocks.push(blk);
  else s.blocks.splice(insertIdx, 0, blk);
  saveState(); renderWorkspace();
  showToast(`Dodan blok ${kind}.`);
}

function convertSelectedStagingToBlock(kind) {
  const s = getSong(); if (!s || !stagingSelectedIds.size) return;
  const picked = stagingChunks.filter(c => stagingSelectedIds.has(c.id));
  const combined = picked.map(c => c.text).join("\n");
  stagingChunks = stagingChunks.filter(c => !stagingSelectedIds.has(c.id));
  stagingSelectedIds.clear();
  s.blocks.push(buildBlockFromChunkText(kind, combined));
  saveState(); renderWorkspace();
  showToast(`Spojeno ${picked.length} redaka u blok ${kind}.`);
}

function convertAllStagingToBlocks() {
  const s = getSong(); if (!s || !stagingChunks.length) return;
  stagingChunks.forEach((ch, i) => {
    const k = detectChunkKind(ch.text);
    const blk = buildBlockFromChunkText(k, ch.text);
    if (k === "STROFA") blk.label = "STROFA " + (i + 1);
    s.blocks.push(blk);
  });
  stagingChunks = []; stagingSelectedIds.clear();
  saveState(); renderWorkspace();
  showToast("Svi odlomci dodani u pjesmu.");
}

/* --- DROP ZONES & BLOCK CARDS (NO BORDER-COLOR DROPDOWN!) --- */
function renderDropZone(insertIdx) {
  return `<div class="block-drop-zone" data-insert-idx="${insertIdx}"
    ondragover="onBlockZoneDragOver(event)"
    ondragleave="onBlockZoneDragLeave(event)"
    ondrop="onBlockZoneDrop(event, ${insertIdx})"></div>`;
}

function renderRepeatControl(blk) {
  const cur = (blk.repeat || "").trim();
  const presets = ["","1X","2X","3X","4X"];
  const isCustom = cur !== "" && !presets.includes(cur);
  const numVal = cur.replace(/[^0-9]/g, "");
  return `
    <span class="block-repeat-wrap">
      <select class="block-repeat-select" onchange="onBlockRepeatSelect('${blk.id}', this.value)" title="Broj ponavljanja">
        <option value="" ${cur === "" ? "selected" : ""}>Pon. —</option>
        <option value="1X" ${cur === "1X" ? "selected" : ""}>1X</option>
        <option value="2X" ${cur === "2X" ? "selected" : ""}>2X</option>
        <option value="3X" ${cur === "3X" ? "selected" : ""}>3X</option>
        <option value="4X" ${cur === "4X" ? "selected" : ""}>4X</option>
        <option value="__CUSTOM__" ${isCustom ? "selected" : ""}>Vlastito…</option>
      </select>
      ${isCustom ? `
        <input type="number" min="1" max="99" class="block-repeat-custom" value="${esc(numVal || 5)}"
               oninput="updateBlockField('${blk.id}','repeat', this.value ? (this.value + 'X') : '')"
               title="Upiši broj ponavljanja (npr. 10)">
      ` : ""}
    </span>
  `;
}

function onBlockRepeatSelect(blkId, val) {
  if (val === "__CUSTOM__") {
    const n = prompt("Upišite broj ponavljanja (npr. 10):", "10");
    if (n === null) { renderWorkspace(); return; }
    const clean = n.replace(/[^0-9]/g, "");
    updateBlockField(blkId, "repeat", clean ? (clean + "X") : "");
    renderWorkspace();
    return;
  }
  updateBlockField(blkId, "repeat", val);
  renderWorkspace();
}

function renderBlockCard(blk, bIdx, totalBlocks) {
  const s = getSong();
  const kindLabel = blk.kind || (blk.type === "modulation" ? "MODULACIJA" : blk.type === "ref_link" ? "PONOVI DIO" : blk.type === "note" ? "NAPOMENA" : "STROFA");
  const locker = s ? RitmoCollab.getBlockLocker(s.id, blk.id) : null;
  const isMine = !locker && activeEditBlockId === blk.id;

  const blockNotations = Array.isArray(blk.notations) ? blk.notations : [];
  const beforeNots = blockNotations.filter(n => n.position === "before");
  const afterNots  = blockNotations.filter(n => n.position !== "before" && !(blk.type === "lyric" && n.position === "part" && n.lineId));

  let bodyHtml = "";
  if (beforeNots.length) {
    bodyHtml += beforeNots.map(n => renderEmbeddedNotationEditor(blk, n, null)).join("");
  }

  if (blk.type === "lyric") bodyHtml += renderLyricBlockBody(blk);
  else if (blk.type === "instrumental") bodyHtml += renderInstrumentalBlockBody(blk);
  else if (blk.type === "ref_link") bodyHtml += renderRefLinkBlockBody(blk);
  else if (blk.type === "modulation") bodyHtml += renderModulationBlockBody(blk);
  else if (blk.type === "note") bodyHtml += renderNoteBlockBody(blk);

  if (afterNots.length) {
    bodyHtml += afterNots.map(n => renderEmbeddedNotationEditor(blk, n, null)).join("");
  }

  const lockBanner = locker ? `
    <div class="block-lock-banner" style="background:${esc(locker.bg)};color:${esc(locker.color)};">
      <span>🔒 ${esc(locker.name)} trenutno uređuje ovaj segment (ostale segmente pjesme možete slobodno uređivati)</span>
      <button class="btn btn-xs" style="background:var(--surface);color:var(--text);" onclick="forceTakeoverBlock('${blk.id}')">Preuzmi</button>
    </div>
  ` : "";

  const auditStr = blk.updatedByName
    ? `Zadnja izmjena: <b>${esc(blk.updatedByName)}</b> · ${esc(formatDateTime(blk.updatedAt))}`
    : `Nema zabilježenih izmjena`;

  return `
    <div class="block-card ${locker ? 'is-locked-other' : ''} ${isMine ? 'is-mine-editing' : ''}"
         id="blk_${blk.id}" data-block-idx="${bIdx}"
         style="${locker ? 'border-left-color:' + esc(locker.color) + ';' : ''}"
         onmousedown="if(!${locker ? 'true' : 'false'}){acquireBlockLock('${blk.id}');}">
      ${lockBanner}
      <div class="block-head">
        <div class="block-head-left">
          <span class="drag-handle" draggable="${locker ? 'false' : 'true'}"
                ondragstart="onExistingBlockDragStart(event, ${bIdx})"
                ondragend="onExistingBlockDragEnd(event)"
                title="Povuci za promjenu redoslijeda">⠿</span>
          <span class="block-type-pill">${esc(kindLabel)}</span>
          <input class="block-label-input" ${locker ? "disabled" : ""} value="${esc(blk.label || '')}"
                 oninput="captureBlockBefore('${blk.id}');updateBlockField('${blk.id}','label',this.value)" placeholder="Naziv dijela…">
          ${(blk.type === "lyric" || blk.type === "instrumental") && !locker ? renderRepeatControl(blk) : (blk.repeat ? `<span class="pv-repeat-badge">${esc(blk.repeat)}</span>` : "")}
          ${!locker ? `<button class="btn btn-xs" onclick="event.stopPropagation();addNotationToBlock('${blk.id}')" title="Umetni notni zapis u ovaj blok (prije, nakon ili na dio teksta)">🎼 + Notni zapis</button>` : ""}
          ${isMine ? `<button class="btn btn-xs btn-primary" onclick="event.stopPropagation();releaseBlockLock()" title="Završi uređivanje ovog segmenta da ga i drugi mogu uređivati">✓ Završi segment</button>` : ""}
        </div>
        <div style="display:flex;align-items:center;gap:4px;">
          <button class="btn btn-xs" ${bIdx === 0 || locker ? "disabled" : ""} onclick="moveBlock(${bIdx}, -1)" title="Pomakni gore">↑</button>
          <button class="btn btn-xs" ${bIdx === totalBlocks - 1 || locker ? "disabled" : ""} onclick="moveBlock(${bIdx}, 1)" title="Pomakni dolje">↓</button>
          <button class="btn btn-xs" ${locker ? "disabled" : ""} onclick="duplicateBlock(${bIdx})" title="Dupliciraj blok">⎘</button>
          <button class="btn btn-xs btn-danger" ${locker ? "disabled" : ""} onclick="deleteBlock(${bIdx})" title="Obriši blok">✕</button>
        </div>
      </div>
      <div class="block-body ${locker ? 'block-locked-body' : ''}">${bodyHtml}</div>
      <div class="block-audit-foot">
        <span>${auditStr}</span>
        ${isMine ? `<span style="color:var(--accent);font-weight:700;">● Vi uređujete ovaj segment</span>` : ""}
      </div>
    </div>
  `;
}

/* ============================================================================
   LYRIC LINE RENDERING (CHORDS + INLINE TONES + BG HIGHLIGHTS + EMBEDDED NOTATION)
   ============================================================================ */
function getHighlightColorAt(line, charIdx) {
  const hls = line.highlights || [];
  for (let i = hls.length - 1; i >= 0; i--) {
    if (charIdx >= hls[i].start && charIdx < hls[i].end) return hls[i].color;
  }
  return null;
}

function renderLyricLineSegments(blkId, line, interactive) {
  const song = getSong();
  const prefFlat = useFlatsForKey(getEffectiveKey(song));
  const text = line.text || "";
  const chords = [...(line.chords || [])].sort((a, b) => a.pos - b.pos);
  const tones = [...(line.tones || [])].sort((a, b) => a.pos - b.pos);

  const showChords = interactive || previewLayers.chords;
  const showTones = interactive || previewLayers.melody;
  const showHighlights = interactive || previewLayers.highlights;
  const showNotes = interactive || previewLayers.notes;

  const hasVisibleAbove = (showChords && chords.length > 0) || (showTones && tones.length > 0);
  const collapseAbove = !interactive && !hasVisibleAbove;

  const chordsAtPos = new Map();
  chords.forEach(c => {
    const p = Math.max(0, Math.min(text.length, c.pos));
    if (!chordsAtPos.has(p)) chordsAtPos.set(p, []);
    chordsAtPos.get(p).push(c);
  });

  const tonesAtPos = new Map();
  tones.forEach(t => {
    const p = Math.max(0, Math.min(text.length, t.pos));
    if (!tonesAtPos.has(p)) tonesAtPos.set(p, []);
    tonesAtPos.get(p).push(t);
  });

  function renderAboveSlot(pos) {
    if (collapseAbove) return "";
    const cList = showChords ? (chordsAtPos.get(pos) || []) : [];
    const tList = showTones ? (tonesAtPos.get(pos) || []) : [];
    let out = "";
    cList.forEach(c => {
      const disp = transposeChordToken(c.chord, transposeOffset, prefFlat);
      const noteHtml = (showNotes && c.note) ? `<span class="cp-chord-note">${esc(c.note)}</span>` : "";
      if (interactive) {
        out += `<span class="cp-chord-chip" draggable="true"
                  ondragstart="onExistingChordDragStart(event,'${blkId}','${line.id}','${c.id}')"
                  onclick="openItemPopover(event,'${blkId}','${line.id}',${c.pos},'chord','${c.id}')"
                  title="Klikni za uređivanje / povuci na drugo slovo">${esc(disp)}</span>${noteHtml}`;
      } else {
        out += `<span class="cp-chord-chip" style="cursor:default;">${esc(disp)}</span>${noteHtml}`;
      }
    });
    tList.forEach(t => {
      const dispT = transposeMelodyString(t.text, transposeOffset, prefFlat);
      if (interactive) {
        out += `<span class="cp-tone-chip" draggable="true"
                  ondragstart="onExistingToneDragStart(event,'${blkId}','${line.id}','${t.id}')"
                  onclick="openItemPopover(event,'${blkId}','${line.id}',${t.pos},'tone','${t.id}')"
                  title="Tonovi/note na ovom mjestu (klikni za uređivanje / povuci)">♪ ${esc(dispT)}</span>`;
      } else {
        out += `<span class="cp-tone-chip" style="cursor:default;">♪ ${esc(dispT)}</span>`;
      }
    });
    return `<span class="cp-chord-slot">${out}</span>`;
  }

  // F4: Compute character ranges anchored to embedded 'part' notations on this line!
  const anchorRanges = [];
  const showNotAnchors = interactive || previewLayers.notation;
  if (showNotAnchors && song) {
    const parentBlk = (song.blocks || []).find(b => b.id === blkId);
    const lowTxt = text.toLowerCase();
    ((parentBlk && parentBlk.notations) || []).forEach(n => {
      if (n.position === "part" && n.lineId === line.id && n.anchorText && n.anchorText.trim()) {
        const needle = n.anchorText.trim().toLowerCase();
        const fIdx = lowTxt.indexOf(needle);
        if (fIdx >= 0) anchorRanges.push({ start: fIdx, end: fIdx + needle.length, label: n.label || "Note" });
      }
    });
  }
  function isAnchoredChar(idx) { return anchorRanges.some(r => idx >= r.start && idx < r.end); }
  function isAnchorEndChar(idx) { return anchorRanges.some(r => idx === r.end - 1); }

  function renderChars(startIdx, endIdx) {
    let out = "";
    for (let i = startIdx; i < endIdx; i++) {
      const ch = text[i];
      const bgCol = showHighlights ? getHighlightColorAt(line, i) : null;
      const bgCss = bgCol ? `background:${esc(bgCol)};color:#111827;border-radius:2px;` : "";
      const ancCls = isAnchoredChar(i) ? " not-anchor-char" : "";
      const ancBadge = isAnchorEndChar(i) ? `<span class="not-anchor-badge-inline" title="Vezano uz notni zapis">🎼</span>` : "";
      if (interactive) {
        out += `<span class="cp-char${ancCls}" style="${bgCss}" data-blk="${blkId}" data-line="${line.id}" data-pos="${i}"
                  ondragover="onCharDragOver(event)" ondragleave="onCharDragLeave(event)"
                  ondrop="onCharDrop(event,'${blkId}','${line.id}',${i})"
                  onclick="openItemPopover(event,'${blkId}','${line.id}',${i},'chord',null)">${esc(ch)}</span>${ancBadge}`;
      } else {
        out += (bgCol || ancCls) ? `<span class="${ancCls.trim()}" style="${bgCss}">${esc(ch)}</span>${ancBadge}` : (esc(ch) + ancBadge);
      }
    }
    return out;
  }

  const runs = [];
  let i = 0;
  while (i < text.length) {
    const isSpace = /\s/.test(text[i]);
    let j = i + 1;
    while (j < text.length && (/\s/.test(text[j]) === isSpace)) j++;
    runs.push({ start: i, end: j, isSpace });
    i = j;
  }

  let html = `<div class="cp-line ${collapseAbove ? 'no-chords' : ''}">`;

  runs.forEach(run => {
    if (run.isSpace) {
      for (let sIdx = run.start; sIdx < run.end; sIdx++) {
        const bgCol = showHighlights ? getHighlightColorAt(line, sIdx) : null;
        const bgCss = bgCol ? `background:${esc(bgCol)};` : "";
        html += `<span class="cp-space">
          ${renderAboveSlot(sIdx)}
          <span class="cp-char" style="min-width:0.34em;${bgCss}" data-blk="${blkId}" data-line="${line.id}" data-pos="${sIdx}" ${interactive ? `
            ondragover="onCharDragOver(event)" ondragleave="onCharDragLeave(event)"
            ondrop="onCharDrop(event,'${blkId}','${line.id}',${sIdx})"
            onclick="openItemPopover(event,'${blkId}','${line.id}',${sIdx},'chord',null)"` : ""}>&nbsp;</span>
        </span>`;
      }
      return;
    }

    const anchors = [];
    for (let k = run.start; k < run.end; k++) {
      if ((showChords && chordsAtPos.has(k)) || (showTones && tonesAtPos.has(k))) anchors.push(k);
    }

    if (anchors.length === 0) {
      html += `<span class="cp-word"><span class="cp-seg">
        ${renderAboveSlot(-1)}
        <span class="cp-txt-row"><span class="cp-chars">${renderChars(run.start, run.end)}</span></span>
      </span></span>`;
    } else {
      const cuts = [run.start];
      anchors.forEach(a => { if (a > run.start) cuts.push(a); });
      cuts.push(run.end);

      html += `<span class="cp-word">`;
      for (let cIdx = 0; cIdx < cuts.length - 1; cIdx++) {
        const segStart = cuts[cIdx];
        const segEnd = cuts[cIdx + 1];
        const isInterior = (cIdx < cuts.length - 2);
        const hasHere = (showChords && chordsAtPos.has(segStart)) || (showTones && tonesAtPos.has(segStart));
        const needStretch = isInterior && hasHere;
        html += `<span class="cp-seg">
          ${renderAboveSlot(segStart)}
          <span class="cp-txt-row">
            <span class="cp-chars">${renderChars(segStart, segEnd)}</span>
            ${needStretch ? `<span class="cp-stretch-dash" aria-hidden="true"></span>` : ""}
          </span>
        </span>`;
      }
      html += `</span>`;
    }
  });

  // Render existing trailing chords/tones if any, and in edit mode provide quick embedded notation button
  const hasEnd = (showChords && chordsAtPos.has(text.length)) || (showTones && tonesAtPos.has(text.length));
  if (hasEnd) {
    html += `<span class="cp-end-drop">${renderAboveSlot(text.length)}<span style="min-height:14px;">&nbsp;</span></span>`;
  }
  if (interactive) {
    html += `<span class="cp-end-drop" style="margin-left:8px;">
      <span class="cp-end-slot" onclick="addNotationToLyricLine('${blkId}','${line.id}')"
            title="Dodaj notni zapis za ovaj stih (prije teksta, na dio teksta ili nakon teksta)">🎼 + Notni zapis</span>
    </span>`;
  }

  if (line.lineNote && (interactive || showNotes)) {
    html += `<span class="cp-line-note-badge">${esc(line.lineNote)}</span>`;
  }

  html += `</div>`;
  return html;
}

function renderLyricStageInner(blkId, line) {
  const song = getSong();
  const prefFlat = useFlatsForKey(getEffectiveKey(song));
  return renderLyricLineSegments(blkId, line, true) +
    (line.melody ? `<div class="melody-subrow"><span>♪ Tonovi ispod stiha:</span><span>${esc(transposeMelodyString(line.melody, transposeOffset, prefFlat))}</span></div>` : "");
}

function renderLyricBlockBody(blk) {
  const partNots = (blk.notations || []).filter(n => n.position === "part" && n.lineId);

  let html = `
    <div class="block-note-bar">
      <input class="block-note-input" value="${esc(blk.note || '')}"
             oninput="updateBlockField('${blk.id}','note',this.value)"
             placeholder="Napomena za ovaj dio (npr. ponoviti od žutog dijela, 1. put / 2. put)…">
      ${blk.audio ? `<span class="audio-pill">🎵 <a href="${esc(blk.audio.url)}" target="_blank">${esc(blk.audio.name)}</a>
        <button style="border:none;background:none;color:var(--accent);font-weight:800;" onclick="clearBlockAudio('${blk.id}')">×</button></span>`
        : `<button class="btn btn-xs" onclick="setBlockAudio('${blk.id}')">+ Audio</button>`}
    </div>
  `;

  (blk.lines || []).forEach((line, lIdx) => {
    const isExp = expandedLineIds.has(line.id);
    const attachedPartNots = partNots.filter(n => n.lineId === line.id);
    const hasLineNotation = !!(line.notation);

    html += `
      <div class="lyric-line-wrap">
        <div class="lyric-line-top">
          <div class="lyric-stage" id="stage_${line.id}">
            ${renderLyricStageInner(blk.id, line)}
          </div>
          <div class="lyric-controls">
            <button class="btn btn-xs ${isExp ? 'btn-primary' : ''}" onclick="toggleLineEditor('${line.id}')" title="Uredi tekst, tonove/notni zapis ispod stiha, pozadinsku boju i napomenu">✎</button>
            <button class="btn btn-xs" onclick="moveLine('${blk.id}',${lIdx},-1)" ${lIdx === 0 ? "disabled" : ""}>↑</button>
            <button class="btn btn-xs" onclick="moveLine('${blk.id}',${lIdx},1)" ${lIdx === blk.lines.length - 1 ? "disabled" : ""}>↓</button>
            <button class="btn btn-xs btn-danger" onclick="deleteLine('${blk.id}',${lIdx})">✕</button>
          </div>
        </div>
        ${isExp ? renderLineExtraEditor(blk.id, line) : ""}
        ${(!isExp && hasLineNotation) ? `<div style="margin-top:8px;">${renderEmbeddedNotationEditor(blk, line.notation, line)}</div>` : ""}
        ${attachedPartNots.length ? `<div style="margin-top:8px;display:flex;flex-direction:column;gap:8px;">${attachedPartNots.map(n => renderEmbeddedNotationEditor(blk, n, null)).join("")}</div>` : ""}
      </div>
    `;
  });

  html += `
    <div style="display:flex;gap:8px;align-items:center;margin-top:4px;">
      <button class="btn btn-sm" onclick="addLyricLine('${blk.id}')">+ Dodaj stih</button>
    </div>
  `;
  return html;
}

function renderLineExtraEditor(blkId, line) {
  const s = getSong();
  const blk = s && s.blocks.find(b => b.id === blkId);
  const hls = line.highlights || [];
  const hasLineNot = !!line.notation;
  return `
    <div class="line-extra-editor">
      <div class="field full">
        <div class="field-label-row"><label>Tekst stiha</label></div>
        <input value="${esc(line.text)}" oninput="updateLineField('${blkId}','${line.id}','text',this.value)">
      </div>
      <div class="field">
        <div class="field-label-row">
          <label>Tonovi / melodija ispod cijelog stiha</label>
          <button class="btn btn-xs ${hasLineNot ? 'btn-primary' : ''}" onclick="toggleLineNotation('${blkId}','${line.id}')" title="Upiši tonove u notnom crtovlju sa svim funkcionalnostima">
            ${hasLineNot ? '🎼 Notni zapis ✓' : '🎼 + Notno'}
          </button>
        </div>
        <input style="font-family:var(--font-mono);" value="${esc(line.melody || '')}"
               oninput="updateLineField('${blkId}','${line.id}','melody',this.value)" placeholder="npr. A G# A E D# E | C H C H A">
      </div>
      <div class="field">
        <div class="field-label-row">
          <label>Napomena uz stih (čisti tekst, u .md ide u {zagrade})</label>
        </div>
        <input value="${esc(line.lineNote || '')}"
               oninput="updateLineField('${blkId}','${line.id}','lineNote',this.value)" placeholder="npr. ponoviti od žutog dijela">
      </div>
      ${hasLineNot && blk ? `
        <div class="full">
          ${renderEmbeddedNotationEditor(blk, line.notation, line)}
        </div>
      ` : ""}
      <div class="field full">
        <div class="field-label-row"><label>Pozadinska boja dijela teksta (ili označi tekst mišem iznad i klikni 🖍 Oboji označeno s desna)</label></div>
        <div class="hl-bar">
          <input type="color" id="hlCol_${line.id}" value="${esc(activeHighlightColor)}" style="width:36px;height:28px;border:1px solid var(--border-strong);border-radius:5px;padding:0;cursor:pointer;">
          <input type="number" id="hlStart_${line.id}" min="0" max="${line.text.length}" value="0" style="width:72px;" title="Od znaka">
          <span style="font-size:12px;color:var(--text-muted);">do</span>
          <input type="number" id="hlEnd_${line.id}" min="0" max="${line.text.length}" value="${line.text.length}" style="width:72px;" title="Do znaka">
          <button class="btn btn-xs btn-primary" onclick="addLineHighlightManual('${blkId}','${line.id}')">+ Oboji raspon</button>
          <button class="btn btn-xs" onclick="clearLineChords('${blkId}','${line.id}')">Očisti akorde</button>
        </div>
        ${hls.length ? `
          <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px;">
            ${hls.map((h, hi) => `
              <span style="display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:5px;background:${esc(h.color)};color:#111827;font-size:11.5px;font-weight:700;border:1px solid rgba(0,0,0,.15);">
                "${esc(line.text.slice(h.start, h.end))}"
                <button style="border:none;background:none;color:#111827;font-weight:900;padding:0;" onclick="removeLineHighlight('${blkId}','${line.id}',${hi})">×</button>
              </span>
            `).join("")}
          </div>
        ` : ""}
      </div>
    </div>
  `;
}

/* --- INSTRUMENTAL BLOCK (UVOD, FOR, MEĐUIGRA — WITH TWO-WAY NOTATION SYNC!) --- */
function renderInstrumentalBlockBody(blk) {
  const voiceNames = (blk.voiceNames && blk.voiceNames.length) ? blk.voiceNames : ["Melodija"];
  let html = `
    <div class="block-note-bar">
      <input class="block-note-input" value="${esc(blk.note || '')}"
             oninput="updateBlockField('${blk.id}','note',this.value)"
             placeholder="Napomena za instrumental (npr. prvi put solo, drugi put overdub)…">
      ${blk.audio ? `<span class="audio-pill">🎵 <a href="${esc(blk.audio.url)}" target="_blank">${esc(blk.audio.name)}</a>
        <button style="border:none;background:none;color:var(--accent);font-weight:800;" onclick="clearBlockAudio('${blk.id}')">×</button></span>`
        : `<button class="btn btn-xs" onclick="setBlockAudio('${blk.id}')">+ Audio</button>`}
    </div>
    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
      <span style="font-size:11.5px;font-weight:700;color:var(--text-muted);">Dionice:</span>
      ${voiceNames.map((vn, vi) => `
        <span class="mini-tag" style="background:var(--tone-bg);color:var(--tone-color);display:inline-flex;align-items:center;gap:4px;">
          ${esc(vn)}
          <button style="border:none;background:none;color:var(--accent);font-weight:800;padding:0 2px;" onclick="convertInstrumentalToNotation('${blk.id}','${escJsArg(vn)}')" title="Otvori/osvježi dvosmjerni notni zapis za ${esc(vn)}">🎼</button>
          ${voiceNames.length > 1 ? `<button style="border:none;background:none;color:var(--accent);font-weight:800;padding:0;" onclick="removeVoice('${blk.id}',${vi})">×</button>` : ""}
        </span>
      `).join("")}
      <button class="btn btn-xs" onclick="addVoice('${blk.id}')">+ Dodaj dionicu</button>
      <button class="btn btn-xs btn-primary" onclick="convertInstrumentalToNotation('${blk.id}','${escJsArg(voiceNames[0])}')" title="Pretvori upisane tonove taktova u interaktivni notni zapis (izmjene u notama automatski mijenjaju tekst taktova!)">🎼 U notni zapis</button>
    </div>
    <div class="bars-grid">
  `;

  (blk.bars || []).forEach((bar, idx) => {
    html += `
      <div class="bar-card ${bar.repeatStart ? 'rep-start' : ''} ${bar.repeatEnd ? 'rep-end' : ''}">
        <div class="bar-top">
          <span style="font-size:10.5px;font-weight:800;color:var(--text-muted);">Takt ${idx + 1}</span>
          <div style="display:flex;gap:3px;">
            <button class="btn btn-xs ${bar.repeatStart ? 'btn-primary' : ''}" onclick="toggleBarFlag('${blk.id}','${bar.id}','repeatStart')" title="Početak repeticije ||:">||:</button>
            <button class="btn btn-xs ${bar.repeatEnd ? 'btn-primary' : ''}" onclick="toggleBarFlag('${blk.id}','${bar.id}','repeatEnd')" title="Kraj repeticije :||">:||</button>
            <button class="btn btn-xs btn-danger" onclick="deleteBar('${blk.id}',${idx})">✕</button>
          </div>
        </div>
        <div style="display:flex;gap:4px;">
          <input class="bar-chord-input" data-blk-chord="${blk.id}" data-bar-idx="${idx}" value="${esc(bar.chord || '')}"
                 oninput="updateBarField('${blk.id}','${bar.id}','chord',this.value)" placeholder="Akord(i)">
          <select style="width:52px;font-size:11px;border:1px solid var(--border-strong);border-radius:5px;background:var(--surface);color:var(--text);"
                  onchange="updateBarField('${blk.id}','${bar.id}','ending',this.value)" title="Završetak (prima/sekunda)">
            <option value="" ${!bar.ending ? "selected" : ""}>—</option>
            <option value="1." ${bar.ending === "1." ? "selected" : ""}>1.</option>
            <option value="2." ${bar.ending === "2." ? "selected" : ""}>2.</option>
          </select>
        </div>
        <input style="font-size:11px;border:1px solid var(--border-strong);border-radius:5px;padding:3px 6px;background:var(--surface);color:var(--text);"
               value="${esc(bar.chordNote || '')}"
               oninput="updateBarField('${blk.id}','${bar.id}','chordNote',this.value)" placeholder="Napomena takta…">
        ${voiceNames.map(vn => `
          <div class="bar-voice-row">
            <span class="bar-voice-label">${esc(vn)}</span>
            <input class="bar-voice-input" data-blk-voice="${blk.id}" data-bar-idx="${idx}" data-voice="${esc(vn)}"
                   value="${esc((bar.voices && bar.voices[vn]) || '')}"
                   oninput="updateBarVoice('${blk.id}','${bar.id}','${escJsArg(vn)}',this.value)" placeholder="Tonovi takta…">
          </div>
        `).join("")}
      </div>
    `;
  });

  html += `</div>
    <div style="display:flex;gap:6px;flex-wrap:wrap;">
      <button class="btn btn-sm" onclick="addBar('${blk.id}')">+ Dodaj takt</button>
      <button class="btn btn-sm" onclick="quickImportBars('${blk.id}')">📋 Brzi unos taktova (|)</button>
    </div>
  `;
  return html;
}

function renderRefLinkBlockBody(blk) {
  return `
    <div class="ref-link-box">
      <span style="font-size:12px;font-weight:700;color:var(--text-muted);">Dodatna uputa:</span>
      <input style="flex:1;min-width:220px;padding:6px 9px;border:1px solid var(--border-strong);border-radius:6px;background:var(--surface);color:var(--text);"
             value="${esc(blk.detail || '')}"
             oninput="updateBlockField('${blk.id}','detail',this.value)"
             placeholder="npr. instrumentalno, u modulaciji, bez zadnjeg stiha…">
    </div>
  `;
}

function formatModulationInterval(semis) {
  const n = Number(semis) || 0;
  const map = {
    1: "+½ tona", 2: "+1 ton", 3: "+1½ tona", 4: "+2 tona",
    "-1": "−½ tona", "-2": "−1 ton", "-3": "−1½ tona", "-4": "−2 tona",
    0: ""
  };
  return map[n] || (n > 0 ? `+${n} polut.` : n < 0 ? `${n} polut.` : "");
}

function renderModulationBlockBody(blk) {
  const cur = Number(blk.semitones);
  return `
    <div class="mod-box">
      <div class="field" style="width:150px;">
        <label>Prijelazni akord(i)</label>
        <input style="font-family:var(--font-mono);font-weight:800;color:var(--accent);"
               value="${esc(blk.transitionChords || '')}"
               oninput="updateBlockField('${blk.id}','transitionChords',this.value)" placeholder="npr. E7">
      </div>
      <div class="field" style="width:140px;">
        <label>Napomena</label>
        <input value="${esc(blk.transitionNote || '')}"
               oninput="updateBlockField('${blk.id}','transitionNote',this.value)" placeholder="npr. prijelaz">
      </div>
      <div class="field" style="width:215px;">
        <label>Pomak modulacije</label>
        <select onchange="updateBlockField('${blk.id}','semitones',Number(this.value))">
          <option value="1" ${cur === 1 ? "selected" : ""}>+½ tona (pola tona gore)</option>
          <option value="2" ${cur === 2 ? "selected" : ""}>+1 ton (cijeli ton gore)</option>
          <option value="3" ${cur === 3 ? "selected" : ""}>+1½ tona (ton i pol gore)</option>
          <option value="4" ${cur === 4 ? "selected" : ""}>+2 tona (dva tona gore)</option>
          <option value="-1" ${cur === -1 ? "selected" : ""}>−½ tona (pola tona dolje)</option>
          <option value="-2" ${cur === -2 ? "selected" : ""}>−1 ton (cijeli ton dolje)</option>
          <option value="-3" ${cur === -3 ? "selected" : ""}>−1½ tona (ton i pol dolje)</option>
          <option value="-4" ${cur === -4 ? "selected" : ""}>−2 tona (dva tona dolje)</option>
          <option value="0" ${cur === 0 ? "selected" : ""}>Samo prijelaz (bez pomaka)</option>
        </select>
      </div>
    </div>
  `;
}

function renderNoteBlockBody(blk) {
  return `
    <textarea rows="3" style="width:100%;padding:8px 10px;border:1px solid var(--border-strong);border-radius:7px;background:var(--surface);color:var(--text);"
              oninput="updateBlockField('${blk.id}','text',this.value)"
              placeholder="Hvatovi (npr. H6 = 2 3 4 4), ritam, napomene (npr. ponoviti od žutog dijela)…">${esc(blk.text || '')}</textarea>
  `;
}

/* ============================================================================
   UNIFIED EMBEDDED NOTATION EDITOR (WORKS IN ANY BLOCK & ANY LYRIC LINE!)
   ============================================================================ */
function getNotUi(notId) {
  if (!notationUi[notId]) {
    notationUi[notId] = { selIdx: -1, dur: 8, oct: 4, acc: "", dotted: false, playingIdx: -1 };
  }
  return notationUi[notId];
}

function findNotationTarget(notId) {
  const s = getSong();
  if (!s) return null;
  for (const blk of (s.blocks || [])) {
    if (Array.isArray(blk.notations)) {
      const nIdx = blk.notations.findIndex(n => n.id === notId);
      if (nIdx >= 0) return { song: s, blk, line: null, notObj: blk.notations[nIdx], nIdx };
    }
    if (blk.type === "lyric" && Array.isArray(blk.lines)) {
      for (const ln of blk.lines) {
        if (ln.notation && ln.notation.id === notId) {
          return { song: s, blk, line: ln, notObj: ln.notation, nIdx: -1 };
        }
      }
    }
  }
  return null;
}

function addNotationToBlock(blkId, defaultPos = "after", lineId = null) {
  if (!acquireBlockLock(blkId)) return;
  captureBlockBefore(blkId);
  const s = getSong(); const blk = s && s.blocks.find(b => b.id === blkId); if (!blk) return;
  if (!Array.isArray(blk.notations)) blk.notations = [];
  const notObj = makeEmptyNotation(s, {
    label: "NOTNI ZAPIS",
    position: defaultPos,
    lineId: lineId || null,
    anchorText: ""
  });
  blk.notations.push(notObj);
  focusedNotationId = notObj.id;
  saveState("Dodan notni zapis u blok", blkId);
  renderWorkspace();
  showToast("Dodan notni zapis unutar bloka.");
}

function addNotationToLyricLine(blkId, lineId) {
  if (!acquireBlockLock(blkId)) return;
  captureBlockBefore(blkId);
  const s = getSong(); const blk = s && s.blocks.find(b => b.id === blkId); if (!blk) return;
  const line = (blk.lines || []).find(l => l.id === lineId);
  if (!Array.isArray(blk.notations)) blk.notations = [];
  const notObj = makeEmptyNotation(s, {
    label: "NOTNI ZAPIS",
    position: "part",
    lineId,
    anchorText: line ? line.text : ""
  });
  blk.notations.push(notObj);
  focusedNotationId = notObj.id;
  saveState("Dodan notni zapis uz stih", blkId);
  renderWorkspace();
  showToast("Dodan notni zapis — iznad crtovlja odaberi dio teksta, prije ili nakon teksta.");
}

function toggleLineNotation(blkId, lineId) {
  if (!acquireBlockLock(blkId)) return;
  captureBlockBefore(blkId);
  const s = getSong(); const blk = s && s.blocks.find(b => b.id === blkId);
  const line = blk && (blk.lines || []).find(l => l.id === lineId); if (!line) return;
  if (line.notation) {
    if ((line.notation.items && line.notation.items.length) || line.notation.imageDataUrl) {
      if (!confirm("Ukloniti notni zapis ispod ovog stiha?")) return;
    }
    if (focusedNotationId === line.notation.id) focusedNotationId = null;
    line.notation = null;
    saveState("Uklonjen notni zapis ispod stiha", blkId);
  } else {
    line.notation = makeEmptyNotation(s, {
      label: "Notni zapis ispod stiha",
      position: "after",
      lineId
    });
    focusedNotationId = line.notation.id;
    saveState("Otvoren notni zapis ispod stiha", blkId);
  }
  renderWorkspace();
}

function toggleCollapseNotation(notId) {
  if (collapsedNotationIds.has(notId)) collapsedNotationIds.delete(notId);
  else collapsedNotationIds.add(notId);
  renderWorkspace();
}

function updateNotationField(notId, field, val) {
  const ctx = findNotationTarget(notId); if (!ctx) return;
  if (!acquireBlockLock(ctx.blk.id)) return;
  captureBlockBefore(ctx.blk.id);
  ctx.notObj[field] = val;
  if (field === "position" && val === "part" && ctx.blk.type === "lyric" && !ctx.notObj.lineId && ctx.blk.lines.length) {
    ctx.notObj.lineId = ctx.blk.lines[0].id;
    ctx.notObj.anchorText = ctx.blk.lines[0].text;
  }
  if (field === "lineId" && ctx.blk.type === "lyric") {
    const ln = ctx.blk.lines.find(l => l.id === val);
    if (ln) ctx.notObj.anchorText = ln.text;
  }
  saveState("Ažuriran notni zapis", ctx.blk.id);
  if (["position", "lineId", "meter", "anchorText"].includes(field)) renderWorkspace();
}

function deleteEmbeddedNotation(notId) {
  const ctx = findNotationTarget(notId); if (!ctx) return;
  if (!acquireBlockLock(ctx.blk.id)) return;
  if (!confirm("Ukloniti ovaj notni zapis?")) return;
  captureBlockBefore(ctx.blk.id);
  if (ctx.line) ctx.line.notation = null;
  else if (ctx.nIdx >= 0) ctx.blk.notations.splice(ctx.nIdx, 1);
  if (focusedNotationId === notId) focusedNotationId = null;
  saveState("Uklonjen notni zapis", ctx.blk.id);
  renderWorkspace();
}

function renderEmbeddedNotationEditor(blk, notObj, attachedLine = null) {
  const song = getSong();
  const notId = notObj.id;
  const ui = getNotUi(notId);
  const items = Array.isArray(notObj.items) ? notObj.items : [];
  if (ui.selIdx >= items.length) ui.selIdx = items.length - 1;
  const selItem = (ui.selIdx >= 0 && items[ui.selIdx]) ? items[ui.selIdx] : null;
  const prefFlat = useFlatsForKey(getEffectiveKey(song));
  const isCollapsed = collapsedNotationIds.has(notId);
  const isLineMode = !!attachedLine;

  const posBarHtml = !isLineMode ? (() => {
    const isLyric = blk.type === "lyric" && Array.isArray(blk.lines) && blk.lines.length > 0;
    const curLine = isLyric ? (blk.lines.find(l => l.id === notObj.lineId) || blk.lines[0]) : null;
    const words = curLine ? curLine.text.trim().split(/\s+/).filter(Boolean) : [];
    return `
      <div class="embedded-not-pos-bar">
        <span style="font-weight:800;color:var(--text-muted);">Pozicija:</span>
        <select style="padding:3px 6px;border:1px solid var(--border-strong);border-radius:5px;background:var(--surface);color:var(--text);font-weight:700;"
                onchange="updateNotationField('${notId}','position',this.value)">
          <option value="before" ${notObj.position === "before" ? "selected" : ""}>Prije teksta / sadržaja</option>
          ${isLyric ? `<option value="part" ${notObj.position === "part" ? "selected" : ""}>Na određeni dio teksta</option>` : ""}
          <option value="after" ${notObj.position === "after" ? "selected" : ""}>Nakon teksta / sadržaja</option>
        </select>
        ${(isLyric && notObj.position === "part") ? `
          <select style="padding:3px 6px;border:1px solid var(--border-strong);border-radius:5px;background:var(--surface);color:var(--text);max-width:210px;"
                  onchange="updateNotationField('${notId}','lineId',this.value)" title="Odaberi stih">
            ${blk.lines.map((l, i) => `<option value="${l.id}" ${notObj.lineId === l.id ? "selected" : ""}>Stih ${i + 1}: ${esc(l.text.slice(0, 32))}</option>`).join("")}
          </select>
          <input style="flex:1;min-width:130px;padding:3px 7px;border:1px solid var(--border-strong);border-radius:5px;background:var(--surface);color:var(--text);font-size:0.8rem;"
                 value="${esc(notObj.anchorText || '')}"
                 oninput="updateNotationField('${notId}','anchorText',this.value)"
                 placeholder="Dio teksta (npr. riječ ili fraza)…">
          ${words.length ? `<select style="padding:3px 5px;border:1px solid var(--border-strong);border-radius:5px;background:var(--surface);color:var(--text);font-size:0.78rem;"
                  onchange="if(this.value){updateNotationField('${notId}','anchorText',this.value);this.value='';}" title="Brzi odabir riječi iz stiha">
            <option value="">Brzi odabir riječi…</option>
            <option value="${esc(curLine.text)}">[Cijeli stih]</option>
            ${words.map(w => `<option value="${esc(w)}">${esc(w)}</option>`).join("")}
          </select>` : ""}
        ` : ""}
      </div>
    `;
  })() : "";

  if (isCollapsed) {
    return `
      <div class="embedded-notation-box">
        <div class="embedded-notation-head" style="padding-bottom:0;border-bottom:none;">
          <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
            <strong style="color:var(--accent);">🎼 ${esc(notObj.label || "NOTNI ZAPIS")}</strong>
            <span class="mini-tag">${esc(notObj.key || song.key || "C")} · ${items.filter(x => x.kind === "note").length} nota</span>
            ${notObj.linkedVoice ? `<span class="not-sync-badge">🔗 Sinkronizirano: ${esc(notObj.linkedVoice)}</span>` : ""}
            ${notObj.position === "part" && notObj.anchorText ? `<span class="not-anchor-badge">Na: "${esc(notObj.anchorText)}"</span>` : ""}
          </div>
          <div style="display:flex;gap:5px;">
            <button class="btn btn-xs btn-primary" onclick="playNotationById('${notId}')">🎸 Odsviraj</button>
            <button class="btn btn-xs" onclick="toggleCollapseNotation('${notId}')">▼ Otvori editor</button>
            <button class="btn btn-xs btn-danger" onclick="deleteEmbeddedNotation('${notId}')">✕</button>
          </div>
        </div>
      </div>
    `;
  }

  const svgHtml = RitmoNotation.renderSVG(notObj, {
    transposeSemis: transposeOffset,
    songKey: song.key || "C",
    meter: notObj.meter || song.meter || "4/4",
    showChords: true,
    interactive: true,
    selectedIdx: ui.selIdx,
    playingIdx: ui.playingIdx,
    transposeChordFn: transposeChordToken
  });

  let imgSection = "";
  if (notObj.imageDataUrl) {
    const imgChords = notObj.imageChords || [];
    imgSection = `
      <div>
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:5px;">
          <span style="font-size:11.5px;font-weight:700;color:var(--text-muted);">📷 Predložak slike nota (klikni ili povuci akord iznad slike):</span>
          <button class="btn btn-xs btn-danger" onclick="removeNotationImage('${notId}')">Ukloni sliku</button>
        </div>
        <div class="img-chord-stage">
          <div class="img-chord-strip" onclick="addChordOnImage(event, '${notId}')"
               ondragover="event.preventDefault()" ondrop="dropChordOnImage(event, '${notId}')">
            ${imgChords.map(ic => {
              const disp = transposeChordToken(ic.chord, transposeOffset, prefFlat);
              return `<span class="img-chord-pin" style="left:${ic.x}%;"
                onclick="editImageChord(event,'${notId}','${ic.id}')">${esc(disp)}${ic.note ? ' ' + esc(ic.note) : ''}</span>`;
            }).join("")}
            ${!imgChords.length ? `<span style="position:absolute;left:10px;top:9px;font-size:11px;color:var(--text-muted);pointer-events:none;">Klikni ili povuci akord iznad slike nota…</span>` : ""}
          </div>
          <img class="img-sheet-preview" src="${notObj.imageDataUrl}" alt="Notni zapis">
        </div>
      </div>
    `;
  }

  return `
    <div class="embedded-notation-box" id="notbox_${notId}">
      <div class="embedded-notation-head">
        <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;flex:1;">
          <span style="font-weight:900;color:var(--accent);">🎼</span>
          <input style="font-weight:800;font-size:0.9rem;border:1px solid transparent;border-radius:5px;padding:2px 6px;background:transparent;color:var(--text);width:190px;"
                 value="${esc(notObj.label || 'NOTNI ZAPIS')}"
                 oninput="updateNotationField('${notId}','label',this.value)" placeholder="Naziv notnog zapisa…">
          ${notObj.linkedVoice ? `<span class="not-sync-badge" title="Svaka promjena note automatski mijenja tekst u taktovima dionice ${esc(notObj.linkedVoice)}">🔗 Sinkronizirano s dionicom: ${esc(notObj.linkedVoice)}</span>` : ""}
        </div>
        <div style="display:flex;gap:4px;">
          <button class="btn btn-xs" onclick="toggleCollapseNotation('${notId}')">▲ Skupi</button>
          <button class="btn btn-xs btn-danger" onclick="deleteEmbeddedNotation('${notId}')" title="Ukloni notni zapis">✕</button>
        </div>
      </div>

      ${posBarHtml}
      ${imgSection}

      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
          <button class="btn btn-sm btn-primary" onclick="playNotationById('${notId}')">🎸 Odsviraj (gitara)</button>
          <button class="btn btn-sm" onclick="stopNotationPlayback('${notId}')">■ Stop</button>
          <select class="not-speed-select" onchange="setNotationSpeed(this.value)" title="Brzina reprodukcije nota za vježbanje">
            <option value="0.5" ${(Number(prefs.notationSpeed) || 1) === 0.5 ? "selected" : ""}>50%</option>
            <option value="0.75" ${(Number(prefs.notationSpeed) || 1) === 0.75 ? "selected" : ""}>75%</option>
            <option value="1" ${(Number(prefs.notationSpeed) || 1) === 1 ? "selected" : ""}>100%</option>
          </select>
          <label class="btn btn-sm" style="margin:0;">
            📷 Slika nota
            <input type="file" accept="image/*" style="display:none;" onchange="uploadNotationImage(event, '${notId}')">
          </label>
        </div>
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
          <span class="notation-focus-badge ${focusedNotationId === notId ? 'active' : ''}" id="notFocus_${notId}">${focusedNotationId === notId ? "⌨ Tipkovnica aktivna" : "Klikni note za ⌨"}</span>
          <span style="font-size:12px;font-weight:700;color:var(--text-muted);">Tonalitet:</span>
          <select style="padding:4px 7px;border:1px solid var(--border-strong);border-radius:6px;background:var(--surface);color:var(--text);font-weight:700;"
                  onchange="onNotationKeyChange('${notId}', this.value)">
            ${RitmoNotation.ALL_KEYS.map(k => `<option value="${k}" ${(notObj.key || song.key || "C") === k ? "selected" : ""}>${k}</option>`).join("")}
          </select>
          <label style="font-size:11px;color:var(--text-muted);display:inline-flex;align-items:center;gap:3px;cursor:pointer;" title="Ako je označeno, promjena tonaliteta pomiče i postojeće note">
            <input type="checkbox" ${notationKeyTranspose ? "checked" : ""} onchange="notationKeyTranspose=this.checked"> Transponiraj note
          </label>
          <span style="font-size:12px;color:var(--text-muted);">Mjera:</span>
          <select style="padding:4px 6px;border:1px solid var(--border-strong);border-radius:6px;background:var(--surface);color:var(--text);"
                  onchange="updateNotationField('${notId}','meter',this.value)">
            ${["4/4","2/4","3/4","6/8","7/8","9/8"].map(m => `<option value="${m}" ${(notObj.meter || "4/4") === m ? "selected" : ""}>${m}</option>`).join("")}
          </select>
          <span style="font-size:12px;color:var(--text-muted);">BPM:</span>
          <input type="number" style="width:62px;padding:4px 6px;border:1px solid var(--border-strong);border-radius:6px;background:var(--surface);color:var(--text);"
                 value="${esc(notObj.tempo || song.bpm || 115)}" oninput="updateNotationField('${notId}','tempo',Number(this.value))">
        </div>
      </div>

      <div class="notation-svg-wrap" id="svg_${notId}" tabindex="0"
           onfocus="setFocusedNotation('${notId}')"
           onclick="setFocusedNotation('${notId}')">
        ${svgHtml}
      </div>

      <div class="notation-controls-panel">
        <div class="not-row">
          <span class="not-row-lbl">Note &amp; predzn.:</span>
          ${["C","D","E","F","G","A","H","B"].map(n => `
            <button class="note-key-btn" onclick="notAddNote('${notId}','${n}')">${n}</button>
          `).join("")}
          <span style="width:6px;"></span>
          <button class="note-key-btn acc-btn ${ui.acc === '#' ? 'active' : ''}" onclick="notToggleAcc('${notId}','#')" title="Povisilica ♯">♯</button>
          <button class="note-key-btn acc-btn ${ui.acc === 'b' ? 'active' : ''}" onclick="notToggleAcc('${notId}','b')" title="Snizilica ♭">♭</button>
          <button class="note-key-btn acc-btn ${ui.acc === 'nat' ? 'active' : ''}" onclick="notToggleAcc('${notId}','nat')" title="Ukloni povisilicu/snizilicu (prirodno ♮)">♮</button>
          <span style="width:6px;"></span>
          ${[3,4,5].map(o => `
            <button class="note-key-btn ${ui.oct === o ? 'active' : ''}" onclick="notSetOct('${notId}',${o})">Okt ${o}</button>
          `).join("")}
        </div>

        <div class="not-row">
          <span class="not-row-lbl">Trajanje:</span>
          ${[[1,"1/1"],[2,"1/2"],[4,"1/4"],[8,"1/8"],[16,"1/16"]].map(([d, lbl]) => `
            <button class="note-key-btn ${ui.dur === d ? 'active' : ''}" onclick="notSetDur('${notId}',${d})">${lbl}</button>
          `).join("")}
          <button class="note-key-btn ${ui.dotted ? 'active' : ''}" onclick="notToggleDot('${notId}')" title="Nota ili pauza s točkom (produženo za pola)">● S točkom (.)</button>
          <span style="width:6px;"></span>
          <button class="note-key-btn" onclick="notAddRest('${notId}')" title="Umetni pauzu odabranog trajanja (uključujući s točkom)">𝄽 Pauza (${ui.dur === 1 ? '1/1' : '1/' + ui.dur}${ui.dotted ? '.' : ''})</button>
        </div>

        <div class="not-row">
          <span class="not-row-lbl">Takt &amp; akord:</span>
          <button class="note-key-btn" onclick="notAddBar('${notId}','|')">| Takt</button>
          <button class="note-key-btn" onclick="notAddBar('${notId}','|:')">|: Pon.</button>
          <button class="note-key-btn" onclick="notAddBar('${notId}',':|')">:| Kraj pon.</button>
          <button class="note-key-btn" style="color:var(--accent);border-color:var(--accent-border);" onclick="notSetChordOnSelected('${notId}')">🎸 Akord iznad note</button>
          <span style="width:6px;"></span>
          <button class="btn btn-xs" ${!selItem || selItem.kind !== 'note' ? 'disabled' : ''} onclick="notShiftSelected('${notId}', -1)">↓ −½</button>
          <button class="btn btn-xs" ${!selItem || selItem.kind !== 'note' ? 'disabled' : ''} onclick="notShiftSelected('${notId}', 1)">↑ +½</button>
          <button class="btn btn-xs" ${!items.length ? 'disabled' : ''} onclick="notMoveCursor('${notId}', -1)">←</button>
          <button class="btn btn-xs" ${!items.length ? 'disabled' : ''} onclick="notMoveCursor('${notId}', 1)">→</button>
          <button class="btn btn-xs btn-danger" ${ui.selIdx < 0 ? 'disabled' : ''} onclick="notDeleteSelected('${notId}')">✕ Obriši odabrano</button>
        </div>

        <div class="note-kbd-hint">
          <span><kbd>↑</kbd> / <kbd>↓</kbd> pola tona gore/dolje</span>
          <span><kbd>Shift</kbd>+<kbd>↑</kbd>/<kbd>↓</kbd> oktava</span>
          <span><kbd>⌘</kbd>/<kbd>Ctrl</kbd>+<kbd>←</kbd>/<kbd>→</kbd> od note do note</span>
          <span><kbd>Backspace</kbd> obriši notu</span>
        </div>
      </div>

      <input class="block-note-input" value="${esc(notObj.note || '')}"
             oninput="updateNotationField('${notId}','note',this.value)" placeholder="Napomena uz notni zapis…">
    </div>
  `;
}

/* --- TWO-WAY SYNC: INSTRUMENTAL BARS (UVOD/FOR/MEĐUIGRA) <-> EMBEDDED NOTATION (T5 FIXED) --- */
function syncNotationToInstrumentalBars(blk, notObj, updateDomOnly = false) {
  if (!blk || blk.type !== "instrumental" || !notObj || !notObj.linkedVoice) return;
  const voice = notObj.linkedVoice;
  const s = getSong();
  const keyStr = notObj.key || (s && s.key) || "C";
  const measures = RitmoNotation.splitIntoMeasures(notObj.items || []);
  if (!Array.isArray(blk.bars)) blk.bars = [];

  // T5: Trim extra bars if user deleted measures from the notation!
  if (measures.length > 0 && blk.bars.length > measures.length) {
    blk.bars.length = measures.length;
  }

  measures.forEach((ms, mIdx) => {
    if (!blk.bars[mIdx]) {
      const voices = {};
      (blk.voiceNames || [voice]).forEach(vn => voices[vn] = "");
      blk.bars[mIdx] = { id: uid("bar"), chord: "", chordNote: "", repeatStart: false, repeatEnd: false, ending: "", voices };
    }
    const bar = blk.bars[mIdx];
    if (!bar.voices) bar.voices = {};
    const noteNames = ms.items
      .filter(it => it.kind === "note")
      .map(it => RitmoNotation.midiToEuNoteName(it.midi, keyStr));
    bar.voices[voice] = noteNames.join(" ");
    bar.repeatStart = !!ms.repStart;
    bar.repeatEnd = !!ms.repEnd;
    const barChords = ms.items.map(it => it.chord).filter(Boolean);
    if (barChords.length) bar.chord = barChords.join(" ");

    if (updateDomOnly) {
      const inp = document.querySelector(`input[data-blk-voice="${blk.id}"][data-bar-idx="${mIdx}"][data-voice="${CSS.escape(voice)}"]`);
      if (inp) inp.value = bar.voices[voice];
      const cinp = document.querySelector(`input[data-blk-chord="${blk.id}"][data-bar-idx="${mIdx}"]`);
      if (cinp && barChords.length) cinp.value = bar.chord;
    }
  });
}

function parseInstrumentalBarsToItems(blk, voiceName, existingItems = []) {
  // T5: Match per-bar so inserting a note in bar 1 NEVER shifts octaves/durations of subsequent bars!
  const s = getSong();
  const keyStr = (s && s.key) || "C";
  const existingMeasures = RitmoNotation.splitIntoMeasures(existingItems || []);
  const items = [];
  (blk.bars || []).forEach((bar, bi) => {
    if (bar.repeatStart) items.push({ kind: "bar", barType: "|:" });
    else if (bi > 0) items.push({ kind: "bar", barType: "|" });

    const prevMeasureNotes = (existingMeasures[bi] ? existingMeasures[bi].items : []).filter(it => it.kind === "note");
    const usedPrev = new Set();

    const chord = (bar.chord || "").trim();
    const rawStr = ((bar.voices && bar.voices[voiceName]) || "").trim();
    const tokens = rawStr ? rawStr.split(/[\s,]+/).filter(Boolean) : [];
    let added = 0;
    let noteIdxInBar = 0;
    tokens.forEach(tok => {
      const clean = tok.replace(/\{[^}]*\}|\[[^\]]*\]/g, "");
      if (/^r(?:\/(\d+)(\.?))?$/i.test(clean)) {
        const rm = clean.match(/^r(?:\/(\d+)(\.?))?$/i);
        items.push({ kind: "rest", dur: parseInt(rm[1] || "8", 10), dotted: !!rm[2], chord: added === 0 ? chord : "" });
        added++;
        return;
      }
      const m = clean.match(/^([A-H])([#b]?)(\d)?(?:\/(\d+)(\.?))?$/);
      if (m) {
        const wantName = (m[1] === "B" && !m[2]) ? "B" : (m[1] + m[2]);
        // First try same index if pitch name matches, else nearest unused matching pitch name in same bar, else same index
        let prev = null;
        if (prevMeasureNotes[noteIdxInBar] && !usedPrev.has(noteIdxInBar) &&
            RitmoNotation.midiToEuNoteName(prevMeasureNotes[noteIdxInBar].midi, keyStr) === wantName) {
          prev = prevMeasureNotes[noteIdxInBar];
          usedPrev.add(noteIdxInBar);
        } else {
          const foundI = prevMeasureNotes.findIndex((pn, pi) => !usedPrev.has(pi) && RitmoNotation.midiToEuNoteName(pn.midi, keyStr) === wantName);
          if (foundI >= 0) {
            prev = prevMeasureNotes[foundI];
            usedPrev.add(foundI);
          } else if (prevMeasureNotes[noteIdxInBar] && !usedPrev.has(noteIdxInBar)) {
            prev = prevMeasureNotes[noteIdxInBar];
            usedPrev.add(noteIdxInBar);
          }
        }
        const oct = m[3] ? parseInt(m[3], 10) : (prev ? Math.floor(prev.midi / 12) - 1 : 4);
        const dur = m[4] ? parseInt(m[4], 10) : (prev ? (prev.dur || 8) : 8);
        const dotted = m[5] ? true : (prev ? !!prev.dotted : false);
        items.push({
          kind: "note",
          midi: RitmoNotation.noteToMidi(m[1], m[2], oct),
          dur, dotted,
          chord: added === 0 ? chord : ""
        });
        noteIdxInBar++;
        added++;
      }
    });
    if (added === 0 && chord) {
      items.push({ kind: "rest", dur: 4, dotted: false, chord });
    }
    if (bar.repeatEnd) items.push({ kind: "bar", barType: ":|" });
  });
  return items;
}

function updateNotationSvgInPlace(notId) {
  const ctx = findNotationTarget(notId);
  if (!ctx) return;
  const ui = getNotUi(notId);
  const wrap = document.getElementById("svg_" + notId);
  if (wrap) {
    wrap.innerHTML = RitmoNotation.renderSVG(ctx.notObj, {
      transposeSemis: transposeOffset,
      songKey: ctx.song.key || "C",
      meter: ctx.notObj.meter || ctx.song.meter || "4/4",
      showChords: viewMode === "edit" || previewLayers.chords,
      interactive: viewMode === "edit",
      selectedIdx: ui.selIdx,
      playingIdx: ui.playingIdx,
      transposeChordFn: transposeChordToken
    });
  }
  document.querySelectorAll(".notation-focus-badge").forEach(el => {
    const active = el.id === "notFocus_" + notId;
    el.classList.toggle("active", active);
    el.textContent = active ? "⌨ Tipkovnica aktivna" : "Klikni note za ⌨";
  });
}

function refreshNotationBlock(notId, inPlace = false) {
  const ctx = findNotationTarget(notId);
  if (!ctx) return;
  if (ctx.notObj.linkedVoice && ctx.blk.type === "instrumental") {
    syncNotationToInstrumentalBars(ctx.blk, ctx.notObj, inPlace);
  }
  saveState("Uređen notni zapis", ctx.blk.id);
  if (inPlace && document.getElementById("svg_" + notId)) {
    updateNotationSvgInPlace(notId);
    return;
  }
  renderWorkspace();
  setTimeout(() => {
    const el = document.getElementById("svg_" + notId);
    if (el) el.focus({ preventScroll: true });
  }, 10);
}

function setFocusedNotation(notId) {
  focusedNotationId = notId;
  document.querySelectorAll(".notation-focus-badge").forEach(el => {
    const active = el.id === "notFocus_" + notId;
    el.classList.toggle("active", active);
    el.textContent = active ? "⌨ Tipkovnica aktivna" : "Klikni note za ⌨";
  });
}

function onNotationItemClick(e, notId, gIdx) {
  e.stopPropagation();
  focusedNotationId = notId;
  const ui = getNotUi(notId);
  ui.selIdx = gIdx;
  const ctx = findNotationTarget(notId);
  if (ctx && ctx.notObj.items && ctx.notObj.items[gIdx]) {
    const it = ctx.notObj.items[gIdx];
    if (it.kind === "note") {
      ui.dur = it.dur || 8;
      ui.dotted = !!it.dotted;
      RitmoAudio.playGuitarMidi(it.midi + transposeOffset, null, 0.45, 0.42);
    } else if (it.kind === "rest") {
      ui.dur = it.dur || 8;
      ui.dotted = !!it.dotted;
    }
  }
  refreshNotationBlock(notId);
}

function onNotationKeyChange(notId, newKey) {
  const ctx = findNotationTarget(notId); if (!ctx) return;
  if (!acquireBlockLock(ctx.blk.id)) return;
  captureBlockBefore(ctx.blk.id);
  const notObj = ctx.notObj;
  const oldKey = notObj.key || ctx.song.key || "C";
  const oldSemi = RitmoNotation.getKeyInfo(oldKey).semi;
  const newSemi = RitmoNotation.getKeyInfo(newKey).semi;
  let diff = newSemi - oldSemi;
  if (diff > 6) diff -= 12;
  if (diff < -6) diff += 12;
  notObj.key = newKey;
  if (notationKeyTranspose && diff !== 0 && notObj.items && notObj.items.length) {
    const prefFlat = useFlatsForKey(newKey);
    notObj.items.forEach(it => {
      if (it.kind === "note") it.midi += diff;
      if (it.chord) it.chord = transposeChordToken(it.chord, diff, prefFlat);
    });
  }
  refreshNotationBlock(notId);
  showToast(notationKeyTranspose ? `Notni zapis transponiran u ${newKey}.` : `Predznaci postavljeni na ${newKey} (visina nota zadržana).`);
}

function notToggleAcc(notId, acc) {
  const ui = getNotUi(notId);
  if (acc === "nat") ui.acc = "";
  else ui.acc = (ui.acc === acc) ? "" : acc;
  renderWorkspace();
}
function notSetOct(notId, oct) { getNotUi(notId).oct = oct; renderWorkspace(); }
function notSetDur(notId, dur) {
  const ui = getNotUi(notId);
  ui.dur = dur;
  const ctx = findNotationTarget(notId);
  if (ctx && ui.selIdx >= 0 && ctx.notObj.items[ui.selIdx] && ctx.notObj.items[ui.selIdx].kind !== "bar") {
    captureBlockBefore(ctx.blk.id);
    ctx.notObj.items[ui.selIdx].dur = dur;
  }
  refreshNotationBlock(notId);
}
function notToggleDot(notId) {
  const ui = getNotUi(notId);
  ui.dotted = !ui.dotted;
  const ctx = findNotationTarget(notId);
  if (ctx && ui.selIdx >= 0 && ctx.notObj.items[ui.selIdx] && ctx.notObj.items[ui.selIdx].kind !== "bar") {
    captureBlockBefore(ctx.blk.id);
    ctx.notObj.items[ui.selIdx].dotted = ui.dotted;
  }
  refreshNotationBlock(notId);
}

function notInsertAtCursor(notId, newItem) {
  const ctx = findNotationTarget(notId); if (!ctx) return;
  if (!acquireBlockLock(ctx.blk.id)) return;
  captureBlockBefore(ctx.blk.id);
  if (!Array.isArray(ctx.notObj.items)) ctx.notObj.items = [];
  const ui = getNotUi(notId);
  const pos = (ui.selIdx >= 0 && ui.selIdx < ctx.notObj.items.length) ? ui.selIdx + 1 : ctx.notObj.items.length;
  ctx.notObj.items.splice(pos, 0, newItem);
  ui.selIdx = pos;
  focusedNotationId = notId;
  refreshNotationBlock(notId);
}

function notAddNote(notId, letter) {
  const ui = getNotUi(notId);
  const midi = RitmoNotation.noteToMidi(letter, ui.acc, ui.oct);
  notInsertAtCursor(notId, { kind: "note", midi, dur: ui.dur, dotted: ui.dotted, chord: "" });
  RitmoAudio.playGuitarMidi(midi + transposeOffset, null, 0.45, 0.42);
}

function notAddRest(notId) {
  const ui = getNotUi(notId);
  notInsertAtCursor(notId, { kind: "rest", dur: ui.dur, dotted: ui.dotted, chord: "" });
}

function notAddBar(notId, barType) {
  notInsertAtCursor(notId, { kind: "bar", barType });
}

function notShiftSelected(notId, semis) {
  const ctx = findNotationTarget(notId); if (!ctx) return;
  if (!acquireBlockLock(ctx.blk.id)) return;
  captureBlockBefore(ctx.blk.id);
  const ui = getNotUi(notId);
  if (ui.selIdx < 0 || !ctx.notObj.items[ui.selIdx] || ctx.notObj.items[ui.selIdx].kind !== "note") return;
  ctx.notObj.items[ui.selIdx].midi = Math.max(40, Math.min(96, ctx.notObj.items[ui.selIdx].midi + semis));
  RitmoAudio.playGuitarMidi(ctx.notObj.items[ui.selIdx].midi + transposeOffset, null, 0.42, 0.42);
  refreshNotationBlock(notId, true);
}

function notMoveCursor(notId, dir) {
  const ctx = findNotationTarget(notId);
  if (!ctx || !ctx.notObj.items || !ctx.notObj.items.length) return;
  const ui = getNotUi(notId);
  let idx = ui.selIdx;
  if (idx < 0) idx = dir > 0 ? 0 : ctx.notObj.items.length - 1;
  else idx = Math.max(0, Math.min(ctx.notObj.items.length - 1, idx + dir));
  while (idx >= 0 && idx < ctx.notObj.items.length && ctx.notObj.items[idx].kind === "bar") {
    const next = idx + dir;
    if (next < 0 || next >= ctx.notObj.items.length) break;
    idx = next;
  }
  ui.selIdx = idx;
  const it = ctx.notObj.items[idx];
  if (it && it.kind === "note") {
    ui.dur = it.dur || 8;
    ui.dotted = !!it.dotted;
    RitmoAudio.playGuitarMidi(it.midi + transposeOffset, null, 0.35, 0.36);
  }
  refreshNotationBlock(notId, true);
}

function notDeleteSelected(notId) {
  const ctx = findNotationTarget(notId); if (!ctx) return;
  if (!acquireBlockLock(ctx.blk.id)) return;
  captureBlockBefore(ctx.blk.id);
  const ui = getNotUi(notId);
  if (ui.selIdx < 0 || ui.selIdx >= ctx.notObj.items.length) return;
  ctx.notObj.items.splice(ui.selIdx, 1);
  ui.selIdx = Math.min(ui.selIdx, ctx.notObj.items.length - 1);
  refreshNotationBlock(notId);
}

function notSetChordOnSelected(notId) {
  const ctx = findNotationTarget(notId); if (!ctx) return;
  const ui = getNotUi(notId);
  if (ui.selIdx < 0 || !ctx.notObj.items[ui.selIdx] || ctx.notObj.items[ui.selIdx].kind === "bar") {
    showToast("Prvo kliknite na notu ili pauzu iznad koje želite postaviti akord.");
    return;
  }
  captureBlockBefore(ctx.blk.id);
  const it = ctx.notObj.items[ui.selIdx];
  const ch = prompt("Upišite akord iznad odabrane note (ostavi prazno za uklanjanje):", it.chord || "");
  if (ch === null) return;
  it.chord = ch.trim();
  refreshNotationBlock(notId);
}

function playNotationById(notId) {
  const ctx = findNotationTarget(notId);
  if (!ctx || !ctx.notObj.items || !ctx.notObj.items.length) { showToast("Nema nota za reprodukciju."); return; }
  const ui = getNotUi(notId);
  RitmoAudio.playSequence(ctx.notObj.items, ctx.notObj.tempo || ctx.song.bpm || 115, transposeOffset, (idx) => {
    ui.playingIdx = idx;
    updateNotationSvgInPlace(notId);
  }, Number(prefs.notationSpeed) || 1);
}

function stopNotationPlayback(notId) {
  RitmoAudio.stopSequence();
  if (notId) {
    getNotUi(notId).playingIdx = -1;
    updateNotationSvgInPlace(notId);
  }
}

// Global keyboard shortcuts: Notation Editor (↑/↓/⌘+←/→/Backspace) + Undo/Redo in Proba/Gaža & Sidebar
window.addEventListener("keydown", (e) => {
  const tag = (document.activeElement && document.activeElement.tagName || "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

  // F3: Escape exits Stage Fullscreen
  if (e.key === "Escape" && stageFullscreen) {
    e.preventDefault();
    toggleStageFullscreen(false);
    return;
  }

  // Undo & Redo shortcuts (Edit mode & Proba / Gaža)
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
    e.preventDefault();
    if (viewMode === "edit") {
      if (e.shiftKey) redoEditAction();
      else undoEditAction();
    } else {
      if (e.shiftKey) redoPvSettings();
      else undoPvSettings();
    }
    return;
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "y") {
    e.preventDefault();
    if (viewMode === "edit") redoEditAction();
    else redoPvSettings();
    return;
  }

  // Edit mode Notation keyboard controls
  if (viewMode !== "edit" || !focusedNotationId) return;
  const ctx = findNotationTarget(focusedNotationId);
  if (!ctx) return;

  if (e.key === "ArrowUp") {
    e.preventDefault(); e.stopPropagation();
    notShiftSelected(focusedNotationId, e.shiftKey ? 12 : 1);
  } else if (e.key === "ArrowDown") {
    e.preventDefault(); e.stopPropagation();
    notShiftSelected(focusedNotationId, e.shiftKey ? -12 : -1);
  } else if (e.key === "ArrowLeft") {
    e.preventDefault(); e.stopPropagation();
    notMoveCursor(focusedNotationId, -1);
  } else if (e.key === "ArrowRight") {
    e.preventDefault(); e.stopPropagation();
    notMoveCursor(focusedNotationId, 1);
  } else if (e.key === "Backspace" || e.key === "Delete") {
    e.preventDefault(); e.stopPropagation();
    notDeleteSelected(focusedNotationId);
  } else if (e.key === "Escape") {
    const oldId = focusedNotationId;
    focusedNotationId = null;
    updateNotationSvgInPlace(oldId);
  }
}, true);

/* ============================================================================
   READ-ONLY PROBA & GAŽA SHEET RENDERER
   ============================================================================ */
function renderPreviewNotationBox(song, notObj, prefFlat) {
  const hasItems = Array.isArray(notObj.items) && notObj.items.length > 0;
  const hasImg = !!notObj.imageDataUrl;
  if (!hasItems && !hasImg) return "";
  const ui = getNotUi(notObj.id);
  const svg = hasItems ? RitmoNotation.renderSVG(notObj, {
    transposeSemis: transposeOffset,
    songKey: song.key || "C",
    meter: notObj.meter || song.meter || "4/4",
    showChords: previewLayers.chords,
    interactive: false,
    playingIdx: ui.playingIdx,
    transposeChordFn: transposeChordToken
  }) : "";
  return `
    <div class="pv-embedded-notation">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;margin-bottom:5px;">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <span style="font-size:12px;font-weight:900;color:var(--accent);">🎼 ${esc(notObj.label || "NOTNI ZAPIS")}</span>
          ${notObj.position === "part" && notObj.anchorText ? `<span class="not-anchor-badge">Uz: "${esc(notObj.anchorText)}"</span>` : ""}
        </div>
        ${hasItems ? `<div style="display:flex;gap:4px;align-items:center;">
          <select class="not-speed-select" onchange="setNotationSpeed(this.value)" title="Brzina vježbanja">
            <option value="0.5" ${(Number(prefs.notationSpeed) || 1) === 0.5 ? "selected" : ""}>50%</option>
            <option value="0.75" ${(Number(prefs.notationSpeed) || 1) === 0.75 ? "selected" : ""}>75%</option>
            <option value="1" ${(Number(prefs.notationSpeed) || 1) === 1 ? "selected" : ""}>100%</option>
          </select>
          <button class="btn btn-xs" onclick="playNotationById('${notObj.id}')">🎸 Odsviraj</button>
          <button class="btn btn-xs" onclick="stopNotationPlayback('${notObj.id}')">■</button>
        </div>` : ""}
      </div>
      ${hasItems ? `<div class="notation-svg-wrap" id="svg_${notObj.id}">${svg}</div>` : ""}
      ${hasImg ? `<div class="img-chord-stage" style="margin-top:6px;">
        ${(notObj.imageChords && notObj.imageChords.length && previewLayers.chords) ? `<div class="img-chord-strip" style="cursor:default;">
          ${notObj.imageChords.map(ic => {
            const disp = transposeChordToken(ic.chord, transposeOffset, prefFlat);
            return `<span class="img-chord-pin" style="left:${ic.x}%;cursor:default;">${esc(disp)}${(previewLayers.notes && ic.note) ? ' ' + esc(ic.note) : ''}</span>`;
          }).join("")}
        </div>` : ""}
        <img class="img-sheet-preview" src="${notObj.imageDataUrl}" alt="Note">
      </div>` : ""}
      ${(previewLayers.notes && notObj.note) ? `<div style="font-size:12px;color:var(--text-muted);margin-top:4px;">${esc(notObj.note)}</div>` : ""}
    </div>
  `;
}

function renderPreviewSheet(song) {
  const effKey = getEffectiveKey(song);
  const prefFlat = useFlatsForKey(effKey);
  const bpmNum = parseInt(song.bpm, 10) || 110;
  const metroOn = RitmoAudio.isMetronomeRunning();
  const spKey = (prefs.pvSpacingPreset && PV_SPACING_PRESETS[prefs.pvSpacingPreset]) ? prefs.pvSpacingPreset : "normal";

  let html = `<div class="preview-sheet spacing-${spKey}">
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;">
      <div>
        <div style="display:flex;gap:5px;flex-wrap:wrap;margin-bottom:6px;">
          ${(song.tags || []).map(t => `<span class="tag-chip" style="font-size:11px;padding:2px 8px;">${esc(t)}</span>`).join("")}
        </div>
        <h1 class="pv-song-title">${esc(song.title)}</h1>
      </div>
      <div style="display:flex;gap:7px;align-items:center;flex-wrap:wrap;">
        <span class="key-badge" style="font-size:14px;padding:4px 11px;">${esc(effKey)}</span>
        ${song.meter ? `<span class="mini-tag" style="font-size:12px;padding:4px 8px;">${esc(song.meter)}</span>` : ""}
        <button class="bpm-btn ${metroOn ? 'playing' : ''}" onclick="toggleSongMetronome()" title="Klikni za metronom">
          <span class="bpm-dot"></span>
          <span class="bpm-label">${bpmNum} BPM${metroOn ? metroBeatDisplay : ""}</span>
        </button>
      </div>
    </div>
    <div class="pv-meta-row">
      ${song.artist ? `<span><b>${esc(song.artist)}</b></span>` : ""}
      ${song.yt ? `<a href="${esc(song.yt)}" target="_blank" rel="noopener" style="color:var(--accent);font-weight:700;text-decoration:none;">▶ YouTube video</a>` : ""}
      ${(previewLayers.notes && song.notes) ? `<span>• ${esc(song.notes)}</span>` : ""}
    </div>
    ${previewLayers.audio && (song.audioLinks || []).length ? `
      <div class="audio-list" style="margin-bottom:14px;">
        ${song.audioLinks.map(a => `<span class="audio-pill">🎵 <a href="${esc(a.url)}" target="_blank">${esc(a.name)}</a></span>`).join("")}
      </div>
    ` : ""}
  `;

  (song.blocks || []).forEach(blk => {
    const blkNots = previewLayers.notation ? (blk.notations || []) : [];
    const beforeHtml = blkNots.filter(n => n.position === "before").map(n => renderPreviewNotationBox(song, n, prefFlat)).join("");
    const afterHtml  = blkNots.filter(n => n.position !== "before" && !(blk.type === "lyric" && n.position === "part" && n.lineId)).map(n => renderPreviewNotationBox(song, n, prefFlat)).join("");

    if (blk.type === "lyric") {
      const partNots = blkNots.filter(n => n.position === "part" && n.lineId);
      html += `<div class="pv-block">
        <div class="pv-block-title">
          ${blk.repeat ? `<span class="pv-repeat-badge">${esc(blk.repeat)}</span>` : ""}
          <span>${esc(blk.label || blk.kind || "")}</span>
          ${(previewLayers.audio && blk.audio) ? `<a class="audio-pill" href="${esc(blk.audio.url)}" target="_blank" style="text-transform:none;">🎵 ${esc(blk.audio.name)}</a>` : ""}
        </div>
        ${(previewLayers.notes && blk.note) ? `<div style="font-size:12.5px;color:var(--text-muted);font-style:italic;margin-bottom:5px;">${esc(blk.note)}</div>` : ""}
        ${beforeHtml}
        <div class="pv-lines-col">
          ${(blk.lines || []).map(line => {
            const linePartNots = partNots.filter(n => n.lineId === line.id).map(n => renderPreviewNotationBox(song, n, prefFlat)).join("");
            const lineInlineNot = (previewLayers.notation && line.notation) ? renderPreviewNotationBox(song, line.notation, prefFlat) : "";
            return `<div>
              ${renderLyricLineSegments(blk.id, line, false)}
              ${(previewLayers.melody && line.melody) ? `<div class="melody-subrow">${esc(transposeMelodyString(line.melody, transposeOffset, prefFlat))}</div>` : ""}
              ${lineInlineNot}
              ${linePartNots}
            </div>`;
          }).join("")}
        </div>
        ${afterHtml}
      </div>`;
    } else if (blk.type === "instrumental") {
      const voiceNames = (blk.voiceNames && blk.voiceNames.length) ? blk.voiceNames : ["Melodija"];
      html += `<div class="pv-block">
        <div class="pv-block-title">
          ${blk.repeat ? `<span class="pv-repeat-badge">${esc(blk.repeat)}</span>` : ""}
          <span>${esc(blk.label || blk.kind || "FOR")}</span>
          ${(previewLayers.audio && blk.audio) ? `<a class="audio-pill" href="${esc(blk.audio.url)}" target="_blank" style="text-transform:none;">🎵 ${esc(blk.audio.name)}</a>` : ""}
        </div>
        ${(previewLayers.notes && blk.note) ? `<div style="font-size:12.5px;color:var(--text-muted);font-style:italic;margin-bottom:5px;">${esc(blk.note)}</div>` : ""}
        ${beforeHtml}
        <div class="inst-preview">
          ${(blk.bars || []).map(bar => {
            const cDisp = transposeChordToken(bar.chord || "", transposeOffset, prefFlat);
            return `<div class="inst-bar-pv ${bar.repeatStart ? 'rep-start' : ''} ${bar.repeatEnd ? 'rep-end' : ''}">
              ${bar.ending ? `<span class="inst-ending">${esc(bar.ending)}</span>` : ""}
              ${previewLayers.chords ? `<div style="font-family:var(--font-mono);font-weight:800;font-size:var(--pv-chord-size);color:var(--accent);">
                <span>${esc(cDisp)}</span>
                ${(previewLayers.notes && bar.chordNote) ? `<span class="cp-chord-note">${esc(bar.chordNote)}</span>` : ""}
              </div>` : ""}
              ${previewLayers.melody ? voiceNames.map(vn => {
                const vTxt = (bar.voices && bar.voices[vn]) ? transposeMelodyString(bar.voices[vn], transposeOffset, prefFlat) : "";
                return vTxt ? `<div style="font-family:var(--font-mono);font-size:12.5px;color:var(--tone-color);font-weight:700;">
                  ${voiceNames.length > 1 ? `<span style="color:var(--text-muted);font-size:10px;text-transform:uppercase;">${esc(vn)}: </span>` : ""}${esc(vTxt)}
                </div>` : "";
              }).join("") : ""}
            </div>`;
          }).join("")}
        </div>
        ${afterHtml}
      </div>`;
    } else if (blk.type === "ref_link") {
      html += `<div class="pv-block" style="padding-top:3px;padding-bottom:3px;">
        ${beforeHtml}
        <div>
          <span class="pv-repeat-badge" style="font-size:12px;padding:3px 9px;">${esc(blk.label)}</span>
          ${(previewLayers.notes && blk.detail) ? `<span style="margin-left:8px;font-weight:600;color:var(--text-muted);">${esc(blk.detail)}</span>` : ""}
        </div>
        ${afterHtml}
      </div>`;
    } else if (blk.type === "modulation") {
      const tc = transposeChordToken(blk.transitionChords || "", transposeOffset, prefFlat);
      const intBadge = formatModulationInterval(blk.semitones);
      html += `<div class="pv-block" style="border-left-color:var(--accent);">
        ${beforeHtml}
        <div class="mod-box" style="margin:4px 0;">
          <span style="font-weight:900;color:var(--accent);">↗ ${esc(blk.label || "MODULACIJA")}</span>
          ${intBadge ? `<span class="mod-interval-badge">${esc(intBadge)}</span>` : ""}
          ${(previewLayers.chords && tc) ? `<span style="font-family:var(--font-mono);font-weight:900;color:var(--accent);background:var(--surface);padding:2px 8px;border-radius:5px;border:1px solid var(--accent-border);">${esc(tc)}</span>` : ""}
          ${(previewLayers.notes && blk.transitionNote) ? `<span class="cp-chord-note">${esc(blk.transitionNote)}</span>` : ""}
        </div>
        ${afterHtml}
      </div>`;
    } else if (blk.type === "note" && (previewLayers.notes || beforeHtml || afterHtml)) {
      html += `<div class="pv-block" style="background:var(--surface-2);padding:8px 12px;border-radius:6px;">
        <div class="pv-block-title">${esc(blk.label || "NAPOMENA")}</div>
        ${beforeHtml}
        ${(previewLayers.notes && blk.text) ? `<div style="white-space:pre-wrap;font-size:13.5px;">${esc(blk.text)}</div>` : ""}
        ${afterHtml}
      </div>`;
    }
  });

  html += `</div>`;
  return html;
}

/* ============================================================================
   INTERACTIONS — LIBRARY, BLOCKS, INLINE CHORDS & TONES, HIGHLIGHTS
   ============================================================================ */
function setTagFilter(t) { activeTagFilter = t; renderSidebar(); }
function onSearchInput(v) { searchQuery = v; renderSidebar(); }
async function selectSong(id) {
  RitmoAudio.stopMetronome();
  RitmoAudio.stopSequence();
  stopAutoScroll(false);
  activeSongId = id; activeEditBlockId = null; transposeOffset = 0; expandedLineIds.clear();
  focusedNotationId = null; closeChordPopover();
  const sg = getSong();
  if (sg) await RitmoCollab.hydrateSongImages(sg);
  syncEditBaseline(); syncMyPresence(); renderAll();
}

function createNewSong() {
  const s = {
    id: uid("song"), title: "NOVA PJESMA", artist: "", key: "G", meter: "4/4", bpm: "115",
    tags: activeTagFilter !== "__ALL__" ? [activeTagFilter] : [], yt: "", audioLinks: [], notes: "",
    blocks: [
      { id: uid("b"), type: "lyric", kind: "STROFA", label: "STROFA 1", repeat: "", note: "", audio: null, notations: [],
        lines: [ mk_line_js("Upišite ili zalijepite tekst stiha ovdje…") ]
      },
      { id: uid("b"), type: "lyric", kind: "REFREN", label: "REFREN", repeat: "2X", note: "", audio: null, notations: [],
        lines: [ mk_line_js("Tekst refrena…") ]
      }
    ]
  };
  state.songs.unshift(s);
  activeSongId = s.id; transposeOffset = 0; viewMode = "edit";
  syncEditBaseline();
  saveState("Stvorena nova pjesma", null, true, { songId: s.id, orderDirty: true }); syncMyPresence(); renderAll(); showToast("Stvorena nova pjesma.");
}

function mk_line_js(text) {
  return { id: uid("l"), text, chords: [], tones: [], melody: "", lineNote: "", highlights: [], notation: null };
}

function duplicateActiveSong() {
  const s = getSong(); if (!s) return;
  const copy = JSON.parse(JSON.stringify(s));
  copy.id = uid("song"); copy.title = s.title + " (kopija)";
  state.songs.unshift(copy); activeSongId = copy.id;
  syncEditBaseline();
  saveState("Pjesma duplicirana", null, true, { songId: copy.id, orderDirty: true }); renderAll(); showToast("Pjesma duplicirana.");
}

function deleteActiveSong() {
  const s = getSong(); if (!s) return;
  if (!confirm(`Želite li obrisati pjesmu "${s.title}"?`)) return;
  pushLibraryUndo(`Obrisana pjesma: ${s.title}`);
  const delId = s.id;
  if (!state.deletedSongs) state.deletedSongs = {};
  state.deletedSongs[delId] = Date.now();
  state.songs = state.songs.filter(x => x.id !== delId);
  selectedSongIds.delete(delId);
  activeSongId = state.songs[0] ? state.songs[0].id : null;
  syncEditBaseline();
  saveState(`Obrisana pjesma "${s.title}"`, null, true, { skipSongDirty: true, deletedIds: [delId], orderDirty: true });
  renderAll();
  showToast(`Pjesma "${s.title}" obrisana.`, { label: "↶ Poništi", onClick: undoLibraryAction });
}

function updateSongField(field, val) {
  const s = getSong(); if (!s) return;
  s[field] = val; saveState();
  if (field === "title" || field === "artist" || field === "key") {
    renderSidebar();
    if (field === "key") { renderRightPalette(); renderSongToolbar(); }
  }
  if (field === "bpm" && RitmoAudio.isMetronomeRunning()) {
    RitmoAudio.updateMetronomeBpm(parseInt(val, 10) || 110);
  }
}

function onTagInputKey(e) {
  if (e.key === "Enter" || e.key === ",") {
    e.preventDefault();
    const val = e.target.value.replace(/,/g, "").trim(); if (!val) return;
    const s = getSong(); if (!s) return;
    if (!s.tags) s.tags = [];
    if (!s.tags.includes(val)) s.tags.push(val);
    e.target.value = "";
    saveState(); renderAll();
  }
}
function removeSongTag(idx) { const s = getSong(); if (!s) return; s.tags.splice(idx, 1); saveState(); renderAll(); }

function addSongAudio() {
  const name = prompt("Naziv audio snimke (npr. uvod.m4a):"); if (!name) return;
  const url = prompt("Poveznica (npr. Google Drive link):", "https://");
  const s = getSong(); if (!s) return;
  if (!s.audioLinks) s.audioLinks = [];
  s.audioLinks.push({ name: name.trim(), url: (url || "").trim() });
  saveState(); renderWorkspace();
}
function removeSongAudio(idx) { const s = getSong(); if (!s) return; s.audioLinks.splice(idx, 1); saveState(); renderWorkspace(); }

function changeTranspose(delta) {
  if (viewMode !== "edit") pushPvUndo();
  transposeOffset = ((transposeOffset + delta + 18) % 12) - 6;
  if (viewMode === "edit") captureEditUndoStep(true);
  renderSongToolbar(); renderRightPalette(); renderWorkspace();
}
function resetTranspose() {
  if (viewMode !== "edit") pushPvUndo();
  transposeOffset = 0;
  if (viewMode === "edit") captureEditUndoStep(true);
  renderSongToolbar(); renderRightPalette(); renderWorkspace();
}

/* --- RIGHT PALETTE: QUICK NOTES & MARKER --- */
function toggleQuickNote(n) { activeQuickNote = (activeQuickNote === n) ? "" : n; renderRightPalette(); }
function addCustomQuickNote() {
  const inp = document.getElementById("customQuickNoteInput");
  const val = inp.value.trim(); if (!val) return;
  if (!prefs.quickNotes.includes(val)) prefs.quickNotes.push(val);
  activeQuickNote = val;
  inp.value = "";
  savePrefs(); renderRightPalette();
  showToast(`Dodana brza oznaka "${val}".`);
}
function deleteQuickNote(e, idx) {
  e.stopPropagation();
  const [rem] = prefs.quickNotes.splice(idx, 1);
  if (activeQuickNote === rem) activeQuickNote = "";
  savePrefs(); renderRightPalette();
}

function quickTipChord(ch) { showToast(`Povuci "${ch}" na slovo u stihu ili klikni na slovo.`); }
function addCustomChordToPalette() {
  const inp = document.getElementById("customChordInput");
  const val = inp.value.trim(); if (!val) return;
  const el = document.getElementById("customChordChip");
  el.textContent = val; el.style.display = "block"; el.dataset.chord = val;
  showToast(`Akord "${val}" spreman za povlačenje!`);
}

function setActiveHighlightColor(col) {
  activeHighlightColor = col;
  renderRightPalette();
}

// Direct mouse text selection highlighting!
function highlightCurrentTextSelection() {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed) {
    showToast("Prvo mišem označite dio teksta u stihu koji želite obojiti.");
    return;
  }
  const range = sel.getRangeAt(0);
  const chars = document.querySelectorAll(".cp-char[data-line]");
  let targetBlk = null, targetLine = null, minPos = Infinity, maxPos = -1;
  chars.forEach(el => {
    if (range.intersectsNode(el)) {
      const b = el.dataset.blk, l = el.dataset.line, p = Number(el.dataset.pos);
      if (targetLine === null) { targetBlk = b; targetLine = l; }
      if (l === targetLine) {
        if (p < minPos) minPos = p;
        if (p + 1 > maxPos) maxPos = p + 1;
      }
    }
  });
  if (targetLine === null || maxPos <= minPos) {
    showToast("Označite tekst unutar jednog stiha.");
    return;
  }
  const s = getSong();
  const blk = s && s.blocks.find(b => b.id === targetBlk);
  const line = blk && blk.lines.find(l => l.id === targetLine);
  if (!line) return;
  if (!acquireBlockLock(targetBlk)) return;
  captureBlockBefore(targetBlk);
  if (!Array.isArray(line.highlights)) line.highlights = [];
  line.highlights.push({ id: uid("h"), start: minPos, end: maxPos, color: activeHighlightColor });
  sel.removeAllRanges();
  saveState("Obojen dio teksta", targetBlk); renderWorkspace();
  showToast("Označeni dio teksta obojen!");
}

function addLineHighlightManual(blkId, lineId) {
  if (!acquireBlockLock(blkId)) return;
  captureBlockBefore(blkId);
  const s = getSong(); const blk = s && s.blocks.find(b => b.id === blkId);
  const line = blk && blk.lines.find(l => l.id === lineId); if (!line) return;
  const col = document.getElementById("hlCol_" + lineId)?.value || activeHighlightColor;
  const st = Math.max(0, Number(document.getElementById("hlStart_" + lineId)?.value) || 0);
  const en = Math.min(line.text.length, Number(document.getElementById("hlEnd_" + lineId)?.value) || line.text.length);
  if (en <= st) { showToast("Raspon znakova mora biti veći od 0."); return; }
  if (!Array.isArray(line.highlights)) line.highlights = [];
  line.highlights.push({ id: uid("h"), start: st, end: en, color: col });
  saveState("Obojen raspon teksta", blkId); renderWorkspace();
}

function removeLineHighlight(blkId, lineId, hi) {
  if (!acquireBlockLock(blkId)) return;
  captureBlockBefore(blkId);
  const s = getSong(); const blk = s && s.blocks.find(b => b.id === blkId);
  const line = blk && blk.lines.find(l => l.id === lineId); if (!line) return;
  line.highlights.splice(hi, 1);
  saveState("Uklonjena boja teksta", blkId); renderWorkspace();
}

/* --- 10 STRUCTURE BLOCKS CREATION & DRAG-AND-DROP --- */
function makeNewBlock(kind) {
  const s = getSong();
  const key = (s && s.key) || "G";
  if (kind === "STROFA" || kind === "REFREN" || kind === "PRIJELAZ") {
    return {
      id: uid("b"), type: "lyric", kind, label: kind,
      repeat: kind === "REFREN" ? "2X" : "", note: "", audio: null, notations: [],
      lines: [ mk_line_js(kind === "REFREN" ? "Stih refrena…" : "Novi stih…") ]
    };
  }
  if (kind === "UVOD" || kind === "FOR" || kind === "MEĐUIGRA") {
    return {
      id: uid("b"), type: "instrumental", kind, label: kind,
      repeat: kind === "FOR" ? "2X" : "", note: "", audio: null, notations: [],
      voiceNames: ["Melodija"],
      bars: [
        { id: uid("bar"), chord: key, chordNote: "", repeatStart: true, repeatEnd: false, ending: "", voices: { "Melodija": "" } },
        { id: uid("bar"), chord: "", chordNote: "", repeatStart: false, repeatEnd: true, ending: "", voices: { "Melodija": "" } }
      ]
    };
  }
  if (kind === "PONOVI DIO") {
    return { id: uid("b"), type: "ref_link", kind: "PONOVI DIO", label: "2X REF", detail: "", notations: [] };
  }
  if (kind === "MODULACIJA") {
    return { id: uid("b"), type: "modulation", kind: "MODULACIJA", label: "Modulacija pol tona gore", transitionChords: "", transitionNote: "prijelaz", semitones: 1, notations: [] };
  }

  return { id: uid("b"), type: "note", kind: "NAPOMENA", label: "NAPOMENA", text: "", notations: [] };
}

function appendBlock(kind) {
  const s = getSong(); if (!s) return;
  s.blocks.push(makeNewBlock(kind)); saveState(); renderWorkspace(); showToast(`Dodan blok ${kind}.`);
}
function onPaletteBlockDragStart(e, kind) {
  dragPayload = { kind: "new_block", templateType: kind };
  e.dataTransfer.setData("text/plain", "new_block:" + kind); e.dataTransfer.effectAllowed = "copy";
}
function onExistingBlockDragStart(e, bIdx) {
  dragPayload = { kind: "move_block", fromIdx: bIdx };
  e.dataTransfer.setData("text/plain", "move_block:" + bIdx); e.dataTransfer.effectAllowed = "move";
  const card = e.target.closest(".block-card"); if (card) card.classList.add("dragging");
}
function onExistingBlockDragEnd() {
  document.querySelectorAll(".block-card.dragging").forEach(el => el.classList.remove("dragging"));
  document.querySelectorAll(".block-drop-zone.drag-over").forEach(el => el.classList.remove("drag-over"));
  dragPayload = null;
}
function onBlockZoneDragOver(e) {
  if (!dragPayload || !["new_block","move_block","staging_chunk"].includes(dragPayload.kind)) return;
  e.preventDefault(); e.currentTarget.classList.add("drag-over");
}
function onBlockZoneDragLeave(e) { e.currentTarget.classList.remove("drag-over"); }
function onBlockZoneDrop(e, insertIdx) {
  e.preventDefault(); e.currentTarget.classList.remove("drag-over");
  const s = getSong(); if (!s || !dragPayload) return;
  if (dragPayload.kind === "new_block") {
    s.blocks.splice(insertIdx, 0, makeNewBlock(dragPayload.templateType));
    saveState(); renderWorkspace(); showToast("Blok umetnut.");
  } else if (dragPayload.kind === "move_block") {
    const from = dragPayload.fromIdx;
    if (from === insertIdx || from + 1 === insertIdx) return;
    const [moved] = s.blocks.splice(from, 1);
    s.blocks.splice(from < insertIdx ? insertIdx - 1 : insertIdx, 0, moved);
    saveState(); renderWorkspace();
  } else if (dragPayload.kind === "staging_chunk") {
    const sc = stagingChunks.find(x => x.id === dragPayload.chunkId); convertChunkToBlock(dragPayload.chunkId, sc ? detectChunkKind(sc.text) : "STROFA", insertIdx);
  }
  dragPayload = null;
}
function moveBlock(bIdx, dir) {
  const s = getSong(); if (!s) return;
  const ni = bIdx + dir; if (ni < 0 || ni >= s.blocks.length) return;
  const blk = s.blocks[bIdx];
  if (blk && !acquireBlockLock(blk.id)) return;
  const [b] = s.blocks.splice(bIdx, 1); s.blocks.splice(ni, 0, b); saveState("Pomaknut blok"); renderWorkspace();
}
function duplicateBlock(bIdx) {
  const s = getSong(); if (!s) return;
  const copy = JSON.parse(JSON.stringify(s.blocks[bIdx]));
  copy.id = uid("b");
  if (copy.lines) copy.lines.forEach(l => {
    l.id = uid("l");
    (l.chords || []).forEach(c => c.id = uid("c"));
    (l.tones || []).forEach(t => t.id = uid("t"));
    (l.highlights || []).forEach(h => h.id = uid("h"));
  });
  if (copy.bars) copy.bars.forEach(br => br.id = uid("bar"));
  if (copy.notations) copy.notations.forEach(nt => nt.id = uid("not"));
  if (copy.lines) copy.lines.forEach(l => { if (l.notation) l.notation.id = uid("not"); });
  s.blocks.splice(bIdx + 1, 0, copy); saveState(); renderWorkspace();
}
function deleteBlock(bIdx) { const s = getSong(); if (!s) return; const blk = s.blocks[bIdx]; if (blk && !acquireBlockLock(blk.id)) return; s.blocks.splice(bIdx, 1); saveState("Obrisan blok"); renderWorkspace(); }
function updateBlockField(blkId, field, val) {
  if (!acquireBlockLock(blkId)) return;
  captureBlockBefore(blkId);
  const s = getSong(); if (!s) return;
  const b = s.blocks.find(x => x.id === blkId); if (!b) return;
  b[field] = val; saveState("Ažuriran segment (" + field + ")", blkId);
  if (field === "meter") renderWorkspace();
}
function setBlockAudio(blkId) {
  if (!acquireBlockLock(blkId)) return;
  const name = prompt("Naziv audio snimke za ovaj dio (npr. Forspil.m4a):"); if (!name) return;
  const url = prompt("Link na snimku:", "https://");
  captureBlockBefore(blkId);
  const s = getSong(); const b = s && s.blocks.find(x => x.id === blkId); if (!b) return;
  b.audio = { name: name.trim(), url: (url || "").trim() }; saveState("Dodan audio link u blok", blkId); renderWorkspace();
}
function clearBlockAudio(blkId) { updateBlockField(blkId, "audio", null); renderWorkspace(); }

/* --- INLINE CHORD & INLINE TONE DRAG & DROP + DUAL POPOVER --- */
function onPaletteChordDragStart(e, chord) {
  dragPayload = { kind: "new_chord", chord, note: activeQuickNote };
  e.dataTransfer.setData("text/plain", "chord:" + chord); e.dataTransfer.effectAllowed = "copy";
}
function onCustomChordDragStart(e) { const ch = e.currentTarget.dataset.chord; if (ch) onPaletteChordDragStart(e, ch); }
function onExistingChordDragStart(e, blkId, lineId, chordId) {
  e.stopPropagation(); dragPayload = { kind: "move_chord", blkId, lineId, chordId };
  e.dataTransfer.setData("text/plain", "move_chord:" + chordId); e.dataTransfer.effectAllowed = "move";
}
function onExistingToneDragStart(e, blkId, lineId, toneId) {
  e.stopPropagation(); dragPayload = { kind: "move_tone", blkId, lineId, toneId };
  e.dataTransfer.setData("text/plain", "move_tone:" + toneId); e.dataTransfer.effectAllowed = "move";
}
function onCharDragOver(e) {
  if (!dragPayload || !["new_chord","move_chord","move_tone"].includes(dragPayload.kind)) return;
  e.preventDefault(); e.currentTarget.classList.add("drop-target");
}
function onCharDragLeave(e) { e.currentTarget.classList.remove("drop-target"); }
function onCharDrop(e, blkId, lineId, pos) {
  e.preventDefault(); e.currentTarget.classList.remove("drop-target");
  const s = getSong(); if (!s || !dragPayload) return;
  const blk = s.blocks.find(b => b.id === blkId);
  const line = blk && blk.lines.find(l => l.id === lineId);
  if (!line) return;
  if (!acquireBlockLock(blkId)) return;
  captureBlockBefore(blkId);
  if (dragPayload.kind === "new_chord") {
    const prefFlat = useFlatsForKey(s.key);
    const baseChord = transposeOffset !== 0 ? transposeChordToken(dragPayload.chord, -transposeOffset, prefFlat) : dragPayload.chord;
    line.chords.push({ id: uid("c"), pos, chord: baseChord, note: dragPayload.note || "" });
    saveState("Dodan akord " + baseChord, blkId); renderWorkspace();
  } else if (dragPayload.kind === "move_chord") {
    const srcBlk = s.blocks.find(b => b.id === dragPayload.blkId);
    const srcLine = srcBlk && srcBlk.lines.find(l => l.id === dragPayload.lineId); if (!srcLine) return;
    const idx = srcLine.chords.findIndex(c => c.id === dragPayload.chordId); if (idx < 0) return;
    const [ch] = srcLine.chords.splice(idx, 1);
    ch.pos = pos; line.chords.push(ch); saveState(); renderWorkspace();
  } else if (dragPayload.kind === "move_tone") {
    const srcBlk = s.blocks.find(b => b.id === dragPayload.blkId);
    const srcLine = srcBlk && srcBlk.lines.find(l => l.id === dragPayload.lineId); if (!srcLine) return;
    const idx = srcLine.tones.findIndex(t => t.id === dragPayload.toneId); if (idx < 0) return;
    const [tn] = srcLine.tones.splice(idx, 1);
    tn.pos = pos; line.tones.push(tn); saveState(); renderWorkspace();
  }
  dragPayload = null;
}

function openItemPopover(e, blkId, lineId, pos, mode = "chord", itemId = null) {
  // Don't hijack drag-text selection when user is highlighting text!
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed && itemId === null) return;
  e.stopPropagation();

  const s = getSong(); if (!s) return;
  const blk = s.blocks.find(b => b.id === blkId);
  const line = blk && blk.lines.find(l => l.id === lineId); if (!line) return;

  openPopoverCtx = { blkId, lineId, pos, mode, itemId };
  renderItemPopoverContent(e.currentTarget.getBoundingClientRect());
}

function switchPopoverMode(newMode) {
  if (!openPopoverCtx) return;
  openPopoverCtx.mode = newMode;
  openPopoverCtx.itemId = null;
  renderItemPopoverContent(null);
}

function renderItemPopoverContent(anchorRect) {
  if (!openPopoverCtx) return;
  const { blkId, lineId, pos, mode, itemId } = openPopoverCtx;
  const s = getSong();
  const blk = s && s.blocks.find(b => b.id === blkId);
  const line = blk && blk.lines.find(l => l.id === lineId); if (!line) return;
  const pop = document.getElementById("chordPopover");
  const snippet = line.text.slice(Math.max(0, pos - 4), Math.min(line.text.length, pos + 10));

  if (mode === "chord") {
    const existing = itemId ? line.chords.find(c => c.id === itemId) : null;
    const diatonic = getDiatonicChordsForKey(s.key);
    pop.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
        <span style="font-size:12px;color:var(--text-muted);font-weight:700;">Pozicija: …${esc(snippet)}…</span>
        <button class="btn btn-xs" onclick="closeChordPopover()">✕</button>
      </div>
      <div class="pop-tabs">
        <button class="pop-tab active" onclick="switchPopoverMode('chord')">🎸 Akord</button>
        <button class="pop-tab" onclick="switchPopoverMode('tone')">♪ Tonovi / Note</button>
      </div>
      <div style="display:flex;gap:6px;margin-bottom:8px;">
        <input id="popChordVal" style="flex:1;font-family:var(--font-mono);font-weight:800;font-size:15px;color:var(--accent);padding:6px 8px;border:1px solid var(--border-strong);border-radius:6px;background:var(--surface);"
               value="${esc(existing ? existing.chord : '')}" placeholder="npr. G, Am, D7, H7…"
               onkeydown="if(event.key==='Enter'){saveItemPopover();}">
        ${existing ? `
          <button class="btn btn-sm" onclick="nudgePopoverItem(-1)" title="1 slovo lijevo">←</button>
          <button class="btn btn-sm" onclick="nudgePopoverItem(1)" title="1 slovo desno">→</button>
        ` : ""}
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:8px;">
        ${diatonic.slice(0, 12).map(ch => `
          <button class="btn btn-xs" style="font-family:var(--font-mono);color:var(--accent);"
                  onclick="document.getElementById('popChordVal').value='${escJsArg(ch)}'">${esc(ch)}</button>
        `).join("")}
      </div>
      <div class="field" style="margin-bottom:10px;">
        <label>Kratka oznaka (čisti tekst)</label>
        <input id="popChordNote" value="${esc(existing ? (existing.note || '') : activeQuickNote)}" placeholder="npr. na stih, dum, dva takta…">
      </div>
      <div style="display:flex;justify-content:space-between;gap:6px;">
        ${existing ? `<button class="btn btn-sm btn-danger" onclick="deletePopoverItem()">Obriši</button>` : `<span></span>`}
        <button class="btn btn-sm btn-primary" onclick="saveItemPopover()">Spremi akord</button>
      </div>
    `;
  } else {
    const existing = itemId ? (line.tones || []).find(t => t.id === itemId) : null;
    pop.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
        <span style="font-size:12px;color:var(--text-muted);font-weight:700;">Pozicija: …${esc(snippet)}…</span>
        <button class="btn btn-xs" onclick="closeChordPopover()">✕</button>
      </div>
      <div class="pop-tabs">
        <button class="pop-tab" onclick="switchPopoverMode('chord')">🎸 Akord</button>
        <button class="pop-tab active" onclick="switchPopoverMode('tone')">♪ Tonovi / Note</button>
      </div>
      <div style="display:flex;gap:6px;margin-bottom:8px;">
        <input id="popToneVal" style="flex:1;font-family:var(--font-mono);font-weight:800;font-size:14px;padding:6px 8px;border:1px solid var(--tone-border);border-radius:6px;background:var(--tone-bg);color:var(--tone-color);"
               value="${esc(existing ? existing.text : '')}" placeholder="npr. D C H C H A H ili E F# G"
               onkeydown="if(event.key==='Enter'){saveItemPopover();}">
        ${existing ? `
          <button class="btn btn-sm" onclick="nudgePopoverItem(-1)" title="1 slovo lijevo">←</button>
          <button class="btn btn-sm" onclick="nudgePopoverItem(1)" title="1 slovo desno">→</button>
        ` : ""}
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:10px;">
        ${["C","C#","D","D#","E","F","F#","G","G#","A","B","H","|"].map(nt => `
          <button class="btn btn-xs" style="font-family:var(--font-mono);color:var(--tone-color);"
                  onclick="appendToneKey('${nt}')">${nt}</button>
        `).join("")}
      </div>
      <div style="display:flex;justify-content:space-between;gap:6px;">
        ${existing ? `<button class="btn btn-sm btn-danger" onclick="deletePopoverItem()">Obriši</button>` : `<span></span>`}
        <button class="btn btn-sm btn-primary" onclick="saveItemPopover()">Spremi tonove</button>
      </div>
    `;
  }

  if (anchorRect) {
    pop.style.left = Math.min(window.innerWidth - 340, Math.max(12, anchorRect.left - 40)) + "px";
    pop.style.top = Math.min(window.innerHeight - 310, Math.max(60, anchorRect.bottom + 8)) + "px";
  }
  pop.classList.add("open");
  setTimeout(() => {
    const inp = document.getElementById(mode === "chord" ? "popChordVal" : "popToneVal");
    if (inp) { inp.focus(); inp.select(); }
  }, 20);
}

function appendToneKey(nt) {
  const inp = document.getElementById("popToneVal"); if (!inp) return;
  inp.value = (inp.value.trim() ? inp.value.trim() + " " : "") + nt;
  inp.focus();
}

function closeChordPopover() { document.getElementById("chordPopover").classList.remove("open"); openPopoverCtx = null; }

function saveItemPopover() {
  if (!openPopoverCtx) return;
  const { blkId, lineId, pos, mode, itemId } = openPopoverCtx;
  if (!acquireBlockLock(blkId)) return;
  captureBlockBefore(blkId);
  const s = getSong();
  const blk = s && s.blocks.find(b => b.id === blkId);
  const line = blk && blk.lines.find(l => l.id === lineId); if (!line) return;

  if (mode === "chord") {
    const val = document.getElementById("popChordVal").value.trim();
    const note = document.getElementById("popChordNote").value.trim();
    if (!val) { showToast("Upišite naziv akorda."); return; }
    if (itemId) {
      const ch = line.chords.find(c => c.id === itemId);
      if (ch) { ch.chord = val; ch.note = note; }
    } else {
      line.chords.push({ id: uid("c"), pos, chord: val, note });
    }
  } else {
    const txt = document.getElementById("popToneVal").value.trim();
    if (!txt) { showToast("Upišite tonove ili note."); return; }
    if (!Array.isArray(line.tones)) line.tones = [];
    if (itemId) {
      const tn = line.tones.find(t => t.id === itemId);
      if (tn) tn.text = txt;
    } else {
      line.tones.push({ id: uid("t"), pos, text: txt });
    }
  }
  closeChordPopover(); saveState(mode === "chord" ? "Uređen akord u stihu" : "Uređeni tonovi u stihu", blkId); renderWorkspace();
}

function nudgePopoverItem(delta) {
  if (!openPopoverCtx || !openPopoverCtx.itemId) return;
  const { blkId, lineId, mode, itemId } = openPopoverCtx;
  const s = getSong();
  const blk = s && s.blocks.find(b => b.id === blkId);
  const line = blk && blk.lines.find(l => l.id === lineId); if (!line) return;
  const arr = mode === "chord" ? line.chords : line.tones;
  const item = arr.find(x => x.id === itemId); if (!item) return;
  item.pos = Math.max(0, Math.min(line.text.length, item.pos + delta));
  openPopoverCtx.pos = item.pos;
  saveState(); renderWorkspace();
}

function deletePopoverItem() {
  if (!openPopoverCtx || !openPopoverCtx.itemId) return;
  const { blkId, lineId, mode, itemId } = openPopoverCtx;
  const s = getSong();
  const blk = s && s.blocks.find(b => b.id === blkId);
  const line = blk && blk.lines.find(l => l.id === lineId); if (!line) return;
  captureBlockBefore(blkId);
  if (mode === "chord") line.chords = line.chords.filter(c => c.id !== itemId);
  else line.tones = line.tones.filter(t => t.id !== itemId);
  closeChordPopover(); saveState(mode === "chord" ? "Uklonjen akord" : "Uklonjeni tonovi", blkId); renderWorkspace();
}

/* --- LYRIC LINE & INSTRUMENTAL CRUD --- */
function toggleLineEditor(lineId) {
  if (expandedLineIds.has(lineId)) expandedLineIds.delete(lineId); else expandedLineIds.add(lineId);
  renderWorkspace();
}
function addLyricLine(blkId) {
  if (!acquireBlockLock(blkId)) return;
  captureBlockBefore(blkId);
  const s = getSong(); const blk = s.blocks.find(b => b.id === blkId); if (!blk) return;
  const nl = mk_line_js("Novi stih…");
  blk.lines.push(nl); expandedLineIds.add(nl.id); saveState("Dodan novi stih", blkId); renderWorkspace();
}
function updateLineField(blkId, lineId, field, val) {
  if (!acquireBlockLock(blkId)) return;
  captureBlockBefore(blkId);
  const s = getSong(); const blk = s.blocks.find(b => b.id === blkId);
  const line = blk && blk.lines.find(l => l.id === lineId); if (!line) return;
  line[field] = val;
  if (field === "text") {
    line.chords.forEach(c => { if (c.pos > val.length) c.pos = val.length; });
    (line.tones || []).forEach(t => { if (t.pos > val.length) t.pos = val.length; });
  }
  saveState("Uređen tekst/tonovi stiha", blkId);
  const st = document.getElementById("stage_" + lineId);
  if (st) st.innerHTML = renderLyricStageInner(blkId, line);
}
function clearLineChords(blkId, lineId) {
  if (!acquireBlockLock(blkId)) return;
  captureBlockBefore(blkId);
  const s = getSong(); const blk = s.blocks.find(b => b.id === blkId);
  const line = blk && blk.lines.find(l => l.id === lineId); if (!line) return;
  line.chords = []; saveState("Očišćeni akordi u stihu", blkId); renderWorkspace();
}
function moveLine(blkId, lIdx, dir) {
  if (!acquireBlockLock(blkId)) return;
  captureBlockBefore(blkId);
  const s = getSong(); const blk = s.blocks.find(b => b.id === blkId); if (!blk) return;
  const ni = lIdx + dir; if (ni < 0 || ni >= blk.lines.length) return;
  const [ln] = blk.lines.splice(lIdx, 1); blk.lines.splice(ni, 0, ln); saveState("Pomaknut stih", blkId); renderWorkspace();
}
function deleteLine(blkId, lIdx) {
  if (!acquireBlockLock(blkId)) return;
  captureBlockBefore(blkId);
  const s = getSong(); const blk = s.blocks.find(b => b.id === blkId); if (!blk) return;
  blk.lines.splice(lIdx, 1); saveState("Obrisan stih", blkId); renderWorkspace();
}

function addBar(blkId) {
  if (!acquireBlockLock(blkId)) return;
  captureBlockBefore(blkId);
  const s = getSong(); const blk = s.blocks.find(b => b.id === blkId); if (!blk) return;
  const voices = {}; (blk.voiceNames || ["Melodija"]).forEach(v => voices[v] = "");
  blk.bars.push({ id: uid("bar"), chord: "", chordNote: "", repeatStart: false, repeatEnd: false, ending: "", voices });
  syncLinkedNotationsFromBars(blk);
  saveState("Dodan takt", blkId); renderWorkspace();
}
function deleteBar(blkId, idx) {
  if (!acquireBlockLock(blkId)) return;
  captureBlockBefore(blkId);
  const s = getSong(); const blk = s.blocks.find(b => b.id === blkId); if (!blk) return;
  blk.bars.splice(idx, 1);
  syncLinkedNotationsFromBars(blk);
  saveState("Obrisan takt", blkId); renderWorkspace();
}
function toggleBarFlag(blkId, barId, flag) {
  if (!acquireBlockLock(blkId)) return;
  captureBlockBefore(blkId);
  const s = getSong(); const blk = s.blocks.find(b => b.id === blkId);
  const bar = blk && blk.bars.find(x => x.id === barId); if (!bar) return;
  bar[flag] = !bar[flag]; syncLinkedNotationsFromBars(blk); saveState("Ažurirana repeticija takta", blkId); renderWorkspace();
}
function syncLinkedNotationsFromBars(blk, onlyVoice = null) {
  if (!blk || blk.type !== "instrumental" || !Array.isArray(blk.notations)) return;
  blk.notations.forEach(notObj => {
    if (!notObj.linkedVoice) return;
    if (onlyVoice && notObj.linkedVoice !== onlyVoice) return;
    notObj.items = parseInstrumentalBarsToItems(blk, notObj.linkedVoice, notObj.items);
    updateNotationSvgInPlace(notObj.id);
  });
}

function updateBarField(blkId, barId, field, val) {
  if (!acquireBlockLock(blkId)) return;
  captureBlockBefore(blkId);
  const s = getSong(); const blk = s.blocks.find(b => b.id === blkId);
  const bar = blk && blk.bars.find(x => x.id === barId); if (!bar) return;
  bar[field] = val;
  if (field === "chord") syncLinkedNotationsFromBars(blk);
  saveState("Uređen takt instrumentala", blkId);
  if (field === "ending") renderWorkspace();
}
function updateBarVoice(blkId, barId, vName, val) {
  if (!acquireBlockLock(blkId)) return;
  captureBlockBefore(blkId);
  const s = getSong(); const blk = s.blocks.find(b => b.id === blkId);
  const bar = blk && blk.bars.find(x => x.id === barId); if (!bar) return;
  if (!bar.voices) bar.voices = {}; bar.voices[vName] = val;
  syncLinkedNotationsFromBars(blk, vName);
  saveState("Uređeni tonovi u dionici " + vName, blkId);
}
function addVoice(blkId) {
  if (!acquireBlockLock(blkId)) return;
  const name = prompt("Naziv nove dionice (npr. 1. glas, 2. glas):"); if (!name) return;
  captureBlockBefore(blkId);
  const s = getSong(); const blk = s.blocks.find(b => b.id === blkId); if (!blk) return;
  if (!blk.voiceNames) blk.voiceNames = ["Melodija"];
  if (!blk.voiceNames.includes(name.trim())) blk.voiceNames.push(name.trim());
  saveState("Dodana dionica " + name.trim(), blkId); renderWorkspace();
}
function removeVoice(blkId, vi) {
  if (!acquireBlockLock(blkId)) return;
  captureBlockBefore(blkId);
  const s = getSong(); const blk = s.blocks.find(b => b.id === blkId);
  if (!blk || blk.voiceNames.length <= 1) return;
  const removedName = blk.voiceNames[vi];
  blk.voiceNames.splice(vi, 1); saveState("Uklonjena dionica " + removedName, blkId); renderWorkspace();
}
function quickImportBars(blkId) {
  if (!acquireBlockLock(blkId)) return;
  const chordsRaw = prompt("Akordi po taktovima odvojeni znakom | (npr. Em | Am | D | G):");
  if (chordsRaw === null) return;
  const notesRaw = prompt("Tonovi melodije po taktovima odvojeni znakom | (opcionalno):") || "";
  const cArr = chordsRaw.split("|").map(x => x.trim()).filter(Boolean);
  const nArr = notesRaw.split("|").map(x => x.trim());
  const len = Math.max(cArr.length, nArr.filter(Boolean).length);
  if (!len) return;
  captureBlockBefore(blkId);
  const s = getSong(); const blk = s.blocks.find(b => b.id === blkId);
  const v0 = (blk.voiceNames && blk.voiceNames[0]) || "Melodija";
  for (let i = 0; i < len; i++) {
    const voices = {}; voices[v0] = nArr[i] || "";
    blk.bars.push({ id: uid("bar"), chord: cArr[i] || "", chordNote: "", repeatStart: false, repeatEnd: false, ending: "", voices });
  }
  syncLinkedNotationsFromBars(blk);
  saveState("Brzi unos taktova", blkId); renderWorkspace();
}
function convertInstrumentalToNotation(blkId, voiceOverride = null) {
  if (!acquireBlockLock(blkId)) return;
  captureBlockBefore(blkId);
  const s = getSong(); const blk = s && s.blocks.find(b => b.id === blkId); if (!blk) return;
  const vName = voiceOverride || (blk.voiceNames && blk.voiceNames[0]) || "Melodija";
  if (!Array.isArray(blk.notations)) blk.notations = [];

  let existing = blk.notations.find(n => n.linkedVoice === vName);
  const items = parseInstrumentalBarsToItems(blk, vName, existing ? existing.items : []);
  if (existing) {
    existing.items = items;
    collapsedNotationIds.delete(existing.id);
    focusedNotationId = existing.id;
  } else {
    existing = makeEmptyNotation(s, {
      label: `NOTNI ZAPIS (${vName})`,
      position: "after",
      linkedVoice: vName,
      key: s.key || "C",
      meter: s.meter || "4/4",
      tempo: Number(s.bpm || 115),
      items,
      note: "Dvosmjerno povezano s taktovima — izmjena note automatski mijenja tekst takta."
    });
    blk.notations.push(existing);
    focusedNotationId = existing.id;
  }
  saveState(`Kreiran notni zapis za ${vName}`, blkId);
  renderWorkspace();
  showToast(`Tonovi dionice "${vName}" ocrtani u notni zapis (dvosmjerna sinkronizacija aktivna!).`);
}

/* --- NOTATION IMAGE OVERLAY (EMBEDDED NOTATIONS) --- */
function uploadNotationImage(e, notId) {
  const file = e.target.files && e.target.files[0]; if (!file) return;
  const reader = new FileReader();
  reader.onload = ev => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, 1200 / img.width);
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(img.width * scale); canvas.height = Math.round(img.height * scale);
      const ctx2 = canvas.getContext("2d");
      ctx2.fillStyle = "#ffffff"; ctx2.fillRect(0, 0, canvas.width, canvas.height);
      ctx2.drawImage(img, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
      const ctx = findNotationTarget(notId);
      if (ctx) {
        captureBlockBefore(ctx.blk.id);
        ctx.notObj.imageDataUrl = dataUrl;
        saveState("Učitana slika nota", ctx.blk.id);
        renderWorkspace();
        showToast("Slika nota učitana!");
      }
    };
    img.src = ev.target.result;
  };
  reader.readAsDataURL(file);
}
function removeNotationImage(notId) {
  const ctx = findNotationTarget(notId); if (!ctx) return;
  captureBlockBefore(ctx.blk.id);
  ctx.notObj.imageDataUrl = "";
  saveState("Uklonjena slika nota", ctx.blk.id);
  renderWorkspace();
}
function addChordOnImage(e, notId) {
  if (e.target.classList.contains("img-chord-pin")) return;
  const rect = e.currentTarget.getBoundingClientRect();
  const xPct = Math.round(((e.clientX - rect.left) / rect.width) * 100);
  const ch = prompt("Akord iznad ove pozicije na slici (npr. Em, Am, F#m, H7):"); if (!ch) return;
  const ctx = findNotationTarget(notId); if (!ctx) return;
  captureBlockBefore(ctx.blk.id);
  if (!ctx.notObj.imageChords) ctx.notObj.imageChords = [];
  ctx.notObj.imageChords.push({ id: uid("ic"), x: Math.max(3, Math.min(97, xPct)), chord: ch.trim(), note: activeQuickNote });
  saveState("Dodan akord iznad slike nota", ctx.blk.id);
  renderWorkspace();
}
function dropChordOnImage(e, notId) {
  e.preventDefault();
  if (!dragPayload || dragPayload.kind !== "new_chord") return;
  const rect = e.currentTarget.getBoundingClientRect();
  const xPct = Math.round(((e.clientX - rect.left) / rect.width) * 100);
  const ctx = findNotationTarget(notId); if (!ctx) return;
  captureBlockBefore(ctx.blk.id);
  if (!ctx.notObj.imageChords) ctx.notObj.imageChords = [];
  ctx.notObj.imageChords.push({ id: uid("ic"), x: Math.max(3, Math.min(97, xPct)), chord: dragPayload.chord, note: dragPayload.note || "" });
  dragPayload = null;
  saveState("Dodan akord iznad slike nota", ctx.blk.id);
  renderWorkspace();
}
function editImageChord(e, notId, icId) {
  e.stopPropagation();
  const ctx = findNotationTarget(notId); if (!ctx) return;
  const idx = (ctx.notObj.imageChords || []).findIndex(x => x.id === icId); if (idx < 0) return;
  captureBlockBefore(ctx.blk.id);
  const ic = ctx.notObj.imageChords[idx];
  const nv = prompt("Uredi akord (ostavi prazno za brisanje):", ic.chord);
  if (nv === null) return;
  if (!nv.trim()) ctx.notObj.imageChords.splice(idx, 1); else ic.chord = nv.trim();
  saveState("Uređen akord iznad slike nota", ctx.blk.id);
  renderWorkspace();
}

/* ============================================================================
   SMART IMPORTER (.md & INTERNET LYRICS+CHORDS)
   ============================================================================ */
const CHORD_RE = /^([A-H])([#b]?)(m|maj|min|dim|aug|sus|add|º|°)?([0-9]{0,2}(?:b5|#5|sus[24]|maj7|add9)?)(?:\/([A-H][#b]?))?$/;

function isChordOnlyLine(line) {
  const clean = line.replace(/\[[^\]]*\]|\{[^}]*\}/g, " ").trim();
  if (!clean) return false;
  const toks = clean.split(/\s+/).filter(t => !/^(\|\|:|:\|\||\|+|\d+X|1\.|2\.)$/i.test(t));
  if (!toks.length) return false;
  const chordHits = toks.filter(t => CHORD_RE.test(t.replace(/^[\(\|]+|[\)\|,\.]+$/g, "")) || /^n\.?c\.?$/i.test(t)).length;
  return chordHits > 0 && (chordHits / toks.length) >= 0.65;
}

function parseRawChordLyricBlock(rawText) {
  const rawLines = rawText.replace(/\r/g, "").split("\n");
  const out = [];
  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    if (!line.trim()) continue;
    if (/\[[A-H][#b]?[^\]]*\]/.test(line)) {
      let plain = "", chords = [], lineNote = "";
      const hls = [];
      let work = line.replace(/\{([^}]+)\}/g, (m, g1) => {
        const bm = g1.trim().match(/^boja:(#[0-9a-fA-F]{6}):(\d+)-(\d+)$/);
        if (bm) { hls.push({ id: uid("h"), color: bm[1], start: Number(bm[2]), end: Number(bm[3]) }); return ""; }
        lineNote = (lineNote ? lineNote + "; " : "") + g1.trim(); return "";
      });
      const re = /\[([^\]]+)\]/g;
      let last = 0, m;
      while ((m = re.exec(work)) !== null) {
        plain += work.slice(last, m.index);
        const tok = m[1].trim();
        if (CHORD_RE.test(tok) || /^n\.?c\.?$/i.test(tok)) chords.push({ id: uid("c"), pos: plain.length, chord: tok, note: "" });
        else lineNote = (lineNote ? lineNote + "; " : "") + tok;
        last = m.index + m[0].length;
      }
      plain += work.slice(last);
      out.push({ id: uid("l"), text: plain.trimEnd(), chords, tones: [], melody: "", lineNote, highlights: hls });
      continue;
    }
    if (isChordOnlyLine(line) && i + 1 < rawLines.length && rawLines[i + 1].trim() && !isChordOnlyLine(rawLines[i + 1])) {
      const chordLine = line, lyricLine = rawLines[i + 1], chords = [];
      const tokRe = /\S+/g; let m;
      while ((m = tokRe.exec(chordLine)) !== null) {
        const cleanTok = m[0].replace(/^[\(\|]+|[\)\|,\.]+$/g, "");
        if (CHORD_RE.test(cleanTok) || /^n\.?c\.?$/i.test(cleanTok)) {
          chords.push({ id: uid("c"), pos: Math.min(lyricLine.length, m.index), chord: cleanTok, note: "" });
        }
      }
      out.push({ id: uid("l"), text: lyricLine.trimEnd(), chords, tones: [], melody: "", lineNote: "", highlights: [] });
      i++; continue;
    }
    out.push(mk_line_js(line.trim()));
  }
  return out;
}

function openImportModal() { document.getElementById("importModal").classList.add("open"); }
function closeImportModal() { document.getElementById("importModal").classList.remove("open"); }
function handleImportFile(e) {
  const file = e.target.files && e.target.files[0]; if (!file) return;
  const reader = new FileReader();
  reader.onload = ev => { document.getElementById("importRawText").value = ev.target.result; showToast("Datoteka učitana."); };
  reader.readAsText(file);
}

function runSmartImport() {
  const raw = document.getElementById("importRawText").value.trim();
  if (!raw) { showToast("Zalijepite tekst ili učitajte .md datoteku."); return; }

  if (/^#\s+.+/m.test(raw) && !document.getElementById("importTitle").value.trim()) {
    const importedCount = importMarkdownSongs(raw);
    if (importedCount > 0) {
      syncEditBaseline(); closeImportModal(); saveState("Uvezene pjesme iz .md", null, true, { forceFullSync: true, orderDirty: true }); renderAll();
      showToast(`Uvezeno ${importedCount} pjesama iz .md datoteke!`);
      return;
    }
  }

  const title = (document.getElementById("importTitle").value.trim() || "NOVA UVEZENA PJESMA").toUpperCase();
  const artist = document.getElementById("importArtist").value.trim();
  const tagsRaw = document.getElementById("importTags").value.trim();
  const tags = tagsRaw ? tagsRaw.split(",").map(x => x.trim()).filter(Boolean) : [];
  const yt = document.getElementById("importYt").value.trim();

  const chunks = raw.replace(/\r/g, "").split(/\n\s*\n+/);
  const blocks = []; let verseIdx = 1;
  chunks.forEach(chunk => {
    const cTrim = chunk.trim(); if (!cTrim) return;
    const firstLine = cTrim.split("\n")[0].trim();
    let label = "STROFA " + verseIdx, kind = "STROFA", repeat = "", bodyChunk = cTrim;
    if (/^(?:(\d+X)\s+)?(REF|REFREN|CHORUS|FOR|UVOD|INTRO|SOLO|PRIJELAZ|MEĐUIGRA|MEDUIGRA|KITICA|STROFA)/i.test(firstLine) && firstLine.length < 40) {
      const m = firstLine.match(/^(?:(\d+X)\s+)?(.+)$/i);
      repeat = (m[1] || "").toUpperCase();
      label = m[2].replace(/[\[\]:]/g, "").trim().toUpperCase();
      if (/REF|CHORUS/i.test(label)) kind = "REFREN";
      else if (/UVOD|INTRO/i.test(label)) kind = "UVOD";
      else if (/FOR/i.test(label)) kind = "FOR";
      else if (/MEĐU|MEDU|SOLO/i.test(label)) kind = "MEĐUIGRA";
      else if (/PRIJELAZ/i.test(label)) kind = "PRIJELAZ";
      bodyChunk = cTrim.split("\n").slice(1).join("\n").trim();
      if (!bodyChunk) {
        blocks.push({ id: uid("b"), type: "ref_link", kind: "PONOVI DIO", label: (repeat ? repeat + " " : "") + label, detail: "", notations: [] });
        return;
      }
    } else { verseIdx++; }
    blocks.push({ id: uid("b"), type: "lyric", kind, label, repeat, note: "", audio: null, notations: [], lines: parseRawChordLyricBlock(bodyChunk) });
  });

  let detectedKey = "G";
  for (const b of blocks) {
    for (const l of (b.lines || [])) {
      if (l.chords && l.chords.length) {
        const m = l.chords[0].chord.match(/^([A-H][#b]?)(m?)/);
        if (m) { detectedKey = m[1] + (m[2] || ""); break; }
      }
    }
    if (detectedKey !== "G") break;
  }

  const newSong = { id: uid("song"), title, artist, key: detectedKey, meter: "4/4", bpm: "115", tags, yt, audioLinks: [], notes: "", blocks };
  state.songs.push(newSong); activeSongId = newSong.id;
  document.getElementById("importRawText").value = ""; document.getElementById("importTitle").value = "";
  syncEditBaseline(); closeImportModal(); saveState("Uvezena pjesma", null, true, { songId: newSong.id, orderDirty: true }); renderAll(); showToast(`Pjesma "${title}" uvezena!`);
}

function importMarkdownSongs(mdText) {
  const lines = mdText.replace(/\r/g, "").split("\n");
  let count = 0;
  let cur = null;
  let curBlk = null;
  let pendingParagraph = [];
  let verseIdx = 1;
  let pendingModTransition = null;

  function pushSong() {
    flushParagraph();
    if (!cur) return;
    const normKey = (cur.title || "").trim().toLowerCase() + "|" + (cur.artist || "").trim().toLowerCase();
    const exists = state.songs.some(x => ((x.title || "").trim().toLowerCase() + "|" + (x.artist || "").trim().toLowerCase()) === normKey);
    if (!exists) {
      state.songs.push(normalizeSong(cur));
      activeSongId = cur.id;
      count++;
    }
    cur = null; curBlk = null; pendingParagraph = []; verseIdx = 1; pendingModTransition = null;
  }

  function parseBarLineToBars(lineStr) {
    const segs = lineStr.split("|").map(x => x.trim());
    // Handle ||: and :|| split cleanly
    const rawBars = lineStr.split(/\s*\|\s*(?!:)/);
    const bars = [];
    rawBars.forEach(seg => {
      let s = seg.trim();
      if (!s) return;
      const repStart = s.startsWith("||:") || s.startsWith("|:");
      const repEnd = s.endsWith(":||") || s.endsWith(":|");
      s = s.replace(/^\|\|?:|:\|\|?$/g, "").trim();
      let ending = "";
      s = s.replace(/^\{(1\.|2\.)\}\s*/, (_, e1) => { ending = e1; return ""; });
      let chordNote = "";
      s = s.replace(/\{([^}]+)\}/g, (_, n1) => { chordNote = (chordNote ? chordNote + "; " : "") + n1.trim(); return ""; });
      const chords = [];
      s.replace(/\[([^\]]+)\]/g, (_, c1) => { chords.push(c1.trim()); return ""; });
      const chordStr = chords.length ? chords.join(" ") : s.trim();
      if (chordStr || chordNote || repStart || repEnd) {
        bars.push({ id: uid("bar"), chord: chordStr, chordNote, repeatStart: repStart, repeatEnd: repEnd, ending, voices: { "Melodija": "" } });
      }
    });
    return bars;
  }

  function flushParagraph() {
    if (!cur || !pendingParagraph.length) { pendingParagraph = []; return; }
    const rawLines = pendingParagraph.map(x => x.trimEnd()).filter(x => x.trim() !== "");
    pendingParagraph = [];
    if (!rawLines.length) return;

    const fl = rawLines[0].trim();

    // Standalone modulation transition chord line right before {modulacija: ...}
    if (rawLines.length === 1 && isChordOnlyLine(fl) && !fl.includes("|")) {
      let note = "";
      const chords = [];
      let work = fl.replace(/\{([^}]+)\}/g, (_, g1) => { note = g1.trim(); return ""; });
      work.replace(/\[([^\]]+)\]/g, (_, c1) => { chords.push(c1.trim()); return ""; });
      pendingModTransition = { chords: chords.length ? chords.join(" ") : work.trim(), note };
      return;
    }

    // Single-line ref link (e.g. "2X REF" or "1X REF {u modulaciji}")
    if (rawLines.length === 1 && /^(?:(\d+X)\s+)?(REF|REFREN|FOR|UVOD|INTRO|SOLO|MEĐUIGRA|INSTRUMENTALNO?|SVE ISPOČETKA)/i.test(fl)) {
      let detail = "";
      const cleanLabel = fl.replace(/\{([^}]+)\}/g, (_, g1) => { detail = (detail ? detail + "; " : "") + g1.trim(); return ""; }).trim();
      curBlk = { id: uid("b"), type: "ref_link", kind: "PONOVI DIO", label: cleanLabel, detail, notations: [] };
      cur.blocks.push(curBlk);
      return;
    }

    // Single-line pure note block "{NAPOMENA: ...}"
    if (rawLines.length === 1 && /^\{[^}]+\}$/.test(fl)) {
      const inner = fl.slice(1, -1).trim();
      const colonIdx = inner.indexOf(":");
      const label = colonIdx > 0 && colonIdx < 24 ? inner.slice(0, colonIdx).trim() : "NAPOMENA";
      const text = colonIdx > 0 && colonIdx < 24 ? inner.slice(colonIdx + 1).trim() : inner;
      curBlk = { id: uid("b"), type: "note", kind: "NAPOMENA", label, text, notations: [] };
      cur.blocks.push(curBlk);
      return;
    }

    // Detect block header line
    let label = "STROFA " + verseIdx, kind = "STROFA", repeat = "";
    let bodyLines = [...rawLines];
    if (/^(?:(\d+X)\s+)?(REF|REFREN|FOR|UVOD|INTRO|SOLO|PRIJELAZ|MEĐUIGRA|KITICA|STROFA)\b/i.test(fl) && fl.length < 48) {
      const m = fl.match(/^(?:(\d+X)\s+)?(.+)$/i);
      repeat = (m[1] || "").toUpperCase();
      label = m[2].replace(/[\[\]:]/g, "").trim().toUpperCase();
      if (/REF/i.test(label)) kind = "REFREN";
      else if (/UVOD|INTRO/i.test(label)) kind = "UVOD";
      else if (/FOR/i.test(label)) kind = "FOR";
      else if (/MEĐU|SOLO/i.test(label)) kind = "MEĐUIGRA";
      else if (/PRIJELAZ/i.test(label)) kind = "PRIJELAZ";
      bodyLines.shift();
    } else {
      verseIdx++;
    }

    // Extract optional block-level {audio:...} and {note} right under heading
    let blkAudio = null;
    let blkNote = "";
    while (bodyLines.length) {
      const t0 = bodyLines[0].trim();
      const ma = t0.match(/^\{audio:\s*([^|}]+)\|([^}]+)\}$/i);
      if (ma) { blkAudio = { name: ma[1].trim(), url: ma[2].trim() }; bodyLines.shift(); continue; }
      if (/^\{[^:}]+(\s+[^:}]+)*\}$/.test(t0) && !/^\{(tonovi|boja|note_|modulacija|key|mjera|bpm|setovi|tags)/i.test(t0)) {
        blkNote = (blkNote ? blkNote + " " : "") + t0.slice(1, -1).trim();
        bodyLines.shift(); continue;
      }
      break;
    }

    // Detect instrumental block (UVOD/FOR/MEĐUIGRA where body lines are bar chords + optional {tonovi})
    const chordBarLines = bodyLines.filter(l => !/^\{tonovi/i.test(l.trim()));
    const isInst = (kind === "UVOD" || kind === "FOR" || kind === "MEĐUIGRA") &&
      chordBarLines.length > 0 && chordBarLines.every(l => isChordOnlyLine(l) || l.includes("|"));

    if (isInst) {
      const bars = parseBarLineToBars(chordBarLines.join(" | "));
      curBlk = {
        id: uid("b"), type: "instrumental", kind, label, repeat, note: blkNote, audio: blkAudio,
        voiceNames: ["Melodija"], bars, notations: []
      };
      // Attach any {tonovi ...:} lines in this paragraph
      bodyLines.filter(l => /^\{tonovi/i.test(l.trim())).forEach(tl => {
        const tm = tl.trim().match(/^\{tonovi(?:\s+([^:}]+))?:\s*([^}]+)\}$/i);
        if (!tm) return;
        const vName = (tm[1] || "Melodija").trim();
        if (!curBlk.voiceNames.includes(vName)) {
          if (curBlk.voiceNames.length === 1 && curBlk.voiceNames[0] === "Melodija" && !curBlk.bars.some(b => b.voices && b.voices["Melodija"])) {
            curBlk.voiceNames[0] = vName;
          } else {
            curBlk.voiceNames.push(vName);
          }
        }
        const parts = tm[2].split(/\s*\|\s*(?!:)/).map(x => x.replace(/^\|\|?:|:\|\|?$/g, "").trim());
        parts.forEach((p, bi) => {
          if (!curBlk.bars[bi]) curBlk.bars.push({ id: uid("bar"), chord: "", chordNote: "", repeatStart: false, repeatEnd: false, ending: "", voices: {} });
          curBlk.bars[bi].voices[vName] = p;
        });
      });
      cur.blocks.push(curBlk);
      return;
    }

    // Lyric block: handle inline {tonovi:...} lines directly attached to the preceding lyric line!
    const parsedLines = [];
    let pendingLyricRaw = [];
    const flushLyricRaw = () => {
      if (!pendingLyricRaw.length) return;
      parseRawChordLyricBlock(pendingLyricRaw.join("\n")).forEach(ln => parsedLines.push(ln));
      pendingLyricRaw = [];
    };
    bodyLines.forEach(bl => {
      const tm = bl.trim().match(/^\{tonovi:\s*([^}]+)\}$/i);
      if (tm) {
        flushLyricRaw();
        if (parsedLines.length) {
          const lastLn = parsedLines[parsedLines.length - 1];
          lastLn.melody = (lastLn.melody ? lastLn.melody + " | " : "") + tm[1].trim();
        }
      } else {
        pendingLyricRaw.push(bl);
      }
    });
    flushLyricRaw();

    curBlk = {
      id: uid("b"), type: "lyric", kind, label, repeat, note: blkNote, audio: blkAudio,
      lines: parsedLines, notations: []
    };
    cur.blocks.push(curBlk);
  }

  for (const ln of lines) {
    const t = ln.trim();
    if (t.startsWith("# ")) {
      const h = t.slice(2).trim();
      if (/^(PROBA|SVATOVSKI|PRVI|DRUGI|TREĆI|TRECI|HOME)$/i.test(h)) continue;
      pushSong();
      const lm = h.match(/^\[(.+)\]\((https?:\/\/[^\)]+)\)$/);
      const rawTitle = (lm ? lm[1] : h).trim();
      let artist = "", title = rawTitle;
      const dashIdx = rawTitle.indexOf(" - ");
      if (dashIdx > 0) { artist = rawTitle.slice(0, dashIdx).trim(); title = rawTitle.slice(dashIdx + 3).trim(); }
      cur = { id: uid("song"), title, artist, key: "G", meter: "4/4", bpm: "115", tags: [], yt: lm ? lm[2] : "", audioLinks: [], notes: "", blocks: [] };
      continue;
    }
    if (!cur) continue;

    if (!t) {
      flushParagraph();
      continue;
    }

    // Song-level metadata tags (when before first block)
    const ms = t.match(/^\{(?:setovi|tags):\s*([^}]+)\}$/i); if (ms) { cur.tags = ms[1].split(",").map(x => x.trim()).filter(Boolean); continue; }
    const mk = t.match(/^\{key:\s*([^}]+)\}$/i); if (mk) { cur.key = mk[1].trim(); continue; }
    const mm = t.match(/^\{mjera:\s*([^}]+)\}$/i); if (mm) { cur.meter = mm[1].trim(); continue; }
    const mb = t.match(/^\{bpm:\s*([^}]+)\}$/i); if (mb) { cur.bpm = mb[1].trim(); continue; }
    const mnp = t.match(/^\{napomena:\s*([^}]+)\}$/i); if (mnp && !cur.blocks.length && !pendingParagraph.length) { cur.notes = mnp[1].trim(); continue; }
    const mau = t.match(/^\{audio:\s*([^|}]+)\|([^}]+)\}$/i);
    if (mau && !cur.blocks.length && !pendingParagraph.length) {
      cur.audioLinks.push({ name: mau[1].trim(), url: mau[2].trim() });
      continue;
    }

    // Modulation block
    const mmod = t.match(/^\{modulacija:\s*([^}]+)\}$/i);
    if (mmod) {
      flushParagraph();
      const modLabel = mmod[1].trim();
      let semis = 1;
      if (/2\s*tona/i.test(modLabel)) semis = 4;
      else if (/1[,.]5|ton i pol/i.test(modLabel)) semis = 3;
      else if (/cijeli ton|1\s*ton/i.test(modLabel)) semis = 2;
      if (/dolje|niže/i.test(modLabel)) semis = -semis;
      curBlk = {
        id: uid("b"), type: "modulation", kind: "MODULACIJA", label: modLabel,
        transitionChords: pendingModTransition ? pendingModTransition.chords : "",
        transitionNote: pendingModTransition ? pendingModTransition.note : "prijelaz",
        semitones: semis, notations: []
      };
      pendingModTransition = null;
      cur.blocks.push(curBlk);
      continue;
    }

    // Embedded notation header + ABC body (T4: flushes current paragraph FIRST so it attaches to the right block!)
    const mn = t.match(/^\{note_naslov:\s*([^}]+)\}$/i);
    if (mn) {
      flushParagraph();
      const parts = mn[1].split("|").map(x => x.trim());
      let nKey = cur.key, nPos = "after", nAnchor = "";
      parts.slice(1).forEach(p => {
        const km = p.match(/^key\s*=\s*([A-H][#b]?m?)$/i); if (km) nKey = km[1];
        const pm = p.match(/^pos\s*=\s*(before|part|after|line)$/i); if (pm) nPos = pm[1].toLowerCase();
        const am = p.match(/^anchor\s*=\s*(.+)$/i); if (am) nAnchor = am[1].trim();
      });
      if (!curBlk) {
        curBlk = { id: uid("b"), type: "note", kind: "NAPOMENA", label: "NAPOMENA", text: "", notations: [] };
        cur.blocks.push(curBlk);
      }
      if (!Array.isArray(curBlk.notations)) curBlk.notations = [];
      let lineId = null;
      if ((nPos === "part" || nPos === "line") && curBlk.type === "lyric" && curBlk.lines.length) {
        const matchedLn = nAnchor
          ? curBlk.lines.find(l => l.text.toLowerCase().includes(nAnchor.toLowerCase()))
          : curBlk.lines[curBlk.lines.length - 1];
        lineId = (matchedLn || curBlk.lines[curBlk.lines.length - 1]).id;
      }
      const newNot = makeEmptyNotation(cur, {
        label: parts[0] || "NOTNI ZAPIS",
        key: nKey,
        position: nPos === "line" ? "after" : nPos,
        lineId,
        anchorText: nAnchor
      });
      if (nPos === "line" && curBlk.type === "lyric" && lineId) {
        const tLn = curBlk.lines.find(l => l.id === lineId);
        if (tLn) tLn.notation = newNot;
        else curBlk.notations.push(newNot);
      } else {
        curBlk.notations.push(newNot);
      }
      cur._lastImportedNotation = newNot;
      continue;
    }

    const ma = t.match(/^\{note_abc:\s*([^}]+)\}$/i);
    if (ma && cur._lastImportedNotation) {
      cur._lastImportedNotation.items = RitmoNotation.parseAbcToItems(ma[1].trim());
      continue;
    }

    pendingParagraph.push(ln);
  }
  pushSong();
  return count;
}

/* ============================================================================
   CLEAN .MD EXPORT (CHORDPRO + {NAPOMENE} + {SETOVI})
   ============================================================================ */
function songToMarkdown(song, opts) {
  const semis = opts.applyTranspose ? transposeOffset : 0;
  const effKey = semis ? getEffectiveKey(song) : (song.key || "G");
  const prefFlat = useFlatsForKey(effKey);
  const out = [];

  const fullTitle = song.artist ? `${song.artist} - ${song.title}` : song.title;
  if (song.yt) out.push(`# [${fullTitle}](${song.yt})`);
  else out.push(`# ${fullTitle}`);

  if (song.tags && song.tags.length) out.push(`{setovi: ${song.tags.join(", ")}}`);
  if (opts.includeMeta) {
    if (effKey) out.push(`{key: ${effKey}}`);
    if (song.meter) out.push(`{mjera: ${song.meter}}`);
    if (song.bpm) out.push(`{bpm: ${song.bpm}}`);
  }
  if (opts.includeAudio && song.audioLinks && song.audioLinks.length) {
    song.audioLinks.forEach(a => out.push(`{audio: ${a.name} | ${a.url}}`));
  }
  if (opts.includeNotes && song.notes) out.push(`{napomena: ${song.notes}}`);
  out.push("");

  (song.blocks || []).forEach(blk => {
    if (blk.type === "lyric") {
      const header = [blk.repeat, blk.label || blk.kind].filter(Boolean).join(" ").trim();
      if (header) out.push(header);
      if (opts.includeAudio && blk.audio) out.push(`{audio: ${blk.audio.name} | ${blk.audio.url}}`);
      if (opts.includeNotes && blk.note) out.push(`{${blk.note}}`);

      (blk.lines || []).forEach(line => {
        const text = line.text || "";
        const events = [];
        if (opts.includeChords) {
          (line.chords || []).forEach(c => events.push({ pos: Math.max(0, Math.min(text.length, c.pos)), kind: "c", obj: c }));
        }
        if (opts.includeMelody) {
          (line.tones || []).forEach(t => events.push({ pos: Math.max(0, Math.min(text.length, t.pos)), kind: "t", obj: t }));
        }
        events.sort((a, b) => a.pos - b.pos || (a.kind === "c" ? -1 : 1));

        let built = "", cursor = 0;
        events.forEach(ev => {
          if (ev.pos > cursor) { built += text.slice(cursor, ev.pos); cursor = ev.pos; }
          if (ev.kind === "c") {
            const disp = transposeChordToken(ev.obj.chord, semis, prefFlat);
            const sp = (ev.pos === text.length && built.length && !built.endsWith(" ")) ? "  " : "";
            built += `${sp}[${disp}]`;
            if (opts.includeNotes && ev.obj.note) built += `{${ev.obj.note}}`;
          } else {
            const dispT = transposeMelodyString(ev.obj.text, semis, prefFlat);
            built += ` {tonovi: ${dispT}} `;
          }
        });
        built += text.slice(cursor);
        if (opts.includeHighlights && line.highlights && line.highlights.length) {
          line.highlights.forEach(h => built += ` {boja:${h.color}:${h.start}-${h.end}}`);
        }
        if (opts.includeNotes && line.lineNote) built += ` {${line.lineNote}}`;
        out.push(built.replace(/\s{3,}/g, "  ").trimEnd());
        if (opts.includeMelody && line.melody) out.push(`{tonovi: ${transposeMelodyString(line.melody, semis, prefFlat)}}`);
      });
      out.push("");
    } else if (blk.type === "instrumental") {
      out.push([blk.repeat, blk.label || blk.kind || "FOR"].filter(Boolean).join(" ").trim());
      if (opts.includeAudio && blk.audio) out.push(`{audio: ${blk.audio.name} | ${blk.audio.url}}`);
      if (opts.includeNotes && blk.note) out.push(`{${blk.note}}`);
      if (opts.includeChords && blk.bars && blk.bars.length) {
        const barStrs = blk.bars.map(bar => {
          let s = "";
          if (bar.repeatStart) s += "||: ";
          if (bar.ending) s += `{${bar.ending}} `;
          const cDisp = transposeChordToken(bar.chord || "", semis, prefFlat);
          if (cDisp) s += cDisp.split(/\s+/).map(tok => `[${tok}]`).join(" ");
          if (opts.includeNotes && bar.chordNote) s += `{${bar.chordNote}}`;
          if (bar.repeatEnd) s += " :||";
          return s.trim();
        });
        out.push(barStrs.join(" | "));
      }
      if (opts.includeMelody && blk.bars && blk.bars.length) {
        const vNames = (blk.voiceNames && blk.voiceNames.length) ? blk.voiceNames : ["Melodija"];
        vNames.forEach(vn => {
          const notes = blk.bars.map(bar => {
            const v = (bar.voices && bar.voices[vn]) ? transposeMelodyString(bar.voices[vn], semis, prefFlat) : "";
            return (bar.repeatStart ? "||: " : "") + v + (bar.repeatEnd ? " :||" : "");
          }).join(" | ").trim();
          if (notes.replace(/[\|\:\s]/g, "")) out.push(`{tonovi${vNames.length > 1 ? " " + vn : ""}: ${notes}}`);
        });
      }
      out.push("");
    } else if (blk.type === "ref_link") {
      let line = blk.label || "REF";
      if (opts.includeNotes && blk.detail) line += ` {${blk.detail}}`;
      out.push(line); out.push("");
    } else if (blk.type === "modulation") {
      const tc = transposeChordToken(blk.transitionChords || "", semis, prefFlat);
      let line = "";
      if (opts.includeChords && tc) line += tc.split(/\s+/).map(t => `[${t}]`).join(" ");
      if (opts.includeNotes && blk.transitionNote) line += ` {${blk.transitionNote}}`;
      if (line.trim()) out.push(line.trim());
      out.push(`{modulacija: ${blk.label || "Modulacija"}}`); out.push("");
    } else if (blk.type === "note" && opts.includeNotes && blk.text) {
      out.push(`{${blk.label ? blk.label + ": " : ""}${blk.text.replace(/\n/g, " / ")}}`);
      out.push("");
    }
    if (opts.includeNotation) {
      const allNots = (blk.notations || []).map(n => ({ n, isLine: false }));
      if (blk.type === "lyric") (blk.lines || []).forEach(l => { if (l.notation) allNots.push({ n: l.notation, isLine: true }); });
      allNots.forEach(({ n: notObj, isLine }) => {
        const abcOut = RitmoNotation.serializeItemsToAbc(notObj.items || [], semis, transposeChordToken, notObj.key || song.key || "C");
        if (abcOut) {
          const posTag = isLine ? "line" : (notObj.position || "after");
          const ancPart = notObj.anchorText ? ` | anchor=${notObj.anchorText}` : "";
          out.push(`{note_naslov: ${notObj.label || "NOTNI ZAPIS"} | key=${RitmoNotation.transposeKeyName(notObj.key || song.key || "C", semis)} | pos=${posTag}${ancPart}}`);
          out.push(`{note_abc: ${abcOut}}`);
          if (opts.includeNotes && notObj.note) out.push(`{${notObj.note}}`);
          out.push("");
        }
      });
    }
  });

  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

function getExportOptions() {
  return {
    scope: document.getElementById("expScope").value,
    includeChords: document.getElementById("expChords").checked,
    includeMelody: document.getElementById("expMelody").checked,
    includeHighlights: document.getElementById("expHighlights").checked,
    includeNotes: document.getElementById("expNotes").checked,
    includeNotation: document.getElementById("expNotation").checked,
    includeAudio: document.getElementById("expAudio").checked,
    includeMeta: document.getElementById("expMeta").checked,
    applyTranspose: document.getElementById("expTranspose").checked,
  };
}
function applyExportPreset(preset) {
  const isFull = preset === "full";
  document.getElementById("expChords").checked = true;
  document.getElementById("expNotes").checked = true;
  document.getElementById("expMeta").checked = isFull;
  document.getElementById("expMelody").checked = isFull;
  document.getElementById("expHighlights").checked = isFull;
  document.getElementById("expNotation").checked = isFull;
  document.getElementById("expAudio").checked = isFull;
  updateExportPreview();
}
function getExportSongsList(scope) {
  if (scope === "current") { const s = getSong(); return s ? [s] : []; }
  if (scope === "tag" && activeTagFilter !== "__ALL__") return state.songs.filter(s => (s.tags || []).includes(activeTagFilter));
  return state.songs;
}
function buildExportMarkdown() {
  const opts = getExportOptions();
  return getExportSongsList(opts.scope).map(s => songToMarkdown(s, opts)).join("\n\n");
}
function openExportModal() {
  const scopeSel = document.getElementById("expScope");
  const tagOpt = scopeSel.querySelector('option[value="tag"]');
  if (tagOpt) {
    tagOpt.textContent = activeTagFilter === "__ALL__" ? "Filtrirani tag (odaberite tag lijevo)" : `Samo tag "${activeTagFilter}"`;
    tagOpt.disabled = activeTagFilter === "__ALL__";
  }
  updateExportPreview();
  document.getElementById("exportModal").classList.add("open");
}
function closeExportModal() { document.getElementById("exportModal").classList.remove("open"); }
function updateExportPreview() { document.getElementById("exportMdPreview").value = buildExportMarkdown(); }

function downloadTextFile(filename, content, mime = "text/markdown;charset=utf-8") {
  const blob = new Blob([content], { type: mime });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
}
function downloadExportMd() {
  const opts = getExportOptions(); const content = buildExportMarkdown(); const s = getSong();
  let fname = "RITMO_EXPORT.md";
  if (opts.scope === "current" && s) fname = s.title.toLowerCase().replace(/[^a-z0-9čćžšđ]+/gi, "_") + ".md";
  else if (opts.scope === "tag" && activeTagFilter !== "__ALL__") fname = "SET_" + activeTagFilter.toLowerCase().replace(/[^a-z0-9]+/gi, "_") + ".md";
  downloadTextFile(fname, content); showToast(`Preuzeta datoteka ${fname}`);
}
function copyExportMd() {
  navigator.clipboard.writeText(document.getElementById("exportMdPreview").value).then(() => showToast("Markdown kopiran!"));
}

function exportStudioJson() {
  const fname = "ritmo-backup-" + new Date().toISOString().slice(0, 10) + ".json";
  downloadTextFile(fname, JSON.stringify({ ...state, members: RitmoCollab.getMembers() }, null, 2), "application/json;charset=utf-8");
  showToast("RITMO backup (.json) preuzet.");
}
function importAppendFile(e) {
  const file = e.target.files && e.target.files[0]; if (!file) return;
  const reader = new FileReader();
  reader.onload = ev => {
    try {
      const rawText = ev.target.result;
      if (file.name.toLowerCase().endsWith(".md") || file.name.toLowerCase().endsWith(".txt")) {
        const added = importMarkdownSongs(rawText);
        if (!added) { showToast("Sve pjesme iz datoteke već postoje ili datoteka nema prepoznatih pjesama."); return; }
        syncEditBaseline();
        RitmoCollab.saveSharedState(state, { dirtySongIds: state.songs.slice(-added).map(x => x.id), orderDirty: true });
        renderAll();
        showToast(`Dodano ${added} novih pjesama na kraj liste (postojeći raspored sačuvan).`);
        return;
      }

      const parsed = JSON.parse(rawText);
      if (!parsed || (!Array.isArray(parsed.songs) && !Array.isArray(parsed.members))) throw new Error("Neispravan JSON format");
      const normIncoming = normalizeState(parsed);

      // Merge new members without overwriting existing ones
      let addedMembers = 0;
      (normIncoming.members || []).forEach(m => {
        if (!state.members.some(ex => ex.id === m.id)) {
          state.members.push(m);
          addedMembers++;
        }
      });
      RitmoCollab.setMembers(state.members);

      // Append ONLY new songs to the END of state.songs — existing order is NEVER disrupted!
      const existingIds = new Set(state.songs.map(s => s.id));
      const existingTitleKeys = new Set(state.songs.map(s => ((s.title || "").trim().toLowerCase() + "|" + (s.artist || "").trim().toLowerCase())));
      const newAddedIds = [];
      (normIncoming.songs || []).forEach(sg => {
        const tKey = (sg.title || "").trim().toLowerCase() + "|" + (sg.artist || "").trim().toLowerCase();
        if (!existingIds.has(sg.id) && !existingTitleKeys.has(tKey)) {
          state.songs.push(sg);
          if (state.deletedSongs && state.deletedSongs[sg.id]) delete state.deletedSongs[sg.id];
          existingIds.add(sg.id);
          existingTitleKeys.add(tKey);
          newAddedIds.push(sg.id);
        }
      });
      const addedSongs = newAddedIds.length;

      if (!activeSongId && state.songs.length) activeSongId = state.songs[0].id;
      syncEditBaseline();
      RitmoCollab.saveSharedState(state, { dirtySongIds: newAddedIds, orderDirty: addedSongs > 0, membersDirty: addedMembers > 0 });
      renderAll();
      if (document.getElementById("loginOverlay").classList.contains("open")) openLoginModal();
      showToast(`Dodano ${addedSongs} novih pjesama na kraj liste${addedMembers ? ` i ${addedMembers} profila` : ""} (postojeći raspored sačuvan)!`);
    } catch (err) { alert("Greška pri učitavanju datoteke: " + err.message); }
  };
  reader.readAsText(file); e.target.value = "";
}

function importReplaceStudioJson(e) {
  const file = e.target.files && e.target.files[0]; if (!file) return;
  if (!confirm("Ovo će ZAMIJENITI sve trenutne pjesme sadržajem odabranog backupa. Želite li nastaviti? (Za samo dodavanje na kraj liste koristite gumb 'Učitaj'.)")) {
    e.target.value = ""; return;
  }
  const reader = new FileReader();
  reader.onload = ev => {
    try {
      const parsed = JSON.parse(ev.target.result);
      if (!parsed || (!Array.isArray(parsed.songs) && !Array.isArray(parsed.members))) throw new Error("Neispravan format");
      pushLibraryUndo("Prije zamjene baze iz JSON-a");
      state = normalizeState(parsed);
      activeSongId = state.songs[0] ? state.songs[0].id : null;
      syncEditBaseline();
      RitmoCollab.saveSharedState(state, { forceOverwrite: true, orderDirty: true, membersDirty: true });
      renderAll();
      if (document.getElementById("loginOverlay").classList.contains("open")) openLoginModal();
      showToast(`Baza zamijenjena (${state.members.length} profila, ${state.songs.length} pjesama).`);
    } catch (err) { alert("Greška pri učitavanju JSON datoteke: " + err.message); }
  };
  reader.readAsText(file); e.target.value = "";
}

function resetDemoData() {
  if (!confirm("Očistiti sve lokalne pjesme iz ove baze? (Prvo napravite Backup .json ako želite sačuvati podatke.)")) return;
  const keepMembers = [...(state.members || [])];
  state = normalizeState({ ...JSON.parse(JSON.stringify(INITIAL_SHARED)), members: keepMembers });
  activeSongId = null; transposeOffset = 0;
  syncEditBaseline();
  commitSaveNow(false, "Lokalna baza očišćena.", { forceOverwrite: true, orderDirty: true });
  renderAll();
}

document.addEventListener("click", (e) => {
  const pop = document.getElementById("chordPopover");
  if (pop && pop.classList.contains("open") && !pop.contains(e.target)) closeChordPopover();
  const ppop = document.getElementById("presencePopover");
  const pstrip = document.getElementById("presenceStrip");
  if (ppop && ppop.classList.contains("open") && !ppop.contains(e.target) && (!pstrip || !pstrip.contains(e.target))) {
    ppop.classList.remove("open");
  }
});

if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}

// F2: Touch Swipe Left/Right on Preview Sheet in Proba & Gaža + F3: Pause Auto-Scroll on manual scroll
let touchSwipeX = 0, touchSwipeY = 0;
document.addEventListener("touchstart", (e) => {
  if (autoScrollRunning && e.target.closest(".workspace-scroll")) stopAutoScroll(true);
  if (viewMode === "edit" || e.touches.length !== 1) return;
  if (!e.target.closest(".preview-sheet") || e.target.closest(".notation-svg-wrap") || e.target.closest(".inst-preview")) return;
  touchSwipeX = e.touches[0].clientX;
  touchSwipeY = e.touches[0].clientY;
}, { passive: true });

document.addEventListener("touchend", (e) => {
  if (viewMode === "edit" || !touchSwipeX || !e.changedTouches.length) return;
  const dx = e.changedTouches[0].clientX - touchSwipeX;
  const dy = e.changedTouches[0].clientY - touchSwipeY;
  touchSwipeX = 0; touchSwipeY = 0;
  if (Math.abs(dx) > 72 && Math.abs(dx) > Math.abs(dy) * 1.8) {
    navigateSong(dx < 0 ? 1 : -1);
  }
}, { passive: true });

document.addEventListener("wheel", (e) => {
  if (autoScrollRunning && e.target.closest(".workspace-scroll")) stopAutoScroll(true);
}, { passive: true });

window.addEventListener("DOMContentLoaded", async () => {
  RitmoCollab.init({
    onPresenceChange: () => {
      renderTopbarPresence();
      renderSidebar();
      if (viewMode === "edit") {
        const tag = (document.activeElement && document.activeElement.tagName || "").toUpperCase();
        if (tag !== "INPUT" && tag !== "TEXTAREA") renderWorkspace();
      }
    },
    onRemoteDelta: async (delta) => {
      let changed = false;
      if (delta.membersObj && delta.membersObj.items) {
        state.members = RitmoCollab.toArr(delta.membersObj.items);
        RitmoCollab.setMembers(state.members);
        changed = true;
      }
      if (delta.updatedSongs && delta.updatedSongs.length) {
        for (const remSong of delta.updatedSongs) {
          const normRem = normalizeSong(remSong);
          if (!normRem) continue;
          const idx = state.songs.findIndex(s => s.id === normRem.id);
          if (idx >= 0) state.songs[idx] = normalizeSong(RitmoCollab.mergeSingleSong(state.songs[idx], normRem));
          else state.songs.push(normRem);
          if (normRem.id === activeSongId) await RitmoCollab.hydrateSongImages(state.songs.find(s => s.id === activeSongId));
          changed = true;
        }
      }
      if (delta.deletedSongIds && delta.deletedSongIds.length) {
        const delSet = new Set(delta.deletedSongIds);
        state.songs = state.songs.filter(s => !delSet.has(s.id));
        changed = true;
      }
      if (delta.orderObj) {
        if (delta.orderObj.tagOrders) state.tagOrders = delta.orderObj.tagOrders;
        if (delta.orderObj.deletedSongs) state.deletedSongs = delta.orderObj.deletedSongs;
        const ord = RitmoCollab.toArr(delta.orderObj.order);
        if (ord.length) {
          const byId = new Map(state.songs.map(s => [s.id, s]));
          const reordered = [];
          const seen = new Set();
          ord.forEach(id => { if (byId.has(id) && !seen.has(id)) { reordered.push(byId.get(id)); seen.add(id); } });
          state.songs.forEach(s => { if (!seen.has(s.id)) reordered.push(s); });
          state.songs = reordered;
        }
        changed = true;
      }
      if (!changed) return;
      if (!state.songs.some(s => s.id === activeSongId)) activeSongId = state.songs[0] ? state.songs[0].id : null;
      syncEditBaseline();
      const tag = (document.activeElement && document.activeElement.tagName || "").toUpperCase();
      renderSidebar();
      if (tag !== "INPUT" && tag !== "TEXTAREA") renderWorkspace();
      if (document.getElementById("historyModal").classList.contains("open")) renderHistoryModalBody();
      showToast("↻ Ažurirane izmjene drugog korisnika.");
    },
    onRemoteState: async (incoming) => {
      state = normalizeState(RitmoCollab.mergeSharedStates(state, incoming));
      if (!state.songs.some(s => s.id === activeSongId)) activeSongId = state.songs[0] ? state.songs[0].id : null;
      const cur = getSong();
      if (cur) await RitmoCollab.hydrateSongImages(cur);
      syncEditBaseline();
      const tag = (document.activeElement && document.activeElement.tagName || "").toUpperCase();
      renderSidebar();
      if (tag !== "INPUT" && tag !== "TEXTAREA") renderWorkspace();
      if (document.getElementById("historyModal").classList.contains("open")) renderHistoryModalBody();
      showToast("↻ Ažurirane izmjene drugog korisnika.");
    },
    onSyncStatus: (st) => {
      const sm = document.getElementById("syncStatusMini");
      if (sm) sm.textContent = st.label;
    }
  });

  await RitmoCollab.tryRestoreSharedFolder();
  state = normalizeState(await RitmoCollab.loadSharedState(INITIAL_SHARED));
  activeSongId = state.songs[0] ? state.songs[0].id : null;
  const cur = getSong();
  if (cur) await RitmoCollab.hydrateSongImages(cur);

  const existingUser = RitmoCollab.getCurrentUser();
  syncEditBaseline();
  if (existingUser) {
    prefs = await RitmoCollab.loadUserPrefs(existingUser.id);
    previewLayers = prefs.previewLayers;
    applyThemeAndTypography();
    syncMyPresence();
    renderAll();
  } else {
    applyThemeAndTypography();
    renderAll();
    openLoginModal();
  }
});
