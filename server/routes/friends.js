const express = require('express');
const mongoose = require('mongoose');
const rateLimit = require('express-rate-limit');
const router = express.Router();
const authMiddleware = require('../middleware/authMiddleware');
const FriendRequest = require('../models/FriendRequest');
const RoomInvite = require('../models/RoomInvite');
const Room = require('../models/Room');
const Message = require('../models/Message');
const User = require('../models/User');
const { checkRoomAccess, formatRemainingKickDuration } = require('../utils/roomAccess');
const { sanitizeProfilePicture } = require('../utils/avatarFilter');
const { normalizeUniqueId } = require('../utils/userUniqueId');
const backgroundPushHub = require('../utils/backgroundPushHub');
const {
  getLiveRoomUsersMap,
  getOnlineUserIdSet,
  hasActiveUserSocket,
  hasPendingRoomJoin,
  filterAndPruneStaleRoomUsers
} = require('../utils/roomPresence');
const {
  buildSortedPairKey,
  getFriendPairRelation,
  areUsersFriends,
  verifySharedRoomEligibility,
  findOrCreateDmRoom,
  getDmNotificationPrefsForUser,
  formatDmUserSummary,
  emitFriendshipUpdate
} = require('../utils/friendship');

const SUMMARY_FIELDS = 'username profilePicture uniqueId isOnline isAdmin lastSeen updatedAt';

const friendSearchLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many ID searches. Please wait a minute and try again.' }
});

const formatLastMessagePreview = (msg) => {
  if (!msg) return null;
  if (msg.isDeleted) {
    return {
      content: 'This message was deleted',
      hasPhoto: false,
      hasAudio: false,
      fileUrl: '',
      audioUrl: '',
      isDeleted: true,
      senderId: msg.sender ? msg.sender.toString() : null,
      senderUsername: msg.senderUsername || 'User',
      createdAt: msg.createdAt
    };
  }
  const hasPhoto = Boolean(msg.hasPhoto || msg.fileUrl);
  const hasAudio = Boolean(msg.hasAudio || msg.audioUrl);
  return {
    content: msg.roomInvite?.roomName
      ? `📩 Invited to #${msg.roomInvite.roomName}`
      : msg.content || '',
    hasPhoto,
    hasAudio,
    messageType: msg.messageType || 'text',
    ...(msg.callInfo ? { callInfo: msg.callInfo } : {}),
    fileUrl: '',
    audioUrl: '',
    isDeleted: false,
    senderId: msg.sender ? msg.sender.toString() : null,
    senderUsername: msg.senderUsername || 'User',
    createdAt: msg.createdAt
  };
};

const getRefIdString = (ref) => {
  if (!ref) return '';
  if (typeof ref === 'string') return ref;
  return ref._id ? ref._id.toString() : ref.toString();
};

// Get user's friends, pending friend requests, and 1v1 DM threads
router.get('/overview', authMiddleware, async (req, res) => {
  try {
    const uid = req.userId.toString();
    const io = req.app.get('io');

    const [relationDocs, dmRooms, onlineUserIds] = await Promise.all([
      FriendRequest.find({
        $or: [{ requester: req.userId }, { recipient: req.userId }]
      })
        .select('requester recipient sharedRoom status acceptedAt updatedAt createdAt')
        .populate('sharedRoom', 'name')
        .sort({ updatedAt: -1 })
        .lean(),
      Room.find({
        isDM: true,
        dmParticipants: req.userId
      })
        .select('dmKey dmParticipants dmNotificationPrefs updatedAt createdAt')
        .sort({ updatedAt: -1 })
        .lean(),
      io ? getOnlineUserIdSet(io) : Promise.resolve(null)
    ]);

    const peerIds = new Set();
    for (const rel of relationDocs) {
      const reqId = getRefIdString(rel.requester);
      const recId = getRefIdString(rel.recipient);
      if (!reqId || !recId) continue;
      const otherId = reqId === uid ? recId : reqId;
      if (otherId && otherId !== uid) peerIds.add(otherId);
    }
    for (const dmRoom of dmRooms) {
      const peer = (dmRoom.dmParticipants || []).find((p) => {
        const pid = getRefIdString(p);
        return pid && pid !== uid;
      });
      const peerId = getRefIdString(peer);
      if (peerId) peerIds.add(peerId);
    }

    const dmRoomIds = dmRooms.map((r) => r._id).filter(Boolean);
    const canAggregate = dmRoomIds.length > 0 && typeof Message.aggregate === 'function';
    const reqUserFilterId = mongoose.Types.ObjectId.isValid(uid)
      ? new mongoose.Types.ObjectId(uid)
      : uid;

    const [peerUsers, latestDocs, unreadDocs] = await Promise.all([
      peerIds.size > 0
        ? User.find({ _id: { $in: Array.from(peerIds) } }).select(SUMMARY_FIELDS).lean()
        : Promise.resolve([]),
      canAggregate
        ? Message.aggregate([
            { $match: { room: { $in: dmRoomIds } } },
            { $sort: { createdAt: -1 } },
            {
              $project: {
                room: 1,
                content: 1,
                messageType: 1,
                callInfo: 1,
                isDeleted: 1,
                sender: 1,
                senderUsername: 1,
                'roomInvite.roomName': 1,
                createdAt: 1,
                hasPhoto: { $ne: [{ $ifNull: ['$fileUrl', ''] }, ''] },
                hasAudio: { $ne: [{ $ifNull: ['$audioUrl', ''] }, ''] }
              }
            },
            { $group: { _id: '$room', lastMessage: { $first: '$$ROOT' } } }
          ])
        : Promise.resolve([]),
      canAggregate
        ? Message.aggregate([
            {
              $match: {
                room: { $in: dmRoomIds },
                isDeleted: { $ne: true },
                isBot: { $ne: true },
                sender: { $ne: reqUserFilterId },
                'seenBy.user': { $ne: reqUserFilterId }
              }
            },
            { $group: { _id: '$room', count: { $sum: 1 } } }
          ]).catch(() => [])
        : Promise.resolve([])
    ]);

    const peerSummaryById = new Map();
    await Promise.all(
      (peerUsers || []).map(async (u) => {
        const pid = u?._id?.toString?.();
        if (!pid) return;
        peerSummaryById.set(pid, await formatDmUserSummary(io, u, onlineUserIds));
      })
    );

    const lastMessageByRoomId = new Map();
    const unreadCountByRoomId = new Map();
    (latestDocs || []).forEach((entry) => {
      if (entry?._id) {
        lastMessageByRoomId.set(entry._id.toString(), formatLastMessagePreview(entry.lastMessage));
      }
    });
    (unreadDocs || []).forEach((entry) => {
      if (entry?._id && typeof entry.count === 'number') {
        unreadCountByRoomId.set(entry._id.toString(), entry.count);
      }
    });

    const dmRoomByPeerId = new Map();
    dmRooms.forEach((r) => {
      const peer = (r.dmParticipants || []).find((p) => {
        const pid = getRefIdString(p);
        return pid && pid !== uid;
      });
      const pid = getRefIdString(peer);
      if (pid) {
        dmRoomByPeerId.set(pid, r);
      }
    });

    const activeFriendIds = new Set();
    const friends = [];
    const incomingRequests = [];
    const outgoingRequests = [];

    for (const rel of relationDocs) {
      const reqId = getRefIdString(rel.requester);
      const recId = getRefIdString(rel.recipient);
      if (!reqId || !recId) continue;

      const isRequester = reqId === uid;
      const otherId = isRequester ? recId : reqId;
      const otherSummary = peerSummaryById.get(otherId);
      if (!otherSummary) continue;

      if (rel.status === 'accepted') {
        activeFriendIds.add(otherId);
        const existingDm = dmRoomByPeerId.get(otherId);
        const existingDmId = existingDm?._id ? existingDm._id.toString() : null;
        const lastMessage = existingDmId ? lastMessageByRoomId.get(existingDmId) || null : null;

        friends.push({
          ...otherSummary,
          friendshipId: rel._id.toString(),
          acceptedAt: rel.acceptedAt || rel.updatedAt,
          sharedRoom: rel.sharedRoom ? { _id: rel.sharedRoom._id.toString(), name: rel.sharedRoom.name } : null,
          dmRoomId: existingDmId,
          unreadCount: existingDmId ? unreadCountByRoomId.get(existingDmId) || 0 : 0,
          notificationPrefs: existingDm ? getDmNotificationPrefsForUser(existingDm, uid) : undefined,
          lastMessage
        });
      } else if (rel.status === 'pending') {
        const entry = {
          _id: rel._id.toString(),
          user: otherSummary,
          room: rel.sharedRoom ? { _id: rel.sharedRoom._id.toString(), name: rel.sharedRoom.name } : null,
          createdAt: rel.createdAt
        };
        if (isRequester) {
          outgoingRequests.push(entry);
        } else {
          incomingRequests.push(entry);
        }
      }
    }

    const dmThreads = [];
    for (const dmRoom of dmRooms) {
      const rid = dmRoom._id.toString();
      const peerRef = (dmRoom.dmParticipants || []).find((p) => {
        const pid = getRefIdString(p);
        return pid && pid !== uid;
      });
      const peerId = getRefIdString(peerRef);
      if (!peerId) continue;
      const peerSummary = peerSummaryById.get(peerId);
      if (!peerSummary) continue;
      const areFriends = activeFriendIds.has(peerId);
      const lastMessage = lastMessageByRoomId.get(rid) || null;

      // Keep unfriended DMs discoverable in Read-Only mode only if they actually contain chat history
      if (!areFriends && !lastMessage) continue;

      dmThreads.push({
        roomId: rid,
        peerUser: peerSummary,
        areFriends,
        isReadOnly: !areFriends,
        unreadCount: unreadCountByRoomId.get(rid) || 0,
        notificationPrefs: getDmNotificationPrefsForUser(dmRoom, uid),
        lastMessage,
        updatedAt: lastMessage?.createdAt || dmRoom.updatedAt || dmRoom.createdAt
      });
    }

    friends.sort((a, b) => {
      const tA = new Date(a.lastMessage?.createdAt || 0).getTime();
      const tB = new Date(b.lastMessage?.createdAt || 0).getTime();
      if (tA !== tB) return tB - tA;
      if (Boolean(a.isOnline) !== Boolean(b.isOnline)) return a.isOnline ? -1 : 1;
      return (a.username || '').localeCompare(b.username || '');
    });

    dmThreads.sort((a, b) => new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime());

    res.json({
      friends,
      incomingRequests,
      outgoingRequests,
      dmThreads
    });
  } catch (error) {
    console.error('❌ Fetch friends overview error:', error);
    res.status(500).json({ error: 'Failed to load friends and DMs' });
  }
});

// Get relationship map for the authenticated user while inside a shared room
router.get('/room-statuses/:roomId', authMiddleware, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.roomId)) {
      return res.status(400).json({ error: 'Invalid room ID' });
    }

    const [room, requester] = await Promise.all([
      Room.findById(req.params.roomId).select('isDM isPrivate isPersonal owner users invitedUsers kickedUsers').lean(),
      User.findById(req.userId).select('isAdmin').lean()
    ]);

    if (!room) return res.status(404).json({ error: 'Room not found' });
    const access = await checkRoomAccess(room, req.userId, requester);
    if (!access.allowed) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const docs = await FriendRequest.find({
      $or: [{ requester: req.userId }, { recipient: req.userId }]
    })
      .select('requester recipient status')
      .lean();

    const uid = req.userId.toString();
    const statuses = {};
    for (const d of docs) {
      const reqStr = d.requester?.toString?.();
      const recStr = d.recipient?.toString?.();
      if (!reqStr || !recStr) continue;
      const otherId = reqStr === uid ? recStr : reqStr;
      if (d.status === 'accepted') {
        statuses[otherId] = { status: 'friends', requestId: d._id.toString() };
      } else if (d.status === 'pending') {
        statuses[otherId] = {
          status: reqStr === uid ? 'outgoing' : 'incoming',
          requestId: d._id.toString()
        };
      }
    }

    res.json({ statuses });
  } catch (error) {
    console.error('❌ Fetch room friend statuses error:', error);
    res.status(500).json({ error: 'Failed to fetch relationship statuses' });
  }
});

// Exact lookup of a single user by their Unique ID (no directory/prefix browsing)
router.get('/search', authMiddleware, friendSearchLimiter, async (req, res) => {
  try {
    const normalized = normalizeUniqueId(req.query.uniqueId || req.query.q);
    if (!normalized) {
      return res.status(400).json({ error: 'Enter a valid Unique ID (e.g. CH-7K9P2M).' });
    }

    const targetUser = await User.findOne({ uniqueId: normalized }).select(SUMMARY_FIELDS).lean();
    if (!targetUser) {
      return res.status(404).json({ error: 'No user found with that Unique ID.' });
    }

    const io = req.app.get('io');
    const isSelf = targetUser._id.toString() === req.userId.toString();
    const summary = await formatDmUserSummary(io, targetUser);

    if (isSelf) {
      return res.json({
        user: summary,
        isSelf: true,
        relationship: { status: 'self', requestId: null, dmRoomId: null }
      });
    }

    const relation = await getFriendPairRelation(req.userId, targetUser._id);
    let dmRoomId = null;
    if (relation.status === 'friends' && relation.pairKey) {
      const dmRoom = await Room.findOne({ dmKey: relation.pairKey }).select('_id').lean();
      dmRoomId = dmRoom?._id ? dmRoom._id.toString() : null;
    }

    res.json({
      user: summary,
      isSelf: false,
      relationship: {
        status: relation.status,
        requestId: relation.requestId,
        dmRoomId
      }
    });
  } catch (error) {
    console.error('❌ Search user by uniqueId error:', error);
    res.status(500).json({ error: 'Failed to search user' });
  }
});

// Send a friend request either from a shared non-DM room OR directly via exact Unique ID
router.post('/request', authMiddleware, async (req, res) => {
  try {
    const { recipientId, roomId, uniqueId } = req.body || {};
    const io = req.app.get('io');

    let targetRecipientId = recipientId;
    let sharedRoomRef = roomId || null;
    let recipientUsername = 'User';

    if (!roomId && uniqueId) {
      const normalized = normalizeUniqueId(uniqueId);
      if (!normalized) {
        return res.status(400).json({ error: 'Enter a valid Unique ID (e.g. CH-7K9P2M).' });
      }
      const targetUser = await User.findOne({ uniqueId: normalized }).select('username uniqueId').lean();
      if (!targetUser) {
        return res.status(404).json({ error: 'No user found with that Unique ID.' });
      }
      targetRecipientId = targetUser._id.toString();
      if (targetRecipientId === req.userId.toString()) {
        return res.status(400).json({ error: 'You cannot send a friend request to yourself.' });
      }
      sharedRoomRef = null;
      recipientUsername = targetUser.username || 'User';
    } else {
      const eligibility = await verifySharedRoomEligibility({
        io,
        roomId,
        requesterId: req.userId,
        recipientId
      });
      if (!eligibility.ok) {
        return res.status(eligibility.status).json({ error: eligibility.error });
      }
      targetRecipientId = recipientId;
      sharedRoomRef = roomId;
      recipientUsername = eligibility.recipientUser?.username || 'User';
    }

    const pairKey = buildSortedPairKey(req.userId, targetRecipientId);
    const existing = await FriendRequest.findOne({ pairKey });

    if (existing) {
      if (existing.status === 'accepted') {
        return res.json({
          status: 'friends',
          requestId: existing._id.toString(),
          message: 'You are already friends.'
        });
      }

      if (existing.requester.toString() === req.userId.toString()) {
        return res.json({
          status: 'outgoing',
          requestId: existing._id.toString(),
          message: 'Friend request already sent.'
        });
      }

      // Recipient already sent an incoming request -> mutually accept immediately
      existing.status = 'accepted';
      existing.acceptedAt = new Date();
      if (!existing.sharedRoom && sharedRoomRef) {
        existing.sharedRoom = sharedRoomRef;
      }
      await existing.save();

      const dmRoom = await findOrCreateDmRoom({ userIdA: req.userId, userIdB: targetRecipientId });
      await emitFriendshipUpdate({
        io,
        userIds: [req.userId, targetRecipientId],
        targetUserId: targetRecipientId,
        reason: 'accepted',
        areFriends: true
      });

      return res.json({
        status: 'friends',
        autoAccepted: true,
        requestId: existing._id.toString(),
        dmRoomId: dmRoom?._id?.toString?.() || null,
        message: 'Friend request accepted!'
      });
    }

    let created;
    try {
      created = await FriendRequest.create({
        requester: req.userId,
        recipient: targetRecipientId,
        pairKey,
        status: 'pending',
        sharedRoom: sharedRoomRef
      });
    } catch (dupErr) {
      if (dupErr?.code === 11000) {
        const raced = await FriendRequest.findOne({ pairKey });
        return res.json({
          status: raced?.status === 'accepted' ? 'friends' : 'outgoing',
          requestId: raced?._id?.toString?.() || null
        });
      }
      throw dupErr;
    }

    await emitFriendshipUpdate({
      io,
      userIds: [req.userId, targetRecipientId],
      targetUserId: req.userId,
      reason: 'request_sent'
    });

    res.status(201).json({
      status: 'outgoing',
      requestId: created._id.toString(),
      message: `Friend request sent to ${recipientUsername}`
    });
  } catch (error) {
    console.error('❌ Send friend request error:', error);
    res.status(500).json({ error: 'Failed to send friend request' });
  }
});

// Accept an incoming friend request (recipient only)
router.post('/requests/:requestId/accept', authMiddleware, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.requestId)) {
      return res.status(400).json({ error: 'Invalid request ID' });
    }

    const requestDoc = await FriendRequest.findById(req.params.requestId);
    if (!requestDoc) {
      return res.status(404).json({ error: 'Friend request not found' });
    }
    if (requestDoc.recipient.toString() !== req.userId.toString()) {
      return res.status(403).json({ error: 'Only the recipient can accept this friend request' });
    }

    if (requestDoc.status !== 'accepted') {
      requestDoc.status = 'accepted';
      requestDoc.acceptedAt = new Date();
      await requestDoc.save();
    }

    const dmRoom = await findOrCreateDmRoom({
      userIdA: requestDoc.requester,
      userIdB: requestDoc.recipient
    });

    const io = req.app.get('io');
    await emitFriendshipUpdate({
      io,
      userIds: [requestDoc.requester, requestDoc.recipient],
      targetUserId: req.userId,
      reason: 'accepted',
      areFriends: true
    });

    res.json({
      status: 'friends',
      requestId: requestDoc._id.toString(),
      dmRoomId: dmRoom?._id?.toString?.() || null,
      message: 'Friend request accepted'
    });
  } catch (error) {
    console.error('❌ Accept friend request error:', error);
    res.status(500).json({ error: 'Failed to accept friend request' });
  }
});

// Decline an incoming request or cancel an outgoing request
router.post('/requests/:requestId/decline', authMiddleware, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.requestId)) {
      return res.status(400).json({ error: 'Invalid request ID' });
    }

    const requestDoc = await FriendRequest.findById(req.params.requestId);
    if (!requestDoc) {
      return res.status(404).json({ error: 'Friend request not found' });
    }

    const uid = req.userId.toString();
    const isParticipant =
      requestDoc.requester.toString() === uid || requestDoc.recipient.toString() === uid;
    if (!isParticipant) {
      return res.status(403).json({ error: 'Not authorized' });
    }
    if (requestDoc.status !== 'pending') {
      return res.status(400).json({ error: 'Only pending requests can be declined or cancelled' });
    }

    const otherId = requestDoc.requester.toString() === uid ? requestDoc.recipient : requestDoc.requester;
    await FriendRequest.deleteOne({ _id: requestDoc._id });

    const io = req.app.get('io');
    await emitFriendshipUpdate({
      io,
      userIds: [req.userId, otherId],
      targetUserId: req.userId,
      reason: 'declined'
    });

    res.json({ status: 'none', message: 'Friend request removed' });
  } catch (error) {
    console.error('❌ Decline friend request error:', error);
    res.status(500).json({ error: 'Failed to update friend request' });
  }
});

// Open or create 1v1 DM conversation (strictly restricted to active friends)
router.post('/dm/:friendUserId', authMiddleware, async (req, res) => {
  try {
    const dmRoom = await findOrCreateDmRoom({
      userIdA: req.userId,
      userIdB: req.params.friendUserId
    });

    res.json({
      roomId: dmRoom._id.toString(),
      room: {
        _id: dmRoom._id,
        isDM: true,
        dmParticipants: dmRoom.dmParticipants
      }
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('❌ Open DM error:', error);
    res.status(500).json({ error: 'Failed to open direct message' });
  }
});

// Update viewer's per-DM notification and call-ringing preferences
router.patch('/dm/:roomId/notifications', authMiddleware, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.roomId)) {
      return res.status(400).json({ error: 'Invalid DM room ID' });
    }

    const room = await Room.findById(req.params.roomId);
    if (!room || !room.isDM) {
      return res.status(404).json({ error: 'DM conversation not found' });
    }

    const uid = req.userId.toString();
    const isParticipant = Array.isArray(room.dmParticipants) &&
      room.dmParticipants.some((p) => (p?._id || p)?.toString?.() === uid);
    if (!isParticipant) {
      return res.status(403).json({ error: 'Only DM participants can update DM notification settings' });
    }

    const existing = getDmNotificationPrefsForUser(room, uid);
    const hasMutedFlag = typeof req.body?.mutedNotifications === 'boolean';
    const hasMsgFlag = typeof req.body?.messageNotifications === 'boolean';
    const hasCallRingFlag = typeof req.body?.callRinging === 'boolean';

    if (!hasMutedFlag && !hasMsgFlag && !hasCallRingFlag) {
      return res.status(400).json({ error: 'Specify mutedNotifications/messageNotifications or callRinging' });
    }

    const nextMuted = hasMutedFlag
      ? Boolean(req.body.mutedNotifications)
      : hasMsgFlag
        ? !req.body.messageNotifications
        : existing.mutedNotifications;
    const nextCallRinging = hasCallRingFlag ? Boolean(req.body.callRinging) : existing.callRinging;

    const currentList = Array.isArray(room.dmNotificationPrefs) ? room.dmNotificationPrefs : [];
    const entryIndex = currentList.findIndex((p) => (p?.user?._id || p?.user)?.toString?.() === uid);
    const updatedEntry = {
      user: req.userId,
      mutedNotifications: nextMuted,
      callRinging: nextCallRinging,
      updatedAt: new Date()
    };

    if (entryIndex >= 0) {
      currentList[entryIndex] = updatedEntry;
    } else {
      currentList.push(updatedEntry);
    }
    room.dmNotificationPrefs = currentList;

    if (typeof room.save === 'function') {
      await room.save();
    } else if (typeof Room.updateOne === 'function') {
      await Room.updateOne({ _id: room._id }, { $set: { dmNotificationPrefs: currentList } });
    }

    const normalized = getDmNotificationPrefsForUser(room, uid);
    const payload = {
      roomId: room._id.toString(),
      ...normalized
    };

    const io = req.app.get('io');
    if (io) {
      io.to(`user:${uid}`).emit('dmNotificationPrefsUpdated', payload);
    }

    res.json(payload);
  } catch (error) {
    console.error('❌ Update DM notification settings error:', error);
    res.status(500).json({ error: 'Failed to update DM notification settings' });
  }
});

// Shared check for whether userId can invite friends into target room
const evaluateRoomInvitePermission = async ({ io, roomId, userId }) => {
  if (!mongoose.Types.ObjectId.isValid(roomId)) {
    return { ok: false, status: 400, error: 'Invalid room ID' };
  }

  const [room, user] = await Promise.all([
    Room.findById(roomId).select('name isDM isPrivate isPersonal owner users invitedUsers kickedUsers').lean(),
    User.findById(userId).select('username profilePicture isAdmin').lean()
  ]);

  if (!room) return { ok: false, status: 404, error: 'Room not found' };
  if (room.isDM) return { ok: false, status: 400, error: 'Cannot invite friends into a 1v1 DM' };
  if (room.isPersonal) return { ok: false, status: 403, error: 'Personal rooms are strictly owner-only' };
  if (!user) return { ok: false, status: 404, error: 'User not found' };

  const uidStr = userId.toString();
  const isOwner = Boolean(room.owner && room.owner.toString() === uidStr);
  const isAdmin = Boolean(user.isAdmin);

  if (room.isPrivate) {
    if (!isOwner && !isAdmin) {
      return { ok: false, status: 403, error: 'Only the room owner can invite friends into a private room' };
    }
    return { ok: true, room, user };
  }

  const access = await checkRoomAccess(room, uidStr, user);
  if (!access.allowed) {
    return { ok: false, status: 403, error: 'You do not have access to this room' };
  }

  const inUsers = Array.isArray(room.users) && room.users.some((u) => u.toString() === uidStr);
  const inInvited = Array.isArray(room.invitedUsers) && room.invitedUsers.some((u) => u.toString() === uidStr);
  const activeInRoom = !isOwner && !inUsers && !inInvited && io
    ? await hasActiveUserSocket(io, uidStr, roomId.toString())
    : false;
  if (!isOwner && !isAdmin && !inUsers && !inInvited && !activeInRoom) {
    return { ok: false, status: 403, error: 'Enter the room before inviting friends' };
  }

  return { ok: true, room, user };
};

// Collect IDs of users currently active inside this specific room (live sockets + recent /join grace)
const collectCurrentRoomMemberIds = async ({ io, room }) => {
  const memberIds = new Set();
  const rid = room?._id?.toString?.() || '';
  if (!rid) return memberIds;

  if (io) {
    const [liveMap] = await Promise.all([
      getLiveRoomUsersMap(io, rid),
      filterAndPruneStaleRoomUsers(Room, io, rid, room.users || []).catch(() => {})
    ]);
    for (const uid of liveMap.keys()) {
      memberIds.add(uid);
    }
    (room.users || []).forEach((u) => {
      const uid = (u?._id || u)?.toString?.() || '';
      if (uid && hasPendingRoomJoin(rid, uid)) {
        memberIds.add(uid);
      }
    });
    return memberIds;
  }

  (room.users || []).forEach((u) => memberIds.add((u._id || u).toString()));
  return memberIds;
};

// List ONLY accepted friends who are NOT currently in this room yet (for "+" -> Invite Friend)
router.get('/invitable/:roomId', authMiddleware, async (req, res) => {
  try {
    const io = req.app.get('io');
    const perm = await evaluateRoomInvitePermission({
      io,
      roomId: req.params.roomId,
      userId: req.userId
    });
    if (!perm.ok) {
      return res.status(perm.status).json({ error: perm.error });
    }

    const uid = req.userId.toString();
    const [friendDocs, pendingInvites, inRoomIds, onlineUserIds] = await Promise.all([
      FriendRequest.find({
        status: 'accepted',
        $or: [{ requester: req.userId }, { recipient: req.userId }]
      })
        .populate('requester', SUMMARY_FIELDS)
        .populate('recipient', SUMMARY_FIELDS)
        .lean(),
      RoomInvite.find({
        room: req.params.roomId,
        sender: req.userId,
        status: 'pending'
      })
        .select('recipient _id')
        .lean(),
      collectCurrentRoomMemberIds({ io, room: perm.room }),
      io ? getOnlineUserIdSet(io) : Promise.resolve(null)
    ]);

    const pendingByRecipient = new Map();
    pendingInvites.forEach((inv) => {
      if (inv?.recipient) pendingByRecipient.set(inv.recipient.toString(), inv._id.toString());
    });

    const invitable = [];
    for (const rel of friendDocs) {
      const otherRaw =
        rel.requester?._id?.toString() === uid ? rel.recipient : rel.requester;
      const fid = otherRaw?._id?.toString?.();
      if (!fid || inRoomIds.has(fid)) continue;
      const summary = await formatDmUserSummary(io, otherRaw, onlineUserIds);
      invitable.push({
        ...summary,
        alreadyInvited: pendingByRecipient.has(fid),
        inviteId: pendingByRecipient.get(fid) || null
      });
    }

    invitable.sort((a, b) => {
      if (Boolean(a.isOnline) !== Boolean(b.isOnline)) return a.isOnline ? -1 : 1;
      return (a.username || '').localeCompare(b.username || '');
    });

    res.json({ friends: invitable });
  } catch (error) {
    console.error('❌ Fetch invitable friends error:', error);
    res.status(500).json({ error: 'Failed to load friends to invite' });
  }
});

// Send a room invite inside 1v1 DM + push live notification to recipient
router.post('/room-invites', authMiddleware, async (req, res) => {
  try {
    const { roomId, friendId } = req.body || {};
    if (!mongoose.Types.ObjectId.isValid(roomId) || !mongoose.Types.ObjectId.isValid(friendId)) {
      return res.status(400).json({ error: 'Valid roomId and friendId are required' });
    }
    if (friendId.toString() === req.userId.toString()) {
      return res.status(400).json({ error: 'Cannot invite yourself' });
    }

    const friends = await areUsersFriends(req.userId, friendId);
    if (!friends) {
      return res.status(403).json({ error: 'Only accepted friends can be invited to rooms' });
    }

    const io = req.app.get('io');
    const perm = await evaluateRoomInvitePermission({ io, roomId, userId: req.userId });
    if (!perm.ok) {
      return res.status(perm.status).json({ error: perm.error });
    }

    const inRoomIds = await collectCurrentRoomMemberIds({ io, room: perm.room });
    if (inRoomIds.has(friendId.toString())) {
      return res.status(400).json({ error: 'This friend is already in the room' });
    }

    const existingPending = await RoomInvite.findOne({
      room: roomId,
      sender: req.userId,
      recipient: friendId,
      status: 'pending'
    }).lean();

    if (existingPending) {
      return res.json({
        alreadyInvited: true,
        inviteId: existingPending._id.toString(),
        dmRoomId: existingPending.dmRoom?.toString?.() || null,
        message: 'Room invite already sent in DM'
      });
    }

    const dmRoom = await findOrCreateDmRoom({ userIdA: req.userId, userIdB: friendId });
    const inviteDoc = await RoomInvite.create({
      room: roomId,
      sender: req.userId,
      recipient: friendId,
      dmRoom: dmRoom._id,
      status: 'pending'
    });

    const dmRoomIdStr = dmRoom._id.toString();
    const senderSummary = perm.user;
    const inviteMsg = await Message.create({
      room: dmRoom._id,
      sender: req.userId,
      senderUsername: senderSummary?.username || 'User',
      content: `Invited you to join #${perm.room.name}`,
      isBot: false,
      roomInvite: {
        inviteId: inviteDoc._id,
        roomId: perm.room._id,
        roomName: perm.room.name,
        isPrivate: Boolean(perm.room.isPrivate),
        status: 'pending'
      },
      ipAddress: req.clientIP || 'unknown'
    });

    inviteDoc.message = inviteMsg._id;
    await inviteDoc.save();

    const msgPayload = {
      ...inviteMsg.toObject(),
      sender: {
        _id: req.userId,
        username: senderSummary?.username || 'User',
        avatar: '',
        profilePicture: sanitizeProfilePicture(senderSummary?.profilePicture)
      }
    };

    if (io) {
      const friendPrefs = getDmNotificationPrefsForUser(dmRoom, friendId);
      const senderAvatar = sanitizeProfilePicture(senderSummary?.profilePicture);
      io.to(dmRoomIdStr).emit('messageReceived', msgPayload);
      io.to(`user:${friendId}`).emit('dmActivityUpdated', {
        roomId: dmRoomIdStr,
        senderId: req.userId.toString(),
        senderUsername: senderSummary?.username || 'User',
        senderProfilePicture: senderAvatar,
        content: `📩 Invited you to #${perm.room.name}`,
        recipientMutedNotifications: friendPrefs.mutedNotifications,
        recipientCallRinging: friendPrefs.callRinging,
        createdAt: inviteMsg.createdAt
      });
      if (!friendPrefs.mutedNotifications) {
        backgroundPushHub.sendToUser(friendId, 'dm_message', {
          roomId: dmRoomIdStr,
          senderId: req.userId.toString(),
          senderUsername: senderSummary?.username || 'User',
          senderProfilePicture: senderAvatar,
          content: `📩 Invited you to #${perm.room.name}`,
          recipientMutedNotifications: false,
          recipientCallRinging: friendPrefs.callRinging,
          createdAt: inviteMsg.createdAt
        });
      }
      io.to(`user:${req.userId}`).emit('dmActivityUpdated', {
        roomId: dmRoomIdStr,
        senderId: req.userId.toString(),
        senderUsername: senderSummary?.username || 'User',
        senderProfilePicture: senderAvatar,
        content: `📩 Invited you to #${perm.room.name}`,
        createdAt: inviteMsg.createdAt
      });
      io.to(`user:${friendId}`).emit('roomInviteReceived', {
        inviteId: inviteDoc._id.toString(),
        roomId: perm.room._id.toString(),
        roomName: perm.room.name,
        isPrivate: Boolean(perm.room.isPrivate),
        dmRoomId: dmRoomIdStr,
        senderId: req.userId.toString(),
        senderUsername: senderSummary?.username || 'User',
        senderProfilePicture: senderAvatar,
        recipientMutedNotifications: friendPrefs.mutedNotifications,
        createdAt: inviteMsg.createdAt
      });
    }

    res.status(201).json({
      inviteId: inviteDoc._id.toString(),
      dmRoomId: dmRoomIdStr,
      message: `Room invite sent to friend in DM`
    });
  } catch (error) {
    console.error('❌ Send room invite error:', error);
    res.status(500).json({ error: 'Failed to send room invite' });
  }
});

// Accept or reject a room invite strictly from inside 1v1 DM
router.post('/room-invites/:inviteId/respond', authMiddleware, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.inviteId)) {
      return res.status(400).json({ error: 'Invalid invite ID' });
    }
    const rawAction = String(req.body?.action || '').trim().toLowerCase();
    if (rawAction !== 'accept' && rawAction !== 'reject') {
      return res.status(400).json({ error: 'Action must be accept or reject' });
    }

    const inviteDoc = await RoomInvite.findById(req.params.inviteId);
    if (!inviteDoc) {
      return res.status(404).json({ error: 'Room invite not found' });
    }
    if (inviteDoc.recipient.toString() !== req.userId.toString()) {
      return res.status(403).json({ error: 'Only the invited friend can respond to this invite' });
    }

    const targetRoom = await Room.findById(inviteDoc.room)
      .select('name isPrivate isPersonal isDM owner users invitedUsers kickedUsers')
      .lean();
    if (!targetRoom || targetRoom.isDM || targetRoom.isPersonal) {
      return res.status(404).json({ error: 'This room is no longer available' });
    }

    const nextStatus = rawAction === 'accept' ? 'accepted' : 'rejected';
    if (nextStatus === 'accepted') {
      const accessCheck = await checkRoomAccess(targetRoom, req.userId);
      if (accessCheck.isKicked) {
        return res.status(403).json({
          error: `You cannot join #${targetRoom.name} while your room kick is active (${formatRemainingKickDuration(accessCheck.kickedUntil)} left).`,
          isKicked: true,
          kickedUntil: accessCheck.kickedUntil
        });
      }
      const stillFriends = await areUsersFriends(inviteDoc.sender, inviteDoc.recipient);
      if (!stillFriends) {
        return res.status(403).json({ error: 'You must still be friends to accept this room invite' });
      }
      await Room.findByIdAndUpdate(inviteDoc.room, {
        $addToSet: { users: req.userId, invitedUsers: req.userId }
      });
    }

    const respondedAt = new Date();
    if (inviteDoc.status === 'pending') {
      inviteDoc.status = nextStatus;
      inviteDoc.respondedAt = respondedAt;
      await inviteDoc.save();
    }

    if (inviteDoc.message && typeof Message.updateOne === 'function') {
      await Message.updateOne(
        { _id: inviteDoc.message },
        {
          $set: {
            'roomInvite.status': inviteDoc.status,
            'roomInvite.respondedAt': inviteDoc.respondedAt || respondedAt
          }
        }
      );
    }

    const io = req.app.get('io');
    const dmRoomIdStr = inviteDoc.dmRoom ? inviteDoc.dmRoom.toString() : '';
    const updatePayload = {
      inviteId: inviteDoc._id.toString(),
      messageId: inviteDoc.message ? inviteDoc.message.toString() : null,
      dmRoomId: dmRoomIdStr,
      roomId: inviteDoc.room.toString(),
      roomName: targetRoom.name,
      isPrivate: Boolean(targetRoom.isPrivate),
      status: inviteDoc.status,
      respondedAt: (inviteDoc.respondedAt || respondedAt).toISOString()
    };

    if (io) {
      if (dmRoomIdStr) {
        io.to(dmRoomIdStr).emit('roomInviteUpdated', updatePayload);
      }
      io.to(`user:${inviteDoc.sender}`).to(`user:${inviteDoc.recipient}`).emit('roomInviteUpdated', updatePayload);
    }

    res.json(updatePayload);
  } catch (error) {
    console.error('❌ Respond room invite error:', error);
    res.status(500).json({ error: 'Failed to respond to room invite' });
  }
});

// Unfriend a user (existing 1v1 DM history stays read-only)
router.delete('/:friendUserId', authMiddleware, async (req, res) => {
  try {
    const pairKey = buildSortedPairKey(req.userId, req.params.friendUserId);
    if (!pairKey) {
      return res.status(400).json({ error: 'Invalid friend user ID' });
    }

    const removed = await FriendRequest.findOneAndDelete({
      pairKey,
      status: 'accepted'
    });

    if (!removed) {
      return res.status(404).json({ error: 'Friendship not found' });
    }

    const io = req.app.get('io');
    await emitFriendshipUpdate({
      io,
      userIds: [req.userId, req.params.friendUserId],
      targetUserId: req.userId,
      reason: 'unfriended',
      areFriends: false
    });

    res.json({ status: 'none', message: 'Unfriended. Any existing 1v1 DM is now read-only.' });
  } catch (error) {
    console.error('❌ Unfriend error:', error);
    res.status(500).json({ error: 'Failed to unfriend user' });
  }
});

module.exports = router;
