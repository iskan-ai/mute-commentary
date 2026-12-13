// Offscreen Web Audio engine for Mute Commentary.
// Cancels dead-center commentary using L - R stereo subtraction while boosting stereo cage/crowd audio.

const sessions = new Map(); // tabId -> { stream, ctx, makeup, midAnalyser, sideAnalyser, bufMid, bufSide }

function rms(analyser, buf) {
  analyser.getFloatTimeDomainData(buf);
  let sum = 0;
  for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
  return Math.sqrt(sum / buf.length);
}

async function startTab({ tabId, streamId, boost = 5.0 }) {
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

  const ctx = new AudioContext();
  const src = ctx.createMediaStreamSource(stream);

  // L - R path: invert Right channel and sum with Left to cancel dead-center commentary
  const split = ctx.createChannelSplitter(2);
  const invR = ctx.createGain();
  invR.gain.value = -1;

  const sideSum = ctx.createGain();
  sideSum.channelCount = 1;
  sideSum.channelCountMode = "explicit";

  // Makeup gain (~+14 dB default because Side is typically ~15 dB quieter than Mid)
  const makeup = ctx.createGain();
  makeup.gain.value = boost;

  // Gentle compressor to keep punches/crowd loud without clipping
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -18;
  comp.knee.value = 12;
  comp.ratio.value = 4;
  comp.attack.value = 0.005;
  comp.release.value = 0.15;

  // Smooth fade-in to avoid clicks on toggle
  const master = ctx.createGain();
  master.gain.setValueAtTime(0.001, ctx.currentTime);
  master.gain.exponentialRampToValueAtTime(1.0, ctx.currentTime + 0.04);

  src.connect(split);
  split.connect(sideSum, 0);
  split.connect(invR, 1);
  invR.connect(sideSum);
  sideSum.connect(makeup).connect(comp).connect(master).connect(ctx.destination);

  // Silent Mid (L + R) meter tap so the popup can show cancelled commentary vs kept cage audio
  const midSum = ctx.createGain();
  midSum.channelCount = 1;
  midSum.channelCountMode = "explicit";
  midSum.gain.value = 0.5;
  const midAnalyser = ctx.createAnalyser();
  midAnalyser.fftSize = 256;
  const silent = ctx.createGain();
  silent.gain.value = 0;
  split.connect(midSum, 0);
  split.connect(midSum, 1);
  midSum.connect(midAnalyser).connect(silent).connect(ctx.destination);

  const sideAnalyser = ctx.createAnalyser();
  sideAnalyser.fftSize = 256;
  comp.connect(sideAnalyser);

  if (ctx.state === "suspended") {
    await ctx.resume();
  }

  const session = {
    stream,
    ctx,
    makeup,
    midAnalyser,
    sideAnalyser,
    bufMid: new Float32Array(midAnalyser.fftSize),
    bufSide: new Float32Array(sideAnalyser.fftSize),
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

function getLevels(tabId) {
  const s = sessions.get(tabId);
  if (!s) return { ok: false, active: false };
  const mid = Math.min(1, rms(s.midAnalyser, s.bufMid) * 4.5);
  const side = Math.min(1, rms(s.sideAnalyser, s.bufSide) * 3.5);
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
    return;
  }

  if (msg.cmd === "offscreen_levels") {
    reply(getLevels(msg.tabId));
    return;
  }

  if (msg.cmd === "offscreen_has") {
    reply({ active: sessions.has(msg.tabId), count: sessions.size });
    return;
  }
});
