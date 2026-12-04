const User = require('../models/User');
const { sanitizeUserAvatarFields } = require('./avatarFilter');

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
 * Evaluate whether userId can access room, enforcing strict owner/admin-only rules for personal rooms.
 */
const checkRoomAccess = async (room, userId, preloadedUser = null) => {
  if (!room || !userId) {
    return { allowed: false, isOwner: false, isMember: false, isAdmin: false };
  }

  const uid = userId.toString();
  const isOwner = Boolean(room.owner && (room.owner._id || room.owner).toString() === uid);
  const isMember = Array.isArray(room.users) && room.users.some((u) => (u._id || u).toString() === uid);

  const user = preloadedUser !== null ? preloadedUser : await User.findById(uid).select('isAdmin').lean();
  const isAdmin = Boolean(user?.isAdmin);

  if (room.isPersonal) {
    return { allowed: isOwner || isAdmin, isOwner, isMember, isAdmin };
  }

  if (room.isPrivate) {
    return { allowed: isOwner || isMember || isAdmin, isOwner, isMember, isAdmin };
  }

  return { allowed: true, isOwner, isMember, isAdmin };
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

module.exports = { checkRoomAccess, canCreatePersonalRoom, filterVisibleUsers };
