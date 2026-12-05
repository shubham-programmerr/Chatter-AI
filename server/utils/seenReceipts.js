const { sanitizeProfilePicture } = require('./avatarFilter');

/**
 * Format raw `seenBy` entries using a lookup map of user profiles (`id -> userDoc`),
 * omitting admins and the message sender so stealth admins stay invisible.
 */
const formatSeenByFromMap = (seenEntries, profileMap, senderId = null) => {
  if (!Array.isArray(seenEntries) || seenEntries.length === 0) return [];
  const senderStr = senderId ? senderId.toString() : '';
  const seenIds = new Set();
  const result = [];

  for (const entry of seenEntries) {
    if (!entry) continue;
    const rawUser = entry.user && entry.user._id ? entry.user : profileMap?.[entry.user?.toString?.() || ''];
    const uid = rawUser?._id?.toString?.() || entry.user?.toString?.();
    if (!uid || (senderStr && uid === senderStr) || seenIds.has(uid)) continue;
    if (!rawUser || rawUser.isAdmin) continue;

    seenIds.add(uid);
    result.push({
      _id: uid,
      username: rawUser.username || 'User',
      profilePicture: sanitizeProfilePicture(rawUser.profilePicture),
      seenAt: entry.seenAt || null
    });
  }

  return result;
};

/**
 * Format populated `seenBy.user` entries safely, omitting admins and the message sender.
 */
const formatPopulatedSeenBy = (seenEntries, senderId = null) =>
  formatSeenByFromMap(seenEntries, null, senderId);

module.exports = {
  formatSeenByFromMap,
  formatPopulatedSeenBy
};
