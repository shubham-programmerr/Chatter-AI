const mongoose = require('mongoose');
const FriendRequest = require('../models/FriendRequest');
const Room = require('../models/Room');
const User = require('../models/User');
const Message = require('../models/Message');
const { checkRoomAccess } = require('./roomAccess');
const { sanitizeUserAvatarFields } = require('./avatarFilter');
const { hasActiveUserSocket, getOnlineUserIdSet } = require('./roomPresence');

const USER_SUMMARY_FIELDS = 'username profilePicture uniqueId isOnline isAdmin lastSeen updatedAt';

const isValidId = (value) => Boolean(value && mongoose.Types.ObjectId.isValid(value.toString()));

/**
 * Canonical sorted pair key so user pairs always map to a single FriendRequest / DM Room document.
 */
const buildSortedPairKey = (userIdA, userIdB) => {
  if (!isValidId(userIdA) || !isValidId(userIdB)) return null;
  const a = userIdA.toString();
  const b = userIdB.toString();
  if (a === b) return null;
  return a < b ? `${a}_${b}` : `${b}_${a}`;
};

const getSortedPairIds = (userIdA, userIdB) => {
  const a = userIdA.toString();
  const b = userIdB.toString();
  return a < b ? [a, b] : [b, a];
};

const getDmPeerId = (room, userId) => {
  if (!room?.isDM || !userId || !Array.isArray(room.dmParticipants)) return null;
  const uid = userId.toString();
  const peer = room.dmParticipants.find((p) => (p?._id || p)?.toString() !== uid);
  return peer ? (peer._id || peer).toString() : null;
};

/**
 * Look up the relationship status between viewerId and targetId.
 */
const getFriendPairRelation = async (viewerId, targetId) => {
  const pairKey = buildSortedPairKey(viewerId, targetId);
  if (!pairKey) {
    return { status: 'none', requestId: null, pairKey: null, friendDoc: null };
  }

  const doc = await FriendRequest.findOne({ pairKey }).lean();
  if (!doc) {
    return { status: 'none', requestId: null, pairKey, friendDoc: null };
  }

  if (doc.status === 'accepted') {
    return {
      status: 'friends',
      requestId: doc._id.toString(),
      pairKey,
      friendDoc: doc
    };
  }

  const viewerStr = viewerId.toString();
  const isOutgoing = doc.requester && doc.requester.toString() === viewerStr;
  return {
    status: isOutgoing ? 'outgoing' : 'incoming',
    requestId: doc._id.toString(),
    pairKey,
    friendDoc: doc
  };
};

const areUsersFriends = async (userIdA, userIdB) => {
  const pairKey = buildSortedPairKey(userIdA, userIdB);
  if (!pairKey) return false;
  const exists = await FriendRequest.exists({ pairKey, status: 'accepted' });
  return Boolean(exists);
};

/**
 * Verify both requester and recipient actually share the specified non-DM room.
 */
const verifySharedRoomEligibility = async ({ io, roomId, requesterId, recipientId }) => {
  if (!isValidId(roomId) || !isValidId(requesterId) || !isValidId(recipientId)) {
    return { ok: false, status: 400, error: 'Valid shared room and user IDs are required.' };
  }

  const reqStr = requesterId.toString();
  const recStr = recipientId.toString();
  if (reqStr === recStr) {
    return { ok: false, status: 400, error: 'You cannot send a friend request to yourself.' };
  }

  const [room, requesterUser, recipientUser] = await Promise.all([
    Room.findById(roomId).select('name isDM isPrivate isPersonal owner users invitedUsers').lean(),
    User.findById(reqStr).select('username isAdmin').lean(),
    User.findById(recStr).select('username isAdmin').lean()
  ]);

  if (!room) {
    return { ok: false, status: 404, error: 'Shared room not found.' };
  }
  if (room.isDM) {
    return { ok: false, status: 400, error: 'Friend requests must be sent from inside a shared room.' };
  }
  if (!requesterUser || !recipientUser) {
    return { ok: false, status: 404, error: 'User not found.' };
  }

  const access = await checkRoomAccess(room, reqStr, requesterUser);
  if (!access.allowed) {
    return { ok: false, status: 403, error: 'You do not have access to this shared room.' };
  }

  const ridStr = room._id.toString();
  const isOwnerReq = Boolean(room.owner && room.owner.toString() === reqStr);
  const inUsersReq = Array.isArray(room.users) && room.users.some((u) => u.toString() === reqStr);
  const inUsersRec = Array.isArray(room.users) && room.users.some((u) => u.toString() === recStr);

  const [
    socketReq,
    socketRec,
    postedReq,
    postedRec
  ] = await Promise.all([
    !isOwnerReq && !inUsersReq && io ? hasActiveUserSocket(io, reqStr, ridStr) : Promise.resolve(false),
    !inUsersRec && io ? hasActiveUserSocket(io, recStr, ridStr) : Promise.resolve(false),
    !isOwnerReq && !inUsersReq
      ? Message.exists({ room: ridStr, sender: reqStr, isBot: { $ne: true }, isDeleted: { $ne: true } })
      : Promise.resolve(false),
    Message.exists({ room: ridStr, sender: recStr, isBot: { $ne: true }, isDeleted: { $ne: true } })
  ]);

  const requesterPresentInRoom = Boolean(isOwnerReq || inUsersReq || socketReq || postedReq);
  if (!requesterPresentInRoom) {
    return { ok: false, status: 403, error: 'Enter the shared room before sending a friend request.' };
  }

  const recipientVisibleInRoom = Boolean(
    (!recipientUser.isAdmin && (inUsersRec || socketRec)) || postedRec
  );
  if (!recipientVisibleInRoom) {
    return {
      ok: false,
      status: 403,
      error: 'Friend requests can only be sent to users in a shared room with you.'
    };
  }

  return { ok: true, room, requesterUser, recipientUser };
};

/**
 * Evaluate DM read + write permission. Reading history stays allowed for participants and admins,
 * while writing (sending, editing, reacting, pinning) requires an active accepted friendship.
 */
const evaluateDmRoomPermission = async ({ room, userId, preloadedUser = null }) => {
  const access = await checkRoomAccess(room, userId, preloadedUser);
  if (!room?.isDM) {
    return {
      isDM: false,
      allowed: access.allowed,
      canWrite: access.allowed,
      areFriends: false,
      isParticipant: access.isMember,
      isOwner: Boolean(access.isOwner),
      isAdmin: access.isAdmin,
      isKicked: Boolean(access.isKicked),
      kickedUntil: access.kickedUntil || null,
      peerId: null
    };
  }

  if (!access.allowed) {
    return {
      isDM: true,
      allowed: false,
      canWrite: false,
      areFriends: false,
      isParticipant: false,
      isAdmin: false,
      peerId: null
    };
  }

  const peerId = access.isDmParticipant ? getDmPeerId(room, userId) : null;
  const areFriends = access.isDmParticipant && peerId ? await areUsersFriends(userId, peerId) : false;

  return {
    isDM: true,
    allowed: true,
    canWrite: Boolean(access.isDmParticipant && areFriends),
    areFriends: Boolean(areFriends),
    isParticipant: Boolean(access.isDmParticipant),
    isAdmin: Boolean(access.isAdmin),
    peerId
  };
};

/**
 * Find or create the canonical 1v1 DM room for two active friends.
 */
const findOrCreateDmRoom = async ({ userIdA, userIdB }) => {
  const pairKey = buildSortedPairKey(userIdA, userIdB);
  if (!pairKey) {
    const err = new Error('Invalid friend user ID');
    err.statusCode = 400;
    throw err;
  }

  const [friends, existing] = await Promise.all([
    areUsersFriends(userIdA, userIdB),
    Room.findOne({ dmKey: pairKey }).select('_id isDM dmParticipants').lean()
  ]);
  if (!friends) {
    const err = new Error('Only friends are allowed to DM. Send a friend request from a shared room first.');
    err.statusCode = 403;
    throw err;
  }

  if (existing) {
    return existing;
  }

  const [sortedA, sortedB] = getSortedPairIds(userIdA, userIdB);
  try {
    const created = await Room.findOneAndUpdate(
      { dmKey: pairKey },
      {
        $setOnInsert: {
          name: 'Direct Message',
          description: '1v1 Direct Message',
          isDM: true,
          isGroup: false,
          isPrivate: true,
          isPersonal: false,
          dmKey: pairKey,
          dmParticipants: [sortedA, sortedB],
          owner: sortedA,
          users: []
        }
      },
      { upsert: true, returnDocument: 'after' }
    );
    return created;
  } catch (err) {
    if (err?.code === 11000) {
      return Room.findOne({ dmKey: pairKey });
    }
    throw err;
  }
};

const formatDmUserSummary = async (io, userDoc, precomputedOnlineIds = null) => {
  if (!userDoc) return null;
  const cleaned = sanitizeUserAvatarFields(userDoc);
  const uid = cleaned._id?.toString?.() || '';
  const liveOnline =
    uid && io && !userDoc.isAdmin
      ? precomputedOnlineIds instanceof Set
        ? precomputedOnlineIds.has(uid)
        : await hasActiveUserSocket(io, uid, null)
      : Boolean(cleaned.isOnline && !userDoc.isAdmin);
  const lastSeen = userDoc.isAdmin ? null : (cleaned.lastSeen || null);
  return {
    _id: cleaned._id,
    username: cleaned.username || 'User',
    avatar: '',
    profilePicture: cleaned.profilePicture || '',
    ...(cleaned.uniqueId ? { uniqueId: cleaned.uniqueId } : {}),
    isOnline: liveOnline,
    lastSeen
  };
};

const getDmNotificationPrefsForUser = (room, userId) => {
  const uid = userId?.toString?.() || '';
  const prefsList = Array.isArray(room?.dmNotificationPrefs) ? room.dmNotificationPrefs : [];
  const entry = uid
    ? prefsList.find((p) => {
        const pid = (p?.user?._id || p?.user)?.toString?.() || '';
        return pid && pid === uid;
      })
    : null;
  const mutedNotifications = Boolean(entry?.mutedNotifications);
  const callRinging = entry?.callRinging !== undefined ? Boolean(entry.callRinging) : true;
  return {
    messageNotifications: !mutedNotifications,
    mutedNotifications,
    callRinging
  };
};

/**
 * Build frontend-friendly metadata (`dmMeta`) for DM room header & read-only gating.
 */
const buildDmMetaForViewer = async ({ io, room, viewerId, permission }) => {
  if (!room?.isDM) return null;

  const participantIds = Array.isArray(room.dmParticipants)
    ? room.dmParticipants.map((p) => (p?._id || p)?.toString()).filter(Boolean)
    : [];

  let userDocs = [];
  const needUsersFetch = !(
    Array.isArray(room.dmParticipants) &&
    room.dmParticipants.length > 0 &&
    room.dmParticipants.every((p) => p && typeof p === 'object' && p.username)
  );

  const [fetchedUsers, onlineIds] = await Promise.all([
    needUsersFetch && participantIds.length > 0
      ? User.find({ _id: { $in: participantIds } }).select(USER_SUMMARY_FIELDS).lean()
      : Promise.resolve(null),
    io ? getOnlineUserIdSet(io) : Promise.resolve(null)
  ]);

  userDocs = fetchedUsers || (needUsersFetch ? [] : room.dmParticipants);

  const summaries = await Promise.all(userDocs.map((u) => formatDmUserSummary(io, u, onlineIds)));
  const viewerStr = viewerId?.toString?.() || '';
  const peerUser = summaries.find((u) => u && u._id?.toString?.() !== viewerStr) || summaries[0] || null;

  let arePairFriends = Boolean(permission?.areFriends);
  if (!permission?.isParticipant && summaries.length === 2) {
    arePairFriends = await areUsersFriends(summaries[0]._id, summaries[1]._id);
  }

  return {
    isDM: true,
    areFriends: arePairFriends,
    canSend: Boolean(permission?.canWrite),
    isReadOnly: Boolean(!permission?.canWrite),
    isModeratorView: Boolean(permission?.isAdmin && !permission?.isParticipant),
    peerUser,
    participants: summaries,
    notificationPrefs: getDmNotificationPrefsForUser(room, viewerStr)
  };
};

const emitFriendshipUpdate = async ({ io, userIds = [], targetUserId = null, reason = 'updated', areFriends = null }) => {
  if (!io) return;
  const uniqueIds = [...new Set(userIds.map((id) => id?.toString?.()).filter(Boolean))];
  uniqueIds.forEach((uid) => {
    io.to(`user:${uid}`).emit('friendshipUpdated', {
      reason,
      ...(targetUserId ? { targetUserId: targetUserId.toString() } : {}),
      ...(areFriends !== null ? { areFriends: Boolean(areFriends) } : {})
    });
  });

  if (uniqueIds.length === 2) {
    const dmKey = buildSortedPairKey(uniqueIds[0], uniqueIds[1]);
    if (dmKey) {
      const dmRoom = await Room.findOne({ dmKey }).select('_id').lean();
      if (dmRoom?._id) {
        io.to(dmRoom._id.toString()).emit('dmFriendshipStatusChanged', {
          roomId: dmRoom._id.toString(),
          reason,
          ...(areFriends !== null ? { areFriends: Boolean(areFriends) } : {})
        });
      }
    }
  }
};

module.exports = {
  buildSortedPairKey,
  getSortedPairIds,
  getDmPeerId,
  getFriendPairRelation,
  areUsersFriends,
  verifySharedRoomEligibility,
  evaluateDmRoomPermission,
  findOrCreateDmRoom,
  buildDmMetaForViewer,
  getDmNotificationPrefsForUser,
  formatDmUserSummary,
  emitFriendshipUpdate
};
