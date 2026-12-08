import { getSupportedAudioMimeType, normalizeAudioMime } from './voiceUpload';

let sharedMixAudioCtx = null;

const getOrCreateMixAudioContext = () => {
  if (typeof window === 'undefined') return null;
  const AudioCtxCtor = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtxCtor) return null;
  if (!sharedMixAudioCtx || sharedMixAudioCtx.state === 'closed') {
    sharedMixAudioCtx = new AudioCtxCtor();
  }
  return sharedMixAudioCtx;
};

/**
 * Unlock the shared AudioContext during a user click gesture so MediaRecorder captures
 * both sides cleanly even if WebRTC connects several seconds later.
 */
export const unlockCallMixAudioContext = async () => {
  try {
    const ctx = getOrCreateMixAudioContext();
    if (ctx && ctx.state === 'suspended') {
      await ctx.resume();
    }
  } catch {
    // Ignore restricted autoplay errors before user gesture
  }
};

/**
 * Mix local microphone and remote peer WebRTC streams via Web Audio API (muted locally to prevent echo)
 * and record both sides cleanly into an audio Blob when supported by the browser.
 */
export const createMixedCallRecorder = ({ localStream } = {}) => {
  if (
    typeof window === 'undefined' ||
    typeof window.MediaRecorder === 'undefined' ||
    !localStream
  ) {
    return null;
  }

  let audioCtx = null;
  let destinationNode = null;
  let localSource = null;
  let remoteSource = null;
  let recorder = null;
  let chunks = [];
  let finalizePromise = null;
  const preferredMime = getSupportedAudioMimeType();
  let actualMime = normalizeAudioMime(preferredMime || 'audio/webm');

  try {
    audioCtx = getOrCreateMixAudioContext();
    if (audioCtx) {
      if (audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      }
      destinationNode = audioCtx.createMediaStreamDestination();
      if (localStream.getAudioTracks().length > 0) {
        localSource = audioCtx.createMediaStreamSource(localStream);
        localSource.connect(destinationNode);
      }
    }
  } catch {
    audioCtx = null;
    destinationNode = null;
  }

  const recordStream = destinationNode?.stream || localStream;

  const startMediaRecorder = () => {
    const options = preferredMime
      ? { mimeType: preferredMime, audioBitsPerSecond: 24000 }
      : { audioBitsPerSecond: 24000 };
    try {
      recorder = new window.MediaRecorder(recordStream, options);
    } catch {
      recorder = preferredMime
        ? new window.MediaRecorder(recordStream, { mimeType: preferredMime })
        : new window.MediaRecorder(recordStream);
    }

    if (recorder.mimeType) {
      actualMime = normalizeAudioMime(recorder.mimeType);
    }

    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) {
        chunks.push(event.data);
      }
    };

    recorder.start(250);
  };

  try {
    startMediaRecorder();
  } catch {
    try {
      localSource?.disconnect();
    } catch {
      // Ignore cleanup error
    }
    return null;
  }

  const attachRemoteStream = (remoteStream) => {
    if (!audioCtx || !destinationNode || !remoteStream) return;
    if (remoteStream.getAudioTracks().length === 0) return;
    try {
      if (audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      }
      if (remoteSource) {
        try {
          remoteSource.disconnect();
        } catch {
          // Ignore disconnect error
        }
      }
      remoteSource = audioCtx.createMediaStreamSource(remoteStream);
      remoteSource.connect(destinationNode);
    } catch {
      // Continue with local/existing sources if remote mix attach fails
    }
  };

  const closeAudioNodes = () => {
    try {
      localSource?.disconnect();
    } catch {
      // Ignore cleanup error
    }
    try {
      remoteSource?.disconnect();
    } catch {
      // Ignore cleanup error
    }
    try {
      destinationNode?.disconnect();
    } catch {
      // Ignore cleanup error
    }
    localSource = null;
    remoteSource = null;
    destinationNode = null;
  };

  const stopAndFinalize = () => {
    if (finalizePromise) return finalizePromise;

    finalizePromise = new Promise((resolve) => {
      if (!recorder || recorder.state === 'inactive') {
        const mime = normalizeAudioMime(recorder?.mimeType || actualMime);
        const blob = chunks.length > 0 ? new Blob(chunks, { type: mime }) : null;
        chunks = [];
        closeAudioNodes();
        resolve(blob && blob.size > 0 ? { blob, mimeType: mime } : null);
        return;
      }

      const target = recorder;
      const mime = normalizeAudioMime(target.mimeType || actualMime);

      const finish = () => {
        const blob = chunks.length > 0 ? new Blob(chunks, { type: mime }) : null;
        chunks = [];
        closeAudioNodes();
        resolve(blob && blob.size > 0 ? { blob, mimeType: mime } : null);
      };

      target.addEventListener('stop', finish, { once: true });
      target.addEventListener('error', finish, { once: true });

      try {
        if (typeof target.requestData === 'function' && target.state === 'recording') {
          target.requestData();
        }
        target.stop();
      } catch {
        finish();
      }
    });

    return finalizePromise;
  };

  return {
    attachRemoteStream,
    stopAndFinalize
  };
};
