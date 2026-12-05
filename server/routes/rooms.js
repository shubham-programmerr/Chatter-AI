const express = require('express');
const router = express.Router();
const Room = require('../models/Room');
const User = require('../models/User');
const authMiddleware = require('../middleware/authMiddleware');
const { hashRoomPassword, verifyRoomPassword } = require('../utils/roomPassword');
const { checkRoomAccess, canCreatePersonalRoom, filterVisibleUsers } = require('../utils/roomAccess');
const { getMergedRoomUsers } = require('../utils/roomPresence');

const ROOM_USER_FIELDS = 'username avatar profilePicture isOnline isAdmin';

const sanitizeRoomUsers = (roomDoc) => {
  if (!roomDoc) return roomDoc;
  const obj = typeof roomDoc.toObject === 'function' ? roomDoc.toObject() : { ...roomDoc };
  obj.users = filterVisibleUsers(obj.users);
  return obj;
};

const serializeRoomWithLivePresence = async (req, roomDoc) => {
  const roomData = sanitizeRoomUsers(roomDoc);
  const io = req.app.get('io');
  if (io && roomData?._id) {
    roomData.users = await getMergedRoomUsers(io, roomData._id, roomDoc?.users);
  }
  return roomData;
};

const isRoomOwnerOrAdmin = async (room, userId) => {
  if (!room || !userId) return false;
  if (room.owner && room.owner.toString() === userId.toString()) return true;
  const user = await User.findById(userId).select('isAdmin').lean();
  return Boolean(user?.isAdmin);
};

// Get all rooms with pagination (requires auth; hides other users' personal rooms unless admin)
router.get('/', authMiddleware, async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 15;
    const skip = (page - 1) * limit;

    const requester = await User.findById(req.userId).select('isAdmin').lean();
    const filter = requester?.isAdmin
      ? {}
      : { $or: [{ isPersonal: { $ne: true } }, { owner: req.userId }] };

    // Fetch total count and paginated rooms in parallel
    const [total, rooms] = await Promise.all([
      Room.countDocuments(filter),
      Room.find(filter)
        .select('-password')
        .populate('users', 'username isOnline isAdmin')
        .populate('owner', 'username')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean()
    ]);

    const visibleRooms = rooms.map(sanitizeRoomUsers);
    console.log('⚡ Rooms fetched:', visibleRooms.length, 'Page:', page, 'Total:', total, 'Time: O(1) query');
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

// Get a specific room
router.get('/:id', authMiddleware, async (req, res) => {
  try {
    const room = await Room.findById(req.params.id)
      .select('-password')
      .populate('users', 'username avatar profilePicture isOnline isAdmin')
      .populate('owner', 'username')
      .lean();

    if (!room) return res.status(404).json({ error: 'Room not found' });

    // SECURITY: IDOR Check - enforce personal and private room access rules
    const access = await checkRoomAccess(room, req.userId);
    if (!access.allowed) {
      console.warn(`🚨 SECURITY: Unauthorized room access attempt by ${req.userId} to room ${room._id}`);
      const requiresPassword = Boolean(!room.isPersonal && room.passwordProtected);
      return res.status(403).json({
        error: room.isPersonal
          ? 'Access denied. This is a personal room.'
          : requiresPassword
          ? 'This room is password protected. Please enter the password to join.'
          : 'Access denied. You must join this private room first.',
        requiresPassword,
        isPrivate: Boolean(room.isPrivate),
        isPersonal: Boolean(room.isPersonal),
        roomName: room.isPersonal ? undefined : room.name
      });
    }

    res.json(await serializeRoomWithLivePresence(req, room));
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

    const creator = await User.findById(req.userId).select('isAdmin').lean();
    const isCreatorAdmin = Boolean(creator?.isAdmin);

    const room = await Room.create({
      name,
      description,
      isPrivate: privateRoom,
      isPersonal: personalRoom,
      password: hashedPassword,
      passwordProtected,
      owner: req.userId,
      users: isCreatorAdmin ? [] : [req.userId]  // Admins stay invisible in all rooms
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
    console.log('📍 Join room attempt:', { roomId: req.params.id, userId: req.userId, hasPassword: !!req.body.password });

    const room = await Room.findById(req.params.id)
      .populate('users', ROOM_USER_FIELDS)
      .populate('owner', 'username');

    if (!room) return res.status(404).json({ error: 'Room not found' });

    console.log('🏠 Room found:', { name: room.name, isPrivate: room.isPrivate, passwordProtected: room.passwordProtected, ownerId: room.owner?._id });

    // Check if user is the owner
    const isOwner = room.owner && room.owner._id.toString() === req.userId;
    
    // Check if user is an admin
    const user = await User.findById(req.userId);
    const isAdmin = Boolean(user && user.isAdmin);
    const isMember = room.users.some(u => u._id.toString() === req.userId);
    
    console.log('👤 Is owner?', isOwner, '| Is admin?', isAdmin, '| Is member?', isMember);

    // Strict personal rooms: only owner and admins can enter
    if (room.isPersonal) {
      if (!isOwner && !isAdmin) {
        console.log('🛡️ Personal room - owner/admin only');
        return res.status(403).json({ error: 'This is a personal room. Only the owner can enter.' });
      }
    } else if (room.isPrivate) {
      if (isOwner) {
        console.log('✅ Owner can always join private room');
      } else if (isAdmin) {
        console.log('✅ Admin can always join private room stealthily');
      } else if (isMember) {
        console.log('✅ Existing member can re-enter private room without password');
      } else if (room.passwordProtected) {
        // Verify password
        const { password } = req.body;
        if (!password) {
          return res.status(403).json({ error: 'This room is password protected. Please provide password.' });
        }

        const isPasswordCorrect = await verifyRoomPassword(password, room.password);
        if (!isPasswordCorrect) {
          console.log('❌ Incorrect password');
          return res.status(403).json({ error: 'Incorrect password. Access denied.' });
        }
        console.log('✅ Password verified');
      } else {
        // Private room without password - owner only
        console.log('🔒 Private room (no password) - owner only');
        return res.status(403).json({ error: 'This is a private room. Only the owner can join.' });
      }
    }

    // Admins enter ALL rooms stealthily (never added to room.users; remove stale entry if present)
    const isStealthAdmin = isAdmin;
    const userExists = room.users.some(u => u._id.toString() === req.userId);
    if (isStealthAdmin) {
      if (userExists) {
        room.users = room.users.filter(u => u._id.toString() !== req.userId);
        await room.save();
      }
      console.log('🕵️ Stealth admin enter (no online/member visibility in any room)');
    } else if (!userExists) {
      room.users.push(req.userId);
      await room.save();
      console.log('✅ User added to room');
    } else {
      console.log('ℹ️ User already in room');
    }

    // Re-populate after save
    await room.populate('users', ROOM_USER_FIELDS);
    await room.populate('owner', 'username');
    console.log('✅ Room returned');
    
    const roomData = await serializeRoomWithLivePresence(req, room);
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

    // Only room owner or admin can update room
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

    // Only room owner or admin can delete room
    if (!(await isRoomOwnerOrAdmin(room, req.userId))) {
      return res.status(403).json({ error: 'Only room owner or admin can delete room' });
    }

    // Delete all messages in this room
    const Message = require('../models/Message');
    await Message.deleteMany({ room: req.params.id });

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

module.exports = router;
