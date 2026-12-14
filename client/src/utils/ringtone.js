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

const resumeToneContext = async () => {
  const ctx = getOrCreateAudioContext();
  if (!ctx) return null;
  if (ctx.state === 'suspended') {
    try {
      await ctx.resume();
    } catch {
      return null;
    }
  }
  return ctx.state === 'running' ? ctx : null;
};

const scheduleTonePartial = (ctx, activeNodes, { freq, delaySec = 0, durationSec = 0.22, gainPeak = 0.08, attackSec = 0.01, releaseSec = 0 }) => {
  const start = ctx.currentTime + delaySec;
  const end = start + Math.max(durationSec, attackSec + 0.03);

  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(freq, start);

  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.linearRampToValueAtTime(gainPeak, start + attackSec);
  if (releaseSec > 0 && durationSec > attackSec + releaseSec) {
    gain.gain.setValueAtTime(gainPeak, end - releaseSec);
    gain.gain.linearRampToValueAtTime(0.0001, end);
  } else {
    gain.gain.exponentialRampToValueAtTime(0.0001, end);
  }

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(start);
  osc.stop(end + 0.02);

  const node = { osc, gain };
  if (activeNodes) {
    activeNodes.add(node);
    setTimeout(() => {
      activeNodes.delete(node);
    }, Math.ceil((delaySec + durationSec + 0.08) * 1000));
  }
};

const scheduleBellNote = (ctx, activeNodes, { freq, delaySec = 0, durationSec = 0.42, gainPeak = 0.14 }) => {
  scheduleTonePartial(ctx, activeNodes, { freq, delaySec, durationSec, gainPeak, attackSec: 0.009 });
  scheduleTonePartial(ctx, activeNodes, {
    freq: freq * 2,
    delaySec,
    durationSec: durationSec * 0.55,
    gainPeak: gainPeak * 0.24,
    attackSec: 0.006
  });
  scheduleTonePartial(ctx, activeNodes, {
    freq: freq * 0.5,
    delaySec,
    durationSec: durationSec * 0.85,
    gainPeak: gainPeak * 0.16,
    attackSec: 0.01
  });
};

const scheduleCallingPulse = (ctx, activeNodes, { delaySec = 0, durationSec = 0.40, gainPeak = 0.075 }) => {
  const attackSec = 0.028;
  const releaseSec = 0.048;
  scheduleTonePartial(ctx, activeNodes, { freq: 400, delaySec, durationSec, gainPeak, attackSec, releaseSec });
  scheduleTonePartial(ctx, activeNodes, { freq: 450, delaySec, durationSec, gainPeak: gainPeak * 0.78, attackSec, releaseSec });
  scheduleTonePartial(ctx, activeNodes, { freq: 825, delaySec, durationSec, gainPeak: gainPeak * 0.06, attackSec, releaseSec });
};

/**
 * Start a custom polyphonic ChatterAI incoming ringtone (safe fallback if browser awaits user gesture).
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

    const ctx = await resumeToneContext();
    if (stopped || !ctx) return;

    const ringPhrase = [
      { delaySec: 0.02, freq: 587.33, durationSec: 0.42, gainPeak: 0.14 },  // D5
      { delaySec: 0.13, freq: 783.99, durationSec: 0.44, gainPeak: 0.145 }, // G5
      { delaySec: 0.24, freq: 987.77, durationSec: 0.48, gainPeak: 0.155 }, // B5
      { delaySec: 0.36, freq: 880.0, durationSec: 0.60, gainPeak: 0.145 },  // A5
      { delaySec: 0.66, freq: 587.33, durationSec: 0.42, gainPeak: 0.14 },  // D5
      { delaySec: 0.77, freq: 783.99, durationSec: 0.44, gainPeak: 0.145 }, // G5
      { delaySec: 0.88, freq: 987.77, durationSec: 0.48, gainPeak: 0.155 }, // B5
      { delaySec: 1.01, freq: 1174.66, durationSec: 0.85, gainPeak: 0.165 } // D6
    ];
    ringPhrase.forEach((note) => scheduleBellNote(ctx, activeNodes, note));
  };

  const resumeOnGesture = () => {
    triggerCycle();
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('pointerdown', resumeOnGesture, { once: true });
    window.addEventListener('keydown', resumeOnGesture, { once: true });
  }

  triggerCycle();
  timer = setInterval(triggerCycle, 3000);
  return stop;
};

/**
 * Start a clean WhatsApp-style double-pulse outgoing calling tune until the peer answers or call ends.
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
    const ctx = await resumeToneContext();
    if (stopped || !ctx) return;
    scheduleCallingPulse(ctx, activeNodes, { delaySec: 0.03, durationSec: 0.40, gainPeak: 0.075 });
    scheduleCallingPulse(ctx, activeNodes, { delaySec: 0.59, durationSec: 0.40, gainPeak: 0.075 });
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
  const ctx = await resumeToneContext();
  if (!ctx) return false;
  try {
    scheduleTonePartial(ctx, null, { freq: 698.46, delaySec: 0, durationSec: 0.11, gainPeak: 0.08, attackSec: 0.01 });
    scheduleTonePartial(ctx, null, { freq: 880, delaySec: 0.11, durationSec: 0.14, gainPeak: 0.08, attackSec: 0.01 });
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

export const formatCallHistorySummary = ({
  status = 'missed',
  durationSec = 0,
  callerId = '',
  recipientId = '',
  callerUsername = '',
  currentUserId = '',
  peerUsername = '',
  isCallerCurrentUser = null,
  isAdminView = false
} = {}) => {
  const safeStatus = status || 'missed';
  const durationLabel = formatCallTimer(durationSec);
  const myId = currentUserId ? String(currentUserId) : '';
  const callerIdStr = callerId ? String(callerId) : '';
  const recipientIdStr = recipientId ? String(recipientId) : '';
  const cleanPeer = typeof peerUsername === 'string' ? peerUsername.trim().replace(/^@+/, '') : '';
  const cleanCaller = typeof callerUsername === 'string' ? callerUsername.trim().replace(/^@+/, '') : '';

  const viewerIsParticipant = !myId
    ? isCallerCurrentUser !== null
    : callerIdStr === myId || recipientIdStr === myId || !recipientIdStr;
  const hasIdentityContext = Boolean(cleanPeer || cleanCaller || (myId && callerIdStr));

  let directionPrefix = '';
  if (hasIdentityContext) {
    if (isAdminView && myId && !viewerIsParticipant) {
      directionPrefix = cleanCaller ? `@${cleanCaller} called` : 'Voice call';
    } else {
      const iCalled = myId && callerIdStr
        ? callerIdStr === myId
        : typeof isCallerCurrentUser === 'boolean'
          ? isCallerCurrentUser
          : null;

      if (iCalled === true) {
        directionPrefix = cleanPeer ? `You called @${cleanPeer}` : 'You called';
      } else if (iCalled === false) {
        const targetName = cleanPeer || cleanCaller;
        directionPrefix = targetName ? `@${targetName} called you` : 'Incoming call';
      }
    }
  }

  if (!directionPrefix) {
    const fallbackByStatus = {
      completed: `Voice call · ${durationLabel}`,
      declined: 'Call declined',
      canceled: 'Call canceled',
      failed: 'Call failed',
      missed: 'Missed voice call'
    };
    return fallbackByStatus[safeStatus] || 'Missed voice call';
  }

  if (safeStatus === 'completed') {
    return `${directionPrefix} · ${durationLabel}`;
  }
  const statusSuffix = {
    declined: 'Declined',
    canceled: 'Canceled',
    failed: 'Failed',
    missed: directionPrefix.startsWith('You called') ? 'No answer' : 'Missed'
  };
  return `${directionPrefix} · ${statusSuffix[safeStatus] || 'Missed'}`;
};
