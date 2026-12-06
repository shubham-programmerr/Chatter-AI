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
      const allProfileIds = [...new Set([...senderIds, ...seenUserIds])];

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

      const hydratedMessages = messages.reverse().map((m) => ({
        ...m,
        seenBy: formatSeenByFromMap(m.seenBy, allUsersMap, m.sender?._id)
      }));

      return res.json({ messages: hydratedMessages, profiles });
    }

    const messages = await Message.find({ room: req.params.roomId })
      .populate('sender', 'username avatar profilePicture')
      .populate('seenBy.user', 'username profilePicture isAdmin')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(); // Use lean() for read-only queries (faster)

    const sanitized = messages.reverse().map((m) => ({
      ...m,
      ...(m.sender ? { sender: sanitizeUserAvatarFields(m.sender) } : {}),
      seenBy: formatPopulatedSeenBy(m.seenBy, m.sender?._id)
    }));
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

// Delete a message
router.delete('/:id', authMiddleware, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ error: 'Invalid message ID' });
    }

    const message = await Message.findById(req.params.id);

    if (!message) return res.status(404).json({ error: 'Message not found' });
    if (!message.sender || message.sender.toString() !== req.userId) {
      return res.status(403).json({ error: 'Not authorized' });
    }

    const deletedId = message._id.toString();
    const roomIdStr = message.room.toString();
    await Message.findByIdAndDelete(req.params.id);

    const io = req.app.get('io');
    if (io) {
      io.to(roomIdStr).emit('messageDeleted', {
        roomId: roomIdStr,
        messageId: deletedId
      });
    }

    res.json({ message: 'Message deleted', messageId: deletedId, roomId: roomIdStr });
  } catch (error) {
    res.status(500).json({ error: 'Failed to delete message' });
  }
});

module.exports = router;
