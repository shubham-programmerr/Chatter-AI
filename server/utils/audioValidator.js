const MAX_CHAT_AUDIO_DATA_URL_LENGTH = 750 * 1024;
const MAX_VOICE_DURATION_SEC = 180;
const CHAT_AUDIO_DATA_URL_RE = /^data:audio\/(webm|mp4|m4a|mpeg|mp3|ogg|wav|aac)(?:;[a-z0-9.=-]+)*;base64,[A-Za-z0-9+/=]+$/i;

/**
 * Validate optional chat voice message data URLs so only bounded safe audio payloads are stored.
 */
const validateChatAudioUrl = (rawUrl) => {
  if (rawUrl === undefined || rawUrl === null || rawUrl === '') {
    return { valid: true, url: '' };
  }
  if (typeof rawUrl !== 'string') {
    return { valid: false, url: '', error: 'Invalid voice message payload.' };
  }

  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { valid: true, url: '' };
  }

  if (!CHAT_AUDIO_DATA_URL_RE.test(trimmed)) {
    return {
      valid: false,
      url: '',
      error: 'Unsupported voice format. Please record using a supported browser audio format.'
    };
  }

  if (trimmed.length > MAX_CHAT_AUDIO_DATA_URL_LENGTH) {
    return {
      valid: false,
      url: '',
      error: 'Voice message is too long. Please keep recordings under 2 minutes.'
    };
  }

  return { valid: true, url: trimmed };
};

const sanitizeAudioDuration = (rawDuration) => {
  const num = Number(rawDuration);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.min(MAX_VOICE_DURATION_SEC, Math.round(num));
};

module.exports = {
  MAX_CHAT_AUDIO_DATA_URL_LENGTH,
  MAX_VOICE_DURATION_SEC,
  validateChatAudioUrl,
  sanitizeAudioDuration
};
