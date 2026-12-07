const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const authMiddleware = require('../middleware/authMiddleware');
const FriendRequest = require('../models/FriendRequest');
const Room = require('../models/Room');
const Message = require('../models/Message');
const User = require('../models/User');
const { checkRoomAccess } = require('../utils/roomAccess');
const {
  buildSortedPairKey,
  verifySharedRoomEligibility,
  findOrCreateDmRoom,
  formatDmUserSummary,
  emitFriendshipUpdate
} = require('../utils/friendship');

const SUMMARY_FIELDS = 'username profilePicture isOnline isAdmin';

const formatLastMessagePreview = (msg) => {
  if (!msg) return null;
  if (msg.isDeleted) {
    return {
      content: 'This message was deleted',
      fileUrl: '',
      audioUrl: '',
      isDeleted: true,
      senderId: msg.sender ? msg.sender.toString() : null,
      senderUsername: msg.senderUsername || 'User',
      createdAt: msg.createdAt
    };
  }
  return {
    content: msg.content || '',
    fileUrl: msg.fileUrl || '',
    audioUrl: msg.audioUrl || '',
    isDeleted: false,
    senderId: msg.sender ? msg.sender.toString() : null,
    senderUsername: msg.senderUsername || 'User',
    createdAt: msg.createdAt
  };
};

// Get user's friends, pending friend requests, and 1v1 DM threads
router.get('/overview', authMiddleware, async (req, res) => {
  try {
    const uid = req.userId.toString();
    const io = req.app.get('io');

    const [relationDocs, dmRooms] = await Promise.all([
      FriendRequest.find({
        $or: [{ requester: req.userId }, { recipient: req.userId }]
      })
        .populate('requester', SUMMARY_FIELDS)
        .populate('recipient', SUMMARY_FIELDS)
        .populate('sharedRoom', 'name')
        .sort({ updatedAt: -1 })
        .lean(),
      Room.find({
        isDM: true,
        dmParticipants: req.userId
      })
        .select('dmKey dmParticipants updatedAt createdAt')
        .populate('dmParticipants', SUMMARY_FIELDS)
        .sort({ updatedAt: -1 })
        .lean()
    ]);

    const dmRoomIds = dmRooms.map((r) => r._id).filter(Boolean);
    const lastMessageByRoomId = new Map();

    if (dmRoomIds.length > 0 && typeof Message.aggregate === 'function') {
      const latestDocs = await Message.aggregate([
        { $match: { room: { $in: dmRoomIds } } },
        { $sort: { createdAt: -1 } },
        { $group: { _id: '$room', lastMessage: { $first: '$$ROOT' } } }
      ]);
      latestDocs.forEach((entry) => {
        if (entry?._id) {
          lastMessageByRoomId.set(entry._id.toString(), formatLastMessagePreview(entry.lastMessage));
        }
      });
    }

    const dmRoomByPeerId = new Map();
    dmRooms.forEach((r) => {
      const peer = (r.dmParticipants || []).find((p) => p && p._id?.toString() !== uid);
      if (peer?._id) {
        dmRoomByPeerId.set(peer._id.toString(), r);
      }
    });

    const activeFriendIds = new Set();
    const friends = [];
    const incomingRequests = [];
    const outgoingRequests = [];

    for (const rel of relationDocs) {
      const reqUser = rel.requester;
      const recUser = rel.recipient;
      if (!reqUser?._id || !recUser?._id) continue;

      const isRequester = reqUser._id.toString() === uid;
      const otherRaw = isRequester ? recUser : reqUser;
      const otherId = otherRaw._id.toString();
      const otherSummary = await formatDmUserSummary(io, otherRaw);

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
      const peerRaw = (dmRoom.dmParticipants || []).find((p) => p && p._id?.toString() !== uid);
      if (!peerRaw?._id) continue;
      const peerId = peerRaw._id.toString();
      const areFriends = activeFriendIds.has(peerId);
      const lastMessage = lastMessageByRoomId.get(rid) || null;

      // Keep unfriended DMs discoverable in Read-Only mode only if they actually contain chat history
      if (!areFriends && !lastMessage) continue;

      dmThreads.push({
        roomId: rid,
        peerUser: await formatDmUserSummary(io, peerRaw),
        areFriends,
        isReadOnly: !areFriends,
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
      Room.findById(req.params.roomId).select('isDM isPrivate isPersonal owner users').lean(),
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

// Send a friend request strictly from inside a shared non-DM room
router.post('/request', authMiddleware, async (req, res) => {
  try {
    const { recipientId, roomId } = req.body || {};
    const io = req.app.get('io');

    const eligibility = await verifySharedRoomEligibility({
      io,
      roomId,
      requesterId: req.userId,
      recipientId
    });
    if (!eligibility.ok) {
      return res.status(eligibility.status).json({ error: eligibility.error });
    }

    const pairKey = buildSortedPairKey(req.userId, recipientId);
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
      if (!existing.sharedRoom) {
        existing.sharedRoom = roomId;
      }
      await existing.save();

      const dmRoom = await findOrCreateDmRoom({ userIdA: req.userId, userIdB: recipientId });
      await emitFriendshipUpdate({
        io,
        userIds: [req.userId, recipientId],
        targetUserId: recipientId,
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
        recipient: recipientId,
        pairKey,
        status: 'pending',
        sharedRoom: roomId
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
      userIds: [req.userId, recipientId],
      targetUserId: req.userId,
      reason: 'request_sent'
    });

    res.status(201).json({
      status: 'outgoing',
      requestId: created._id.toString(),
      message: `Friend request sent to ${eligibility.recipientUser.username}`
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
