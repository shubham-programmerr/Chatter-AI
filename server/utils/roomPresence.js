const { filterVisibleUsers } = require('./roomAccess');
const { sanitizeProfilePicture } = require('./avatarFilter');

const getSocketUserId = (socket) => {
  const id = socket?.data?.userId || socket?.data?.userCache?._id || socket?.data?.authenticatedUserId;
  return id ? id.toString() : '';
};

const isStealthSocket = (socket) =>
  Boolean(socket?.data?.stealthAdmin || socket?.data?.isAdmin || socket?.data?.userCache?.isAdmin);

/**
 * Collect deduplicated visible users currently connected inside a Socket.IO room.
 */
const getLiveRoomUsersMap = async (io, roomId) => {
  const liveUsers = new Map();
  if (!io || !roomId) return liveUsers;

  const sockets = await io.in(roomId.toString()).fetchSockets();
  for (const s of sockets) {
    if (isStealthSocket(s)) continue;
    const summary = s.data?.userCache;
    if (!summary || summary.isAdmin) continue;
    const uid = getSocketUserId(s);
    if (!uid) continue;

    liveUsers.set(uid, {
      _id: summary._id || uid,
      username: summary.username,
      avatar: '',
      profilePicture: sanitizeProfilePicture(summary.profilePicture),
      isOnline: true
    });
  }

  return liveUsers;
};

/**
 * Merge DB room.users with live connected Socket.IO users so anyone with an active
 * socket inside the room is guaranteed to appear online and never dropped by races.
 */
const mergeRoomUsersWithLivePresence = (dbUsers, liveUsersMap) => {
  const visibleDbUsers = filterVisibleUsers(dbUsers);
  if (!(liveUsersMap instanceof Map)) return visibleDbUsers;

  const merged = [];
  const seenIds = new Set();

  for (const user of visibleDbUsers) {
    const uid = user?._id ? user._id.toString() : '';
    if (!uid || seenIds.has(uid)) continue;
    seenIds.add(uid);

    const live = liveUsersMap.get(uid);
    if (live) {
      merged.push({
        ...user,
        username: live.username || user.username,
        profilePicture: live.profilePicture || user.profilePicture || '',
        isOnline: true
      });
    } else {
      merged.push({
        ...user,
        isOnline: false
      });
    }
  }

  for (const [uid, live] of liveUsersMap.entries()) {
    if (!seenIds.has(uid)) {
      seenIds.add(uid);
      merged.push(live);
    }
  }

  return merged;
};

const getMergedRoomUsers = async (io, roomId, dbUsers) => {
  const liveMap = await getLiveRoomUsersMap(io, roomId);
  return mergeRoomUsersWithLivePresence(dbUsers, liveMap);
};

const emitRoomPresence = async (io, roomId, dbUsers = []) => {
  const visibleUsers = await getMergedRoomUsers(io, roomId, dbUsers);
  if (io && roomId) {
    io.to(roomId.toString()).emit('roomUsersUpdated', visibleUsers);
  }
  return visibleUsers;
};

/**
 * Return true if userId still has any non-stealth socket inside roomId (or anywhere on io if roomId is omitted).
 */
const hasActiveUserSocket = async (io, userId, roomId = null, excludeSocketId = null) => {
  if (!io || !userId) return false;
  const uid = userId.toString();
  const sockets = roomId ? await io.in(roomId.toString()).fetchSockets() : await io.fetchSockets();

  return sockets.some((s) => {
    if (excludeSocketId && s.id === excludeSocketId) return false;
    if (isStealthSocket(s)) return false;
    return getSocketUserId(s) === uid;
  });
};

module.exports = {
  getLiveRoomUsersMap,
  mergeRoomUsersWithLivePresence,
  getMergedRoomUsers,
  emitRoomPresence,
  hasActiveUserSocket
};
