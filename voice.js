/* RITMO GAŽA — Croatian Voice Command Engine (Fuzzy Match + Auto-Stop) */

const GazaVoice = (() => {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let recog = null;
  let listening = false;
  let callbacks = {
    onStatus: null,
    onTranscript: null,
    onCommandResult: null
  };

  function normText(s) {
    return String(s || "")
      .toLowerCase()
      .replace(/č|ć/g, "c")
      .replace(/š/g, "s")
      .replace(/ž/g, "z")
      .replace(/đ/g, "dj")
      .replace(/[^a-z0-9\s]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function levenshtein(a, b) {
    const m = a.length, n = b.length;
    if (!m) return n;
    if (!n) return m;
    const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
    for (let i = 0; i <= m; i++) dp[i][0] = i;
    for (let j = 0; j <= n; j++) dp[0][j] = j;
    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      }
    }
    return dp[m][n];
  }

  // Fuzzy match spoken query against songs (tolerates 1-2 misheard letters per word)
  function findBestSong(rawQuery, songs) {
    const q = normText(rawQuery)
      .replace(/\b(pjesmu|pesmu|pjesma|na listu|u set|iz seta|sa liste|s liste|ovaj set)\b/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!q || !songs.length) return null;

    const qWords = q.split(" ").filter((w) => w.length >= 2);
    let best = null;
    let bestScore = 0;

    for (const s of songs) {
      const titleN = normText(s.title);
      const fullN = normText(`${s.title} ${s.artist || ""}`);
      if (titleN === q || fullN === q) return s;

      let score = 0;
      if (titleN.includes(q)) score = 0.96;
      else if (fullN.includes(q)) score = 0.9;
      else if (qWords.length) {
        const candWords = fullN.split(" ").filter(Boolean);
        let matched = 0;
        for (const qw of qWords) {
          let wBest = 0;
          for (const cw of candWords) {
            if (cw === qw) { wBest = 1; break; }
            if (cw.includes(qw) || qw.includes(cw)) { wBest = Math.max(wBest, 0.86); continue; }
            const dist = levenshtein(qw, cw);
            const maxLen = Math.max(qw.length, cw.length);
            const allowed = maxLen <= 4 ? 1 : 2;
            if (dist <= allowed) {
              wBest = Math.max(wBest, 1 - dist / maxLen);
            }
          }
          matched += wBest;
        }
        score = matched / qWords.length;
      }
      if (score > bestScore) {
        bestScore = score;
        best = s;
      }
    }
    return bestScore >= 0.56 ? best : null;
  }

  function parseCroatianOrdinal(str) {
    const s = normText(str);
    const numM = s.match(/(\d+)/);
    if (numM) return Math.max(1, parseInt(numM[1], 10));
    const map = {
      prvo: 1, prvi: 1, pocetak: 1,
      drugo: 2, drugi: 2,
      trece: 3, treci: 3,
      cetvrto: 4, cetvrti: 4,
      peto: 5, peti: 5,
      sesto: 6, sesti: 6,
      sedmo: 7, sedmi: 7,
      osmo: 8, osmi: 8,
      deveto: 9, deveti: 9,
      deseto: 10, deseti: 10
    };
    for (const [k, v] of Object.entries(map)) {
      if (s.includes(k)) return v;
    }
    return null;
  }

  function parseCommand(rawText) {
    const clean = String(rawText || "").trim();
    const n = normText(clean);
    if (!n) return { type: "unknown", raw: clean };

    // 1. Izbaci / obriši / ukloni / makni X
    let m = n.match(/^(?:izbaci|obrisi|ukloni|makni)\s+(.+)$/);
    if (m) return { type: "remove", songQuery: m[1].trim(), raw: clean };

    // 2. Ubaci / dodaj / prebaci / pomakni / stavi X između A i B
    m = n.match(/^(?:ubaci|dodaj|uvrsti|stavi|prebaci|pomakni)\s+(.+?)\s+izmedu\s+(.+?)\s+i\s+(.+)$/);
    if (m) return { type: "between", songQuery: m[1], aQuery: m[2], bQuery: m[3], raw: clean };

    // 3. ... X na N. mjesto / na početak / na kraj
    m = n.match(/^(?:ubaci|dodaj|uvrsti|stavi|prebaci|pomakni)\s+(.+?)\s+na\s+(.+?)(?:\s+mjesto|\s+mesto|\s+poziciju)?$/);
    if (m) {
      if (m[2].includes("kraj")) return { type: "add", songQuery: m[1], raw: clean };
      const pos = parseCroatianOrdinal(m[2]);
      if (pos) return { type: "position", songQuery: m[1], position: pos, raw: clean };
    }

    // 4. ... X poslije / iza / nakon Y
    m = n.match(/^(?:ubaci|dodaj|uvrsti|stavi|prebaci|pomakni)\s+(.+?)\s+(?:poslije|posle|iza|nakon)\s+(.+)$/);
    if (m) return { type: "after", songQuery: m[1], targetQuery: m[2], raw: clean };

    // 5. ... X prije / ispred Y
    m = n.match(/^(?:ubaci|dodaj|uvrsti|stavi|prebaci|pomakni)\s+(.+?)\s+(?:prije|pre|ispred)\s+(.+)$/);
    if (m) return { type: "before", songQuery: m[1], targetQuery: m[2], raw: clean };

    // 6. Dodaj / ubaci / uvrsti / stavi X (na kraj seta)
    m = n.match(/^(?:dodaj|ubaci|uvrsti|stavi)\s+(.+)$/);
    if (m) return { type: "add", songQuery: m[1], raw: clean };

    return { type: "unknown", raw: clean };
  }

  function isSupported() {
    return !!SR;
  }

  function stop() {
    listening = false;
    if (recog) {
      try { recog.onend = null; recog.stop(); } catch (e) {}
      recog = null;
    }
    if (callbacks.onStatus) callbacks.onStatus(false, "Mikrofon isključen");
  }

  function start(onFinalTranscript) {
    if (!SR) {
      if (callbacks.onStatus) callbacks.onStatus(false, "Preglednik ne podržava glasovne naredbe (koristi Safari/Chrome na HTTPS).");
      return false;
    }
    stop();
    recog = new SR();
    recog.lang = "hr-HR";
    recog.interimResults = true;
    recog.continuous = false;
    recog.maxAlternatives = 1;

    listening = true;
    if (callbacks.onStatus) callbacks.onStatus(true, "Slušam… izgovori naredbu");

    let handled = false;
    recog.onresult = (e) => {
      let interim = "";
      let finalTxt = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const t = e.results[i][0].transcript;
        if (e.results[i].isFinal) finalTxt += t;
        else interim += t;
      }
      if (callbacks.onTranscript) callbacks.onTranscript(finalTxt || interim, !!finalTxt);
      if (finalTxt && !handled) {
        handled = true;
        // Auto-stop mic immediately once command is recognized!
        stop();
        if (onFinalTranscript) onFinalTranscript(finalTxt.trim());
      }
    };

    recog.onerror = (e) => {
      const msg = e.error === "not-allowed"
        ? "Pristup mikrofonu nije dopušten."
        : e.error === "no-speech"
          ? "Nisam čuo govor — pokušaj ponovno."
          : "Greška mikrofona (" + e.error + ").";
      stop();
      if (callbacks.onStatus) callbacks.onStatus(false, msg);
    };

    recog.onend = () => {
      listening = false;
      recog = null;
      if (!handled && callbacks.onStatus) callbacks.onStatus(false, "Slušanje završeno");
    };

    try {
      recog.start();
      return true;
    } catch (e) {
      stop();
      return false;
    }
  }

  function setCallbacks(cbs) {
    callbacks = { ...callbacks, ...cbs };
  }

  return {
    isSupported,
    isListening: () => listening,
    start,
    stop,
    parseCommand,
    findBestSong,
    setCallbacks
  };
})();
