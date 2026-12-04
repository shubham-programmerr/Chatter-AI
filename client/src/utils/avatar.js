const GOOGLE_AVATAR_HOST_RE = /^https?:\/\/[^/]*(googleusercontent\.com|ggpht\.com)\b/i;

/**
 * Strip Google-hosted avatar URLs so only custom uploaded DPs are rendered.
 */
export const sanitizeAvatarUrl = (url) => {
  if (typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (!trimmed || GOOGLE_AVATAR_HOST_RE.test(trimmed)) {
    return null;
  }
  return trimmed;
};

/**
 * Extract a custom uploaded profile picture URL from a user object or URL string.
 */
export const getCustomAvatarUrl = (userOrUrl) => {
  if (!userOrUrl) return null;
  if (typeof userOrUrl === 'string') return sanitizeAvatarUrl(userOrUrl);
  return sanitizeAvatarUrl(userOrUrl.profilePicture);
};

/**
 * Remove legacy Google avatar fields from stored or API-returned user objects.
 */
export const sanitizeUserAvatar = (userData) => {
  if (!userData || typeof userData !== 'object') return userData;
  return {
    ...userData,
    avatar: '',
    profilePicture: sanitizeAvatarUrl(userData.profilePicture) || ''
  };
};
