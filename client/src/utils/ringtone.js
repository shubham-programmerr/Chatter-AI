const getAudioContextCtor = () => {
  if (typeof window === 'undefined') return null;
  return window.AudioContext || window.webkitAudioContext || null;
};

let sharedToneCtx = null;

const getOrCreateAudioContext = () => {
  const Ctor = getAudioContextCtor();
  if (!Ctor) return null;
  if (!sharedToneCtx || sharedToneCtx.state === 'closed') {
    sharedToneCtx = new Ctor();
  }
  return sharedToneCtx;
};

/**
 * Release active Web Audio focus once ringing/ringback stops so WebRTC call routing is unaffected.
 */
const suspendSharedToneCtx = () => {
  if (sharedToneCtx && sharedToneCtx.state === 'running' && typeof sharedToneCtx.suspend === 'function') {
    sharedToneCtx.suspend().catch(() => {});
  }
};

const stopToneNodes = (activeNodes) => {
  activeNodes.forEach(({ osc, gain }) => {
    try {
      osc.stop();
      osc.disconnect();
      gain.disconnect();
    } catch {
      // Ignore already-stopped oscillator
    }
  });
  activeNodes.clear();
};

/**
 * Unlock Web Audio and an optional <audio> element during a direct user gesture.
 */
export const unlockCallAudioPlayback = async (audioElement = null, { unlockTone = true } = {}) => {
  if (unlockTone) {
    try {
      const ctx = getOrCreateAudioContext();
      if (ctx && ctx.state === 'suspended') {
        await ctx.resume();
      }
    } catch {
      // Ignore restricted autoplay errors before user gesture
    }
  } else {
    suspendSharedToneCtx();
  }

  if (audioElement && typeof audioElement.play === 'function') {
    try {
      audioElement.muted = false;
      if (audioElement.srcObject) {
        await audioElement.play();
      }
    } catch {
      // Will retry cleanly when remote stream track arrives
    }
  }
};

const playToneBurst = (ctx, { freqA, freqB, durationSec = 0.22, gainPeak = 0.08, delaySec = 0 }) => {
  const start = ctx.currentTime + delaySec;
  const end = start + durationSec;

  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(freqA, start);
  if (freqB && freqB !== freqA) {
    osc.frequency.setValueAtTime(freqB, start + durationSec * 0.5);
  }

  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.linearRampToValueAtTime(gainPeak, start + 0.025);
  gain.gain.exponentialRampToValueAtTime(0.0001, end);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(start);
  osc.stop(end + 0.02);
  return { osc, gain };
};

/**
 * Start a pleasant synthesized incoming ringtone (safe fallback if browser awaits user gesture).
 */
export const startIncomingRingtone = ({ silent = false } = {}) => {
  if (silent) {
    return () => {};
  }
  let stopped = false;
  let timer = null;
  const activeNodes = new Set();

  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('pointerdown', resumeOnGesture);
      window.removeEventListener('keydown', resumeOnGesture);
    }
    stopToneNodes(activeNodes);
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(0);
      }
    } catch {
      // Ignore vibration API error
    }
    suspendSharedToneCtx();
  };

  const triggerCycle = async () => {
    if (stopped) return;
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate([260, 120, 260]);
      }
    } catch {
      // Ignore vibration restriction
    }

    const ctx = getOrCreateAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        return;
      }
    }
    if (stopped || ctx.state !== 'running') return;

    const first = playToneBurst(ctx, { freqA: 523.25, freqB: 659.25, durationSec: 0.36, gainPeak: 0.16, delaySec: 0 });
    const second = playToneBurst(ctx, { freqA: 587.33, freqB: 783.99, durationSec: 0.42, gainPeak: 0.16, delaySec: 0.42 });
    activeNodes.add(first);
    activeNodes.add(second);
    setTimeout(() => {
      activeNodes.delete(first);
      activeNodes.delete(second);
    }, 1050);
  };

  const resumeOnGesture = () => {
    triggerCycle();
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('pointerdown', resumeOnGesture, { once: true });
    window.addEventListener('keydown', resumeOnGesture, { once: true });
  }

  triggerCycle();
  timer = setInterval(triggerCycle, 2100);
  return stop;
};

/**
 * Start a gentle outgoing ringback pulse until the peer answers or the call ends.
 */
export const startOutgoingRingback = ({ silent = false } = {}) => {
  if (silent) {
    return () => {};
  }
  let stopped = false;
  let timer = null;
  const activeNodes = new Set();

  const triggerCycle = async () => {
    if (stopped) return;
    const ctx = getOrCreateAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        return;
      }
    }
    if (stopped || ctx.state !== 'running') return;
    const low = playToneBurst(ctx, { freqA: 440, freqB: 440, durationSec: 0.75, gainPeak: 0.11, delaySec: 0 });
    const high = playToneBurst(ctx, { freqA: 480, freqB: 480, durationSec: 0.75, gainPeak: 0.08, delaySec: 0 });
    activeNodes.add(low);
    activeNodes.add(high);
    setTimeout(() => {
      activeNodes.delete(low);
      activeNodes.delete(high);
    }, 900);
  };

  triggerCycle();
  timer = setInterval(triggerCycle, 3000);

  return () => {
    if (stopped) return;
    stopped = true;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    stopToneNodes(activeNodes);
    suspendSharedToneCtx();
  };
};

/**
 * Play a brief two-note chime when a new DM message arrives on web.
 */
export const playDmMessageChime = async () => {
  const ctx = getOrCreateAudioContext();
  if (!ctx) return false;
  if (ctx.state === 'suspended') {
    try {
      await ctx.resume();
    } catch {
      return false;
    }
  }
  if (ctx.state !== 'running') return false;
  try {
    playToneBurst(ctx, { freqA: 698.46, freqB: 698.46, durationSec: 0.11, gainPeak: 0.08, delaySec: 0 });
    playToneBurst(ctx, { freqA: 880, freqB: 880, durationSec: 0.14, gainPeak: 0.08, delaySec: 0.11 });
    setTimeout(() => {
      suspendSharedToneCtx();
    }, 360);
    return true;
  } catch {
    return false;
  }
};

export const formatCallTimer = (totalSeconds) => {
  const safe = Number.isFinite(Number(totalSeconds)) && Number(totalSeconds) > 0
    ? Math.floor(Number(totalSeconds))
    : 0;
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
};
