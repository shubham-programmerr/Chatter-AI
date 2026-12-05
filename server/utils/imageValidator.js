const MAX_CHAT_IMAGE_DATA_URL_LENGTH = 600 * 1024;
const CHAT_IMAGE_DATA_URL_RE = /^data:image\/(jpeg|jpg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/i;

/**
 * Validate optional chat photo uploads so only bounded raster image data URLs are accepted.
 */
const validateChatImageUrl = (rawUrl) => {
  if (rawUrl === undefined || rawUrl === null || rawUrl === '') {
    return { valid: true, url: '' };
  }
  if (typeof rawUrl !== 'string') {
    return { valid: false, url: '', error: 'Invalid photo payload.' };
  }

  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { valid: true, url: '' };
  }

  if (!CHAT_IMAGE_DATA_URL_RE.test(trimmed)) {
    return {
      valid: false,
      url: '',
      error: 'Unsupported photo format. Please upload JPG, PNG, WebP, or GIF.'
    };
  }

  if (trimmed.length > MAX_CHAT_IMAGE_DATA_URL_LENGTH) {
    return {
      valid: false,
      url: '',
      error: 'Photo is too large to send. Please choose a smaller image.'
    };
  }

  return { valid: true, url: trimmed };
};

module.exports = {
  MAX_CHAT_IMAGE_DATA_URL_LENGTH,
  validateChatImageUrl
};
