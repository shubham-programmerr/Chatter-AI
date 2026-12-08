const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const Message = require('../models/Message');
const authMiddleware = require('../middleware/authMiddleware');
const { filterContent, handleProfanityViolation } = require('../utils/contentFilter');
const { checkRoomAccess } = require('../utils/roomAccess');
const { evaluateDmRoomPermission } = require('../utils/friendship');
const { sanitizeUserAvatarFields } = require('../utils/avatarFilter');
const { formatPopulatedSeenBy } = require('../utils/seenReceipts');
const { validateChatImageUrl } = require('../utils/imageValidator');
const { validateChatAudioUrl, sanitizeAudioDuration } = require('../utils/audioValidator');
const { redactDeletedMessage } = require('../utils/messageRedaction');
const { fetchCompactRoomMessages } = require('../utils/messageLoader');
const { resolveValidatedReplySnapshot, redactDeletedReplyQuotes, buildReplySnippet } = require('../utils/replyHelper');

// Get messages in a room with pagination
router.get('/room/:roomId', authMiddleware, async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 50;
    const skip = (page - 1) * limit;
    const compact = req.query.compact === '1';

    // SECURITY: IDOR Check - verify user has access to this room
    const Room = require('../models/Room');
    const room = await Room.findById(req.params.roomId).select('isPrivate isPersonal isDM dmParticipants owner users invitedUsers kickedUsers').lean();
    
    if (!room) return res.status(404).json({ error: 'Room not found' });

    const access = await checkRoomAccess(room, req.userId);
    if (!access.allowed) {
      console.warn(`🚨 SECURITY: Unauthorized message read attempt by ${req.userId} in room ${room._id}`);
      return res.status(403).json({ error: 'Access denied' });
    }

    if (compact) {
      const payload = await fetchCompactRoomMessages({
        roomId: req.params.roomId,
        page,
        limit: req.query.limit,
        before: req.query.before,
        isAdmin: access.isAdmin
      });

      return res.json(payload);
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
    const finalMessages = await redactDeletedReplyQuotes(sanitized, { isAdmin: access.isAdmin });
    res.json(finalMessages); // Reverse to show oldest first
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch messages' });
  }
});

// Send a message
router.post('/', authMiddleware, async (req, res) => {
  try {
    const { room, content, isBot, fileUrl, audioUrl, audioDuration, replyToId } = req.body;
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

    // SECURITY: Prevent unauthorized posting to DM, personal, or private rooms
    const Room = require('../models/Room');
    const roomCheck = await Room.findById(room).select('isPrivate isPersonal isDM dmParticipants owner users invitedUsers kickedUsers').lean();
    
    if (!roomCheck) return res.status(404).json({ error: 'Room not found' });
    
    const permission = await evaluateDmRoomPermission({ room: roomCheck, userId: req.userId });
    if (!permission.allowed || !permission.canWrite) {
      console.warn(`🚨 SECURITY: Unauthorized message send attempt by ${req.userId} to room ${roomCheck._id}`);
      return res.status(403).json({
        error:
          permission.isDM && permission.isParticipant
            ? 'This DM is read-only because you are no longer friends.'
            : 'Access denied. You cannot post to this room.'
      });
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
    const replySnapshot = replyToId ? await resolveValidatedReplySnapshot(room, replyToId) : null;

    const message = await Message.create({
      room,
      sender: req.userId,
      senderUsername,
      content: filterResult.isFlagged ? filterResult.cleanContent : trimmedContent,
      fileUrl: imageCheck.url,
      audioUrl: audioCheck.url,
      audioDuration: safeAudioDuration,
      isBot: isBot || false,
      ...(replySnapshot ? { replyTo: replySnapshot } : {}),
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

// Edit a sent message (sender only, non-deleted, non-bot)
router.patch('/:id', authMiddleware, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ error: 'Invalid message ID' });
    }

    const rawContent = typeof req.body?.content === 'string' ? req.body.content : null;
    if (rawContent === null || rawContent.length > 5000) {
      return res.status(400).json({ error: 'Edited message must be valid text under 5000 characters' });
    }
    const trimmedContent = rawContent.trim();

    const User = require('../models/User');
    const [message, requester] = await Promise.all([
      Message.findById(req.params.id),
      User.findById(req.userId).select('username isAdmin').lean()
    ]);

    if (!message) return res.status(404).json({ error: 'Message not found' });
    if (message.isDeleted) return res.status(400).json({ error: 'Cannot edit a deleted message' });
    if (message.isBot || message.senderUsername === 'System' || message.roomInvite?.roomId) {
      return res.status(403).json({ error: 'This message cannot be edited' });
    }

    const isSender = Boolean(message.sender && message.sender.toString() === req.userId);
    if (!isSender) {
      return res.status(403).json({ error: 'You can only edit your own messages' });
    }

    if (!trimmedContent && !message.fileUrl && !message.audioUrl) {
      return res.status(400).json({ error: 'Message cannot be empty' });
    }

    const Room = require('../models/Room');
    const roomDoc = await Room.findById(message.room)
      .select('isPrivate isPersonal isDM dmParticipants owner users invitedUsers kickedUsers pinnedMessage')
      .lean();
    if (!roomDoc) return res.status(404).json({ error: 'Room not found' });

    const permission = await evaluateDmRoomPermission({ room: roomDoc, userId: req.userId, preloadedUser: requester });
    if (!permission.allowed || !permission.canWrite) {
      return res.status(403).json({
        error:
          permission.isDM && permission.isParticipant
            ? 'This DM is read-only because you are no longer friends.'
            : 'Access denied'
      });
    }

    const filterResult = trimmedContent
      ? filterContent(trimmedContent)
      : { isFlagged: false, cleanContent: '', flaggedWords: [] };

    const nextContent = filterResult.isFlagged ? filterResult.cleanContent : trimmedContent;
    const editedAt = new Date();
    message.content = nextContent;
    message.isEdited = true;
    message.editedAt = editedAt;
    message.isFlagged = Boolean(filterResult.isFlagged);
    message.flaggedWords = filterResult.flaggedWords;
    await message.save();

    const roomIdStr = message.room.toString();
    const messageIdStr = message._id.toString();
    const updatedSnippet = buildReplySnippet({
      content: message.content,
      fileUrl: message.fileUrl,
      audioUrl: message.audioUrl
    });

    if (typeof Message.updateMany === 'function') {
      await Message.updateMany(
        { room: message.room, 'replyTo.messageId': message._id },
        { $set: { 'replyTo.content': updatedSnippet } }
      );
    }

    let updatedPinnedMessage = null;
    if (
      roomDoc.pinnedMessage?.messageId &&
      roomDoc.pinnedMessage.messageId.toString() === messageIdStr &&
      typeof Room.updateOne === 'function'
    ) {
      await Room.updateOne(
        { _id: message.room, 'pinnedMessage.messageId': message._id },
        { $set: { 'pinnedMessage.content': updatedSnippet } }
      );
      updatedPinnedMessage = {
        ...roomDoc.pinnedMessage,
        content: updatedSnippet
      };
    }

    const io = req.app.get('io');
    const payload = {
      roomId: roomIdStr,
      messageId: messageIdStr,
      content: message.content,
      isEdited: true,
      editedAt: editedAt.toISOString(),
      replySnippet: updatedSnippet
    };

    if (io) {
      io.to(roomIdStr).emit('messageEdited', payload);
      if (updatedPinnedMessage) {
        io.to(roomIdStr).emit('roomPinnedMessageUpdated', {
          roomId: roomIdStr,
          pinnedMessage: updatedPinnedMessage
        });
      }
    }

    if (filterResult.isFlagged) {
      const senderName = requester?.username || message.senderUsername || 'User';
      const { warningMessage } = await handleProfanityViolation({
        ipAddress: req.clientIP,
        userId: req.userId,
        username: senderName,
        isAdmin: Boolean(requester?.isAdmin)
      });
      const botMessage = await Message.create({
        room: message.room,
        sender: null,
        senderUsername: 'System',
        content: warningMessage,
        isBot: true,
        ipAddress: req.clientIP
      });
      if (io) {
        io.to(roomIdStr).emit('messageReceived', botMessage);
      }
    }

    res.json({
      message: 'Message updated',
      ...payload,
      ...(updatedPinnedMessage ? { pinnedMessage: updatedPinnedMessage } : {})
    });
  } catch (error) {
    console.error('❌ Edit message error:', error);
    res.status(500).json({ error: 'Failed to edit message' });
  }
});

// Delete a message (admin deletions and admin-authored messages vanish permanently; regular users soft-delete)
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

    let senderIsAdmin = Boolean(isSender && isAdmin);
    if (!senderIsAdmin && message.sender) {
      const senderDoc = await User.findById(message.sender).select('isAdmin').lean();
      senderIsAdmin = Boolean(senderDoc?.isAdmin);
    }
    const shouldVanish = Boolean(isAdmin || senderIsAdmin);

    const deletedId = message._id.toString();
    const roomIdStr = message.room.toString();
    const deletedAt = message.isDeleted && message.deletedAt ? message.deletedAt : new Date();

    if (shouldVanish) {
      if (typeof Message.deleteOne === 'function') {
        await Message.deleteOne({ _id: message._id });
      } else if (typeof Message.findByIdAndDelete === 'function') {
        await Message.findByIdAndDelete(message._id);
      }

      if (typeof Message.updateMany === 'function') {
        await Message.updateMany(
          { room: message.room, 'replyTo.messageId': message._id },
          {
            $set: {
              'replyTo.content': 'This message was deleted',
              'replyTo.mediaType': '',
              'replyTo.isDeleted': true,
              ...(senderIsAdmin ? { 'replyTo.senderUsername': '' } : {})
            }
          }
        );
      }
    } else if (!message.isDeleted) {
      message.isDeleted = true;
      message.deletedAt = deletedAt;
      message.deletedBy = req.userId;
      await message.save();
    }

    const Room = require('../models/Room');
    let unpinnedRoom = false;
    if (typeof Room.findOneAndUpdate === 'function') {
      const unpinQuery = Room.findOneAndUpdate(
        { _id: roomIdStr, 'pinnedMessage.messageId': message._id },
        { $set: { pinnedMessage: null } },
        { returnDocument: 'before' }
      );
      const prevPinned = typeof unpinQuery?.select === 'function'
        ? await unpinQuery.select('_id').lean()
        : await unpinQuery;
      unpinnedRoom = Boolean(prevPinned);
    }

    const io = req.app.get('io');
    if (shouldVanish) {
      const vanishPayload = {
        roomId: roomIdStr,
        messageId: deletedId,
        vanished: true
      };
      if (io) {
        if (unpinnedRoom) {
          io.to(roomIdStr).emit('roomPinnedMessageUpdated', {
            roomId: roomIdStr,
            pinnedMessage: null
          });
        }
        io.to(roomIdStr).emit('messageDeleted', vanishPayload);
      }
      return res.json({
        message: 'Message deleted permanently',
        ...vanishPayload
      });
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

    if (io) {
      if (unpinnedRoom) {
        io.to(roomIdStr).emit('roomPinnedMessageUpdated', {
          roomId: roomIdStr,
          pinnedMessage: null
        });
      }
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
