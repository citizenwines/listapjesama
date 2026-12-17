
/* ============================================================================
   RITMO v6 — 100% OFFLINE ACOUSTIC GUITAR SYNTH (In-Tune Karplus-Strong) & METRONOME
   ============================================================================ */

const RitmoAudio = (() => {
  let ctx = null;
  let activeSources = [];
  let stepTimers = [];

  function ensureCtx() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!ctx) ctx = new AC();
    if (ctx.state === "suspended") ctx.resume();
    return ctx;
  }

  // Acoustic guitar plucked string with fractional-delay pitch compensation (exact tuning!)
  // and subtle pick-position comb filtering for warm wooden steel/nylon guitar timbre.
  function createGuitarBuffer(audioCtx, freq, durationSec) {
    const sr = audioCtx.sampleRate;
    const targetFreq = Math.max(65, Math.min(2400, freq));
    // Averaging filter introduces 0.5 sample phase delay -> subtract 0.5 for exact pitch!
    const exactPeriod = (sr / targetFreq) - 0.5;
    const period = Math.max(2, Math.round(exactPeriod));
    const rateComp = period / exactPeriod; // applied via source.playbackRate

    const totalSamples = Math.max(Math.floor(sr * (durationSec + 0.9) * rateComp), Math.floor(sr * 0.5));
    const buf = audioCtx.createBuffer(1, totalSamples, sr);
    const data = buf.getChannelData(0);

    const rawNoise = new Float32Array(period);
    let lp = 0;
    for (let i = 0; i < period; i++) {
      const white = Math.random() * 2 - 1;
      lp = 0.52 * lp + 0.48 * white;
      rawNoise[i] = lp;
    }

    // Pick-position comb filter (~1/5th along the string sounds unmistakably like acoustic guitar)
    const pickOffset = Math.max(1, Math.round(period * 0.21));
    const ring = new Float32Array(period);
    for (let i = 0; i < period; i++) {
      const delayed = rawNoise[(i - pickOffset + period) % period];
      const fundamental = Math.sin((2 * Math.PI * i) / period) * 0.28;
      ring[i] = (rawNoise[i] - 0.55 * delayed) * 0.95 + fundamental;
    }

    // Natural string damping (bass strings ring longer than treble)
    const decay = targetFreq < 180 ? 0.9972 : targetFreq < 330 ? 0.9960 : targetFreq < 520 ? 0.9946 : 0.9930;
    let idx = 0;
    let prev = ring[period - 1];
    for (let n = 0; n < totalSamples; n++) {
      const cur = ring[idx];
      data[n] = cur;
      const next = decay * 0.5 * (cur + prev);
      prev = cur;
      ring[idx] = next;
      idx = (idx + 1) % period;
    }

    // Soft pick attack (2.2ms) + smooth release curve
    const attackN = Math.min(Math.floor(sr * 0.0022), totalSamples);
    for (let i = 0; i < attackN; i++) data[i] *= (i / attackN);
    const fadeStart = Math.max(attackN, Math.floor(sr * durationSec * rateComp));
    const fadeLen = Math.max(1, totalSamples - fadeStart);
    for (let i = fadeStart; i < totalSamples; i++) {
      const k = 1 - (i - fadeStart) / fadeLen;
      data[i] *= (k * k);
    }
    return { buf, rateComp };
  }

  function playGuitarMidi(midi, startTime = null, durationSec = 0.72, gainVal = 0.45) {
    const c = ensureCtx();
    const t0 = startTime === null ? c.currentTime + 0.01 : startTime;
    const freq = 440 * Math.pow(2, (midi - 69) / 12);
    const { buf, rateComp } = createGuitarBuffer(c, freq, durationSec);

    const src = c.createBufferSource();
    src.buffer = buf;
    src.playbackRate.setValueAtTime(rateComp, t0);

    // Acoustic guitar body resonances (air ~110Hz + top plate ~235Hz)
    const airRes = c.createBiquadFilter();
    airRes.type = "peaking";
    airRes.frequency.value = 110;
    airRes.Q.value = 1.6;
    airRes.gain.value = 3.0;

    const bodyRes = c.createBiquadFilter();
    bodyRes.type = "peaking";
    bodyRes.frequency.value = 235;
    bodyRes.Q.value = 1.4;
    bodyRes.gain.value = 4.2;

    const lp = c.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 3100;

    const g = c.createGain();
    g.gain.setValueAtTime(gainVal, t0);

    src.connect(airRes);
    airRes.connect(bodyRes);
    bodyRes.connect(lp);
    lp.connect(g);
    g.connect(c.destination);

    src.start(t0);
    activeSources.push(src);
    src.onended = () => {
      activeSources = activeSources.filter(x => x !== src);
    };
  }

  function stopSequence() {
    activeSources.forEach(s => { try { s.stop(); } catch (e) {} });
    activeSources = [];
    stepTimers.forEach(tm => clearTimeout(tm));
    stepTimers = [];
  }

  function expandPlaybackRepeats(items) {
    // Expand |: ... :| sections so playback plays repeated sections twice (preserving original idx!)
    const expanded = [];
    let i = 0;
    let repeatStartIdx = 0;
    const repeatedOnce = new Set();
    while (i < items.length) {
      const it = items[i];
      if (it.kind === "bar") {
        if (it.barType === "|:") {
          repeatStartIdx = i + 1;
        } else if (it.barType === ":|" && !repeatedOnce.has(i)) {
          repeatedOnce.add(i);
          i = repeatStartIdx;
          continue;
        }
        i++;
        continue;
      }
      expanded.push({ item: it, origIdx: i });
      i++;
    }
    return expanded;
  }

  function playSequence(items, tempo = 115, transposeSemis = 0, onHighlightIndex = null, speedMult = 1) {
    stopSequence();
    const c = ensureCtx();
    const mult = Math.max(0.25, Math.min(2, Number(speedMult) || 1));
    const effTempo = Math.max(25, Math.min(300, (Number(tempo) || 115) * mult));
    const secPerQuarter = 60 / effTempo;
    let offset = 0.05;
    const baseTime = c.currentTime;

    const seq = expandPlaybackRepeats(items || []);
    seq.forEach(({ item: it, origIdx }) => {
      const durSec = secPerQuarter * (4 / (it.dur || 8)) * (it.dotted ? 1.5 : 1);
      if (it.kind === "note") {
        playGuitarMidi(it.midi + transposeSemis, baseTime + offset, Math.max(0.18, durSec * 1.18), 0.46);
      }
      if (onHighlightIndex) {
        const tm = setTimeout(() => onHighlightIndex(origIdx), Math.round(offset * 1000));
        stepTimers.push(tm);
      }
      offset += durSec;
    });

    if (onHighlightIndex) {
      const endTm = setTimeout(() => onHighlightIndex(-1), Math.round((offset + 0.18) * 1000));
      stepTimers.push(endTm);
    }
  }

  /* --- PRECISE METRONOME (Woodblock tone, clickable BPM) --- */
  let metroRunning = false;
  let metroBpm = 116;
  let metroBeatsPerBar = 4;
  let metroBeatIdx = 0;
  let metroNextTime = 0;
  let metroTimer = null;
  let metroCallback = null;

  function scheduleClick(time, isAccent) {
    const c = ensureCtx();
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = "sine";
    const startF = isAccent ? 1420 : 960;
    const endF   = isAccent ? 760  : 540;
    osc.frequency.setValueAtTime(startF, time);
    osc.frequency.exponentialRampToValueAtTime(endF, time + 0.025);
    g.gain.setValueAtTime(0.001, time);
    g.gain.linearRampToValueAtTime(isAccent ? 0.42 : 0.25, time + 0.003);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.048);
    osc.connect(g);
    g.connect(c.destination);
    osc.start(time);
    osc.stop(time + 0.055);
  }

  function metroScheduler() {
    const c = ensureCtx();
    while (metroNextTime < c.currentTime + 0.1) {
      const beatNow = metroBeatIdx;
      const isAccent = (beatNow === 0);
      scheduleClick(metroNextTime, isAccent);
      if (metroCallback) {
        const delayMs = Math.max(0, Math.round((metroNextTime - c.currentTime) * 1000));
        const total = metroBeatsPerBar;
        setTimeout(() => { if (metroRunning && metroCallback) metroCallback(beatNow, total, true); }, delayMs);
      }
      metroNextTime += 60 / Math.max(40, Math.min(240, metroBpm));
      metroBeatIdx = (metroBeatIdx + 1) % metroBeatsPerBar;
    }
  }

  function startMetronome(bpm, meterStr, onBeat) {
    const c = ensureCtx();
    metroBpm = Math.max(40, Math.min(240, Number(bpm) || 110));
    const num = parseInt(String(meterStr || "4/4").split("/")[0], 10);
    metroBeatsPerBar = (num >= 2 && num <= 12) ? num : 4;
    metroBeatIdx = 0;
    metroCallback = onBeat;
    metroNextTime = c.currentTime + 0.04;
    metroRunning = true;
    clearInterval(metroTimer);
    metroTimer = setInterval(metroScheduler, 25);
    metroScheduler();
  }

  function stopMetronome() {
    metroRunning = false;
    clearInterval(metroTimer);
    metroTimer = null;
    if (metroCallback) metroCallback(-1, metroBeatsPerBar, false);
  }

  function isMetronomeRunning() { return metroRunning; }
  function getBeatsPerBar() { return metroBeatsPerBar; }
  function updateMetronomeBpm(bpm) {
    metroBpm = Math.max(40, Math.min(240, Number(bpm) || 110));
  }

  return {
    playGuitarMidi,
    playSequence,
    stopSequence,
    startMetronome,
    stopMetronome,
    isMetronomeRunning,
    getBeatsPerBar,
    updateMetronomeBpm
  };
})();
