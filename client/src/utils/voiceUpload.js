export const MAX_VOICE_DURATION_SEC = 120;
export const MAX_VOICE_DATA_URL_CHARS = 700 * 1024;

const PREFERRED_AUDIO_MIMES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
  'audio/ogg;codecs=opus',
  'audio/ogg'
];

export const isVoiceRecordingSupported = () =>
  typeof window !== 'undefined' &&
  typeof navigator !== 'undefined' &&
  Boolean(navigator.mediaDevices?.getUserMedia) &&
  typeof window.MediaRecorder !== 'undefined';

export const getSupportedAudioMimeType = () => {
  if (typeof window === 'undefined' || typeof window.MediaRecorder?.isTypeSupported !== 'function') {
    return '';
  }
  return PREFERRED_AUDIO_MIMES.find((mime) => window.MediaRecorder.isTypeSupported(mime)) || '';
};

export const normalizeAudioMime = (mime) => {
  const base = (mime || 'audio/webm').split(';')[0].trim().toLowerCase();
  const audioBase = base.replace(/^video\//, 'audio/');
  return audioBase.startsWith('audio/') ? audioBase : 'audio/webm';
};

export const blobToAudioDataUrl = (blob) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to encode voice recording.'));
    reader.onload = () => resolve(String(reader.result || ''));
    reader.readAsDataURL(blob);
  });

export const formatAudioDuration = (totalSeconds) => {
  const safe = Number.isFinite(Number(totalSeconds)) && Number(totalSeconds) > 0
    ? Math.floor(Number(totalSeconds))
    : 0;
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
};
