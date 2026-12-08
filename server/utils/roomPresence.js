const { filterVisibleUsers } = require('./roomAccess');
const { sanitizeProfilePicture } = require('./avatarFilter');

const PENDING_ROOM_JOIN_TTL_MS = 15000;
const pendingRoomJoins = new Map();

const buildPendingJoinKey = (roomId, userId) => `${roomId?.toString?.() || ''}:${userId?.toString?.() || ''}`;

const sweepExpiredPendingJoins = (now = Date.now()) => {
  for (const [key, expiresAt] of pendingRoomJoins.entries()) {
    if (expiresAt <= now) {
      pendingRoomJoins.delete(key);
    }
  }
};

/**
 * Briefly reserve room membership across HTTP /join -> bootstrap -> Socket.IO joinRoom handoff
 * so password-unlocked users aren't treated as stale before their socket connects.
 */
const markPendingRoomJoin = (roomId, userId, ttlMs = PENDING_ROOM_JOIN_TTL_MS) => {
  if (!roomId || !userId) return;
  if (pendingRoomJoins.size > 200) {
    sweepExpiredPendingJoins();
  }
  pendingRoomJoins.set(buildPendingJoinKey(roomId, userId), Date.now() + ttlMs);
};

const clearPendingRoomJoin = (roomId, userId) => {
  if (!roomId || !userId) return;
  pendingRoomJoins.delete(buildPendingJoinKey(roomId, userId));
};

const hasPendingRoomJoin = (roomId, userId, now = Date.now()) => {
  if (!roomId || !userId) return false;
  const key = buildPendingJoinKey(roomId, userId);
  const expiresAt = pendingRoomJoins.get(key);
  if (!expiresAt) return false;
  if (expiresAt <= now) {
    pendingRoomJoins.delete(key);
    return false;
  }
  return true;
};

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
 * Scan connected sockets once and return Map<roomId, Set<userId>> of non-stealth users
 * actively inside each room.
 */
const getLiveRoomsUsersMap = async (io) => {
  const liveRooms = new Map();
  if (!io || typeof io.fetchSockets !== 'function') return liveRooms;

  sweepExpiredPendingJoins();
  const sockets = await io.fetchSockets();
  for (const s of sockets) {
    if (isStealthSocket(s)) continue;
    const summary = s.data?.userCache;
    if (summary?.isAdmin) continue;
    const uid = getSocketUserId(s);
    if (!uid) continue;

    const joinedRooms = new Set();
    if (s.data?.roomId) joinedRooms.add(s.data.roomId.toString());
    if (s.rooms) {
      for (const rm of s.rooms) {
        if (!rm || rm === s.id || String(rm).startsWith('user:')) continue;
        joinedRooms.add(rm.toString());
      }
    }

    for (const rid of joinedRooms) {
      if (!liveRooms.has(rid)) liveRooms.set(rid, new Set());
      liveRooms.get(rid).add(uid);
    }
  }

  return liveRooms;
};

/**
 * Filter out stale DB users who neither hold a live socket in roomId nor a recent HTTP /join grace slot,
 * and lazily pull those stale IDs from MongoDB so ghost member counts self-heal automatically.
 */
const filterAndPruneStaleRoomUsers = async (
  RoomModel,
  io,
  roomId,
  dbUsers = [],
  { preserveUserIds = [] } = {}
) => {
  const rawUsers = Array.isArray(dbUsers) ? dbUsers : [];
  if (!io || !roomId) {
    return { cleanedDbUsers: rawUsers, staleIds: [] };
  }

  const rid = roomId.toString();
  const liveMap = await getLiveRoomUsersMap(io, rid);
  const preserveSet = new Set(
    (Array.isArray(preserveUserIds) ? preserveUserIds : [])
      .filter(Boolean)
      .map((id) => id.toString())
  );

  const cleanedDbUsers = [];
  const staleIds = [];
  const seenStale = new Set();

  for (const entry of rawUsers) {
    const uid = (entry?._id || entry)?.toString?.() || '';
    if (!uid) continue;

    const isAdminEntry = Boolean(entry && typeof entry === 'object' && entry.isAdmin);
    if (isAdminEntry) {
      if (!seenStale.has(uid)) {
        seenStale.add(uid);
        staleIds.push(uid);
      }
      continue;
    }

    if (liveMap.has(uid) || preserveSet.has(uid) || hasPendingRoomJoin(rid, uid)) {
      cleanedDbUsers.push(entry);
    } else if (!seenStale.has(uid)) {
      seenStale.add(uid);
      staleIds.push(uid);
    }
  }

  if (staleIds.length > 0 && typeof RoomModel?.updateOne === 'function') {
    RoomModel.updateOne(
      { _id: roomId },
      { $pull: { users: { $in: staleIds } } }
    ).catch(() => {});
  }

  return { cleanedDbUsers, staleIds, liveMap };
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

const emitRoomPresence = async (io, roomId, dbUsers = [], options = {}) => {
  const visibleUsers = await getMergedRoomUsers(io, roomId, dbUsers);
  if (io && roomId) {
    const rid = roomId.toString();
    io.to(rid).emit('roomUsersUpdated', visibleUsers);
    if (options.emitRoomCount !== false && !options.isPersonal && !options.isDM) {
      const memberCount = visibleUsers.filter((u) => u && u.isOnline).length;
      io.emit('roomMemberCountUpdated', { roomId: rid, memberCount });
    }
  }
  return visibleUsers;
};

const getOnlineUserIdSet = async (io) => {
  const onlineIds = new Set();
  if (!io || typeof io.fetchSockets !== 'function') return onlineIds;
  const sockets = await io.fetchSockets();
  for (const s of sockets) {
    if (isStealthSocket(s)) continue;
    const uid = getSocketUserId(s);
    if (uid) onlineIds.add(uid);
  }
  return onlineIds;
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
  markPendingRoomJoin,
  clearPendingRoomJoin,
  hasPendingRoomJoin,
  getLiveRoomUsersMap,
  getLiveRoomsUsersMap,
  filterAndPruneStaleRoomUsers,
  mergeRoomUsersWithLivePresence,
  getMergedRoomUsers,
  emitRoomPresence,
  getOnlineUserIdSet,
  hasActiveUserSocket
};
