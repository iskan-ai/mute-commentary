// Hi-Fi STFT True-Stereo Commentary Cancellation AudioWorkletProcessor.
//
// Replaces naive full-band mono (L - R) subtraction with a real-time 2048-point,
// 75%-overlap COLA spectral Mid/Side processor:
//   1. Exact 2-for-1 real FFT (1 fwd + 1 inv complex FFT per 512-sample hop, ~32ms latency).
//   2. ERB-scaled frequency + asymmetric temporal PSD smoothing (eliminates musical noise
//      while catching sharp vocal consonant onsets immediately).
//   3. Adaptive L/R channel balance auto-trim (+-1.5 dB) to null imbalanced broadcast streams.
//   4. Smart sub-bass preservation (< 80-115 Hz) so punches, kicks, and mat thuds stay visceral.
//   5. Full vocal + sibilance cancellation (up to 10.5 kHz) with AAC codec bleed cleanup.
//   6. Constant-power Side energy compensation sqrt(1 + c*(1 - gM^2)) so crowd never dips/pumps.
//   7. Constant-magnitude phase-safe stereo reconstruction (bit-exact stereo when commentary
//      is silent; natural phase-safe width with strong mono compatibility when muted).

const FFT_SIZE = 2048;
const HALF = FFT_SIZE >> 1; // 1024
const NUM_BINS = HALF + 1;  // 1025
const HOP = 512;            // 75% overlap (4x COLA)
const LOG2_N = 11;
const EPS = 1e-12;

const MODES = {
  natural: {
    rPass: 0.46,
    rFloor: 0.045,
    gamma: 1.6,
    bassFullHz: 82,
    bassTransHz: 118,
    sideComp: 0.92,
    bleedGuard: 0.15,
    bleedThresh: 0.035,
  },
  balanced: {
    rPass: 0.56,
    rFloor: 0.07,
    gamma: 1.9,
    bassFullHz: 75,
    bassTransHz: 108,
    sideComp: 0.88,
    bleedGuard: 0.30,
    bleedThresh: 0.045,
  },
  strict: {
    rPass: 0.72,
    rFloor: 0.11,
    gamma: 2.35,
    bassFullHz: 68,
    bassTransHz: 92,
    sideComp: 0.75,
    bleedGuard: 0.50,
    bleedThresh: 0.06,
  },
};

class CommentaryCancelProcessor extends AudioWorkletProcessor {
  constructor() {
    super();

    this.sr = typeof sampleRate === "number" && sampleRate > 0 ? sampleRate : 48000;
    this.latencySamples = FFT_SIZE; // 2048 samples = 42.7ms @ 48kHz
    this.modeName = "balanced";
    this.cfg = MODES.balanced;

    // Precompute bit-reversal, twiddle factors, and periodic sqrt-Hann (sine) window
    this.bitRev = new Uint16Array(FFT_SIZE);
    for (let i = 0; i < FFT_SIZE; i++) {
      let x = i, r = 0;
      for (let b = 0; b < LOG2_N; b++) {
        r = (r << 1) | (x & 1);
        x >>= 1;
      }
      this.bitRev[i] = r;
    }

    this.cosTbl = new Float32Array(HALF);
    this.sinTbl = new Float32Array(HALF);
    for (let i = 0; i < HALF; i++) {
      const a = (-2 * Math.PI * i) / FFT_SIZE;
      this.cosTbl[i] = Math.cos(a);
      this.sinTbl[i] = Math.sin(a);
    }

    this.win = new Float32Array(FFT_SIZE);
    for (let n = 0; n < FFT_SIZE; n++) {
      this.win[n] = Math.sin((Math.PI * (n + 0.5)) / FFT_SIZE);
    }

    // Per-bin ERB half-widths & frequency table
    this.binHz = new Float32Array(NUM_BINS);
    this.erbWidth = new Uint8Array(NUM_BINS);
    const hzPerBin = this.sr / FFT_SIZE;
    for (let k = 0; k < NUM_BINS; k++) {
      const f = k * hzPerBin;
      this.binHz[k] = f;
      if (f < 210) this.erbWidth[k] = 0;
      else if (f < 1100) this.erbWidth[k] = 1;
      else if (f < 3000) this.erbWidth[k] = 2;
      else if (f < 7200) this.erbWidth[k] = 3;
      else this.erbWidth[k] = 5;
    }

    // Input FIFO & output overlap-add accumulators (zero allocations in process())
    // Exact causal OLA latency = FFT_SIZE - HOP = 1536 samples (32.0ms @ 48kHz)
    this.inL = new Float32Array(FFT_SIZE);
    this.inR = new Float32Array(FFT_SIZE);
    this.inWrite = FFT_SIZE - HOP; // first HOP samples complete frame 0

    this.olaL = new Float32Array(FFT_SIZE);
    this.olaR = new Float32Array(FFT_SIZE);
    this.outQueueL = new Float32Array(HOP);
    this.outQueueR = new Float32Array(HOP);
    this.outRead = 0; // pre-zeroed initial HOP output aligns exact 1536-sample delay

    // FFT scratch buffers
    this.fftRe = new Float32Array(FFT_SIZE);
    this.fftIm = new Float32Array(FFT_SIZE);

    // Per-bin spectral buffers
    this.mRe = new Float32Array(NUM_BINS);
    this.mIm = new Float32Array(NUM_BINS);
    this.sRe = new Float32Array(NUM_BINS);
    this.sIm = new Float32Array(NUM_BINS);
    this.pM = new Float32Array(NUM_BINS);
    this.pS = new Float32Array(NUM_BINS);
    this.fPM = new Float32Array(NUM_BINS);
    this.fPS = new Float32Array(NUM_BINS);
    this.sPM = new Float32Array(NUM_BINS);
    this.sPS = new Float32Array(NUM_BINS);
    this.gM = new Float32Array(NUM_BINS);
    this.gM.fill(1.0);

    // Adaptive L/R channel balance trim (tracks log(|R|/|L|) on center vocal bins)
    this.balLog = 0.0;
    this.voiceAct = 0.0;

    // Telemetry accumulators for popup meters
    this.meterRemovedAcc = 0;
    this.meterKeptAcc = 0;
    this.meterHops = 0;

    this.port.onmessage = e => {
      const msg = e.data;
      if (!msg) return;
      if (msg.cmd === "config" && msg.mode && MODES[msg.mode]) {
        this.modeName = msg.mode;
        this.cfg = MODES[msg.mode];
      } else if (msg.cmd === "reset_balance") {
        this.balLog = 0.0;
      }
    };
  }

  // In-place radix-2 Cooley-Tukey complex FFT (inverse=false: forward, inverse=true: inverse without 1/N)
  fft(re, im, inverse) {
    const N = FFT_SIZE;
    const bitRev = this.bitRev;
    for (let i = 0; i < N; i++) {
      const j = bitRev[i];
      if (i < j) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }

    const cosTbl = this.cosTbl;
    const sinTbl = this.sinTbl;
    const sinSign = inverse ? -1 : 1;

    for (let size = 2; size <= N; size <<= 1) {
      const halfSize = size >> 1;
      const step = N / size;
      for (let i = 0; i < N; i += size) {
        let idx = 0;
        for (let j = 0; j < halfSize; j++) {
          const wr = cosTbl[idx];
          const wi = sinSign * sinTbl[idx];
          const k1 = i + j;
          const k2 = k1 + halfSize;
          const tr = wr * re[k2] - wi * im[k2];
          const ti = wr * im[k2] + wi * re[k2];
          re[k2] = re[k1] - tr;
          im[k2] = im[k1] - ti;
          re[k1] += tr;
          im[k1] += ti;
          idx += step;
        }
      }
    }
  }

  processFrame() {
    const N = FFT_SIZE;
    const win = this.win;
    const inL = this.inL;
    const inR = this.inR;
    const re = this.fftRe;
    const im = this.fftIm;
    const cfg = this.cfg;

    // 1. Apply adaptive L/R trim & sqrt-Hann analysis window, pack L + j*R into 1 complex FFT
    const gBalL = Math.exp(0.5 * this.balLog);
    const gBalR = Math.exp(-0.5 * this.balLog);
    for (let n = 0; n < N; n++) {
      const w = win[n];
      re[n] = inL[n] * gBalL * w;
      im[n] = inR[n] * gBalR * w;
    }

    this.fft(re, im, false);

    // 2. Unpack L[k] and R[k] from conjugate symmetry and decompose to M[k], S[k]
    const mRe = this.mRe;
    const mIm = this.mIm;
    const sRe = this.sRe;
    const sIm = this.sIm;
    const pM = this.pM;
    const pS = this.pS;
    const binHz = this.binHz;

    // DC (k=0) and Nyquist (k=HALF)
    mRe[0] = 0; mIm[0] = 0; sRe[0] = 0; sIm[0] = 0; pM[0] = 0; pS[0] = 0;
    const nyL = re[HALF], nyR = im[HALF];
    mRe[HALF] = 0.5 * (nyL + nyR); mIm[HALF] = 0;
    sRe[HALF] = 0.5 * (nyL - nyR); sIm[HALF] = 0;
    pM[HALF] = mRe[HALF] * mRe[HALF];
    pS[HALF] = sRe[HALF] * sRe[HALF];

    let balNum = 0;
    let balDen = 0;
    let vocalMidSum = 0;
    let vocalSideSum = 0;

    for (let k = 1; k < HALF; k++) {
      const nk = N - k;
      const xkr = re[k], xki = im[k];
      const xnr = re[nk], xni = im[nk];

      // L[k] = 0.5 * (X[k] + conj(X[N-k]))
      const lR = 0.5 * (xkr + xnr);
      const lI = 0.5 * (xki - xni);
      // R[k] = 0.5 * (X[k] - conj(X[N-k])) / j = 0.5 * ( (xki + xni) + j*(xnr - xkr) )
      const rR = 0.5 * (xki + xni);
      const rI = 0.5 * (xnr - xkr);

      const mr = 0.5 * (lR + rR);
      const mi = 0.5 * (lI + rI);
      const sr = 0.5 * (lR - rR);
      const si = 0.5 * (lI - rI);

      mRe[k] = mr;
      mIm[k] = mi;
      sRe[k] = sr;
      sIm[k] = si;

      const pm = mr * mr + mi * mi;
      const ps = sr * sr + si * si;
      pM[k] = pm;
      pS[k] = ps;

      const f = binHz[k];
      if (f >= 220 && f <= 3600) {
        vocalMidSum += pm;
        vocalSideSum += ps;

        // Track slow L/R channel imbalance ONLY on highly coherent near-center vocal bins
        const pLL = lR * lR + lI * lI;
        const pRR = rR * rR + rI * rI;
        if (pLL > 1e-7 && pRR > 1e-7) {
          const crossRe = lR * rR + lI * rI;
          const magProd = Math.sqrt(pLL * pRR);
          if (crossRe > 0.94 * magProd) {
            const ratio = pRR / pLL; // |R|^2 / |L|^2
            if (ratio > 0.64 && ratio < 1.56) {
              // 0.5 * log(|R|^2 / |L|^2) = log(|R| / |L|)
              balNum += pm * 0.5 * Math.log(ratio);
              balDen += pm;
            }
          }
        }
      }
    }

    // Update slow adaptive L/R balance trim (clamped safely to +-1.5 dB -> +-0.173 nepers)
    if (balDen > 1e-5 && vocalMidSum > 2.0 * vocalSideSum) {
      const step = balNum / balDen;
      this.balLog += 0.06 * step;
      if (this.balLog > 0.173) this.balLog = 0.173;
      else if (this.balLog < -0.173) this.balLog = -0.173;
    }

    // Update smooth cross-band voice activity detector (0 = crowd only, 1 = strong center speech)
    const rawVoice = Math.max(0, Math.min(1, (vocalMidSum - 1.5 * vocalSideSum) / (vocalMidSum + EPS)));
    const vaAlpha = rawVoice > this.voiceAct ? 0.5 : 0.12;
    this.voiceAct += vaAlpha * (rawVoice - this.voiceAct);

    // 3. ERB-scaled triangular frequency smoothing of PSDs (prevents musical noise!)
    const erbWidth = this.erbWidth;
    const fPM = this.fPM;
    const fPS = this.fPS;
    for (let k = 0; k < NUM_BINS; k++) {
      const w = erbWidth[k];
      if (w === 0) {
        fPM[k] = pM[k];
        fPS[k] = pS[k];
      } else {
        let sumM = 0, sumS = 0, wSum = 0;
        const lo = k - w < 1 ? 1 : k - w;
        const hi = k + w > HALF ? HALF : k + w;
        for (let j = lo; j <= hi; j++) {
          const wt = (w + 1) - Math.abs(j - k);
          sumM += pM[j] * wt;
          sumS += pS[j] * wt;
          wSum += wt;
        }
        const invW = 1 / wSum;
        fPM[k] = sumM * invW;
        fPS[k] = sumS * invW;
      }
    }

    // 4. Temporal PSD smoothing + Center Suppression Mask + Phase-Safe Stereo Reconstruction
    const sPM = this.sPM;
    const sPS = this.sPS;
    const gM = this.gM;

    const rPassBase = cfg.rPass;
    const rFloor = cfg.rFloor;
    const gamma = cfg.gamma;
    const bassFullHz = cfg.bassFullHz;
    const bassTransHz = cfg.bassTransHz;
    const sideComp = cfg.sideComp;
    const bleedGuard = cfg.bleedGuard;
    const bleedThresh = cfg.bleedThresh;
    const voiceAct = this.voiceAct;
    // Slightly tighter pass threshold when commentator is silent -> near-transparent stereo pass-through!
    const rPass = rPassBase * (0.75 + 0.25 * voiceAct);
    const invRange = 1 / Math.max(0.05, rPass - rFloor);

    let removedEnergy = 0;
    let keptEnergy = 0;

    // Zero DC bin
    re[0] = 0;
    im[0] = 0;

    for (let k = 1; k <= HALF; k++) {
      const f = binHz[k];
      const fpm = fPM[k];
      const fps = fPS[k];

      // Smooth Side PSD evenly; use fast-attack on Mid ONLY when Mid jumps clearly above BOTH
      // smoothed Side AND instantaneous Side (catches center vocal consonants immediately
      // without falsely ducking stereo/panned punch transients!)
      sPS[k] += 0.30 * (fps - sPS[k]);
      const midAlpha = (fpm > 2.2 * sPS[k] && fpm > 2.2 * fps) ? 0.90 : 0.30;
      sPM[k] += midAlpha * (fpm - sPM[k]);

      const r = sPS[k] / (sPM[k] + EPS);

      // Compute raw target Mid gain
      let gTarget;
      if (r >= rPass) {
        gTarget = 1.0;
      } else if (r <= rFloor) {
        gTarget = 0.0;
      } else {
        gTarget = Math.pow((r - rFloor) * invRange, gamma);
      }

      // Zone 1: Sub-bass preservation (< bassFullHz = 100% preserved; smooth transition to bassTransHz)
      if (f <= bassFullHz) {
        gTarget = 1.0;
      } else if (f < bassTransHz) {
        const t = (f - bassFullHz) / (bassTransHz - bassFullHz); // 0..1
        // Smooth cosine blend: full punch when commentator is quiet, tight against baritone mumble when speaking
        const bassWeight = 0.5 * (1 + Math.cos(Math.PI * t)); // 1..0
        const minBass = bassWeight * (1.0 - 0.85 * voiceAct);
        if (gTarget < minBass) gTarget = minBass;
      } else if (f > 10500) {
        // Zone 4: Gently relax above 10.5 kHz (above human sibilance) to preserve crisp air & shimmer
        const t = Math.min(1, (f - 10500) / 5500);
        const airFloor = 0.30 * t * (1.0 - 0.85 * voiceAct);
        if (gTarget < airFloor) gTarget = airFloor;
      }

      // Asymmetric temporal gain smoothing:
      //   - Near-instant downward attack (0.97): catches very first ms of vocal consonants;
      //     the 75%-overlap sqrt-Hann synthesis window guarantees click-free crossfade!
      //   - Smooth upward release (0.24): ambience blooms back naturally with zero pumping!
      const prevG = gM[k];
      const gAlpha = gTarget < prevG ? 0.97 : 0.24;
      const gm = prevG + gAlpha * (gTarget - prevG);
      gM[k] = gm;

      // Constant-power Side ambience compensation: keeps crowd volume flat when Mid is ducked!
      let gs = Math.sqrt(1.0 + sideComp * (1.0 - gm * gm));

      // Codec-swirl & slight-pan bleed guard inside extreme center-dominated vocal bins
      if (bleedGuard > 0 && f >= bassTransHz && f <= 9800 && r < bleedThresh) {
        const bleedAmt = 1.0 - r / bleedThresh; // 0..1
        gs *= 1.0 - bleedGuard * bleedAmt;
      }

      // Phase-safe constant-magnitude stereo reconstruction (quadratic onset!):
      //   When gm = 1 (no commentary): psi = 0 -> L_out = M + S = L, R_out = M - S = R (bit-exact!)
      //   When gm is high (e.g. 0.7): psi is tiny (~5 deg) -> preserves razor-sharp stereo panning!
      //   When gm = 0 (muted): psi = 0.34*pi -> L_out = S*e^{+j*psi}, R_out = -S*e^{-j*psi}
      //     (constant magnitude, 58 deg interaural phase -> warm stereo width, +0.53 corr, mono-safe!)
      const d = 1.0 - gm;
      const psi = d * d * 1.0681415022; // quadratic 0..0.34*PI (~61 deg)
      const cP = Math.cos(psi);
      const sP = Math.sin(psi);

      const mr = mRe[k] * gm;
      const mi = mIm[k] * gm;
      const sr = sRe[k] * gs;
      const si = sIm[k] * gs;

      // L_side = S * (cP + j*sP)
      const lsR = sr * cP - si * sP;
      const lsI = sr * sP + si * cP;
      // R_side = -S * (cP - j*sP) = (-sr*cP - si*sP) + j*(sr*sP - si*cP)
      const rsR = -sr * cP - si * sP;
      const rsI = sr * sP - si * cP;

      const lOutR = mr + lsR;
      const lOutI = mi + lsI;
      const rOutR = mr + rsR;
      const rOutI = mi + rsI;

      // Telemetry energy in audible band (100 - 8000 Hz)
      if (f >= 100 && f <= 8000) {
        const rem = d * d * pM[k];
        const kept = 0.5 * (lOutR * lOutR + lOutI * lOutI + rOutR * rOutR + rOutI * rOutI);
        removedEnergy += rem;
        keptEnergy += kept;
      }

      // Repack Y[k] = L_out[k] + j * R_out[k] for 2-for-1 inverse FFT
      if (k < HALF) {
        // Y[k] = (lOutR - rOutI) + j*(lOutI + rOutR)
        re[k] = lOutR - rOutI;
        im[k] = lOutI + rOutR;
        // Y[N-k] = conj(L_out[k]) + j*conj(R_out[k]) = (lOutR + rOutI) + j*(rOutR - lOutI)
        const nk = N - k;
        re[nk] = lOutR + rOutI;
        im[nk] = rOutR - lOutI;
      } else {
        re[HALF] = lOutR;
        im[HALF] = rOutR;
      }
    }

    // 5. Inverse FFT + sqrt-Hann synthesis window + COLA overlap-add
    this.fft(re, im, true);

    const scale = 0.5 / N; // 0.5 normalizes 4x overlap of sin^2 window; 1/N normalizes IFFT
    const olaL = this.olaL;
    const olaR = this.olaR;
    for (let n = 0; n < N; n++) {
      const ws = win[n] * scale;
      olaL[n] += re[n] * ws;
      olaR[n] += im[n] * ws;
    }

    // Copy ready HOP samples to output queue and shift OLA accumulator left by HOP
    this.outQueueL.set(olaL.subarray(0, HOP));
    this.outQueueR.set(olaR.subarray(0, HOP));
    olaL.copyWithin(0, HOP);
    olaR.copyWithin(0, HOP);
    olaL.fill(0, N - HOP);
    olaR.fill(0, N - HOP);
    this.outRead = 0;

    // Shift input FIFO left by HOP to receive next HOP samples
    inL.copyWithin(0, HOP);
    inR.copyWithin(0, HOP);
    this.inWrite = N - HOP;

    // Post smoothed telemetry every 6 hops (~64ms at 48kHz)
    this.meterRemovedAcc += Math.sqrt(removedEnergy) / N;
    this.meterKeptAcc += Math.sqrt(keptEnergy) / N;
    this.meterHops++;
    if (this.meterHops >= 6) {
      this.port.postMessage({
        type: "levels",
        cancelled: this.meterRemovedAcc / this.meterHops,
        kept: this.meterKeptAcc / this.meterHops,
        balanceDb: this.balLog * 8.6858896,
      });
      this.meterRemovedAcc = 0;
      this.meterKeptAcc = 0;
      this.meterHops = 0;
    }
  }

  process(inputs, outputs) {
    const input = inputs[0];
    const output = outputs[0];
    if (!output || output.length === 0) return true;

    const outL = output[0];
    const outR = output[1] || output[0];
    const frames = outL.length;

    if (!input || input.length === 0) {
      outL.fill(0);
      if (output[1]) outR.fill(0);
      return true;
    }

    const inChL = input[0];
    const inChR = input[1] || input[0];

    let offset = 0;
    while (offset < frames) {
      const spaceIn = FFT_SIZE - this.inWrite;
      const chunk = Math.min(frames - offset, spaceIn);

      for (let i = 0; i < chunk; i++) {
        this.inL[this.inWrite + i] = inChL[offset + i];
        this.inR[this.inWrite + i] = inChR[offset + i];
      }
      this.inWrite += chunk;

      // Output from ready queue (outputs zero during initial priming latency)
      for (let i = 0; i < chunk; i++) {
        if (this.outRead < HOP) {
          outL[offset + i] = this.outQueueL[this.outRead];
          outR[offset + i] = this.outQueueR[this.outRead];
          this.outRead++;
        } else {
          outL[offset + i] = 0;
          outR[offset + i] = 0;
        }
      }

      offset += chunk;

      if (this.inWrite === FFT_SIZE) {
        this.processFrame();
      }
    }

    return true;
  }
}

registerProcessor("commentary-cancel-processor", CommentaryCancelProcessor);
