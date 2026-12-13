// Offscreen Web Audio engine for Mute Commentary.
// Runs a Hi-Fi STFT True-Stereo Center Cancellation AudioWorklet followed by a
// transparent mastering chain (sub-sonic cleanup, punch/air tone shaping,
// punch-preserving glue compression, and brickwall peak limiting).

const sessions = new Map();
// tabId -> { stream, ctx, worklet, makeup, master, outAnalyser, bufOut, levels, mode }

function rms(analyser, buf) {
  analyser.getFloatTimeDomainData(buf);
  let sum = 0;
  for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
  return Math.sqrt(sum / buf.length);
}

async function startTab({ tabId, streamId, boost = 3.0, mode = "balanced" }) {
  if (sessions.has(tabId)) {
    await stopTab(tabId);
  }

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      mandatory: {
        chromeMediaSource: "tab",
        chromeMediaSourceId: streamId,
      },
    },
    video: false,
  });

  const ctx = new AudioContext({ latencyHint: "playback" });

  try {
    await ctx.audioWorklet.addModule(chrome.runtime.getURL("worklet.js"));
  } catch (err) {
    stream.getTracks().forEach(t => { try { t.stop(); } catch {} });
    try { await ctx.close(); } catch {}
    throw new Error(`Audio engine failed to load: ${err?.message || err}`);
  }

  const src = ctx.createMediaStreamSource(stream);

  // Stage 1: Hi-Fi STFT True-Stereo Center Cancellation Worklet
  const worklet = new AudioWorkletNode(ctx, "commentary-cancel-processor", {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [2],
    channelCount: 2,
    channelCountMode: "explicit",
    channelInterpretation: "speakers",
  });
  worklet.port.postMessage({ cmd: "config", mode });

  // Stage 2: Mastering Tone Polish
  // Sub-sonic HPF removes inaudible DC / rumble mud before bass shelf & dynamics
  const hpf = ctx.createBiquadFilter();
  hpf.type = "highpass";
  hpf.frequency.value = 28;
  hpf.Q.value = 0.707;

  // Tight octagon punch & mat weight
  const lowShelf = ctx.createBiquadFilter();
  lowShelf.type = "lowshelf";
  lowShelf.frequency.value = 75;
  lowShelf.gain.value = 1.8;

  // Gentle de-harshness dip tames vocal-band AAC residual & arena PA glare
  const deHarsh = ctx.createBiquadFilter();
  deHarsh.type = "peaking";
  deHarsh.frequency.value = 3600;
  deHarsh.Q.value = 1.3;
  deHarsh.gain.value = -1.5;

  // Crisp leather slap & open stadium air
  const airShelf = ctx.createBiquadFilter();
  airShelf.type = "highshelf";
  airShelf.frequency.value = 10500;
  airShelf.gain.value = 1.0;

  // Stage 3: User-controlled Cage & Crowd Boost
  const makeup = ctx.createGain();
  makeup.gain.value = boost;

  // Stage 4: Two-Stage Transparent Dynamics
  // Glue compressor with 25ms attack lets punch & kick transients snap through unsquashed
  const glueComp = ctx.createDynamicsCompressor();
  glueComp.threshold.value = -16;
  glueComp.knee.value = 14;
  glueComp.ratio.value = 2.4;
  glueComp.attack.value = 0.025;
  glueComp.release.value = 0.18;

  // Transparent brickwall safety limiter prevents clipping during huge KO crowd eruptions
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -1.5;
  limiter.knee.value = 2;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.001;
  limiter.release.value = 0.06;

  // Smooth click-free fade-in
  const master = ctx.createGain();
  master.gain.setValueAtTime(0.0001, ctx.currentTime);
  master.gain.linearRampToValueAtTime(1.0, ctx.currentTime + 0.045);

  src
    .connect(worklet)
    .connect(hpf)
    .connect(lowShelf)
    .connect(deHarsh)
    .connect(airShelf)
    .connect(makeup)
    .connect(glueComp)
    .connect(limiter)
    .connect(master)
    .connect(ctx.destination);

  // Output meter tap (reflects live boosted & mastered cage/crowd level)
  const outAnalyser = ctx.createAnalyser();
  outAnalyser.fftSize = 1024;   // ~21 ms window: steady enough for the popup wave
  limiter.connect(outAnalyser);

  if (ctx.state === "suspended") {
    await ctx.resume();
  }

  const levels = { cancelled: 0, kept: 0, balanceDb: 0 };
  worklet.port.onmessage = e => {
    const d = e.data;
    if (d && d.type === "levels") {
      levels.cancelled = d.cancelled;
      levels.kept = d.kept;
      levels.balanceDb = d.balanceDb || 0;
    }
  };

  const session = {
    stream,
    ctx,
    worklet,
    makeup,
    master,
    outAnalyser,
    bufOut: new Float32Array(outAnalyser.fftSize),
    levels,
    mode,
  };
  sessions.set(tabId, session);

  stream.getTracks().forEach(track => {
    track.onended = () => {
      if (sessions.get(tabId) === session) {
        stopTab(tabId).then(() => {
          chrome.runtime.sendMessage({ cmd: "offscreen_ended", tabId }).catch(() => {});
        });
      }
    };
  });

  return { ok: true };
}

async function stopTab(tabId) {
  const s = sessions.get(tabId);
  if (!s) return { ok: true, remaining: sessions.size };
  sessions.delete(tabId);

  // Click-free fade-out before tearing down AudioContext
  try {
    const now = s.ctx.currentTime;
    s.master.gain.cancelScheduledValues(now);
    s.master.gain.setValueAtTime(Math.max(0.0001, s.master.gain.value), now);
    s.master.gain.linearRampToValueAtTime(0.0001, now + 0.025);
    await new Promise(r => setTimeout(r, 30));
  } catch {}

  try {
    s.worklet.port.onmessage = null;
  } catch {}
  try {
    s.stream.getTracks().forEach(t => { try { t.stop(); } catch {} });
  } catch {}
  try {
    await s.ctx.close();
  } catch {}

  return { ok: true, remaining: sessions.size };
}

function setBoost(tabId, boost) {
  const s = sessions.get(tabId);
  if (!s) return { ok: false };
  s.makeup.gain.setTargetAtTime(boost, s.ctx.currentTime, 0.03);
  return { ok: true };
}

function setMode(tabId, mode) {
  const s = sessions.get(tabId);
  if (!s) return { ok: false };
  s.mode = mode;
  s.worklet.port.postMessage({ cmd: "config", mode });
  return { ok: true };
}

function getLevels(tabId) {
  const s = sessions.get(tabId);
  if (!s) return { ok: false, active: false };
  // Perceptual log-compressed scaling for lively, readable meters
  const mid = Math.min(1, Math.pow(s.levels.cancelled * 6.0, 0.75));
  const side = Math.min(1, Math.pow(rms(s.outAnalyser, s.bufOut) * 3.2, 0.75));
  return { ok: true, active: true, mid, side };
}

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg.target !== "offscreen") return;

  if (msg.cmd === "offscreen_start") {
    startTab(msg)
      .then(reply)
      .catch(err => reply({ ok: false, error: String(err?.message || err) }));
    return true;
  }

  if (msg.cmd === "offscreen_stop") {
    stopTab(msg.tabId)
      .then(reply)
      .catch(err => reply({ ok: false, error: String(err?.message || err) }));
    return true;
  }

  if (msg.cmd === "offscreen_boost") {
    reply(setBoost(msg.tabId, msg.boost));
    return true;
  }

  if (msg.cmd === "offscreen_mode") {
    reply(setMode(msg.tabId, msg.mode));
    return true;
  }

  if (msg.cmd === "offscreen_levels") {
    reply(getLevels(msg.tabId));
    return true;
  }

  if (msg.cmd === "offscreen_has") {
    reply({ active: sessions.has(msg.tabId), count: sessions.size });
    return true;
  }
});
