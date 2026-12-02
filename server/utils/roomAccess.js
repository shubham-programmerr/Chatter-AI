const User = require('../models/User');

/**
 * Evaluate whether userId can access room, enforcing strict owner/admin-only rules for personal rooms.
 */
const checkRoomAccess = async (room, userId) => {
  if (!room || !userId) {
    return { allowed: false, isOwner: false, isMember: false, isAdmin: false };
  }

  const uid = userId.toString();
  const isOwner = Boolean(room.owner && (room.owner._id || room.owner).toString() === uid);
  const isMember = Array.isArray(room.users) && room.users.some((u) => (u._id || u).toString() === uid);

  let isAdmin = false;
  if (room.isPersonal) {
    if (!isOwner) {
      const user = await User.findById(uid).select('isAdmin').lean();
      isAdmin = Boolean(user?.isAdmin);
    }
    return { allowed: isOwner || isAdmin, isOwner, isMember, isAdmin };
  }

  if (room.isPrivate) {
    if (!isOwner && !isMember) {
      const user = await User.findById(uid).select('isAdmin').lean();
      isAdmin = Boolean(user?.isAdmin);
    }
    return { allowed: isOwner || isMember || isAdmin, isOwner, isMember, isAdmin };
  }

  return { allowed: true, isOwner, isMember, isAdmin };
};

module.exports = { checkRoomAccess };
