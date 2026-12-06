const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const Message = require('../models/Message');
const authMiddleware = require('../middleware/authMiddleware');
const { filterContent, handleProfanityViolation } = require('../utils/contentFilter');
const { checkRoomAccess } = require('../utils/roomAccess');
const { sanitizeProfilePicture, sanitizeUserAvatarFields } = require('../utils/avatarFilter');
const { formatSeenByFromMap, formatPopulatedSeenBy } = require('../utils/seenReceipts');
const { validateChatImageUrl } = require('../utils/imageValidator');
const { validateChatAudioUrl, sanitizeAudioDuration } = require('../utils/audioValidator');
const { redactDeletedMessage } = require('../utils/messageRedaction');

// Get messages in a room with pagination
router.get('/room/:roomId', authMiddleware, async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 50;
    const skip = (page - 1) * limit;
    const compact = req.query.compact === '1';

    // SECURITY: IDOR Check - verify user has access to this room
    const Room = require('../models/Room');
    const room = await Room.findById(req.params.roomId).select('isPrivate isPersonal owner users').lean();
    
    if (!room) return res.status(404).json({ error: 'Room not found' });

    const access = await checkRoomAccess(room, req.userId);
    if (!access.allowed) {
      console.warn(`🚨 SECURITY: Unauthorized message read attempt by ${req.userId} in room ${room._id}`);
      return res.status(403).json({ error: 'Access denied' });
    }

    if (compact) {
      const messages = await Message.find({ room: req.params.roomId })
        .populate('sender', 'username')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean();

      const senderIds = messages.map(m => m.sender?._id?.toString()).filter(Boolean);
      const seenUserIds = messages.flatMap(m => (m.seenBy || []).map(s => s?.user?.toString()).filter(Boolean));
      const deletedByIds = access.isAdmin
        ? messages.map(m => (m.isDeleted && m.deletedBy ? m.deletedBy.toString() : null)).filter(Boolean)
        : [];
      const allProfileIds = [...new Set([...senderIds, ...seenUserIds, ...deletedByIds])];

      const profiles = {};
      const allUsersMap = {};
      if (allProfileIds.length > 0) {
        const User = require('../models/User');
        const userDocs = await User.find({ _id: { $in: allProfileIds } })
          .select('username avatar profilePicture isAdmin')
          .lean();
        const senderIdSet = new Set(senderIds);
        userDocs.forEach((u) => {
          const idStr = u._id.toString();
          allUsersMap[idStr] = u;
          if (senderIdSet.has(idStr)) {
            profiles[idStr] = {
              username: u.username,
              avatar: '',
              profilePicture: sanitizeProfilePicture(u.profilePicture)
            };
          }
        });
      }

      const hydratedMessages = messages.reverse().map((m) => {
        const deletedById = access.isAdmin && m.isDeleted && m.deletedBy ? m.deletedBy.toString() : '';
        const deletedByUser = deletedById && allUsersMap[deletedById]
          ? { _id: deletedById, username: allUsersMap[deletedById].username || 'User' }
          : null;

        return redactDeletedMessage(
          {
            ...m,
            seenBy: formatSeenByFromMap(m.seenBy, allUsersMap, m.sender?._id),
            ...(deletedByUser ? { deletedBy: deletedByUser } : {})
          },
          { isAdmin: access.isAdmin }
        );
      });

      return res.json({ messages: hydratedMessages, profiles });
    }

    const messages = await Message.find({ room: req.params.roomId })
      .populate('sender', 'username avatar profilePicture')
      .populate('seenBy.user', 'username profilePicture isAdmin')
      .populate('deletedBy', 'username')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(); // Use lean() for read-only queries (faster)

    const sanitized = messages.reverse().map((m) =>
      redactDeletedMessage(
        {
          ...m,
          ...(m.sender ? { sender: sanitizeUserAvatarFields(m.sender) } : {}),
          seenBy: formatPopulatedSeenBy(m.seenBy, m.sender?._id)
        },
        { isAdmin: access.isAdmin }
      )
    );
    res.json(sanitized); // Reverse to show oldest first
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch messages' });
  }
});

// Send a message
router.post('/', authMiddleware, async (req, res) => {
  try {
    const { room, content, isBot, fileUrl, audioUrl, audioDuration } = req.body;
    const rawContent = typeof content === 'string' ? content : '';
    const trimmedContent = rawContent.trim();
    const imageCheck = validateChatImageUrl(fileUrl);
    if (!imageCheck.valid) {
      return res.status(400).json({ error: imageCheck.error });
    }
    const audioCheck = validateChatAudioUrl(audioUrl);
    if (!audioCheck.valid) {
      return res.status(400).json({ error: audioCheck.error });
    }
    const safeAudioDuration = audioCheck.url ? sanitizeAudioDuration(audioDuration) : 0;
    if ((!trimmedContent && !imageCheck.url && !audioCheck.url) || rawContent.length > 5000) {
      return res.status(400).json({ error: 'Message cannot be empty and must be under 5000 characters' });
    }

    // SECURITY: Prevent unauthorized posting to personal or private rooms
    const Room = require('../models/Room');
    const roomCheck = await Room.findById(room).select('isPrivate isPersonal owner users').lean();
    
    if (!roomCheck) return res.status(404).json({ error: 'Room not found' });
    
    const access = await checkRoomAccess(roomCheck, req.userId);
    if (!access.allowed) {
      console.warn(`🚨 SECURITY: Unauthorized message send attempt by ${req.userId} to room ${roomCheck._id}`);
      return res.status(403).json({ error: 'Access denied. You cannot post to this room.' });
    }

    // Filter content for profanity
    const filterResult = trimmedContent
      ? filterContent(trimmedContent)
      : { isFlagged: false, cleanContent: '', flaggedWords: [] };
    console.log(`📝 MESSAGE CREATED: Content: "${trimmedContent}" | Photo: ${Boolean(imageCheck.url)} | Voice: ${Boolean(audioCheck.url)} | Filtered: "${filterResult.isFlagged}" | Words: ${filterResult.flaggedWords.join(', ') || 'none'}`);
    
    // Get user info for logging
    const User = require('../models/User');
    const sender = await User.findById(req.userId).lean();
    const senderUsername = sender?.username || 'Anonymous';

    const message = await Message.create({
      room,
      sender: req.userId,
      senderUsername,
      content: filterResult.isFlagged ? filterResult.cleanContent : trimmedContent,
      fileUrl: imageCheck.url,
      audioUrl: audioCheck.url,
      audioDuration: safeAudioDuration,
      isBot: isBot || false,
      ipAddress: req.clientIP,
      isFlagged: filterResult.isFlagged,
      flaggedWords: filterResult.flaggedWords
    });

    // Log flagged messages
    if (filterResult.isFlagged) {
      console.warn(`🚨 PROFANITY DETECTED: User: ${senderUsername} (${req.userId}) | IP: ${req.clientIP} | Words: ${filterResult.flaggedWords.join(', ')}`);

      const { warningMessage } = await handleProfanityViolation({
        ipAddress: req.clientIP,
        userId: req.userId,
        username: senderUsername,
        isAdmin: Boolean(sender?.isAdmin)
      });

      const botMessage = await Message.create({
        room,
        sender: null,
        senderUsername: 'System',
        content: warningMessage,
        isBot: true,
        ipAddress: req.clientIP
      });

      const io = req.app.get('io');
      if (io) {
        io.to(room.toString()).emit('messageReceived', botMessage);
      }
    }

    await message.populate('sender', 'username avatar profilePicture');
    await message.populate('reactions.users', 'username avatar');
    res.status(201).json(message);
  } catch (error) {
    res.status(500).json({ error: 'Failed to send message' });
  }
});

// Delete a message (soft delete so admins retain visibility while normal users see placeholder)
router.delete('/:id', authMiddleware, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ error: 'Invalid message ID' });
    }

    const User = require('../models/User');
    const [message, requester] = await Promise.all([
      Message.findById(req.params.id),
      User.findById(req.userId).select('username isAdmin').lean()
    ]);

    if (!message) return res.status(404).json({ error: 'Message not found' });

    const isSender = Boolean(message.sender && message.sender.toString() === req.userId);
    const isAdmin = Boolean(requester?.isAdmin);
    if (!isSender && !isAdmin) {
      return res.status(403).json({ error: 'Not authorized' });
    }

    const deletedId = message._id.toString();
    const roomIdStr = message.room.toString();
    const deletedAt = message.isDeleted && message.deletedAt ? message.deletedAt : new Date();

    if (!message.isDeleted) {
      message.isDeleted = true;
      message.deletedAt = deletedAt;
      message.deletedBy = req.userId;
      await message.save();
    }

    const basePayload = {
      roomId: roomIdStr,
      messageId: deletedId,
      isDeleted: true,
      deletedAt: deletedAt.toISOString()
    };
    const adminDeletedBy = {
      _id: req.userId.toString(),
      username: requester?.username || 'User'
    };

    const io = req.app.get('io');
    if (io) {
      const socketsInRoom = typeof io.in === 'function'
        ? await io.in(roomIdStr).fetchSockets().catch(() => null)
        : null;

      if (Array.isArray(socketsInRoom)) {
        socketsInRoom.forEach((clientSocket) => {
          const isAdminSocket = Boolean(clientSocket.data?.isAdmin || clientSocket.data?.stealthAdmin);
          clientSocket.emit('messageDeleted', {
            ...basePayload,
            ...(isAdminSocket ? { deletedBy: adminDeletedBy } : {})
          });
        });
      } else {
        io.to(roomIdStr).emit('messageDeleted', basePayload);
      }
    }

    res.json({
      message: 'Message deleted',
      ...basePayload,
      ...(isAdmin ? { deletedBy: adminDeletedBy } : {})
    });
  } catch (error) {
    res.status(500).json({ error: 'Failed to delete message' });
  }
});

module.exports = router;
