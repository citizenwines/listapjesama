/* RITMO GAŽA — Offline Web Audio Metronome */
const GazaAudio = (() => {
  let ctx = null;
  let running = false;
  let bpm = 110;
  let beatsPerBar = 4;
  let beatIdx = 0;
  let nextTime = 0;
  let timer = null;
  let volume = 0.85;
  let onBeatCb = null;

  function ensureCtx() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!ctx) ctx = new AC();
    if (ctx.state === "suspended") ctx.resume();
    return ctx;
  }

  function scheduleClick(time, isAccent) {
    const c = ensureCtx();
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(isAccent ? 1420 : 960, time);
    osc.frequency.exponentialRampToValueAtTime(isAccent ? 760 : 540, time + 0.025);
    const peak = Math.max(0.001, (isAccent ? 0.5 : 0.3) * volume);
    g.gain.setValueAtTime(0.001, time);
    g.gain.linearRampToValueAtTime(peak, time + 0.003);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.048);
    osc.connect(g);
    g.connect(c.destination);
    osc.start(time);
    osc.stop(time + 0.055);
  }

  function scheduler() {
    if (!running) return;
    const c = ensureCtx();
    while (nextTime < c.currentTime + 0.1) {
      const bNow = beatIdx;
      const isAcc = bNow === 0;
      scheduleClick(nextTime, isAcc);
      if (onBeatCb) {
        const delay = Math.max(0, Math.round((nextTime - c.currentTime) * 1000));
        const total = beatsPerBar;
        setTimeout(() => {
          if (running && onBeatCb) onBeatCb(bNow, total, true);
        }, delay);
      }
      nextTime += 60 / Math.max(40, Math.min(240, bpm));
      beatIdx = (beatIdx + 1) % beatsPerBar;
    }
  }

  function start(targetBpm, meterStr, cb) {
    const c = ensureCtx();
    bpm = Math.max(40, Math.min(240, Number(targetBpm) || 110));
    const num = parseInt(String(meterStr || "4/4").split("/")[0], 10);
    beatsPerBar = (num >= 2 && num <= 12) ? num : 4;
    beatIdx = 0;
    onBeatCb = cb || null;
    nextTime = c.currentTime + 0.04;
    running = true;
    clearInterval(timer);
    timer = setInterval(scheduler, 25);
    scheduler();
  }

  function stop() {
    running = false;
    clearInterval(timer);
    timer = null;
    if (onBeatCb) onBeatCb(-1, beatsPerBar, false);
  }

  function setBpm(v) {
    bpm = Math.max(40, Math.min(240, Number(v) || 110));
  }

  function setVolume(v) {
    volume = Math.max(0, Math.min(1, Number(v)));
  }

  return {
    start,
    stop,
    setBpm,
    setVolume,
    isRunning: () => running,
    getBpm: () => bpm
  };
})();
