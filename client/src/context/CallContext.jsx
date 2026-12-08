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

const API_URL = (process.env.REACT_APP_API_URL || 'http://localhost:5000/api').replace(
  'localhost',
  typeof window !== 'undefined' && window.location.hostname !== 'localhost'
    ? window.location.hostname
    : 'localhost'
);

const CallContext = createContext(null);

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

const DEFAULT_CALL_CONTEXT = {
  callState: IDLE_CALL_STATE,
  elapsedSec: 0,
  isMuted: false,
  isSpeakerOn: false,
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
  const { socket } = useSocket(isAuthenticated ? token : null);

  const [callState, setCallState] = useState(IDLE_CALL_STATE);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [isMuted, setIsMuted] = useState(false);
  const [isSpeakerOn, setIsSpeakerOn] = useState(false);
  const [peerMuted, setPeerMuted] = useState(false);
  const [isAudioBlocked, setIsAudioBlocked] = useState(false);
  const [callNotice, setCallNotice] = useState('');

  const callStateRef = useRef(IDLE_CALL_STATE);
  const isSpeakerOnRef = useRef(false);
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
  const noticeTimerRef = useRef(null);
  const recorderRef = useRef(null);
  const tokenRef = useRef(token);

  socketRef.current = socket;
  tokenRef.current = token;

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

  const stopActiveTone = useCallback(() => {
    if (stopToneRef.current) {
      try {
        stopToneRef.current();
      } catch {
        // Ignore tone stop error
      }
      stopToneRef.current = null;
    }
  }, []);

  const startConnectedTimer = useCallback(() => {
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
    stopActiveTone();

    const activeSnapshot = callStateRef.current;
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

    if (timerIntervalRef.current) {
      clearInterval(timerIntervalRef.current);
      timerIntervalRef.current = null;
    }
    connectedAtRef.current = null;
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

    setElapsedSec(0);
    setIsMuted(false);
    isSpeakerOnRef.current = false;
    setIsSpeakerOn(false);
    setPeerMuted(false);
    setIsAudioBlocked(false);
    updateCallState(IDLE_CALL_STATE);
  }, [stopActiveTone, updateCallState, uploadRecordedAudio]);

  const applyAudioOutputSink = useCallback(async (audioEl, preferSpeaker) => {
    if (!audioEl || typeof audioEl.setSinkId !== 'function') {
      return { routed: false, reason: 'unsupported' };
    }
    try {
      let targetSinkId = '';
      let matchedHardware = false;
      if (typeof navigator !== 'undefined' && navigator.mediaDevices?.enumerateDevices) {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const outputs = (devices || []).filter((d) => d && d.kind === 'audiooutput' && d.deviceId);
        const speakerDev = outputs.find((d) => /speaker|loud/i.test(d.label || ''));
        const phoneDev =
          outputs.find((d) => /earpiece|handset|receiver|phone/i.test(d.label || '')) ||
          (speakerDev ? outputs.find((d) => d.deviceId === 'default' && d.deviceId !== speakerDev.deviceId) : null) ||
          outputs.find((d) => d.deviceId === 'default');

        if (preferSpeaker && speakerDev) {
          targetSinkId = speakerDev.deviceId;
          matchedHardware = true;
        } else if (!preferSpeaker && phoneDev) {
          targetSinkId = phoneDev.deviceId;
          matchedHardware = Boolean(speakerDev || /earpiece|handset|receiver|phone/i.test(phoneDev.label || ''));
        } else if (outputs.length > 1) {
          const nonDefault = outputs.find((d) => d.deviceId !== 'default' && d.deviceId !== 'communications');
          targetSinkId = preferSpeaker && nonDefault ? nonDefault.deviceId : 'default';
          matchedHardware = Boolean(nonDefault);
        }
      }

      if (targetSinkId) {
        await audioEl.setSinkId(targetSinkId);
        return { routed: matchedHardware, sinkId: targetSinkId };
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

    return navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      },
      video: false
    });
  }, []);

  const attachRemoteStream = useCallback((stream) => {
    remoteStreamRef.current = stream;
    const audioEl = remoteAudioRef.current;
    if (!audioEl) return;

    audioEl.srcObject = stream;
    audioEl.muted = false;
    applyAudioOutputSink(audioEl, isSpeakerOnRef.current).catch(() => {});
    const playPromise = audioEl.play();
    if (playPromise && typeof playPromise.then === 'function') {
      playPromise
        .then(() => setIsAudioBlocked(false))
        .catch(() => setIsAudioBlocked(true));
    }
  }, [applyAudioOutputSink]);

  const retryRemoteAudioPlayback = useCallback(async () => {
    await unlockCallAudioPlayback(remoteAudioRef.current);
    const audioEl = remoteAudioRef.current;
    if (audioEl && remoteStreamRef.current) {
      try {
        audioEl.srcObject = remoteStreamRef.current;
        audioEl.muted = false;
        await applyAudioOutputSink(audioEl, isSpeakerOnRef.current).catch(() => {});
        await audioEl.play();
        setIsAudioBlocked(false);
      } catch {
        setIsAudioBlocked(true);
      }
    }
  }, [applyAudioOutputSink]);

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

      return new Promise((resolve) => {
        socketRef.current.emit(
          'call:initiate',
          { dmRoomId, targetUserId: peer?._id },
          (ack) => {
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
            updateCallState({
              status: 'outgoing',
              direction: 'outgoing',
              callId: ack.call.callId,
              dmRoomId: ack.call.dmRoomId || dmRoomId,
              peer: ack.call.peer || peer
            });
            stopActiveTone();
            stopToneRef.current = startOutgoingRingback();
            resolve({ ok: true, call: ack.call });
          }
        );
      });
    },
    [acquireMicrophone, dismissNotice, isAuthenticated, showNotice, stopActiveTone, updateCallState, user?._id]
  );

  const acceptCall = useCallback(async () => {
    const active = callStateRef.current;
    if (active.status !== 'incoming' || !active.callId) return;

    const { callId, dmRoomId, peer } = active;
    stopActiveTone();
    dismissNotice();
    await unlockCallAudioPlayback(remoteAudioRef.current);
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

    localStreamRef.current = micStream;
    setIsMuted(false);
    setPeerMuted(false);
    updateCallState({
      status: 'connecting',
      direction: 'incoming',
      callId,
      dmRoomId,
      peer
    });

    const pc = setupPeerConnection({ callId, localStream: micStream });

    socketRef.current?.emit('call:accept', { callId }, (ack) => {
      if (!ack?.ok) {
        if (pcRef.current === pc) {
          cleanupCallResources();
        } else {
          micStream.getTracks().forEach((t) => t.stop());
        }
        showNotice(ack?.error || 'Call is no longer available.');
      }
    });
  }, [acquireMicrophone, cleanupCallResources, dismissNotice, setupPeerConnection, showNotice, stopActiveTone, updateCallState]);

  const declineCall = useCallback(() => {
    const active = callStateRef.current;
    if (active.status !== 'incoming' || !active.callId) return;
    const { callId } = active;
    socketRef.current?.emit('call:decline', { callId });
    cleanupCallResources();
  }, [cleanupCallResources]);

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
    isSpeakerOnRef.current = nextSpeaker;
    setIsSpeakerOn(nextSpeaker);

    const audioEl = remoteAudioRef.current;
    if (!audioEl) return;

    const result = await applyAudioOutputSink(audioEl, nextSpeaker);
    if (!result?.routed && (result?.reason === 'unsupported' || result?.reason === 'single_sink')) {
      showNotice(
        nextSpeaker
          ? 'Speaker selected (use your device audio menu if browser keeps earpiece).'
          : 'Phone earpiece selected (use your device audio menu if browser keeps speaker).'
      );
    }
  }, [applyAudioOutputSink, showNotice]);

  useEffect(() => {
    if (!socket) return undefined;

    const onIncoming = (payload) => {
      if (!payload?.callId || !payload?.caller?._id) return;
      if (callStateRef.current.status !== 'idle') {
        return;
      }

      stopActiveTone();
      setIsMuted(false);
      setPeerMuted(false);
      updateCallState({
        status: 'incoming',
        direction: 'incoming',
        callId: payload.callId,
        dmRoomId: payload.dmRoomId || '',
        peer: payload.caller
      });
      stopToneRef.current = startIncomingRingtone();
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
      const active = callStateRef.current;
      if (payload?.callId && active.callId === payload.callId && active.status === 'incoming') {
        cleanupCallResources();
      }
    };

    const onPeerMuteState = (payload) => {
      const active = callStateRef.current;
      if (payload?.callId && active.callId === payload.callId) {
        setPeerMuted(Boolean(payload.isMuted));
      }
    };

    const onEnded = (payload) => {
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
    cleanupCallResources,
    drainPendingIceCandidates,
    setupPeerConnection,
    showNotice,
    stopActiveTone,
    updateCallState
  ]);

  // Clean up automatically if user logs out
  useEffect(() => {
    if (!isAuthenticated) {
      cleanupCallResources();
    }
  }, [isAuthenticated, cleanupCallResources]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
      cleanupCallResources();
    };
  }, [cleanupCallResources]);

  const value = useMemo(
    () => ({
      callState,
      elapsedSec,
      isMuted,
      isSpeakerOn,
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
