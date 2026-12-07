const User = require('../models/User');
const { sanitizeUserAvatarFields } = require('./avatarFilter');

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

/**
 * Evaluate whether userId can access room, enforcing strict participant/admin rules for DM, personal, and private rooms.
 */
const checkRoomAccess = async (room, userId, preloadedUser = null) => {
  if (!room || !userId) {
    return { allowed: false, isOwner: false, isMember: false, isAdmin: false, isDM: Boolean(room?.isDM), isDmParticipant: false };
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
      isDmParticipant
    };
  }

  if (room.isPersonal) {
    return { allowed: isOwner || isAdmin, isOwner, isMember, isAdmin, isDM: false, isDmParticipant: false };
  }

  if (room.isPrivate) {
    return { allowed: isOwner || isMember || isAdmin, isOwner, isMember, isAdmin, isDM: false, isDmParticipant: false };
  }

  return { allowed: true, isOwner, isMember, isAdmin, isDM: false, isDmParticipant: false };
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

module.exports = { checkRoomAccess, canCreatePersonalRoom, filterVisibleUsers, getAdminIdSet };
