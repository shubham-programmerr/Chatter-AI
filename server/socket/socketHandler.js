const socketHandler = (io) => {
  const User = require('../models/User');
  const Room = require('../models/Room');
  const Message = require('../models/Message');
  const IPBan = require('../models/IPBan');
  const jwt = require('jsonwebtoken');
  const mongoose = require('mongoose');
  const { filterContent, handleProfanityViolation } = require('../utils/contentFilter');
  const { sendAutoWelcome, maybeAutoReact } = require('../utils/botActions');
  const { checkRoomAccess, filterVisibleUsers } = require('../utils/roomAccess');
  const { isIPBannedFast } = require('../middleware/ipBanMiddleware');

  const USER_CACHE_TTL_MS = 30 * 1000;

  const cacheSocketUser = (socket, userDoc) => {
    if (!userDoc) return null;
    const summary = {
      _id: userDoc._id,
      username: userDoc.username,
      avatar: userDoc.avatar,
      profilePicture: userDoc.profilePicture,
      isAdmin: Boolean(userDoc.isAdmin)
    };
    socket.data.userCache = summary;
    socket.data.userCacheAt = Date.now();
    socket.data.isAdmin = summary.isAdmin;
    return summary;
  };

  const getSocketUserSummary = async (socket, userId) => {
    const cached = socket.data?.userCache;
    if (
      cached &&
      cached._id?.toString() === userId.toString() &&
      Date.now() - (socket.data.userCacheAt || 0) < USER_CACHE_TTL_MS
    ) {
      return cached;
    }
    const fresh = await User.findById(userId)
      .select('username avatar profilePicture isAdmin')
      .lean();
    return cacheSocketUser(socket, fresh);
  };

  // SECURITY: Authenticate socket connections with JWT and check IP ban
  io.use(async (socket, next) => {
    const token = socket.handshake.auth?.token || socket.handshake.query?.token;
    
    if (!token) {
      console.log('❌ Socket connection rejected: No token');
      return next(new Error('Authentication required'));
    }

    try {
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      socket.data.authenticatedUserId = decoded.userId;

      // Get client IP and check if banned (non-blocking)
      const clientIP = socket.handshake.headers['x-forwarded-for']?.split(',')[0].trim() ||
                       socket.conn.remoteAddress ||
                       'unknown';
      socket.data.clientIP = clientIP;
      next();
    } catch (err) {
      console.log('❌ Socket connection rejected:', err.message);
      return next(new Error('Invalid token or connection error'));
    }
  });

  // SECURITY: Validate MongoDB ObjectId format
  const isValidObjectId = (id) => mongoose.Types.ObjectId.isValid(id);

  const disconnectBannedSocket = (
    targetSocket,
    message = '⛔ Your IP address has been banned due to policy violations. Contact support for appeal.'
  ) => {
    targetSocket.emit('ipBanned', { isBanned: true, message });
    targetSocket.emit('error', message);
    setTimeout(() => targetSocket.disconnect(true), 200);
  };

  io.on('connection', (socket) => {
    console.log(`✅ User connected: ${socket.id} (userId: ${socket.data.authenticatedUserId})`);

    // Enforce IP ban immediately after listeners attach and warm user cache
    const connectedIP = socket.data.clientIP;
    Promise.all([
      isIPBannedFast(connectedIP),
      User.findById(socket.data.authenticatedUserId).select('username avatar profilePicture isAdmin').lean()
    ])
      .then(([bannedIP, connectedUser]) => {
        cacheSocketUser(socket, connectedUser);
        if (bannedIP && !connectedUser?.isAdmin) {
          console.warn(`🚫 SOCKET: Banned IP detected on connect: ${connectedIP} (Reason: ${bannedIP.reason})`);
          disconnectBannedSocket(socket);
        }
      })
      .catch((err) => {
        console.log('⚠️ Error checking IP ban in Socket.io:', err.message);
      });

    // User joins a room
    socket.on('joinRoom', async (data) => {
      const { roomId, userId } = data;

      // SECURITY: Validate inputs
      if (!roomId || !userId || !isValidObjectId(roomId) || !isValidObjectId(userId)) {
        return socket.emit('error', 'Invalid room or user ID');
      }

      // SECURITY: Ensure the userId matches the authenticated user
      if (userId !== socket.data.authenticatedUserId) {
        return socket.emit('error', 'User ID mismatch');
      }

      const [roomCheck, user, existingSockets] = await Promise.all([
        Room.findById(roomId),
        User.findById(userId).select('username avatar profilePicture isAdmin isOnline').lean(),
        io.in(roomId).fetchSockets()
      ]);

      if (!roomCheck) {
        return socket.emit('error', 'Room not found');
      }

      cacheSocketUser(socket, user);

      // SECURITY: IDOR Check for personal and private rooms (reuse preloaded user)
      const access = await checkRoomAccess(roomCheck, userId, user);
      if (!access.allowed) {
        console.warn(`🚨 SECURITY: Unauthorized socket join attempt by ${userId} to room ${roomId}`);
        return socket.emit('error', roomCheck.isPersonal ? 'Access denied. This is a personal room.' : 'Access denied. You must join this private room first.');
      }

      const isStealthAdmin = Boolean(user?.isAdmin || access.isAdmin);
      const alreadyInRoom = existingSockets.some(s => s.data?.userId === userId);

      console.log(`📍 Join room event received:`, { roomId, userId, socketId: socket.id, isStealthAdmin });
      socket.join(roomId);
      socket.data.userId = userId;
      socket.data.roomId = roomId;
      socket.data.stealthAdmin = isStealthAdmin;

      if (isStealthAdmin) {
        if (user?.isOnline) {
          await User.findByIdAndUpdate(userId, { isOnline: false });
        }
        if (roomCheck.users?.some((u) => u.toString() === userId)) {
          const cleanedRoom = await Room.findByIdAndUpdate(
            roomId,
            { $pull: { users: userId } },
            { returnDocument: 'after' }
          ).populate('users', 'username avatar profilePicture isOnline isAdmin');
          io.to(roomId).emit('roomUsersUpdated', filterVisibleUsers(cleanedRoom?.users));
        }
        console.log(`🕵️ Admin ${userId} silently entered room ${roomId} (invisible to all rooms)`);
        return;
      }

      // Update user to online and add to room's users array in parallel
      const [, room] = await Promise.all([
        User.findByIdAndUpdate(userId, { isOnline: true }),
        Room.findByIdAndUpdate(
          roomId,
          { $addToSet: { users: userId } },
          { returnDocument: 'after' }
        ).populate('users', 'username avatar profilePicture isOnline isAdmin')
      ]);

      // Notify others in the room with full user data
      socket.to(roomId).emit('userJoined', {
        _id: user._id,
        userId: user._id,
        username: user.username,
        avatar: user.avatar,
        isOnline: true,
        message: 'User joined the room'
      });

      // Send updated non-admin users list to ALL users in room
      io.to(roomId).emit('roomUsersUpdated', filterVisibleUsers(room?.users));

      if (!alreadyInRoom && roomCheck.botConfig?.autoWelcome && user) {
        sendAutoWelcome({ io, room: roomCheck, user }).catch((err) => {
          console.error('❌ Auto-welcome async error:', err.message);
        });
      }

      console.log(`✅ User ${userId} joined room ${roomId}`);
    });

    // User is typing
    socket.on('typing', (data) => {
      if (socket.data?.stealthAdmin) return;
      const { roomId, userId, username } = data;
      io.to(roomId).emit('userTyping', { userId, username });
    });

    // User stopped typing
    socket.on('stopTyping', (data) => {
      if (socket.data?.stealthAdmin) return;
      const { roomId, userId } = data;
      io.to(roomId).emit('userStoppedTyping', { userId });
    });

    // Send message
    socket.on('sendMessage', async (data) => {
      try {
        const { roomId, userId, content, isBot, clientMsgId } = data;

        // SECURITY: Validate inputs
        if (!roomId || !userId || !content || !isValidObjectId(roomId) || !isValidObjectId(userId)) {
          return socket.emit('error', 'Invalid message data');
        }

        // SECURITY: Verify user identity
        if (userId !== socket.data.authenticatedUserId) {
          return socket.emit('error', 'User ID mismatch');
        }

        // SECURITY: Enforce message length limit (5000 chars max)
        if (typeof content !== 'string' || content.trim().length === 0 || content.length > 5000) {
          return socket.emit('error', 'Message must be between 1 and 5000 characters');
        }

        const clientIP = (socket.data.clientIP ||
                         socket.handshake.headers['x-forwarded-for']?.split(',')[0] ||
                         socket.conn.remoteAddress ||
                         'unknown').trim();

        // Fetch room access (+autoReact flag), cached sender summary, and cached IP ban check in parallel
        const [roomAccessCheck, sender, activeBan] = await Promise.all([
          Room.findById(roomId).select('isPrivate isPersonal owner users botConfig.autoReact').lean(),
          getSocketUserSummary(socket, userId),
          isIPBannedFast(clientIP)
        ]);

        if (!roomAccessCheck) {
          return socket.emit('error', 'Room not found');
        }

        // SECURITY: Enforce room access using preloaded sender (0 extra DB queries)
        const sendAccess = await checkRoomAccess(roomAccessCheck, userId, sender);
        if (!sendAccess.allowed) {
          return socket.emit('error', 'Access denied. You cannot post to this room.');
        }

        const senderUsername = sender?.username || 'Anonymous';

        // Block already-connected banned non-admin sockets immediately
        if (!sender?.isAdmin && activeBan) {
          disconnectBannedSocket(socket);
          return;
        }

        // Filter content for profanity
        const filterResult = filterContent(content);
        console.log(`📝 MESSAGE via SOCKET: Content: "${content}" | Filtered: "${filterResult.isFlagged}" | Words: ${filterResult.flaggedWords.join(', ') || 'none'} | IP: ${clientIP}`);

        // Save message to DB
        const message = await Message.create({
          room: roomId,
          sender: userId,
          senderUsername: senderUsername,
          content: filterResult.isFlagged ? filterResult.cleanContent : content.trim(),
          isBot: isBot || false,
          ipAddress: clientIP,
          isFlagged: filterResult.isFlagged,
          flaggedWords: filterResult.flaggedWords
        });

        // Attach cached sender in-memory (no extra populate DB round-trip); send Base64 DP only once per room per socket
        if (!socket.data.dpSentRooms) {
          socket.data.dpSentRooms = new Set();
        }
        const includeDp = !socket.data.dpSentRooms.has(roomId);
        socket.data.dpSentRooms.add(roomId);

        const messagePayload = {
          ...message.toObject(),
          ...(clientMsgId ? { clientMsgId } : {}),
          sender: sender
            ? {
                _id: sender._id,
                username: sender.username,
                avatar: sender.avatar,
                ...(includeDp && sender.profilePicture ? { profilePicture: sender.profilePicture } : {})
              }
            : null
        };

        // Broadcast censored/clean message to room immediately
        io.to(roomId).emit('messageReceived', messagePayload);

        // Handle profanity detection after user message so warning appears in chronological order
        if (filterResult.isFlagged) {
          console.warn(`🚨 PROFANITY DETECTED: User: ${senderUsername} (${userId}) | IP: ${clientIP} | Words: ${filterResult.flaggedWords.join(', ')}`);

          const { warningMessage, isBanned } = await handleProfanityViolation({
            ipAddress: clientIP,
            userId,
            username: senderUsername,
            isAdmin: Boolean(sender?.isAdmin)
          });

          const botMessage = await Message.create({
            room: roomId,
            sender: null,
            senderUsername: 'System',
            content: warningMessage,
            isBot: true,
            ipAddress: clientIP
          });

          io.to(roomId).emit('messageReceived', botMessage);

          if (isBanned && !sender?.isAdmin) {
            const allSockets = await io.fetchSockets();
            for (const s of allSockets) {
              if (s.data?.clientIP === clientIP && !s.data?.stealthAdmin && !s.data?.isAdmin) {
                disconnectBannedSocket(s, '🚫 You have exceeded the profanity limit. Your IP has been banned.');
              }
            }
          }
        }

        // Trigger bot auto-reaction only when autoReact is enabled for the room
        if (
          !filterResult.isFlagged &&
          !isBot &&
          roomAccessCheck.botConfig?.autoReact &&
          !content.trim().toLowerCase().startsWith('@bot')
        ) {
          maybeAutoReact({ io, roomId, message, botConfig: roomAccessCheck.botConfig }).catch((err) => {
            console.error('❌ Auto-react async error:', err.message);
          });
        }
      } catch (error) {
        console.error('Message error:', error);
        socket.emit('error', 'Failed to send message');
      }
    });

    const broadcastRoomLeave = async ({ roomId, userId, messageText }) => {
      const Room = require('../models/Room');
      const room = await Room.findByIdAndUpdate(
        roomId,
        { $pull: { users: userId } },
        { returnDocument: 'after' }
      ).populate('users', 'username avatar profilePicture isOnline isAdmin');

      const userSockets = await io.in(roomId).fetchSockets();
      const stillInRoom = userSockets.some((s) => s.data?.userId === userId);
      if (!stillInRoom) {
        await User.findByIdAndUpdate(userId, { isOnline: false });
      }

      io.to(roomId).emit('userLeft', { userId, message: messageText });
      io.to(roomId).emit('roomUsersUpdated', filterVisibleUsers(room?.users));
    };

    // User leaves room
    socket.on('leaveRoom', async (data) => {
      const { roomId, userId } = data || {};
      if (!roomId || !userId) return;
      socket.leave(roomId);

      if (socket.data?.stealthAdmin) {
        return;
      }

      await broadcastRoomLeave({ roomId, userId, messageText: 'User left the room' });
      console.log(`User ${userId} left room ${roomId}`);
    });

    // Add reaction to message
    socket.on('reactToMessage', async (data) => {
      try {
        const { roomId, messageId, emoji, userId } = data;

        // SECURITY: Verify user identity (Prevent spoofing reactions as other users)
        if (userId !== socket.data.authenticatedUserId) {
          return socket.emit('error', 'User ID mismatch for reaction');
        }

        const message = await Message.findById(messageId);
        if (!message) return;

        let reactionIndex = message.reactions.findIndex(r => r.emoji === emoji);

        if (reactionIndex === -1) {
          message.reactions.push({ emoji, users: [userId] });
        } else {
          if (!message.reactions[reactionIndex].users.includes(userId)) {
            message.reactions[reactionIndex].users.push(userId);
          } else {
            message.reactions[reactionIndex].users = message.reactions[reactionIndex].users.filter(
              id => id.toString() !== userId.toString()
            );
            if (message.reactions[reactionIndex].users.length === 0 && !message.reactions[reactionIndex].botReacted) {
              message.reactions.splice(reactionIndex, 1);
            }
          }
        }

        await message.save();
        await message.populate('reactions.users', 'username avatar');
        await message.populate('sender', 'username avatar profilePicture');

        // Broadcast reaction to all users in room
        io.to(roomId).emit('messageReactionUpdated', message);
      } catch (error) {
        console.error('❌ Reaction error:', error);
      }
    });

    // Disconnect
    socket.on('disconnect', async () => {
      console.log(`❌ User disconnected: ${socket.id}`);
      
      try {
        const userId = socket.data?.userId;
        const roomId = socket.data?.roomId;

        if (socket.data?.stealthAdmin) {
          return;
        }

        if (userId && roomId) {
          await broadcastRoomLeave({ roomId, userId, messageText: 'User disconnected' });
          console.log(`✅ User ${userId} removed from room ${roomId}`);
        }
      } catch (error) {
        console.error('❌ Disconnect error:', error);
      }
    });
  });
};

module.exports = socketHandler;
