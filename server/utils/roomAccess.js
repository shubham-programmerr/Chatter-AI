const User = require('../models/User');
const { sanitizeUserAvatarFields } = require('./avatarFilter');

const ROOM_KICK_DURATION_HOURS = 6;
const ROOM_KICK_DURATION_MS = ROOM_KICK_DURATION_HOURS * 60 * 60 * 1000;

const ADMIN_CACHE_TTL_MS = 30000;
let adminIdSetCache = new Set();
let adminCacheExpiresAt = 0;
let pendingAdminLoad = null;

/**
 * Return cached Set of admin user IDs so room list & access checks skip redundant per-user DB queries.
 */
const getAdminIdSet = async () => {
  const now = Date.now();
  if (now < adminCacheExpiresAt) {
    return adminIdSetCache;
  }
  if (typeof User.find !== 'function') {
    return adminIdSetCache;
  }
  if (!pendingAdminLoad) {
    pendingAdminLoad = Promise.resolve(User.find({ isAdmin: true }).select('_id').lean())
      .then((admins) => {
        adminIdSetCache = new Set((admins || []).map((a) => a._id.toString()));
        adminCacheExpiresAt = Date.now() + ADMIN_CACHE_TTL_MS;
        return adminIdSetCache;
      })
      .catch(() => adminIdSetCache)
      .finally(() => {
        pendingAdminLoad = null;
      });
  }
  return pendingAdminLoad;
};

const PERSONAL_ROOM_ALLOWED_EMAILS = new Set([
  'kiku08325@gmail.com',
  'dadhichshubham32@gmail.com'
]);

const canCreatePersonalRoom = async (userId) => {
  if (!userId) return false;
  const user = await User.findById(userId).select('email').lean();
  const email = (user?.email || '').trim().toLowerCase();
  return PERSONAL_ROOM_ALLOWED_EMAILS.has(email);
};

const getActiveRoomKick = (room, userId, nowMs = Date.now()) => {
  if (!room || !userId || !Array.isArray(room.kickedUsers)) return null;
  const uid = userId.toString();
  let latestActive = null;

  for (const entry of room.kickedUsers) {
    if (!entry) continue;
    const entryUid = (entry.user?._id || entry.user)?.toString?.() || '';
    if (!entryUid || entryUid !== uid) continue;
    const expMs = entry.expiresAt ? new Date(entry.expiresAt).getTime() : 0;
    if (Number.isFinite(expMs) && expMs > nowMs) {
      if (!latestActive || expMs > new Date(latestActive.expiresAt).getTime()) {
        latestActive = entry;
      }
    }
  }
  return latestActive;
};

const formatRemainingKickDuration = (expiresAt, nowMs = Date.now()) => {
  const expMs = expiresAt ? new Date(expiresAt).getTime() : 0;
  const remainingMs = Math.max(0, expMs - nowMs);
  if (remainingMs <= 0) return '0m';
  const totalMins = Math.ceil(remainingMs / 60000);
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (hours > 0 && mins > 0) return `${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h`;
  return `${mins}m`;
};

const getActiveKickedUsersList = (room, nowMs = Date.now()) => {
  if (!Array.isArray(room?.kickedUsers)) return [];
  const byUserId = new Map();
  for (const entry of room.kickedUsers) {
    if (!entry) continue;
    const uid = (entry.user?._id || entry.user)?.toString?.() || '';
    const expMs = entry.expiresAt ? new Date(entry.expiresAt).getTime() : 0;
    if (!uid || !Number.isFinite(expMs) || expMs <= nowMs) continue;
    const prev = byUserId.get(uid);
    if (!prev || expMs > new Date(prev.expiresAt).getTime()) {
      byUserId.set(uid, {
        userId: uid,
        username: entry.user?.username || entry.username || 'User',
        profilePicture: entry.user?.profilePicture || '',
        kickedAt: entry.kickedAt || null,
        expiresAt: new Date(expMs).toISOString()
      });
    }
  }
  return Array.from(byUserId.values());
};

/**
 * Evaluate whether userId can access room, enforcing strict participant/admin/kick rules for DM, personal, private, and public rooms.
 */
const checkRoomAccess = async (room, userId, preloadedUser = null) => {
  if (!room || !userId) {
    return { allowed: false, isOwner: false, isMember: false, isAdmin: false, isDM: Boolean(room?.isDM), isDmParticipant: false, isKicked: false, kickedUntil: null };
  }

  const uid = userId.toString();
  const isOwner = Boolean(room.owner && (room.owner._id || room.owner).toString() === uid);
  const isActiveUser = Array.isArray(room.users) && room.users.some((u) => (u._id || u).toString() === uid);
  const isInvitedUser = Array.isArray(room.invitedUsers) && room.invitedUsers.some((u) => (u._id || u).toString() === uid);
  const isMember = isActiveUser || isInvitedUser;

  const user = preloadedUser !== null ? preloadedUser : await User.findById(uid).select('isAdmin').lean();
  const isAdmin = Boolean(user?.isAdmin);

  if (room.isDM) {
    const isDmParticipant =
      Array.isArray(room.dmParticipants) &&
      room.dmParticipants.some((u) => (u._id || u).toString() === uid);
    return {
      allowed: isDmParticipant || isAdmin,
      isOwner,
      isMember: isDmParticipant,
      isAdmin,
      isDM: true,
      isDmParticipant,
      isKicked: false,
      kickedUntil: null
    };
  }

  if (room.isPersonal) {
    return { allowed: isOwner || isAdmin, isOwner, isMember, isAdmin, isDM: false, isDmParticipant: false, isKicked: false, kickedUntil: null };
  }

  if (!isOwner && !isAdmin) {
    const activeKick = getActiveRoomKick(room, uid);
    if (activeKick) {
      return {
        allowed: false,
        isOwner,
        isMember: false,
        isAdmin,
        isDM: false,
        isDmParticipant: false,
        isKicked: true,
        kickedUntil: new Date(activeKick.expiresAt).toISOString()
      };
    }
  }

  if (room.isPrivate) {
    return { allowed: isOwner || isMember || isAdmin, isOwner, isMember, isAdmin, isDM: false, isDmParticipant: false, isKicked: false, kickedUntil: null };
  }

  return { allowed: true, isOwner, isMember, isAdmin, isDM: false, isDmParticipant: false, isKicked: false, kickedUntil: null };
};

/**
 * Strip admin accounts from visible room user lists so admins stay invisible in all rooms.
 */
const filterVisibleUsers = (users) => {
  if (!Array.isArray(users)) return [];
  return users
    .filter((u) => u && !u.isAdmin)
    .map((u) => {
      const obj = sanitizeUserAvatarFields(u);
      delete obj.isAdmin;
      return obj;
    });
};

module.exports = {
  ROOM_KICK_DURATION_HOURS,
  ROOM_KICK_DURATION_MS,
  checkRoomAccess,
  canCreatePersonalRoom,
  filterVisibleUsers,
  getAdminIdSet,
  getActiveRoomKick,
  getActiveKickedUsersList,
  formatRemainingKickDuration
};
