const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const Room = require('../models/Room');
const User = require('../models/User');
const Message = require('../models/Message');
const authMiddleware = require('../middleware/authMiddleware');
const { sanitizeProfilePicture } = require('../utils/avatarFilter');
const { hashRoomPassword, verifyRoomPassword } = require('../utils/roomPassword');
const {
  ROOM_KICK_DURATION_HOURS,
  ROOM_KICK_DURATION_MS,
  checkRoomAccess,
  canCreatePersonalRoom,
  filterVisibleUsers,
  getAdminIdSet,
  getActiveRoomKick,
  getActiveKickedUsersList,
  formatRemainingKickDuration
} = require('../utils/roomAccess');
const { evaluateDmRoomPermission, buildDmMetaForViewer } = require('../utils/friendship');
const {
  getMergedRoomUsers,
  mergeRoomUsersWithLivePresence,
  getLiveRoomsUsersMap,
  filterAndPruneStaleRoomUsers,
  markPendingRoomJoin,
  hasPendingRoomJoin,
  clearPendingRoomJoin,
  emitRoomPresence
} = require('../utils/roomPresence');
const { fetchCompactRoomMessages } = require('../utils/messageLoader');
const { resolveValidatedPinSnapshot } = require('../utils/replyHelper');

const ROOM_USER_FIELDS = 'username avatar profilePicture isOnline isAdmin';

const buildRoomAccessDeniedPayload = (room, permission = null) => {
  if (permission?.isKicked) {
    const remaining = formatRemainingKickDuration(permission.kickedUntil);
    return {
      error: `You were kicked from #${room.name} by the owner (${remaining} remaining).`,
      isKicked: true,
      kickedUntil: permission.kickedUntil,
      isPrivate: Boolean(room.isPrivate),
      isPersonal: Boolean(room.isPersonal),
      isDM: false,
      roomName: room.name
    };
  }
  const requiresPassword = Boolean(!room.isPersonal && !room.isDM && room.passwordProtected);
  return {
    error: room.isDM
      ? 'Access denied. Only friends in this 1v1 conversation can open this DM.'
      : room.isPersonal
      ? 'Access denied. This is a personal room.'
      : requiresPassword
      ? 'This room is password protected. Please enter the password to join.'
      : 'Access denied. You must join this private room first.',
    requiresPassword,
    isPrivate: Boolean(room.isPrivate),
    isPersonal: Boolean(room.isPersonal),
    isDM: Boolean(room.isDM),
    roomName: room.isPersonal || room.isDM ? undefined : room.name
  };
};

const sanitizeRoomUsers = (roomDoc, { includeKickedUsers = false } = {}) => {
  if (!roomDoc) return roomDoc;
  const obj = typeof roomDoc.toObject === 'function' ? roomDoc.toObject() : { ...roomDoc };
  obj.users = filterVisibleUsers(obj.users);
  if (includeKickedUsers && !obj.isDM) {
    obj.kickedUsers = getActiveKickedUsersList(roomDoc);
  } else {
    delete obj.kickedUsers;
  }
  return obj;
};

const serializeRoomWithLivePresence = async (req, roomDoc, options = {}) => {
  const roomData = sanitizeRoomUsers(roomDoc, options);
  const io = req.app.get('io');
  if (io && roomData?._id) {
    const rid = roomData._id.toString();
    const { cleanedDbUsers, liveMap } = await filterAndPruneStaleRoomUsers(Room, io, rid, roomDoc?.users);
    roomData.users = liveMap
      ? mergeRoomUsersWithLivePresence(cleanedDbUsers, liveMap)
      : await getMergedRoomUsers(io, rid, cleanedDbUsers);
  }
  return roomData;
};

const isRoomOwnerOrAdmin = async (room, userId) => {
  if (!room || !userId) return false;
  if (room.owner && room.owner.toString() === userId.toString()) return true;
  const user = await User.findById(userId).select('isAdmin').lean();
  return Boolean(user?.isAdmin);
};

const markDmRoomMessagesSeen = async ({ io, roomId, viewer }) => {
  if (!roomId || !viewer?._id || viewer.isAdmin || typeof Message.updateMany !== 'function') {
    return;
  }

  const viewerId = viewer._id;
  const seenAt = new Date();
  let newlySeenIds = [];

  if (typeof Message.find === 'function') {
    const unread = await Message.find({
      room: roomId,
      isBot: { $ne: true },
      isDeleted: { $ne: true },
      sender: { $ne: viewerId },
      'seenBy.user': { $ne: viewerId }
    })
      .select('_id')
      .lean();
    newlySeenIds = (unread || []).map((m) => m._id?.toString?.()).filter(Boolean);
    if (newlySeenIds.length === 0) return;
  }

  await Message.updateMany(
    {
      room: roomId,
      isBot: { $ne: true },
      isDeleted: { $ne: true },
      sender: { $ne: viewerId },
      'seenBy.user': { $ne: viewerId }
    },
    { $push: { seenBy: { user: viewerId, seenAt } } }
  );

  if (io && newlySeenIds.length > 0) {
    io.to(roomId.toString()).emit('messagesSeen', {
      roomId: roomId.toString(),
      messageIds: newlySeenIds,
      seenByUser: {
        _id: viewerId.toString(),
        username: viewer.username || 'User',
        profilePicture: sanitizeProfilePicture(viewer.profilePicture),
        seenAt: seenAt.toISOString()
      }
    });
  }
};

// Get all rooms with pagination (requires auth; hides other users' personal rooms unless admin)
router.get('/', authMiddleware, async (req, res) => {
  try {
    const page = parseInt(req.query.page, 10) || 1;
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 15, 1), 50);
    const skip = (page - 1) * limit;

    const adminIds = await getAdminIdSet();
    let isAdminRequester = adminIds.has(req.userId.toString());
    if (!isAdminRequester && typeof User.find !== 'function') {
      const requester = await User.findById(req.userId).select('isAdmin').lean();
      isAdminRequester = Boolean(requester?.isAdmin);
    }

    const filter = isAdminRequester
      ? { isDM: { $ne: true } }
      : { isDM: { $ne: true }, $or: [{ isPersonal: { $ne: true } }, { owner: req.userId }] };

    // Fetch count and lightweight paginated rooms in parallel (no heavy users population on list)
    const [total, rooms] = await Promise.all([
      Room.countDocuments(filter),
      Room.find(filter)
        .select('name description isPrivate isPersonal passwordProtected owner users invitedUsers kickedUsers createdAt')
        .populate('owner', 'username')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean()
    ]);

    const io = req.app.get('io');
    const liveRoomsMap = io ? await getLiveRoomsUsersMap(io) : null;
    const stalePrunes = [];

    const uidStr = req.userId.toString();
    const visibleRooms = rooms.map((room) => {
      const rid = room._id?.toString?.() || '';
      const rawUsers = Array.isArray(room.users) ? room.users : [];
      const rawInvited = Array.isArray(room.invitedUsers) ? room.invitedUsers : [];
      let memberCount = 0;
      let isMember = rawInvited.some((u) => (u?._id || u)?.toString?.() === uidStr);

      if (liveRoomsMap) {
        const liveSet = liveRoomsMap.get(rid) || new Set();
        memberCount = liveSet.size;
        if (liveSet.has(uidStr) || hasPendingRoomJoin(rid, uidStr)) {
          isMember = true;
        }
        const staleIds = [];
        for (const u of rawUsers) {
          const id = (u?._id || u)?.toString?.() || '';
          if (!id) continue;
          if (!liveSet.has(id) && !hasPendingRoomJoin(rid, id)) {
            staleIds.push(id);
          }
        }
        if (staleIds.length > 0 && typeof Room.updateOne === 'function') {
          stalePrunes.push(
            Room.updateOne({ _id: room._id }, { $pull: { users: { $in: staleIds } } }).catch(() => {})
          );
        }
      } else {
        for (const u of rawUsers) {
          const id = (u?._id || u)?.toString?.() || '';
          if (!id || adminIds.has(id)) continue;
          memberCount += 1;
          if (id === uidStr) isMember = true;
        }
      }

      const { users: _omitUsers, invitedUsers: _omitInvited, kickedUsers: _omitKicked, ...rest } = room;
      const roomOwnerId = room.owner?._id?.toString?.() || room.owner?.toString?.() || '';
      const myActiveKick =
        !isAdminRequester && roomOwnerId !== uidStr ? getActiveRoomKick(room, uidStr) : null;
      return {
        ...rest,
        memberCount,
        isMember: myActiveKick ? false : isMember,
        ...(myActiveKick
          ? { isKicked: true, kickedUntil: new Date(myActiveKick.expiresAt).toISOString() }
          : {}),
        users: isMember && !myActiveKick ? [{ _id: uidStr }] : []
      };
    });

    if (stalePrunes.length > 0) {
      Promise.allSettled(stalePrunes);
    }

    res.json({
      rooms: visibleRooms,
      pagination: {
        total,
        page,
        limit,
        pages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    console.error('❌ Fetch rooms error:', error);
    res.status(500).json({ error: 'Failed to fetch rooms' });
  }
});

// Single round-trip room bootstrap (room metadata + presence + compact initial messages)
router.get('/:id/bootstrap', authMiddleware, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ error: 'Invalid room ID' });
    }

    const [room, requester] = await Promise.all([
      Room.findById(req.params.id)
        .select('-password -botMemory')
        .populate('users', ROOM_USER_FIELDS)
        .populate('owner', 'username')
        .populate('kickedUsers.user', 'username profilePicture uniqueId')
        .lean(),
      User.findById(req.userId).select('isAdmin username profilePicture').lean()
    ]);

    if (!room) return res.status(404).json({ error: 'Room not found' });

    const permission = await evaluateDmRoomPermission({ room, userId: req.userId, preloadedUser: requester });
    if (!permission.allowed) {
      console.warn(`🚨 SECURITY: Unauthorized room bootstrap attempt by ${req.userId} to room ${room._id}`);
      return res.status(403).json(buildRoomAccessDeniedPayload(room, permission));
    }

    const isPrefetch = req.query.prefetch === '1';
    const io = req.app.get('io');
    const [roomData, dmMeta, msgPayload] = await Promise.all([
      serializeRoomWithLivePresence(req, room, {
        includeKickedUsers: Boolean(permission.isOwner || permission.isAdmin)
      }),
      room.isDM
        ? buildDmMetaForViewer({ io, room, viewerId: req.userId, permission })
        : Promise.resolve(null),
      fetchCompactRoomMessages({
        roomId: req.params.id,
        limit: req.query.limit,
        before: req.query.before,
        isAdmin: permission.isAdmin
      }),
      room.isDM && !permission.isAdmin && !isPrefetch
        ? markDmRoomMessagesSeen({
            io,
            roomId: req.params.id,
            viewer: requester || { _id: req.userId, isAdmin: false }
          }).catch(() => {})
        : Promise.resolve()
    ]);

    if (dmMeta) {
      roomData.dmMeta = dmMeta;
    }

    res.json({
      room: roomData,
      ...(dmMeta ? { dmMeta } : {}),
      messages: msgPayload.messages,
      profiles: msgPayload.profiles,
      hasMore: msgPayload.hasMore
    });
  } catch (error) {
    console.error('❌ Bootstrap room error:', error);
    res.status(500).json({ error: 'Failed to load chat room' });
  }
});

// Get a specific room
router.get('/:id', authMiddleware, async (req, res) => {
  try {
    const [room, requester] = await Promise.all([
      Room.findById(req.params.id)
        .select('-password -botMemory')
        .populate('users', ROOM_USER_FIELDS)
        .populate('owner', 'username')
        .populate('kickedUsers.user', 'username profilePicture uniqueId')
        .lean(),
      User.findById(req.userId).select('isAdmin').lean()
    ]);

    if (!room) return res.status(404).json({ error: 'Room not found' });

    // SECURITY: IDOR Check - enforce DM, personal, kick, and private room access rules
    const permission = await evaluateDmRoomPermission({ room, userId: req.userId, preloadedUser: requester });
    if (!permission.allowed) {
      console.warn(`🚨 SECURITY: Unauthorized room access attempt by ${req.userId} to room ${room._id}`);
      return res.status(403).json(buildRoomAccessDeniedPayload(room, permission));
    }

    const roomData = await serializeRoomWithLivePresence(req, room, {
      includeKickedUsers: Boolean(permission.isOwner || permission.isAdmin)
    });
    if (room.isDM) {
      roomData.dmMeta = await buildDmMetaForViewer({
        io: req.app.get('io'),
        room,
        viewerId: req.userId,
        permission
      });
    }
    res.json(roomData);
  } catch (error) {
    console.error('❌ Fetch room error:', error);
    res.status(500).json({ error: 'Failed to fetch room' });
  }
});

// Create a new room
router.post('/', authMiddleware, async (req, res) => {
  try {
    console.log('✨ Creating room:', { userId: req.userId, isPrivate: req.body.isPrivate, isPersonal: req.body.isPersonal, hasPassword: !!req.body.password });

    const { name, description, isPrivate, isPersonal, password } = req.body;
    const personalRoom = Boolean(isPersonal);
    if (personalRoom && !(await canCreatePersonalRoom(req.userId))) {
      return res.status(403).json({ error: 'Personal rooms are restricted to authorized accounts only.' });
    }
    const privateRoom = personalRoom ? true : Boolean(isPrivate);

    // Hash password if provided and room is private (not used for strict personal rooms)
    let hashedPassword = null;
    let passwordProtected = false;
    
    if (!personalRoom && privateRoom) {
      if (typeof password !== 'string' || !password.trim()) {
        return res.status(400).json({ error: 'Private rooms require a password. Please set a room password.' });
      }
      hashedPassword = await hashRoomPassword(password);
      passwordProtected = Boolean(hashedPassword);
    }

    const room = await Room.create({
      name,
      description,
      isPrivate: privateRoom,
      isPersonal: personalRoom,
      password: hashedPassword,
      passwordProtected,
      owner: req.userId,
      users: []  // Live membership tracks only sockets actively inside the room
    });

    // Populate after creating (don't return password)
    await room.populate('users', ROOM_USER_FIELDS);
    await room.populate('owner', 'username');

    console.log('✅ Room created:', { roomId: room._id, isPrivate: room.isPrivate, passwordProtected });
    
    // Send response - include password for room owner
    const roomData = sanitizeRoomUsers(room);
    if (password && room.owner._id.toString() === req.userId) {
      roomData.password = password; // Send plain text password to owner only
    } else {
      delete roomData.password;
    }
    res.status(201).json(roomData);
  } catch (error) {
    console.error('❌ Create room error:', error.message);
    res.status(500).json({ error: 'Failed to create room', details: error.message });
  }
});

// Join a room
router.post('/:id/join', authMiddleware, async (req, res) => {
  try {
    const [room, user] = await Promise.all([
      Room.findById(req.params.id).select('-botMemory'),
      User.findById(req.userId).select('isAdmin').lean()
    ]);

    if (!room) return res.status(404).json({ error: 'Room not found' });

    const isOwner = Boolean(room.owner && room.owner.toString() === req.userId);
    const isAdmin = Boolean(user?.isAdmin);
    const userExists = Array.isArray(room.users) && room.users.some((u) => u.toString() === req.userId);
    const isInvited = Array.isArray(room.invitedUsers) && room.invitedUsers.some((u) => u.toString() === req.userId);

    // Direct Message rooms: only active DM participants and admins can enter
    if (room.isDM) {
      const dmPerm = await evaluateDmRoomPermission({ room, userId: req.userId, preloadedUser: user });
      if (!dmPerm.allowed) {
        return res.status(403).json({ error: 'Access denied. Only friends in this 1v1 conversation can open this DM.' });
      }
      await room.populate('users', ROOM_USER_FIELDS);
      await room.populate('owner', 'username');
      const dmRoomData = await serializeRoomWithLivePresence(req, room);
      dmRoomData.dmMeta = await buildDmMetaForViewer({
        io: req.app.get('io'),
        room,
        viewerId: req.userId,
        permission: dmPerm
      });
      delete dmRoomData.password;
      return res.json(dmRoomData);
    }

    // Strict personal rooms: only owner and admins can enter
    if (room.isPersonal) {
      if (!isOwner && !isAdmin) {
        return res.status(403).json({ error: 'This is a personal room. Only the owner can enter.' });
      }
    } else {
      const activeKick = !isOwner && !isAdmin ? getActiveRoomKick(room, req.userId) : null;
      if (activeKick) {
        return res.status(403).json(
          buildRoomAccessDeniedPayload(room, {
            isKicked: true,
            kickedUntil: new Date(activeKick.expiresAt).toISOString()
          })
        );
      }
      if (room.isPrivate && !isOwner && !isAdmin && !userExists && !isInvited) {
        if (room.passwordProtected) {
          const { password } = req.body;
          if (!password) {
            return res.status(403).json({ error: 'This room is password protected. Please provide password.' });
          }
          const isPasswordCorrect = await verifyRoomPassword(password, room.password);
          if (!isPasswordCorrect) {
            return res.status(403).json({ error: 'Incorrect password. Access denied.' });
          }
        } else {
          return res.status(403).json({ error: 'This is a private room. Only the owner can join.' });
        }
      }
    }

    let updatedRoom = room;
    if (isAdmin) {
      if (userExists) {
        updatedRoom = await Room.findByIdAndUpdate(
          req.params.id,
          { $pull: { users: req.userId } },
          { returnDocument: 'after' }
        ).select('-password -botMemory');
      }
    } else {
      markPendingRoomJoin(req.params.id, req.userId);
      if (!userExists) {
        updatedRoom = await Room.findByIdAndUpdate(
          req.params.id,
          { $addToSet: { users: req.userId } },
          { returnDocument: 'after' }
        ).select('-password -botMemory');
      }
    }

    await updatedRoom.populate('users', ROOM_USER_FIELDS);
    await updatedRoom.populate('owner', 'username');

    const roomData = await serializeRoomWithLivePresence(req, updatedRoom);
    delete roomData.password;
    res.json(roomData);
  } catch (error) {
    console.error('❌ Join room error:', error);
    res.status(500).json({ error: 'Failed to join room', details: error.message });
  }
});

// Update room (change private/public/password/botConfig)
router.put('/:id', authMiddleware, async (req, res) => {
  try {
    const room = await Room.findById(req.params.id);
    if (!room) return res.status(404).json({ error: 'Room not found' });
    if (room.isDM) {
      return res.status(403).json({ error: '1v1 Direct Message settings cannot be modified.' });
    }
    if (!(await isRoomOwnerOrAdmin(room, req.userId))) {
      return res.status(403).json({ error: 'Only room owner or admin can update room settings' });
    }

    const { isPrivate, isPersonal, description, name, password, removePassword, botConfig } = req.body;

    if (isPrivate !== undefined) room.isPrivate = isPrivate;
    if (isPersonal !== undefined) {
      const nextPersonal = Boolean(isPersonal);
      if (nextPersonal && !room.isPersonal && !(await canCreatePersonalRoom(req.userId))) {
        return res.status(403).json({ error: 'Personal rooms are restricted to authorized accounts only.' });
      }
      room.isPersonal = nextPersonal;
      if (room.isPersonal) {
        room.isPrivate = true;
        room.password = null;
        room.passwordProtected = false;
      }
    }
    if (description !== undefined) room.description = description;
    if (name !== undefined) room.name = name;
    if (botConfig && typeof botConfig === 'object') {
      room.botConfig = {
        autoWelcome: Boolean(botConfig.autoWelcome),
        welcomeMessage: typeof botConfig.welcomeMessage === 'string' ? botConfig.welcomeMessage.trim().substring(0, 200) : (room.botConfig?.welcomeMessage || ''),
        autoReact: Boolean(botConfig.autoReact),
        customPersona: typeof botConfig.customPersona === 'string' ? botConfig.customPersona.trim().substring(0, 200) : (room.botConfig?.customPersona || ''),
        welcomeRules: Array.isArray(room.botConfig?.welcomeRules) ? room.botConfig.welcomeRules : []
      };
    }

    // Handle password changes (all non-personal private rooms require a password)
    let plainTextPassword = null;
    if (room.isPersonal) {
      room.password = null;
      room.passwordProtected = false;
      console.log('🛡️ Personal room updated without shared password');
    } else if (room.isPrivate === false) {
      // If making room public, clear password
      room.password = null;
      room.passwordProtected = false;
      console.log('🔓 Password removed - room is now public');
    } else if (typeof password === 'string' && password.trim()) {
      const trimmedPassword = password.trim();
      const hashedPassword = await hashRoomPassword(trimmedPassword);
      room.password = hashedPassword;
      room.passwordProtected = Boolean(hashedPassword);
      plainTextPassword = trimmedPassword;
      console.log('🔐 Password set for private room');
    } else if (removePassword) {
      return res.status(400).json({ error: 'Private rooms require a password. Switch the room to Public to remove the password.' });
    } else if (!room.password || !room.passwordProtected) {
      return res.status(400).json({ error: 'Private rooms require a password. Please set a room password.' });
    }

    await room.save();

    await room.populate('users', ROOM_USER_FIELDS);
    await room.populate('owner', 'username');

    // Send response - include plain text password for room owner
    const roomData = await serializeRoomWithLivePresence(req, room);
    if (plainTextPassword) {
      roomData.password = plainTextPassword; // Send plain text password to owner only
    } else {
      delete roomData.password;
    }
    res.json(roomData);
  } catch (error) {
    console.error('❌ Update room error:', error);
    res.status(500).json({ error: 'Failed to update room' });
  }
});

// Delete room
router.delete('/:id', authMiddleware, async (req, res) => {
  try {
    const room = await Room.findById(req.params.id);
    if (!room) return res.status(404).json({ error: 'Room not found' });

    if (room.isDM) {
      const requester = await User.findById(req.userId).select('isAdmin').lean();
      if (!requester?.isAdmin) {
        return res.status(403).json({ error: 'Only admins can delete DM conversations.' });
      }
    } else if (!(await isRoomOwnerOrAdmin(room, req.userId))) {
      return res.status(403).json({ error: 'Only room owner or admin can delete room' });
    }

    // Delete all messages and invites in this room
    const Message = require('../models/Message');
    const RoomInvite = require('../models/RoomInvite');
    await Promise.all([
      Message.deleteMany({ room: req.params.id }),
      typeof RoomInvite.deleteMany === 'function'
        ? RoomInvite.deleteMany({ room: req.params.id })
        : Promise.resolve()
    ]);

    // Delete the room
    await Room.findByIdAndDelete(req.params.id);

    console.log('🗑️ Room deleted:', { roomId: req.params.id, ownerId: req.userId });
    res.json({ message: 'Room deleted successfully' });
  } catch (error) {
    console.error('❌ Delete room error:', error);
    res.status(500).json({ error: 'Failed to delete room' });
  }
});

// Leave a room
router.post('/:id/leave', authMiddleware, async (req, res) => {
  try {
    const existing = await Room.findById(req.params.id).select('isDM').lean();
    if (!existing) return res.status(404).json({ error: 'Room not found' });
    if (existing.isDM) {
      return res.status(403).json({ error: '1v1 DM conversations cannot be left; unfriend to make the chat read-only.' });
    }

    const room = await Room.findByIdAndUpdate(
      req.params.id,
      { $pull: { users: req.userId } },
      { returnDocument: 'after' }
    );

    if (!room) return res.status(404).json({ error: 'Room not found' });

    await room.populate('users', ROOM_USER_FIELDS);
    await room.populate('owner', 'username');

    res.json(await serializeRoomWithLivePresence(req, room));
  } catch (error) {
    res.status(500).json({ error: 'Failed to leave room' });
  }
});

// Pin a message in room (owner or admin in rooms; active friends or admin in DMs)
router.post('/:id/pin', authMiddleware, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ error: 'Invalid room ID' });
    }
    const { messageId } = req.body || {};
    if (!messageId || !mongoose.Types.ObjectId.isValid(messageId)) {
      return res.status(400).json({ error: 'Invalid message ID' });
    }

    const [room, requester] = await Promise.all([
      Room.findById(req.params.id).select('owner isDM dmParticipants').lean(),
      User.findById(req.userId).select('username isAdmin').lean()
    ]);
    if (!room) return res.status(404).json({ error: 'Room not found' });

    if (room.isDM) {
      const dmPerm = await evaluateDmRoomPermission({ room, userId: req.userId, preloadedUser: requester });
      if (!dmPerm.allowed || (!dmPerm.canWrite && !requester?.isAdmin)) {
        return res.status(403).json({
          error: dmPerm.isParticipant
            ? 'This DM is read-only because you are no longer friends.'
            : 'Only participants in this DM can pin messages'
        });
      }
    } else {
      const isOwner = Boolean(room.owner && room.owner.toString() === req.userId.toString());
      if (!isOwner && !requester?.isAdmin) {
        return res.status(403).json({ error: 'Only the room owner or admin can pin messages' });
      }
    }

    const pinnedSnapshot = await resolveValidatedPinSnapshot(
      req.params.id,
      messageId,
      requester?.username || 'User'
    );
    if (!pinnedSnapshot) {
      return res.status(404).json({ error: 'Message cannot be pinned' });
    }

    const updated = await Room.findByIdAndUpdate(
      req.params.id,
      { $set: { pinnedMessage: pinnedSnapshot } },
      { returnDocument: 'after' }
    )
      .select('pinnedMessage')
      .lean();

    const pinnedMessage = updated?.pinnedMessage || pinnedSnapshot;
    const io = req.app.get('io');
    if (io) {
      io.to(req.params.id.toString()).emit('roomPinnedMessageUpdated', {
        roomId: req.params.id.toString(),
        pinnedMessage
      });
    }

    res.json({ pinnedMessage });
  } catch (error) {
    console.error('❌ Pin message error:', error);
    res.status(500).json({ error: 'Failed to pin message' });
  }
});

// Unpin current pinned message (owner or admin in rooms; active friends or admin in DMs)
router.delete('/:id/pin', authMiddleware, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ error: 'Invalid room ID' });
    }

    const [room, requester] = await Promise.all([
      Room.findById(req.params.id).select('owner isDM dmParticipants').lean(),
      User.findById(req.userId).select('isAdmin').lean()
    ]);
    if (!room) return res.status(404).json({ error: 'Room not found' });

    if (room.isDM) {
      const dmPerm = await evaluateDmRoomPermission({ room, userId: req.userId, preloadedUser: requester });
      if (!dmPerm.allowed || (!dmPerm.canWrite && !requester?.isAdmin)) {
        return res.status(403).json({
          error: dmPerm.isParticipant
            ? 'This DM is read-only because you are no longer friends.'
            : 'Only participants in this DM can unpin messages'
        });
      }
    } else if (!(room.owner && room.owner.toString() === req.userId.toString()) && !requester?.isAdmin) {
      return res.status(403).json({ error: 'Only the room owner or admin can unpin messages' });
    }

    await Room.findByIdAndUpdate(req.params.id, { $set: { pinnedMessage: null } });

    const io = req.app.get('io');
    if (io) {
      io.to(req.params.id.toString()).emit('roomPinnedMessageUpdated', {
        roomId: req.params.id.toString(),
        pinnedMessage: null
      });
    }

    res.json({ pinnedMessage: null });
  } catch (error) {
    console.error('❌ Unpin message error:', error);
    res.status(500).json({ error: 'Failed to unpin message' });
  }
});

// Kick a member from a room for 6 hours (room owner or admin only)
router.post('/:id/kick', authMiddleware, async (req, res) => {
  try {
    const rid = req.params.id;
    const targetUserId = req.body?.userId ? String(req.body.userId) : '';
    if (!mongoose.Types.ObjectId.isValid(rid) || !mongoose.Types.ObjectId.isValid(targetUserId)) {
      return res.status(400).json({ error: 'Valid room ID and member user ID are required.' });
    }

    const [room, requester, targetUser] = await Promise.all([
      Room.findById(rid).select('name owner isDM isPersonal users kickedUsers').lean(),
      User.findById(req.userId).select('isAdmin username').lean(),
      User.findById(targetUserId).select('username isAdmin profilePicture').lean()
    ]);

    if (!room) return res.status(404).json({ error: 'Room not found' });
    if (room.isDM || room.isPersonal) {
      return res.status(403).json({ error: 'Cannot kick users from a DM or personal room.' });
    }

    const isOwner = Boolean(room.owner && room.owner.toString() === req.userId.toString());
    if (!isOwner && !requester?.isAdmin) {
      return res.status(403).json({ error: 'Only the room owner can kick members from this room.' });
    }

    if (!targetUser) {
      return res.status(404).json({ error: 'Member user not found.' });
    }

    if (room.owner && room.owner.toString() === targetUserId) {
      return res.status(400).json({ error: 'You cannot kick the room owner.' });
    }
    if (targetUserId === req.userId.toString()) {
      return res.status(400).json({ error: 'You cannot kick yourself.' });
    }
    if (targetUser.isAdmin) {
      return res.status(403).json({ error: 'Cannot kick an administrator.' });
    }

    const now = new Date();
    const expiresAt = new Date(now.getTime() + ROOM_KICK_DURATION_MS);

    await Room.findByIdAndUpdate(rid, {
      $pull: {
        users: targetUserId,
        kickedUsers: { $or: [{ user: targetUserId }, { expiresAt: { $lte: now } }] }
      }
    });

    const updatedRoom = await Room.findByIdAndUpdate(
      rid,
      {
        $push: {
          kickedUsers: {
            user: targetUserId,
            username: targetUser.username || 'User',
            kickedBy: req.userId,
            kickedAt: now,
            expiresAt
          }
        }
      },
      { returnDocument: 'after' }
    )
      .select('-password -botMemory')
      .populate('users', ROOM_USER_FIELDS)
      .populate('kickedUsers.user', 'username profilePicture uniqueId')
      .lean();

    clearPendingRoomJoin(rid, targetUserId);

    const kickMessage = `You were kicked from #${room.name} by the owner for ${ROOM_KICK_DURATION_HOURS} hours.`;
    const kickPayload = {
      roomId: rid.toString(),
      roomName: room.name,
      kickedUntil: expiresAt.toISOString(),
      durationHours: ROOM_KICK_DURATION_HOURS,
      message: kickMessage
    };

    const io = req.app.get('io');
    if (io) {
      if (typeof io.in === 'function') {
        const roomHandle = io.in(rid.toString());
        if (typeof roomHandle?.fetchSockets === 'function') {
          const roomSockets = await roomHandle.fetchSockets();
          for (const s of roomSockets) {
            const sUid = s.data?.authenticatedUserId?.toString?.() || s.data?.userId?.toString?.();
            if (sUid === targetUserId) {
              s.emit('roomKicked', kickPayload);
              if (typeof s.leave === 'function') {
                s.leave(rid.toString());
              }
              if (s.data?.roomId?.toString() === rid.toString()) {
                s.data.roomId = null;
              }
            }
          }
        }
      }

      io.to(`user:${targetUserId}`).emit('roomKicked', kickPayload);
      await emitRoomPresence(io, rid, updatedRoom?.users || []);
    }

    const systemKickText = requester?.isAdmin
      ? `🚫 @${targetUser.username} was kicked from the room for ${ROOM_KICK_DURATION_HOURS} hours.`
      : `🚫 @${targetUser.username} was kicked from the room by @${requester?.username || 'owner'} for ${ROOM_KICK_DURATION_HOURS} hours.`;

    let kickMsgPayload = null;
    try {
      const kickMsgDoc = await Message.create({
        room: rid,
        sender: null,
        senderUsername: 'System',
        messageType: 'system',
        content: systemKickText,
        isBot: false
      });
      if (kickMsgDoc) {
        kickMsgPayload = typeof kickMsgDoc.toObject === 'function' ? kickMsgDoc.toObject() : { ...kickMsgDoc };
        if (io) {
          io.to(rid.toString()).emit('messageReceived', kickMsgPayload);
        }
      }
    } catch (msgErr) {
      console.warn('⚠️ Failed to log kick notice to room chat:', msgErr.message);
    }

    const activeKicks = getActiveKickedUsersList(updatedRoom);
    console.log(`🚫 Room kick: ${targetUser.username} (${targetUserId}) kicked from #${room.name} for ${ROOM_KICK_DURATION_HOURS}h`);
    res.json({
      ok: true,
      message: `@${targetUser.username} has been kicked for ${ROOM_KICK_DURATION_HOURS} hours.`,
      kickedUntil: expiresAt.toISOString(),
      kickedUsers: activeKicks,
      ...(kickMsgPayload ? { kickMessage: kickMsgPayload } : {})
    });
  } catch (error) {
    console.error('❌ Kick room member error:', error);
    res.status(500).json({ error: 'Failed to kick member from room' });
  }
});

// Lift a 6-hour room kick early (room owner or admin only)
router.delete('/:id/kick/:targetUserId', authMiddleware, async (req, res) => {
  try {
    const { id: rid, targetUserId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(rid) || !mongoose.Types.ObjectId.isValid(targetUserId)) {
      return res.status(400).json({ error: 'Valid room ID and member user ID are required.' });
    }

    const [room, requester] = await Promise.all([
      Room.findById(rid).select('name owner isDM isPersonal').lean(),
      User.findById(req.userId).select('isAdmin').lean()
    ]);

    if (!room) return res.status(404).json({ error: 'Room not found' });
    const isOwner = Boolean(room.owner && room.owner.toString() === req.userId.toString());
    if (!isOwner && !requester?.isAdmin) {
      return res.status(403).json({ error: 'Only the room owner can unkick members.' });
    }

    const now = new Date();
    const updatedRoom = await Room.findByIdAndUpdate(
      rid,
      {
        $pull: {
          kickedUsers: { $or: [{ user: targetUserId }, { expiresAt: { $lte: now } }] }
        }
      },
      { returnDocument: 'after' }
    )
      .select('kickedUsers')
      .populate('kickedUsers.user', 'username profilePicture uniqueId')
      .lean();

    const io = req.app.get('io');
    if (io) {
      io.to(`user:${targetUserId}`).emit('roomKickLifted', {
        roomId: rid.toString(),
        roomName: room.name
      });
    }

    res.json({
      ok: true,
      kickedUsers: getActiveKickedUsersList(updatedRoom)
    });
  } catch (error) {
    console.error('❌ Unkick room member error:', error);
    res.status(500).json({ error: 'Failed to lift room kick' });
  }
});

module.exports = router;
