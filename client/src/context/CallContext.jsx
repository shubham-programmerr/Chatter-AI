import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from './AuthContext';
import useSocket from '../hooks/useSocket';
import {
  startIncomingRingtone,
  startOutgoingRingback,
  unlockCallAudioPlayback
} from '../utils/ringtone';
import { createMixedCallRecorder, unlockCallMixAudioContext } from '../utils/callRecorder';
import { normalizeAudioMime } from '../utils/voiceUpload';
import {
  isNativeCallAudioSupported,
  startNativeCallAudio,
  setNativeSpeakerOn,
  resetNativeCallAudio
} from '../utils/nativeCallAudio';
import { getDmPrefsForRoom, setDmPrefsForRoom } from '../utils/dmNotificationPrefs';
import {
  consumePendingNativeCallIntent,
  isNativeNotificationsSupported,
  startNativeIncomingCallRingtone,
  stopNativeIncomingCallRingtone,
  startNativeOutgoingRingback,
  stopNativeOutgoingRingback
} from '../utils/nativeNotifications';

const API_URL = (process.env.REACT_APP_API_URL || 'http://localhost:5000/api').replace(
  'localhost',
  typeof window !== 'undefined' && window.location.hostname !== 'localhost'
    ? window.location.hostname
    : 'localhost'
);

const CallContext = createContext(null);

const DEFAULT_CALL_RING_TIMEOUT_MS = 30000;

const IDLE_CALL_STATE = {
  status: 'idle', // 'idle' | 'outgoing' | 'incoming' | 'connecting' | 'connected'
  direction: null, // 'outgoing' | 'incoming' | null
  callId: '',
  dmRoomId: '',
  peer: null
};

const buildIceServers = () => {
  const servers = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' }
  ];

  const turnUrl = process.env.REACT_APP_TURN_URL;
  if (turnUrl) {
    const turnConfig = { urls: turnUrl };
    if (process.env.REACT_APP_TURN_USERNAME) {
      turnConfig.username = process.env.REACT_APP_TURN_USERNAME;
    }
    if (process.env.REACT_APP_TURN_CREDENTIAL) {
      turnConfig.credential = process.env.REACT_APP_TURN_CREDENTIAL;
    }
    servers.push(turnConfig);
  }

  return servers;
};

const getMicErrorMessage = (err) => {
  const name = err?.name || '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'Microphone permission denied. Please allow mic access to make voice calls.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No microphone was detected on this device.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Your microphone is already in use by another application.';
  }
  return err?.message || 'Could not access microphone for voice call.';
};

const supportsElementSetSinkId = () => {
  if (typeof window === 'undefined' || typeof HTMLMediaElement === 'undefined') return false;
  return typeof HTMLMediaElement.prototype?.setSinkId === 'function';
};

const classifyAudioOutputs = (devices = []) => {
  const outputs = (devices || []).filter((d) => d && d.kind === 'audiooutput' && d.deviceId);
  const physicalOutputs = outputs.filter(
    (d) => d.deviceId !== 'default' && d.deviceId !== 'communications'
  );
  const speakerDev = outputs.find((d) => /speaker|loud/i.test(d.label || ''));
  const earpieceDev = outputs.find((d) => /earpiece|handset|receiver|phone/i.test(d.label || ''));
  const headsetDev = outputs.find((d) =>
    /headphone|headset|bluetooth|earphone|airpods|buds/i.test(d.label || '')
  );
  const physicalGroups = new Set(
    physicalOutputs.map((d) => d.groupId || d.deviceId).filter(Boolean)
  );
  const hasMultipleSinks =
    physicalOutputs.length > 1 ||
    physicalGroups.size > 1 ||
    Boolean(earpieceDev || headsetDev);

  return {
    outputs,
    physicalOutputs,
    speakerDev,
    earpieceDev,
    headsetDev,
    hasMultipleSinks
  };
};

const getUnsupportedAudioNotice = () => {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) {
    return 'Mobile browsers cannot switch to the phone earpiece — use earphones/Bluetooth or a native app wrapper.';
  }
  return 'No separate earpiece or headset output detected — connect earphones/Bluetooth or change output in your device settings.';
};

const getDefaultSpeakerOn = () => !isNativeCallAudioSupported();

const DEFAULT_CALL_CONTEXT = {
  callState: IDLE_CALL_STATE,
  elapsedSec: 0,
  isMuted: false,
  isSpeakerOn: true,
  canSwitchAudioOutput: false,
  peerMuted: false,
  isAudioBlocked: false,
  callNotice: '',
  remoteAudioRef: { current: null },
  startCall: async () => ({ ok: false, error: 'Call provider unavailable' }),
  acceptCall: async () => {},
  declineCall: () => {},
  endCall: () => {},
  toggleMute: () => {},
  toggleSpeaker: async () => {},
  retryRemoteAudioPlayback: async () => {},
  dismissNotice: () => {}
};

export const useCall = () => {
  const ctx = useContext(CallContext);
  return ctx || DEFAULT_CALL_CONTEXT;
};

export const CallProvider = ({ children }) => {
  const { token, user, isAuthenticated } = useAuth();
  const { socket, isConnected } = useSocket(isAuthenticated ? token : null);

  const [callState, setCallState] = useState(IDLE_CALL_STATE);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [isMuted, setIsMuted] = useState(false);
  const [isSpeakerOn, setIsSpeakerOn] = useState(() => getDefaultSpeakerOn());
  const [canSwitchAudioOutput, setCanSwitchAudioOutput] = useState(() => isNativeCallAudioSupported());
  const [peerMuted, setPeerMuted] = useState(false);
  const [isAudioBlocked, setIsAudioBlocked] = useState(false);
  const [callNotice, setCallNotice] = useState('');

  const callStateRef = useRef(IDLE_CALL_STATE);
  const userIdRef = useRef(user?._id || '');
  const isSpeakerOnRef = useRef(getDefaultSpeakerOn());
  const hasExplicitAudioChoiceRef = useRef(false);
  const nativeRouteTimersRef = useRef([]);
  const socketRef = useRef(socket);
  const pcRef = useRef(null);
  const localStreamRef = useRef(null);
  const remoteStreamRef = useRef(null);
  const remoteAudioRef = useRef(null);
  const pendingIceRef = useRef([]);
  const stopToneRef = useRef(null);
  const disconnectGraceTimerRef = useRef(null);
  const connectedAtRef = useRef(null);
  const timerIntervalRef = useRef(null);
  const ringSafetyTimerRef = useRef(null);
  const pendingCallIntentRef = useRef(null);
  const inFlightIntentReadRef = useRef(null);
  const acceptingCallIdRef = useRef('');
  const dismissedCallIdsRef = useRef(new Map());
  const declineFallbackTimersRef = useRef(new Map());
  const noticeTimerRef = useRef(null);
  const recorderRef = useRef(null);
  const tokenRef = useRef(token);

  socketRef.current = socket;
  tokenRef.current = token;
  userIdRef.current = user?._id || '';

  const markCallDismissed = useCallback((callId) => {
    const cleanId = callId ? String(callId).trim() : '';
    if (!cleanId) return;
    const now = Date.now();
    for (const [key, ts] of dismissedCallIdsRef.current.entries()) {
      if (now - ts > 120000) {
        dismissedCallIdsRef.current.delete(key);
      }
    }
    dismissedCallIdsRef.current.set(cleanId, now);
  }, []);

  const isCallDismissed = useCallback((callId) => {
    const cleanId = callId ? String(callId).trim() : '';
    if (!cleanId) return false;
    const ts = dismissedCallIdsRef.current.get(cleanId);
    if (!ts) return false;
    if (Date.now() - ts > 120000) {
      dismissedCallIdsRef.current.delete(cleanId);
      return false;
    }
    return true;
  }, []);

  const clearDeclineFallbackTimer = useCallback((callId) => {
    const cleanId = callId ? String(callId).trim() : '';
    if (!cleanId) return;
    const timer = declineFallbackTimersRef.current.get(cleanId);
    if (timer) {
      clearTimeout(timer);
      declineFallbackTimersRef.current.delete(cleanId);
    }
  }, []);

  const sendHttpCallDecline = useCallback((callId) => {
    const cleanId = callId ? String(callId).trim() : '';
    const authToken = tokenRef.current;
    if (!cleanId || !authToken || typeof fetch !== 'function') return;
    try {
      fetch(`${API_URL}/calls/${encodeURIComponent(cleanId)}/decline`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${authToken}`,
          'Content-Type': 'application/json'
        },
        body: '{}'
      }).catch(() => {});
    } catch {
      // Ignore decline HTTP fallback errors
    }
  }, []);

  const updateCallState = useCallback((nextState) => {
    const resolved = typeof nextState === 'function' ? nextState(callStateRef.current) : nextState;
    callStateRef.current = resolved;
    setCallState(resolved);
  }, []);

  const showNotice = useCallback((text) => {
    if (!text) return;
    setCallNotice(text);
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => {
      setCallNotice('');
      noticeTimerRef.current = null;
    }, 4500);
  }, []);

  const dismissNotice = useCallback(() => {
    if (noticeTimerRef.current) {
      clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = null;
    }
    setCallNotice('');
  }, []);

  const stopActiveTone = useCallback((callId = '', { forceStop = true } = {}) => {
    if (stopToneRef.current) {
      try {
        stopToneRef.current();
      } catch {
        // Ignore tone stop error
      }
      stopToneRef.current = null;
    }
    if (isNativeNotificationsSupported()) {
      stopNativeIncomingCallRingtone(callId, { forceStop }).catch(() => {});
      stopNativeOutgoingRingback().catch(() => {});
    }
  }, []);

  const startConnectedTimer = useCallback(() => {
    if (ringSafetyTimerRef.current) {
      clearTimeout(ringSafetyTimerRef.current);
      ringSafetyTimerRef.current = null;
    }
    if (!connectedAtRef.current) {
      connectedAtRef.current = Date.now();
    }
    if (timerIntervalRef.current) return;
    timerIntervalRef.current = setInterval(() => {
      if (!connectedAtRef.current) return;
      setElapsedSec(Math.max(0, Math.floor((Date.now() - connectedAtRef.current) / 1000)));
    }, 500);
  }, []);

  const uploadRecordedAudio = useCallback(({ result, callId, dmRoomId, durationSec, authToken }) => {
    if (!result?.blob || result.blob.size === 0 || !callId || !dmRoomId || !authToken) return;
    const mimeType = normalizeAudioMime(result.mimeType || result.blob.type || 'audio/webm');
    try {
      fetch(`${API_URL}/calls/recordings`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${authToken}`,
          'Content-Type': mimeType,
          'x-recording-mime': mimeType,
          'x-call-id': String(callId),
          'x-dm-room-id': String(dmRoomId),
          'x-call-duration': String(Math.max(0, Math.round(durationSec || 0)))
        },
        body: result.blob
      }).catch(() => {});
    } catch {
      // Ignore background recording upload failures
    }
  }, []);

  const cleanupCallResources = useCallback(() => {
    const activeSnapshot = callStateRef.current;
    stopActiveTone(activeSnapshot.callId || '', { forceStop: true });

    const wasConnectedCall = Boolean(connectedAtRef.current);
    const computedDuration = wasConnectedCall
      ? Math.max(0, Math.round((Date.now() - connectedAtRef.current) / 1000))
      : 0;
    const activeRecorder = recorderRef.current;
    recorderRef.current = null;
    const authTokenSnapshot = tokenRef.current;

    if (disconnectGraceTimerRef.current) {
      clearTimeout(disconnectGraceTimerRef.current);
      disconnectGraceTimerRef.current = null;
    }

    if (ringSafetyTimerRef.current) {
      clearTimeout(ringSafetyTimerRef.current);
      ringSafetyTimerRef.current = null;
    }

    if (timerIntervalRef.current) {
      clearInterval(timerIntervalRef.current);
      timerIntervalRef.current = null;
    }
    connectedAtRef.current = null;
    acceptingCallIdRef.current = '';
    pendingIceRef.current = [];

    const oldPc = pcRef.current;
    pcRef.current = null;
    const oldLocalStream = localStreamRef.current;
    localStreamRef.current = null;
    const oldRemoteStream = remoteStreamRef.current;
    remoteStreamRef.current = null;

    if (remoteAudioRef.current) {
      try {
        remoteAudioRef.current.pause();
        remoteAudioRef.current.srcObject = null;
      } catch {
        // Ignore audio element reset error
      }
    }

    const releaseMediaHandles = () => {
      if (oldPc) {
        try {
          oldPc.onicecandidate = null;
          oldPc.ontrack = null;
          oldPc.onconnectionstatechange = null;
          oldPc.oniceconnectionstatechange = null;
          oldPc.close();
        } catch {
          // Ignore RTCPeerConnection close errors
        }
      }

      if (oldLocalStream) {
        try {
          oldLocalStream.getTracks().forEach((track) => track.stop());
        } catch {
          // Ignore track stop errors
        }
      }

      if (oldRemoteStream) {
        try {
          oldRemoteStream.getTracks().forEach((track) => track.stop());
        } catch {
          // Ignore track stop errors
        }
      }
    };

    if (activeRecorder) {
      let finalized = false;
      const safetyReleaseTimer = setTimeout(() => {
        if (!finalized) {
          finalized = true;
          releaseMediaHandles();
        }
      }, 1500);

      activeRecorder
        .stopAndFinalize()
        .then((recorded) => {
          if (wasConnectedCall && recorded) {
            uploadRecordedAudio({
              result: recorded,
              callId: activeSnapshot.callId,
              dmRoomId: activeSnapshot.dmRoomId,
              durationSec: computedDuration,
              authToken: authTokenSnapshot
            });
          }
        })
        .catch(() => {})
        .finally(() => {
          clearTimeout(safetyReleaseTimer);
          if (!finalized) {
            finalized = true;
            releaseMediaHandles();
          }
        });
    } else {
      releaseMediaHandles();
    }

    const defaultSpeaker = getDefaultSpeakerOn();
    nativeRouteTimersRef.current.forEach((t) => clearTimeout(t));
    nativeRouteTimersRef.current = [];
    resetNativeCallAudio().catch(() => {});

    setElapsedSec(0);
    setIsMuted(false);
    isSpeakerOnRef.current = defaultSpeaker;
    hasExplicitAudioChoiceRef.current = false;
    setIsSpeakerOn(defaultSpeaker);
    setPeerMuted(false);
    setIsAudioBlocked(false);
    updateCallState(IDLE_CALL_STATE);
  }, [stopActiveTone, updateCallState, uploadRecordedAudio]);

  const clearNativeRouteTimers = useCallback(() => {
    nativeRouteTimersRef.current.forEach((t) => clearTimeout(t));
    nativeRouteTimersRef.current = [];
  }, []);

  const enforceNativeRoute = useCallback(() => {
    if (!isNativeCallAudioSupported()) return;
    clearNativeRouteTimers();
    setNativeSpeakerOn(isSpeakerOnRef.current).catch(() => {});
    [350, 1100].forEach((delayMs) => {
      const timerId = setTimeout(() => {
        if (callStateRef.current.status !== 'idle') {
          setNativeSpeakerOn(isSpeakerOnRef.current).catch(() => {});
        }
      }, delayMs);
      nativeRouteTimersRef.current.push(timerId);
    });
  }, [clearNativeRouteTimers]);

  const detectAudioOutputSupport = useCallback(async () => {
    if (isNativeCallAudioSupported()) {
      setCanSwitchAudioOutput(true);
      return true;
    }

    const audioEl = remoteAudioRef.current;
    const hasSetSinkId = audioEl
      ? typeof audioEl.setSinkId === 'function'
      : supportsElementSetSinkId();
    const hasSelectOutput =
      typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.selectAudioOutput === 'function';

    if (!hasSetSinkId) {
      setCanSwitchAudioOutput(false);
      return false;
    }

    if (typeof navigator !== 'undefined' && navigator.mediaDevices?.enumerateDevices) {
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const { hasMultipleSinks } = classifyAudioOutputs(devices);
        const supported = hasMultipleSinks || hasSelectOutput;
        setCanSwitchAudioOutput(supported);
        return supported;
      } catch {
        // Fallback to prompt-selection availability below
      }
    }

    setCanSwitchAudioOutput(hasSelectOutput);
    return hasSelectOutput;
  }, []);

  const applyAudioOutputSink = useCallback(async (audioEl, preferSpeaker) => {
    if (!audioEl || typeof audioEl.setSinkId !== 'function') {
      setCanSwitchAudioOutput(false);
      return { routed: false, reason: 'unsupported' };
    }
    try {
      if (typeof navigator !== 'undefined' && navigator.mediaDevices?.enumerateDevices) {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const {
          outputs,
          physicalOutputs,
          speakerDev,
          earpieceDev,
          headsetDev,
          hasMultipleSinks
        } = classifyAudioOutputs(devices);
        const hasSelectOutput = typeof navigator.mediaDevices?.selectAudioOutput === 'function';
        setCanSwitchAudioOutput(hasMultipleSinks || hasSelectOutput);

        if (!hasMultipleSinks) {
          return { routed: false, reason: 'single_sink' };
        }

        let targetSinkId = '';
        if (preferSpeaker) {
          if (speakerDev) {
            targetSinkId = speakerDev.deviceId;
          } else {
            const nonHeadset =
              physicalOutputs.find(
                (d) => d.deviceId !== earpieceDev?.deviceId && d.deviceId !== headsetDev?.deviceId
              ) || outputs.find((d) => d.deviceId === 'default');
            targetSinkId = nonHeadset?.deviceId || '';
          }
        } else {
          const phoneDev =
            earpieceDev ||
            headsetDev ||
            (speakerDev
              ? physicalOutputs.find((d) => d.deviceId !== speakerDev.deviceId) ||
                outputs.find((d) => d.deviceId === 'default' && d.deviceId !== speakerDev.deviceId)
              : null) ||
            physicalOutputs.find((d) => d.deviceId !== 'default');
          targetSinkId = phoneDev?.deviceId || '';
        }

        if (targetSinkId) {
          await audioEl.setSinkId(targetSinkId);
          return { routed: true, sinkId: targetSinkId };
        }
      }
      return { routed: false, reason: 'single_sink' };
    } catch (err) {
      return { routed: false, reason: err?.name || 'error' };
    }
  }, []);

  const acquireMicrophone = useCallback(async () => {
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function' ||
      typeof window === 'undefined' ||
      typeof window.RTCPeerConnection !== 'function'
    ) {
      throw new Error('Voice calls are not supported in this browser or require HTTPS.');
    }

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      },
      video: false
    });
    detectAudioOutputSupport().catch(() => {});
    return stream;
  }, [detectAudioOutputSupport]);

  const syncAudioOutputRoute = useCallback(
    async (audioEl) => {
      if (isNativeCallAudioSupported()) {
        enforceNativeRoute();
        return;
      }
      if (hasExplicitAudioChoiceRef.current || !isSpeakerOnRef.current) {
        await applyAudioOutputSink(audioEl, isSpeakerOnRef.current).catch(() => {});
      } else {
        detectAudioOutputSupport().catch(() => {});
      }
    },
    [applyAudioOutputSink, detectAudioOutputSupport, enforceNativeRoute]
  );

  const attachRemoteStream = useCallback((stream) => {
    remoteStreamRef.current = stream;
    const audioEl = remoteAudioRef.current;
    if (!audioEl) return;

    audioEl.srcObject = stream;
    audioEl.muted = false;
    syncAudioOutputRoute(audioEl).catch(() => {});
    const playPromise = audioEl.play();
    if (playPromise && typeof playPromise.then === 'function') {
      playPromise
        .then(() => setIsAudioBlocked(false))
        .catch(() => setIsAudioBlocked(true));
    }
  }, [syncAudioOutputRoute]);

  const retryRemoteAudioPlayback = useCallback(async () => {
    await unlockCallAudioPlayback(remoteAudioRef.current, { unlockTone: false });
    const audioEl = remoteAudioRef.current;
    if (audioEl && remoteStreamRef.current) {
      try {
        audioEl.srcObject = remoteStreamRef.current;
        audioEl.muted = false;
        await syncAudioOutputRoute(audioEl);
        await audioEl.play();
        setIsAudioBlocked(false);
      } catch {
        setIsAudioBlocked(true);
      }
    }
  }, [syncAudioOutputRoute]);

  const setupPeerConnection = useCallback(
    ({ callId, localStream }) => {
      const pc = new window.RTCPeerConnection({ iceServers: buildIceServers() });
      pcRef.current = pc;
      if (!recorderRef.current) {
        recorderRef.current = createMixedCallRecorder({ localStream });
      }

      localStream.getTracks().forEach((track) => {
        pc.addTrack(track, localStream);
      });

      pc.onicecandidate = (event) => {
        if (!event.candidate) return;
        const active = callStateRef.current;
        if (active.callId !== callId) return;
        socketRef.current?.emit('call:ice-candidate', {
          callId,
          candidate: event.candidate
        });
      };

      pc.ontrack = (event) => {
        const stream =
          event.streams && event.streams[0]
            ? event.streams[0]
            : new window.MediaStream([event.track]);
        attachRemoteStream(stream);
        recorderRef.current?.attachRemoteStream?.(stream);
      };

      const handleConnectivityState = () => {
        const active = callStateRef.current;
        if (active.callId !== callId) return;

        const connState = pc.connectionState || pc.iceConnectionState;
        if (connState === 'connected' || connState === 'completed') {
          if (disconnectGraceTimerRef.current) {
            clearTimeout(disconnectGraceTimerRef.current);
            disconnectGraceTimerRef.current = null;
          }
          stopActiveTone();
          startConnectedTimer();
          if (active.status !== 'connected') {
            updateCallState({ ...active, status: 'connected' });
          }
          return;
        }

        if (connState === 'disconnected') {
          if (!disconnectGraceTimerRef.current) {
            disconnectGraceTimerRef.current = setTimeout(() => {
              disconnectGraceTimerRef.current = null;
              if (callStateRef.current.callId === callId) {
                socketRef.current?.emit('call:end', { callId, reason: 'failed' });
                cleanupCallResources();
                showNotice('Call connection dropped.');
              }
            }, 8000);
          }
          return;
        }

        if (connState === 'failed') {
          socketRef.current?.emit('call:end', { callId, reason: 'failed' });
          cleanupCallResources();
          showNotice('Call connection lost. Please try again.');
        }
      };

      pc.onconnectionstatechange = handleConnectivityState;
      pc.oniceconnectionstatechange = handleConnectivityState;
      return pc;
    },
    [attachRemoteStream, cleanupCallResources, showNotice, startConnectedTimer, stopActiveTone, updateCallState]
  );

  const drainPendingIceCandidates = useCallback(async (pc) => {
    const queued = pendingIceRef.current;
    if (!queued.length) return;
    pendingIceRef.current = [];

    for (const candidate of queued) {
      try {
        await pc.addIceCandidate(new window.RTCIceCandidate(candidate));
      } catch {
        // Ignore stale ICE candidates during teardown
      }
    }
  }, []);

  const scheduleRingSafetyTimeout = useCallback(
    ({ callId, timeoutMs, direction, peer }) => {
      if (ringSafetyTimerRef.current) {
        clearTimeout(ringSafetyTimerRef.current);
        ringSafetyTimerRef.current = null;
      }
      const baseMs = Number(timeoutMs);
      const waitMs =
        (Number.isFinite(baseMs) && baseMs > 0
          ? Math.min(Math.max(baseMs, 300), 60000)
          : DEFAULT_CALL_RING_TIMEOUT_MS) + 1000;

      ringSafetyTimerRef.current = setTimeout(() => {
        ringSafetyTimerRef.current = null;
        const active = callStateRef.current;
        if (
          active.callId !== callId ||
          (active.status !== 'outgoing' && active.status !== 'incoming')
        ) {
          return;
        }
        const peerName = peer?.username ? `@${peer.username}` : 'Friend';
        if (active.status === 'outgoing') {
          socketRef.current?.emit('call:end', { callId, reason: 'no_answer' });
        }
        cleanupCallResources();
        showNotice(
          direction === 'outgoing'
            ? `No answer from ${peerName}.`
            : `Missed voice call from ${peerName}.`
        );
      }, waitMs);
    },
    [cleanupCallResources, showNotice]
  );

  const startCall = useCallback(
    async ({ dmRoomId, peer }) => {
      if (!user?._id || !isAuthenticated) {
        return { ok: false, error: 'Please sign in first.' };
      }
      if (callStateRef.current.status !== 'idle') {
        const msg = 'Finish your current call before starting another.';
        showNotice(msg);
        return { ok: false, error: msg };
      }
      if (!socketRef.current?.connected) {
        socketRef.current?.connect?.();
        const msg = 'Connection interrupted. Reconnecting...';
        showNotice(msg);
        return { ok: false, error: msg };
      }

      dismissNotice();
      await unlockCallAudioPlayback(remoteAudioRef.current);
      await unlockCallMixAudioContext();

      let micStream;
      try {
        micStream = await acquireMicrophone();
      } catch (err) {
        const msg = getMicErrorMessage(err);
        showNotice(msg);
        return { ok: false, error: msg };
      }

      if (!socketRef.current?.connected) {
        micStream.getTracks().forEach((t) => t.stop());
        socketRef.current?.connect?.();
        const msg = 'Connection interrupted. Reconnecting...';
        showNotice(msg);
        return { ok: false, error: msg };
      }

      return new Promise((resolve) => {
        let settled = false;
        const ackTimeout = setTimeout(() => {
          if (settled) return;
          settled = true;
          micStream.getTracks().forEach((t) => t.stop());
          const errMsg = 'Unable to reach call server. Please try again.';
          showNotice(errMsg);
          resolve({ ok: false, error: errMsg });
        }, 12000);

        socketRef.current.emit(
          'call:initiate',
          { dmRoomId, targetUserId: peer?._id },
          (ack) => {
            if (settled) return;
            settled = true;
            clearTimeout(ackTimeout);
            if (!ack?.ok || !ack?.call?.callId) {
              micStream.getTracks().forEach((t) => t.stop());
              const errMsg = ack?.error || 'Unable to place call.';
              showNotice(errMsg);
              resolve({ ok: false, error: errMsg });
              return;
            }

            localStreamRef.current = micStream;
            setIsMuted(false);
            setPeerMuted(false);
            const dmPrefs = getDmPrefsForRoom(user?._id, ack.call.dmRoomId || dmRoomId);
            const shouldRingOutgoing = dmPrefs.callRinging !== false;
            startNativeCallAudio(isSpeakerOnRef.current)
              .catch(() => {})
              .finally(() => {
                if (
                  callStateRef.current.callId === ack.call.callId &&
                  callStateRef.current.status === 'outgoing' &&
                  shouldRingOutgoing &&
                  isNativeNotificationsSupported()
                ) {
                  startNativeOutgoingRingback({ soundEnabled: true }).catch(() => {});
                }
              });
            updateCallState({
              status: 'outgoing',
              direction: 'outgoing',
              callId: ack.call.callId,
              dmRoomId: ack.call.dmRoomId || dmRoomId,
              peer: ack.call.peer || peer
            });
            stopActiveTone();
            scheduleRingSafetyTimeout({
              callId: ack.call.callId,
              timeoutMs: ack.call.ringTimeoutMs,
              direction: 'outgoing',
              peer: ack.call.peer || peer
            });
            if (!shouldRingOutgoing) {
              stopToneRef.current = () => {};
            } else if (isNativeNotificationsSupported()) {
              stopToneRef.current = () => {
                stopNativeOutgoingRingback().catch(() => {});
              };
            } else {
              stopToneRef.current = startOutgoingRingback();
            }
            resolve({ ok: true, call: ack.call });
          }
        );
      });
    },
    [acquireMicrophone, dismissNotice, isAuthenticated, scheduleRingSafetyTimeout, showNotice, stopActiveTone, updateCallState, user?._id]
  );

  const acceptCall = useCallback(async () => {
    const active = callStateRef.current;
    if ((active.status !== 'incoming' && active.status !== 'connecting') || !active.callId) return;
    if (acceptingCallIdRef.current === active.callId) return;

    const { callId, dmRoomId, peer } = active;
    acceptingCallIdRef.current = callId;
    if (pendingCallIntentRef.current?.callId === callId) {
      pendingCallIntentRef.current = null;
    }
    if (ringSafetyTimerRef.current) {
      clearTimeout(ringSafetyTimerRef.current);
      ringSafetyTimerRef.current = null;
    }
    stopActiveTone(callId);
    dismissNotice();
    updateCallState({
      status: 'connecting',
      direction: 'incoming',
      callId,
      dmRoomId,
      peer
    });
    await unlockCallAudioPlayback(remoteAudioRef.current, { unlockTone: false });
    await unlockCallMixAudioContext();

    let micStream;
    try {
      micStream = await acquireMicrophone();
    } catch (err) {
      socketRef.current?.emit('call:decline', { callId });
      cleanupCallResources();
      showNotice(getMicErrorMessage(err));
      return;
    }

    if (callStateRef.current.callId !== callId || callStateRef.current.status !== 'connecting') {
      micStream.getTracks().forEach((t) => t.stop());
      return;
    }

    if (!socketRef.current?.connected) {
      micStream.getTracks().forEach((t) => t.stop());
      socketRef.current?.connect?.();
      cleanupCallResources();
      showNotice('Connection interrupted. Please try again.');
      return;
    }

    localStreamRef.current = micStream;
    setIsMuted(false);
    setPeerMuted(false);
    await startNativeCallAudio(isSpeakerOnRef.current).catch(() => {});
    if (callStateRef.current.callId !== callId || callStateRef.current.status !== 'connecting') {
      cleanupCallResources();
      return;
    }

    const pc = setupPeerConnection({ callId, localStream: micStream });

    let settled = false;
    const acceptTimeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      if (pcRef.current === pc || callStateRef.current.callId === callId) {
        cleanupCallResources();
      } else {
        micStream.getTracks().forEach((t) => t.stop());
      }
      showNotice('Call connection timed out. Please try again.');
    }, 10000);

    socketRef.current.emit('call:accept', { callId }, (ack) => {
      if (settled) return;
      settled = true;
      clearTimeout(acceptTimeout);
      if (!ack?.ok) {
        if (pcRef.current === pc || callStateRef.current.callId === callId) {
          cleanupCallResources();
        } else {
          micStream.getTracks().forEach((t) => t.stop());
        }
        if (isNativeNotificationsSupported()) {
          stopNativeIncomingCallRingtone(callId).catch(() => {});
        }
        showNotice(ack?.error || 'Call is no longer available.');
      }
    });
  }, [acquireMicrophone, cleanupCallResources, dismissNotice, setupPeerConnection, showNotice, stopActiveTone, updateCallState]);

  const declineCall = useCallback(() => {
    const active = callStateRef.current;
    if (active.status !== 'incoming' || !active.callId) return;
    const { callId } = active;
    markCallDismissed(callId);
    if (pendingCallIntentRef.current?.callId === callId) {
      pendingCallIntentRef.current = null;
    }
    stopActiveTone(callId, { forceStop: true });
    cleanupCallResources();
    if (socketRef.current?.connected) {
      socketRef.current.emit('call:decline', { callId });
      clearDeclineFallbackTimer(callId);
      const fallbackTimer = setTimeout(() => {
        declineFallbackTimersRef.current.delete(callId);
        sendHttpCallDecline(callId);
      }, 1200);
      declineFallbackTimersRef.current.set(callId, fallbackTimer);
    } else {
      sendHttpCallDecline(callId);
    }
  }, [cleanupCallResources, clearDeclineFallbackTimer, markCallDismissed, sendHttpCallDecline, stopActiveTone]);

  const endCall = useCallback(
    (reason = 'ended') => {
      const active = callStateRef.current;
      if (active.status === 'idle' || !active.callId) return;
      const { callId } = active;
      socketRef.current?.emit('call:end', { callId, reason });
      cleanupCallResources();
    },
    [cleanupCallResources]
  );

  const toggleMute = useCallback(() => {
    const stream = localStreamRef.current;
    const active = callStateRef.current;
    if (!stream || !active.callId) return;

    const nextMuted = !isMuted;
    stream.getAudioTracks().forEach((track) => {
      track.enabled = !nextMuted;
    });
    setIsMuted(nextMuted);

    if (active.status === 'connected' || active.status === 'connecting') {
      socketRef.current?.emit('call:mute-state', {
        callId: active.callId,
        isMuted: nextMuted
      });
    }
  }, [isMuted]);

  const toggleSpeaker = useCallback(async () => {
    const nextSpeaker = !isSpeakerOnRef.current;

    if (isNativeCallAudioSupported()) {
      clearNativeRouteTimers();
      const nativeRes = await setNativeSpeakerOn(nextSpeaker);
      if (nativeRes?.handled && nativeRes?.ok) {
        hasExplicitAudioChoiceRef.current = true;
        isSpeakerOnRef.current = nextSpeaker;
        setIsSpeakerOn(nextSpeaker);
        return;
      }
    }

    const audioEl = remoteAudioRef.current;

    if (!audioEl || typeof audioEl.setSinkId !== 'function') {
      isSpeakerOnRef.current = true;
      setIsSpeakerOn(true);
      setCanSwitchAudioOutput(false);
      showNotice(getUnsupportedAudioNotice());
      return;
    }

    const result = await applyAudioOutputSink(audioEl, nextSpeaker);
    if (result?.routed) {
      hasExplicitAudioChoiceRef.current = true;
      isSpeakerOnRef.current = nextSpeaker;
      setIsSpeakerOn(nextSpeaker);
      return;
    }

    if (
      (result?.reason === 'single_sink' || result?.reason === 'unsupported') &&
      typeof navigator !== 'undefined' &&
      typeof navigator.mediaDevices?.selectAudioOutput === 'function'
    ) {
      try {
        const picked = await navigator.mediaDevices.selectAudioOutput();
        if (picked?.deviceId) {
          await audioEl.setSinkId(picked.deviceId);
          hasExplicitAudioChoiceRef.current = true;
          isSpeakerOnRef.current = nextSpeaker;
          setIsSpeakerOn(nextSpeaker);
          return;
        }
      } catch (err) {
        if (err?.name === 'NotAllowedError' || err?.name === 'AbortError') {
          return;
        }
      }
    }

    if (nextSpeaker) {
      try {
        await audioEl.setSinkId('');
      } catch {
        // Ignore reset error
      }
      hasExplicitAudioChoiceRef.current = false;
      isSpeakerOnRef.current = true;
      setIsSpeakerOn(true);
      return;
    }

    isSpeakerOnRef.current = true;
    setIsSpeakerOn(true);
    if (result?.reason === 'unsupported' || result?.reason === 'single_sink') {
      showNotice(getUnsupportedAudioNotice());
    } else {
      showNotice('Unable to switch audio output in this browser.');
    }
  }, [applyAudioOutputSink, clearNativeRouteTimers, showNotice]);

  const handleIncomingCallPayload = useCallback(
    (payload, { silent = false, autoAccepting = false } = {}) => {
      if (!payload?.callId || !payload?.caller?._id) return false;
      if (isCallDismissed(payload.callId)) return false;
      if (callStateRef.current.status !== 'idle') {
        return false;
      }

      const activeUserId = userIdRef.current;
      if (
        payload.dmRoomId &&
        (typeof payload.mutedNotifications === 'boolean' || typeof payload.callRinging === 'boolean') &&
        activeUserId
      ) {
        const current = getDmPrefsForRoom(activeUserId, payload.dmRoomId);
        setDmPrefsForRoom(activeUserId, payload.dmRoomId, {
          ...current,
          ...(typeof payload.mutedNotifications === 'boolean'
            ? { mutedNotifications: payload.mutedNotifications }
            : {}),
          ...(typeof payload.callRinging === 'boolean' ? { callRinging: payload.callRinging } : {})
        });
      }

      const matchesPendingAccept = Boolean(
        pendingCallIntentRef.current?.action === 'accept' &&
        pendingCallIntentRef.current?.callId === payload.callId
      );
      const isAutoAccepting = Boolean(autoAccepting || matchesPendingAccept);
      const localPrefs = payload.dmRoomId ? getDmPrefsForRoom(activeUserId, payload.dmRoomId) : null;
      const isMutedDm =
        typeof payload.mutedNotifications === 'boolean'
          ? payload.mutedNotifications
          : Boolean(localPrefs?.mutedNotifications);
      const effectiveSilent = Boolean(silent || isAutoAccepting);
      const shouldRingIncoming =
        !effectiveSilent &&
        (typeof payload.callRinging === 'boolean'
          ? payload.callRinging
          : localPrefs
            ? localPrefs.callRinging !== false
            : true);

      if (stopToneRef.current) {
        try {
          stopToneRef.current();
        } catch {
          // Ignore prior tone stop error
        }
        stopToneRef.current = null;
      }
      if (isNativeNotificationsSupported()) {
        stopNativeOutgoingRingback().catch(() => {});
        const prevCallId = callStateRef.current.callId;
        if (prevCallId && prevCallId !== payload.callId) {
          stopNativeIncomingCallRingtone(prevCallId).catch(() => {});
        }
        if (isAutoAccepting) {
          stopNativeIncomingCallRingtone(payload.callId).catch(() => {});
        }
      }
      setIsMuted(false);
      setPeerMuted(false);
      updateCallState({
        status: isAutoAccepting ? 'connecting' : 'incoming',
        direction: 'incoming',
        callId: payload.callId,
        dmRoomId: payload.dmRoomId || '',
        peer: payload.caller
      });

      if (isAutoAccepting) {
        return true;
      }

      if (isNativeNotificationsSupported()) {
        if (!effectiveSilent) {
          startNativeIncomingCallRingtone({
            callId: payload.callId,
            callerUsername: payload.caller.username || 'Friend',
            dmRoomId: payload.dmRoomId || '',
            soundEnabled: shouldRingIncoming,
            vibrateEnabled: shouldRingIncoming,
            showCallNotification: !isMutedDm,
            mutedNotifications: isMutedDm,
            ringTimeoutMs: payload.ringTimeoutMs || DEFAULT_CALL_RING_TIMEOUT_MS
          }).catch(() => {});
        }
        stopToneRef.current = () => {
          stopNativeIncomingCallRingtone(payload.callId, { forceStop: true }).catch(() => {});
        };
      } else {
        const stopRing = startIncomingRingtone({ silent: !shouldRingIncoming });
        let browserCallNotif = null;
        if (
          !isMutedDm &&
          shouldRingIncoming &&
          typeof window !== 'undefined' &&
          'Notification' in window &&
          window.Notification?.permission === 'granted' &&
          typeof document !== 'undefined' &&
          (document.visibilityState === 'hidden' || (typeof document.hasFocus === 'function' && !document.hasFocus()))
        ) {
          try {
            browserCallNotif = new window.Notification(
              `📞 Incoming call from @${payload.caller.username || 'Friend'}`,
              {
                body: 'Tap to answer in ChatterAI',
                tag: `chatterai-call-${payload.callId}`,
                requireInteraction: true
              }
            );
            browserCallNotif.onclick = () => {
              try {
                window.focus();
              } catch {
                // Ignore focus restriction
              }
              browserCallNotif.close();
            };
          } catch {
            // Ignore browser Notification constructor errors
          }
        }
        stopToneRef.current = () => {
          stopRing();
          if (browserCallNotif) {
            try {
              browserCallNotif.close();
            } catch {
              // Ignore close error
            }
          }
        };
      }
      scheduleRingSafetyTimeout({
        callId: payload.callId,
        timeoutMs: payload.ringTimeoutMs,
        direction: 'incoming',
        peer: payload.caller
      });
      return true;
    },
    [isCallDismissed, scheduleRingSafetyTimeout, updateCallState]
  );

  useEffect(() => {
    if (!socket) return undefined;

    const onIncoming = (payload) => {
      const shouldAutoAccept = Boolean(
        payload?.callId &&
        pendingCallIntentRef.current?.action === 'accept' &&
        pendingCallIntentRef.current?.callId === payload.callId
      );
      const accepted = handleIncomingCallPayload(payload, {
        silent: shouldAutoAccept,
        autoAccepting: shouldAutoAccept
      });
      if (accepted && shouldAutoAccept) {
        pendingCallIntentRef.current = null;
        acceptCall();
      }
    };

    const onAccepted = async (payload) => {
      const active = callStateRef.current;
      if (!payload?.callId || active.callId !== payload.callId || active.status !== 'outgoing') {
        return;
      }

      stopActiveTone();
      const localStream = localStreamRef.current;
      if (!localStream) {
        socket.emit('call:end', { callId: active.callId, reason: 'failed' });
        cleanupCallResources();
        return;
      }

      updateCallState({ ...active, status: 'connecting' });
      try {
        const pc = setupPeerConnection({ callId: active.callId, localStream });
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        socket.emit('call:offer', { callId: active.callId, sdp: offer });
      } catch (err) {
        console.error('❌ Failed creating call offer:', err);
        socket.emit('call:end', { callId: active.callId, reason: 'failed' });
        cleanupCallResources();
        showNotice('Failed to connect call audio.');
      }
    };

    const onOffer = async (payload) => {
      const active = callStateRef.current;
      const pc = pcRef.current;
      if (!payload?.callId || active.callId !== payload.callId || !pc || !payload?.sdp) {
        return;
      }

      try {
        await pc.setRemoteDescription(new window.RTCSessionDescription(payload.sdp));
        await drainPendingIceCandidates(pc);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        socket.emit('call:answer', { callId: active.callId, sdp: answer });
      } catch (err) {
        console.error('❌ Failed handling call offer:', err);
        socket.emit('call:end', { callId: active.callId, reason: 'failed' });
        cleanupCallResources();
        showNotice('Failed to establish voice connection.');
      }
    };

    const onAnswer = async (payload) => {
      const active = callStateRef.current;
      const pc = pcRef.current;
      if (!payload?.callId || active.callId !== payload.callId || !pc || !payload?.sdp) {
        return;
      }

      try {
        await pc.setRemoteDescription(new window.RTCSessionDescription(payload.sdp));
        await drainPendingIceCandidates(pc);
      } catch (err) {
        console.error('❌ Failed handling call answer:', err);
        socket.emit('call:end', { callId: active.callId, reason: 'failed' });
        cleanupCallResources();
        showNotice('Failed to complete voice connection.');
      }
    };

    const onIceCandidate = async (payload) => {
      const active = callStateRef.current;
      const pc = pcRef.current;
      if (!payload?.callId || active.callId !== payload.callId || !payload?.candidate || !pc) {
        return;
      }

      if (pc.remoteDescription && pc.remoteDescription.type) {
        try {
          await pc.addIceCandidate(new window.RTCIceCandidate(payload.candidate));
        } catch {
          // Ignore invalid candidate errors on teardown
        }
      } else {
        pendingIceRef.current.push(payload.candidate);
      }
    };

    const onHandled = (payload) => {
      if (payload?.callId) {
        markCallDismissed(payload.callId);
        clearDeclineFallbackTimer(payload.callId);
        if (pendingCallIntentRef.current?.callId === payload.callId) {
          pendingCallIntentRef.current = null;
        }
      }
      const active = callStateRef.current;
      if (payload?.callId && active.callId === payload.callId && active.status === 'incoming') {
        cleanupCallResources();
      } else if (payload?.callId && isNativeNotificationsSupported()) {
        stopNativeIncomingCallRingtone(payload.callId, { forceStop: false }).catch(() => {});
      }
    };

    const onPeerMuteState = (payload) => {
      const active = callStateRef.current;
      if (payload?.callId && active.callId === payload.callId) {
        setPeerMuted(Boolean(payload.isMuted));
      }
    };

    const onEnded = (payload) => {
      if (payload?.callId) {
        markCallDismissed(payload.callId);
        clearDeclineFallbackTimer(payload.callId);
        if (pendingCallIntentRef.current?.callId === payload.callId) {
          pendingCallIntentRef.current = null;
        }
        if (isNativeNotificationsSupported()) {
          stopNativeIncomingCallRingtone(payload.callId).catch(() => {});
        }
      }
      const active = callStateRef.current;
      if (!payload?.callId || active.callId !== payload.callId) {
        return;
      }

      const peerName = active.peer?.username ? `@${active.peer.username}` : 'Friend';
      const direction = active.direction;
      cleanupCallResources();

      if (payload.status === 'declined') {
        if (direction === 'outgoing') showNotice(`${peerName} declined the call.`);
      } else if (payload.status === 'missed') {
        showNotice(direction === 'outgoing' ? `No answer from ${peerName}.` : `Missed voice call from ${peerName}.`);
      } else if (payload.status === 'failed') {
        showNotice('Voice call disconnected.');
      }
    };

    socket.on('call:incoming', onIncoming);
    socket.on('call:accepted', onAccepted);
    socket.on('call:offer', onOffer);
    socket.on('call:answer', onAnswer);
    socket.on('call:ice-candidate', onIceCandidate);
    socket.on('call:handled', onHandled);
    socket.on('call:peer-mute-state', onPeerMuteState);
    socket.on('call:ended', onEnded);

    return () => {
      socket.off('call:incoming', onIncoming);
      socket.off('call:accepted', onAccepted);
      socket.off('call:offer', onOffer);
      socket.off('call:answer', onAnswer);
      socket.off('call:ice-candidate', onIceCandidate);
      socket.off('call:handled', onHandled);
      socket.off('call:peer-mute-state', onPeerMuteState);
      socket.off('call:ended', onEnded);
    };
  }, [
    socket,
    acceptCall,
    cleanupCallResources,
    clearDeclineFallbackTimer,
    drainPendingIceCandidates,
    handleIncomingCallPayload,
    markCallDismissed,
    setupPeerConnection,
    showNotice,
    stopActiveTone,
    updateCallState
  ]);

  const readNativeCallIntentOnce = useCallback(async () => {
    if (!isNativeNotificationsSupported()) return null;
    if (pendingCallIntentRef.current?.callId) {
      return pendingCallIntentRef.current;
    }
    if (!inFlightIntentReadRef.current) {
      inFlightIntentReadRef.current = consumePendingNativeCallIntent()
        .then((intent) => {
          if (intent?.callId) {
            pendingCallIntentRef.current = intent;
          }
          return pendingCallIntentRef.current;
        })
        .catch(() => pendingCallIntentRef.current)
        .finally(() => {
          inFlightIntentReadRef.current = null;
        });
    }
    return inFlightIntentReadRef.current;
  }, []);

  // Recover an active incoming call when launching from closed-app Android notification (Accept or Open)
  const syncPendingIncomingCall = useCallback(async () => {
    if (!isAuthenticated || !token || !socket?.connected || !isConnected) return;
    const currentStatus = callStateRef.current.status;
    if (currentStatus === 'outgoing' || currentStatus === 'connecting' || currentStatus === 'connected') {
      return;
    }

    const pendingIntent = await readNativeCallIntentOnce();
    const activeIntent = pendingIntent || pendingCallIntentRef.current;

    if (
      activeIntent?.action === 'accept' &&
      callStateRef.current.status === 'incoming' &&
      callStateRef.current.callId === activeIntent.callId
    ) {
      pendingCallIntentRef.current = null;
      await acceptCall();
      return;
    }

    if (typeof fetch !== 'function') return;

    try {
      const response = await fetch(`${API_URL}/calls/pending`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (!response.ok) return;
      const data = await response.json();
      const pendingCall = data?.call;

      if (!pendingCall?.callId) {
        const current = callStateRef.current;
        if (current.status === 'incoming') {
          const missedName = current.peer?.username || 'Friend';
          cleanupCallResources();
          showNotice(`Missed call from @${missedName}.`);
        }
        if (activeIntent?.callId) {
          pendingCallIntentRef.current = null;
          stopActiveTone(activeIntent.callId);
          if (current.status !== 'incoming') {
            showNotice(`Missed call from @${activeIntent.callerUsername || 'Friend'}.`);
          }
        }
        return;
      }

      const latestIntent = pendingCallIntentRef.current;
      const shouldAutoAccept =
        latestIntent?.action === 'accept' && latestIntent.callId === pendingCall.callId;

      if (callStateRef.current.status === 'incoming') {
        if (shouldAutoAccept && callStateRef.current.callId === pendingCall.callId) {
          pendingCallIntentRef.current = null;
          await acceptCall();
        }
        return;
      }

      if (callStateRef.current.status !== 'idle') return;
      const accepted = handleIncomingCallPayload(pendingCall, {
        silent: shouldAutoAccept,
        autoAccepting: shouldAutoAccept
      });
      if (accepted && shouldAutoAccept) {
        pendingCallIntentRef.current = null;
        await acceptCall();
      }
    } catch {
      // Ignore transient cold-start pending-call fetch error
    }
  }, [
    isAuthenticated,
    token,
    socket,
    isConnected,
    cleanupCallResources,
    handleIncomingCallPayload,
    acceptCall,
    readNativeCallIntentOnce,
    showNotice,
    stopActiveTone
  ]);

  // Pre-read cold-start native call action immediately before Socket.IO finishes connecting so call:incoming never flashes the Accept modal
  useEffect(() => {
    if (!isAuthenticated || !isNativeNotificationsSupported()) return;
    readNativeCallIntentOnce().catch(() => {});
  }, [isAuthenticated, readNativeCallIntentOnce]);

  useEffect(() => {
    syncPendingIncomingCall();
  }, [syncPendingIncomingCall]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onNativeCallIntent = (event) => {
      const detail = event?.detail?.callId ? event.detail : event;
      if (detail?.callId && detail?.action) {
        const cleanCallId = String(detail.callId);
        const cleanAction = String(detail.action);
        if (cleanAction === 'declined') {
          markCallDismissed(cleanCallId);
          clearDeclineFallbackTimer(cleanCallId);
          if (pendingCallIntentRef.current?.callId === cleanCallId) {
            pendingCallIntentRef.current = null;
          }
          stopActiveTone(cleanCallId, { forceStop: true });
          if (
            callStateRef.current.callId === cleanCallId ||
            callStateRef.current.status === 'incoming'
          ) {
            cleanupCallResources();
          }
          return;
        }
        pendingCallIntentRef.current = {
          callId: cleanCallId,
          dmRoomId: String(detail.dmRoomId || ''),
          action: cleanAction,
          callerUsername: String(detail.callerUsername || 'Friend')
        };
        if (
          cleanAction === 'accept' &&
          callStateRef.current.status === 'incoming' &&
          callStateRef.current.callId === cleanCallId
        ) {
          pendingCallIntentRef.current = null;
          acceptCall();
          return;
        }
      }
      syncPendingIncomingCall();
    };
    const onVisibilityWake = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        syncPendingIncomingCall();
      }
    };
    window.addEventListener('chatteraiCallIntent', onNativeCallIntent);
    window.addEventListener('focus', onVisibilityWake);
    window.addEventListener('online', onVisibilityWake);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityWake);
    }
    return () => {
      window.removeEventListener('chatteraiCallIntent', onNativeCallIntent);
      window.removeEventListener('focus', onVisibilityWake);
      window.removeEventListener('online', onVisibilityWake);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityWake);
      }
    };
  }, [acceptCall, cleanupCallResources, clearDeclineFallbackTimer, markCallDismissed, stopActiveTone, syncPendingIncomingCall]);

  // Clean up automatically if user logs out
  useEffect(() => {
    if (!isAuthenticated) {
      pendingCallIntentRef.current = null;
      cleanupCallResources();
    }
  }, [isAuthenticated, cleanupCallResources]);

  // Track available audio output sinks and react to headset/Bluetooth changes
  useEffect(() => {
    detectAudioOutputSupport().catch(() => {});
    const mediaDevices = typeof navigator !== 'undefined' ? navigator.mediaDevices : null;
    if (!mediaDevices || typeof mediaDevices.addEventListener !== 'function') return undefined;

    const handleDeviceChange = () => {
      detectAudioOutputSupport().catch(() => {});
    };
    mediaDevices.addEventListener('devicechange', handleDeviceChange);
    return () => {
      mediaDevices.removeEventListener('devicechange', handleDeviceChange);
    };
  }, [detectAudioOutputSupport]);

  // Cleanup on unmount
  useEffect(() => {
    const declineTimersMap = declineFallbackTimersRef.current;
    return () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
      for (const timer of declineTimersMap.values()) {
        clearTimeout(timer);
      }
      declineTimersMap.clear();
      cleanupCallResources();
    };
  }, [cleanupCallResources]);

  const value = useMemo(
    () => ({
      callState,
      elapsedSec,
      isMuted,
      isSpeakerOn,
      canSwitchAudioOutput,
      peerMuted,
      isAudioBlocked,
      callNotice,
      remoteAudioRef,
      startCall,
      acceptCall,
      declineCall,
      endCall,
      toggleMute,
      toggleSpeaker,
      retryRemoteAudioPlayback,
      dismissNotice
    }),
    [
      callState,
      elapsedSec,
      isMuted,
      isSpeakerOn,
      canSwitchAudioOutput,
      peerMuted,
      isAudioBlocked,
      callNotice,
      startCall,
      acceptCall,
      declineCall,
      endCall,
      toggleMute,
      toggleSpeaker,
      retryRemoteAudioPlayback,
      dismissNotice
    ]
  );

  return <CallContext.Provider value={value}>{children}</CallContext.Provider>;
};
