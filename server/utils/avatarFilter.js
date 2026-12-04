const GOOGLE_AVATAR_HOST_RE = /^https?:\/\/[^/]*(googleusercontent\.com|ggpht\.com)\b/i;

/**
 * Return true when url points to a Google-hosted account avatar image.
 */
const isGoogleAvatarUrl = (url) =>
  typeof url === 'string' && GOOGLE_AVATAR_HOST_RE.test(url.trim());

/**
 * Preserve only custom (non-Google) profile pictures; otherwise return an empty string.
 */
const sanitizeProfilePicture = (url) => {
  if (typeof url !== 'string') return '';
  const trimmed = url.trim();
  return isGoogleAvatarUrl(trimmed) ? '' : trimmed;
};

/**
 * Return a shallow user payload with legacy Google avatar cleared and profilePicture sanitized.
 */
const sanitizeUserAvatarFields = (userDoc) => {
  if (!userDoc) return userDoc;
  const obj = typeof userDoc.toObject === 'function' ? userDoc.toObject() : { ...userDoc };
  obj.avatar = '';
  if ('profilePicture' in obj || obj.profilePicture !== undefined) {
    obj.profilePicture = sanitizeProfilePicture(obj.profilePicture);
  }
  return obj;
};

module.exports = {
  isGoogleAvatarUrl,
  sanitizeProfilePicture,
  sanitizeUserAvatarFields
};
