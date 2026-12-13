const socketHandler = (io) => {
  const User = require('../models/User');
  const Room = require('../models/Room');
  const Message = require('../models/Message');
  const IPBan = require('../models/IPBan');
  const jwt = require('jsonwebtoken');
  const mongoose = require('mongoose');
  const { filterContent, handleProfanityViolation } = require('../utils/contentFilter');
  const { sendAutoWelcome, maybeAutoReact } = require('../utils/botActions');
  const { checkRoomAccess, formatRemainingKickDuration } = require('../utils/roomAccess');
  const { evaluateDmRoomPermission, getDmPeerId, getDmNotificationPrefsForUser } = require('../utils/friendship');
  const { sanitizeProfilePicture, sanitizeUserAvatarFields } = require('../utils/avatarFilter');
  const { isBotTriggerMessage } = require('../utils/botTrigger');
  const { formatPopulatedSeenBy } = require('../utils/seenReceipts');
  const {
    emitRoomPresence,
    hasActiveUserSocket,
    clearPendingRoomJoin,
    filterAndPruneStaleRoomUsers
  } = require('../utils/roomPresence');
  const { validateChatImageUrl } = require('../utils/imageValidator');
  const { validateChatAudioUrl, sanitizeAudioDuration } = require('../utils/audioValidator');
  const { resolveValidatedReplySnapshot } = require('../utils/replyHelper');
  const { isIPBannedFast } = require('../middleware/ipBanMiddleware');
  const { createCallSignalingManager } = require('../utils/callSignaling');
  const backgroundPushHub = require('../utils/backgroundPushHub');

  const callSignaling = createCallSignalingManager(io);
  if (io && typeof io === 'object') {
    io.verifyCallParticipant = callSignaling.verifyCallParticipant;
    io.getPendingIncomingCallForUser = callSignaling.getPendingIncomingCall;
    io.declineCallByUser = callSignaling.declineCallFromHttp;
  }

  const USER_CACHE_TTL_MS = 30 * 1000;
  const ROOM_USER_FIELDS = 'username avatar profilePicture isOnline isAdmin';

  const cacheSocketUser = (socket, userDoc) => {
    if (!userDoc) return null;
    const summary = {
      _id: userDoc._id,
      username: userDoc.username,
      avatar: '',
      profilePicture: sanitizeProfilePicture(userDoc.profilePicture),
      isAdmin: Boolean(userDoc.isAdmin),
      isOnline: Boolean(userDoc.isOnline)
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
      .select('username avatar profilePicture isAdmin isOnline')
      .lean();
    return cacheSocketUser(socket, fresh);
  };

  const syncUserPresenceState = async (userId, isOnline) => {
    if (!userId) return null;
    const uid = userId.toString();
    const lastSeen = new Date();
    if (typeof User.updateOne === 'function') {
      await User.updateOne({ _id: uid }, { isOnline: Boolean(isOnline), lastSeen }).catch(() => {});
    }
    if (typeof io?.emit === 'function') {
      io.emit('userPresenceChanged', {
        userId: uid,
        isOnline: Boolean(isOnline),
        lastSeen: lastSeen.toISOString()
      });
    }
    return lastSeen;
  };

  const leaveSocketFromRoom = async ({ socket, roomId, userId, messageText }) => {
    if (!roomId || !userId) return;
    const rid = roomId.toString();
    const uid = userId.toString();

    socket.leave(rid);
    if (socket.data?.roomId?.toString() === rid) {
      socket.data.roomId = null;
    }

    if (socket.data?.stealthAdmin || socket.data?.isAdmin) {
      return;
    }

    // Only pull from room / mark offline when no other active socket for this user remains in the room
    const stillInRoom = await hasActiveUserSocket(io, uid, rid, socket.id);
    if (stillInRoom) {
      return;
    }

    const room = await Room.findByIdAndUpdate(
      rid,
      { $pull: { users: uid } },
      { returnDocument: 'after' }
    )
      .select('users isPersonal isDM')
      .populate('users', ROOM_USER_FIELDS)
      .lean();

    // Anti-race guard: if another socket rejoined this room while $pull ran, immediately restore presence
    const rejoinedDuringPull = await hasActiveUserSocket(io, uid, rid);
    if (rejoinedDuringPull) {
      const [, restoredRoom] = await Promise.all([
        syncUserPresenceState(uid, true),
        Room.findByIdAndUpdate(
          rid,
          { $addToSet: { users: uid } },
          { returnDocument: 'after' }
        )
          .select('users isPersonal isDM')
          .populate('users', ROOM_USER_FIELDS)
          .lean()
      ]);
      const { cleanedDbUsers } = await filterAndPruneStaleRoomUsers(Room, io, rid, restoredRoom?.users || [], {
        preserveUserIds: [uid]
      });
      await emitRoomPresence(io, rid, cleanedDbUsers, {
        isPersonal: restoredRoom?.isPersonal,
        isDM: restoredRoom?.isDM
      });
      return;
    }

    const stillOnlineElsewhere = await hasActiveUserSocket(io, uid, null, socket.id);
    if (!stillOnlineElsewhere) {
      await syncUserPresenceState(uid, false);
    }

    io.to(rid).emit('userStoppedTyping', { roomId: rid, userId: uid });
    io.to(rid).emit('userLeft', { userId: uid, message: messageText });
    const { cleanedDbUsers } = await filterAndPruneStaleRoomUsers(Room, io, rid, room?.users || []);
    await emitRoomPresence(io, rid, cleanedDbUsers, {
      isPersonal: room?.isPersonal,
      isDM: room?.isDM
    });
  };

  const ensureRoomSocketPresence = async ({ socket, roomId, userId, roomDoc, userSummary }) => {
    if (!socket || !roomId || !userId) return;
    if (socket.data?.stealthAdmin || socket.data?.isAdmin || userSummary?.isAdmin) return;

    const rid = roomId.toString();
    const uid = userId.toString();
    const inSocketRoom = socket.rooms.has(rid) && socket.data?.roomId?.toString() === rid;
    const inDbUsers = Array.isArray(roomDoc?.users)
      ? roomDoc.users.some((u) => (u._id || u).toString() === uid)
      : true;

    if (inSocketRoom && inDbUsers) return;

    if (!socket.rooms.has(rid)) {
      socket.join(rid);
    }
    socket.data.userId = uid;
    socket.data.roomId = rid;

    const [, updatedRoom] = await Promise.all([
      syncUserPresenceState(uid, true),
      Room.findByIdAndUpdate(
        rid,
        { $addToSet: { users: uid } },
        { returnDocument: 'after' }
      )
        .select('users isPersonal isDM')
        .populate('users', ROOM_USER_FIELDS)
        .lean()
    ]);

    if (socket.data.userCache) {
      socket.data.userCache.isOnline = true;
    }
    const { cleanedDbUsers } = await filterAndPruneStaleRoomUsers(Room, io, rid, updatedRoom?.users || [], {
      preserveUserIds: [uid]
    });
    await emitRoomPresence(io, rid, cleanedDbUsers, {
      isPersonal: roomDoc?.isPersonal ?? updatedRoom?.isPersonal,
      isDM: roomDoc?.isDM ?? updatedRoom?.isDM
    });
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
    if (socket.data.authenticatedUserId) {
      socket.join(`user:${socket.data.authenticatedUserId}`);
    }
    callSignaling.registerSocketHandlers(socket);
    if (socket.data.authenticatedUserId) {
      const pendingCall = callSignaling.getPendingIncomingCall(socket.data.authenticatedUserId);
      if (pendingCall) {
        socket.emit('call:incoming', pendingCall);
      }
    }

    // Enforce IP ban immediately after listeners attach and warm user cache
    const connectedIP = socket.data.clientIP;
    Promise.all([
      isIPBannedFast(connectedIP),
      User.findById(socket.data.authenticatedUserId).select('username avatar profilePicture isAdmin isOnline').lean()
    ])
      .then(async ([bannedIP, connectedUser]) => {
        cacheSocketUser(socket, connectedUser);
        if (bannedIP && !connectedUser?.isAdmin) {
          console.warn(`🚫 SOCKET: Banned IP detected on connect: ${connectedIP} (Reason: ${bannedIP.reason})`);
          disconnectBannedSocket(socket);
          return;
        }
        if (connectedUser && !connectedUser.isAdmin) {
          await syncUserPresenceState(connectedUser._id, true);
          if (socket.data.userCache) {
            socket.data.userCache.isOnline = true;
          }
        }
      })
      .catch((err) => {
        console.log('⚠️ Error checking IP ban in Socket.io:', err.message);
      });

    // User joins a room
    socket.on('joinRoom', async (data, callback) => {
      const sendAck = (payload) => {
        if (typeof callback === 'function') {
          callback(payload);
        }
      };

      try {
        const { roomId, userId } = data || {};

        // SECURITY: Validate inputs
        if (!roomId || !userId || !isValidObjectId(roomId) || !isValidObjectId(userId)) {
          socket.emit('error', 'Invalid room or user ID');
          return sendAck({ ok: false, error: 'Invalid room or user ID' });
        }

        // SECURITY: Ensure the userId matches the authenticated user
        if (userId !== socket.data.authenticatedUserId) {
          socket.emit('error', 'User ID mismatch');
          return sendAck({ ok: false, error: 'User ID mismatch' });
        }

        const [roomCheck, user, alreadyInRoom] = await Promise.all([
          Room.findById(roomId).select('name isPrivate isPersonal isDM dmParticipants owner users invitedUsers kickedUsers botConfig').lean(),
          getSocketUserSummary(socket, userId),
          hasActiveUserSocket(io, userId, roomId, socket.id)
        ]);

        if (!roomCheck || !user) {
          const msg = !roomCheck ? 'Room not found' : 'User not found';
          socket.emit('error', msg);
          return sendAck({ ok: false, error: msg });
        }

        // SECURITY: IDOR Check for personal, private, and kicked room members (reuse preloaded user)
        const access = await checkRoomAccess(roomCheck, userId, user);
        if (!access.allowed) {
          if (access.isKicked) {
            const msg = `You were kicked from #${roomCheck.name} by the owner (${formatRemainingKickDuration(access.kickedUntil)} remaining).`;
            socket.emit('roomKicked', {
              roomId: roomId.toString(),
              roomName: roomCheck.name,
              kickedUntil: access.kickedUntil,
              message: msg
            });
            socket.emit('error', msg);
            return sendAck({ ok: false, isKicked: true, kickedUntil: access.kickedUntil, error: msg });
          }
          console.warn(`🚨 SECURITY: Unauthorized socket join attempt by ${userId} to room ${roomId}`);
          const msg = roomCheck.isPersonal
            ? 'Access denied. This is a personal room.'
            : 'Access denied. You must join this private room first.';
          socket.emit('error', msg);
          return sendAck({ ok: false, error: msg });
        }

        const previousRoomId = socket.data?.roomId?.toString();
        if (previousRoomId && previousRoomId !== roomId.toString()) {
          await leaveSocketFromRoom({
            socket,
            roomId: previousRoomId,
            userId,
            messageText: 'User left the room'
          });
        }

        const isStealthAdmin = Boolean(user?.isAdmin || access.isAdmin);
        console.log(`📍 Join room event received:`, { roomId, userId, socketId: socket.id, isStealthAdmin });

        socket.join(roomId);
        socket.data.userId = userId;
        socket.data.roomId = roomId;
        socket.data.stealthAdmin = isStealthAdmin;

        if (isStealthAdmin) {
          await User.updateOne({ _id: userId, isOnline: true }, { isOnline: false });
          if (roomCheck.users?.some((u) => u.toString() === userId)) {
            const cleanedRoom = await Room.findByIdAndUpdate(
              roomId,
              { $pull: { users: userId } },
              { returnDocument: 'after' }
            )
              .select('users')
              .populate('users', ROOM_USER_FIELDS)
              .lean();
            await emitRoomPresence(io, roomId, cleanedRoom?.users || []);
          }
          console.log(`🕵️ Admin ${userId} silently entered room ${roomId} (invisible to all rooms)`);
          return sendAck({ ok: true, stealth: true });
        }

        clearPendingRoomJoin(roomId, userId);

        // Update user to online and add to room's users array in parallel
        const [, room] = await Promise.all([
          syncUserPresenceState(userId, true),
          Room.findByIdAndUpdate(
            roomId,
            { $addToSet: { users: userId } },
            { returnDocument: 'after' }
          )
            .select('users')
            .populate('users', ROOM_USER_FIELDS)
            .lean()
        ]);

        if (socket.data.userCache) {
          socket.data.userCache.isOnline = true;
        }

        // Notify others in the room when first socket enters
        if (!alreadyInRoom) {
          socket.to(roomId).emit('userJoined', {
            _id: user._id,
            userId: user._id,
            username: user.username,
            avatar: '',
            profilePicture: sanitizeProfilePicture(user.profilePicture),
            isOnline: true,
            message: 'User joined the room'
          });
        }

        const { cleanedDbUsers } = await filterAndPruneStaleRoomUsers(Room, io, roomId, room?.users || [], {
          preserveUserIds: [userId]
        });
        const visibleUsers = await emitRoomPresence(io, roomId, cleanedDbUsers, {
          isPersonal: roomCheck.isPersonal,
          isDM: roomCheck.isDM
        });
        sendAck({ ok: true, users: visibleUsers });

        const hasWelcomeRules = Array.isArray(roomCheck.botConfig?.welcomeRules) && roomCheck.botConfig.welcomeRules.length > 0;
        if (!roomCheck.isDM && !alreadyInRoom && user && (roomCheck.botConfig?.autoWelcome || hasWelcomeRules)) {
          sendAutoWelcome({ io, room: roomCheck, user }).catch((err) => {
            console.error('❌ Auto-welcome async error:', err.message);
          });
        }

        console.log(`✅ User ${userId} joined room ${roomId}`);
      } catch (error) {
        console.error('❌ Join room socket error:', error);
        sendAck({ ok: false, error: 'Failed to join room' });
      }
    });

    // User is typing or recording voice
    socket.on('typing', (data) => {
      try {
        const { roomId, userId, username, activity } = data || {};
        if (!roomId || !userId || !isValidObjectId(roomId) || !isValidObjectId(userId)) return;
        if (userId !== socket.data.authenticatedUserId) return;
        if (socket.data?.stealthAdmin || socket.data?.isAdmin || socket.data?.userCache?.isAdmin) return;

        const rid = roomId.toString();
        if (!socket.rooms.has(rid) && socket.data?.roomId?.toString() !== rid) return;

        const normalizedActivity = activity === 'recording' ? 'recording' : 'typing';
        const senderName = socket.data?.userCache?.username || username || 'Someone';
        socket.to(rid).emit('userTyping', {
          roomId: rid,
          userId: userId.toString(),
          username: senderName,
          activity: normalizedActivity
        });
      } catch (err) {
        console.error('⚠️ typing event error:', err.message);
      }
    });

    // User stopped typing
    socket.on('stopTyping', (data) => {
      try {
        const { roomId, userId } = data || {};
        if (!roomId || !userId || !isValidObjectId(roomId) || !isValidObjectId(userId)) return;
        if (userId !== socket.data.authenticatedUserId) return;
        if (socket.data?.stealthAdmin || socket.data?.isAdmin || socket.data?.userCache?.isAdmin) return;

        const rid = roomId.toString();
        const senderName = socket.data?.userCache?.username || '';
        socket.to(rid).emit('userStoppedTyping', {
          roomId: rid,
          userId: userId.toString(),
          ...(senderName ? { username: senderName } : {})
        });
      } catch (err) {
        console.error('⚠️ stopTyping event error:', err.message);
      }
    });

    // Send message
    socket.on('sendMessage', async (data) => {
      try {
        const { roomId, userId, content, isBot, clientMsgId, fileUrl, audioUrl, audioDuration, replyToId } = data || {};

        // SECURITY: Validate inputs
        if (!roomId || !userId || !isValidObjectId(roomId) || !isValidObjectId(userId)) {
          return socket.emit('error', 'Invalid message data');
        }

        // SECURITY: Verify user identity
        if (userId !== socket.data.authenticatedUserId) {
          return socket.emit('error', 'User ID mismatch');
        }

        const rawContent = typeof content === 'string' ? content : '';
        const trimmedContent = rawContent.trim();
        const imageCheck = validateChatImageUrl(fileUrl);
        if (!imageCheck.valid) {
          return socket.emit('error', imageCheck.error);
        }

        const audioCheck = validateChatAudioUrl(audioUrl);
        if (!audioCheck.valid) {
          return socket.emit('error', audioCheck.error);
        }
        const safeAudioDuration = audioCheck.url ? sanitizeAudioDuration(audioDuration) : 0;

        // SECURITY: Enforce text, photo, or voice presence and message length limit (5000 chars max)
        if ((!trimmedContent && !imageCheck.url && !audioCheck.url) || rawContent.length > 5000) {
          return socket.emit('error', 'Message cannot be empty and must be under 5000 characters');
        }

        const clientIP = (socket.data.clientIP ||
                         socket.handshake.headers['x-forwarded-for']?.split(',')[0] ||
                         socket.conn.remoteAddress ||
                         'unknown').trim();

        // Fetch room access (+autoReact flag), cached sender summary, cached IP ban check, and validated reply target in parallel
        const [roomAccessCheck, sender, activeBan, replySnapshot] = await Promise.all([
          Room.findById(roomId).select('isPrivate isPersonal isDM dmParticipants dmNotificationPrefs owner users invitedUsers kickedUsers botConfig.autoReact').lean(),
          getSocketUserSummary(socket, userId),
          isIPBannedFast(clientIP),
          replyToId ? resolveValidatedReplySnapshot(roomId, replyToId) : Promise.resolve(null)
        ]);

        if (!roomAccessCheck) {
          return socket.emit('error', 'Room not found');
        }

        // SECURITY: Enforce room and DM friendship write access using preloaded sender
        const sendAccess = await evaluateDmRoomPermission({
          room: roomAccessCheck,
          userId,
          preloadedUser: sender
        });
        if (!sendAccess.allowed || !sendAccess.canWrite) {
          if (sendAccess.isKicked) {
            const kickMsg = `You have been kicked from this room (${formatRemainingKickDuration(sendAccess.kickedUntil)} remaining).`;
            socket.emit('roomKicked', {
              roomId: roomId.toString(),
              kickedUntil: sendAccess.kickedUntil,
              message: kickMsg
            });
            return socket.emit('error', kickMsg);
          }
          return socket.emit(
            'error',
            sendAccess.isDM && sendAccess.isParticipant
              ? 'This DM is read-only because you are no longer friends.'
              : 'Access denied. You cannot post to this room.'
          );
        }

        // Self-heal active room presence in background if socket/DB dropped out of sync
        ensureRoomSocketPresence({
          socket,
          roomId,
          userId,
          roomDoc: roomAccessCheck,
          userSummary: sender
        }).catch((err) => {
          console.error('⚠️ Presence self-heal error on sendMessage:', err.message);
        });

        const senderUsername = sender?.username || 'Anonymous';

        // Block already-connected banned non-admin sockets immediately
        if (!sender?.isAdmin && activeBan) {
          disconnectBannedSocket(socket);
          return;
        }

        // Filter text caption for profanity when present
        const filterResult = trimmedContent
          ? filterContent(trimmedContent)
          : { isFlagged: false, cleanContent: '', flaggedWords: [] };
        console.log(`📝 MESSAGE via SOCKET: Content: "${trimmedContent}" | Photo: ${Boolean(imageCheck.url)} | Voice: ${Boolean(audioCheck.url)} | Filtered: "${filterResult.isFlagged}" | Words: ${filterResult.flaggedWords.join(', ') || 'none'} | IP: ${clientIP}`);

        // Save message to DB
        const message = await Message.create({
          room: roomId,
          sender: userId,
          senderUsername: senderUsername,
          content: filterResult.isFlagged ? filterResult.cleanContent : trimmedContent,
          fileUrl: imageCheck.url,
          audioUrl: audioCheck.url,
          audioDuration: safeAudioDuration,
          isBot: isBot || false,
          ...(replySnapshot ? { replyTo: replySnapshot } : {}),
          ipAddress: clientIP,
          isFlagged: filterResult.isFlagged,
          flaggedWords: filterResult.flaggedWords
        });

        // Attach cached sender in-memory (0 extra populate DB round-trips, always preserves custom DP)
        const messagePayload = {
          ...message.toObject(),
          ...(clientMsgId ? { clientMsgId } : {}),
          sender: sender
            ? {
                _id: sender._id,
                username: sender.username,
                avatar: '',
                profilePicture: sanitizeProfilePicture(sender.profilePicture)
              }
            : null
        };

        // Broadcast censored/clean message to room immediately
        io.to(roomId).emit('messageReceived', messagePayload);
        if (roomAccessCheck.isDM && !sender?.isAdmin && !socket.data?.stealthAdmin) {
          const peerId = getDmPeerId(roomAccessCheck, userId);
          if (peerId) {
            const recipientPrefs = getDmNotificationPrefsForUser(roomAccessCheck, peerId);
            const activityBase = {
              roomId: roomId.toString(),
              senderId: userId.toString(),
              senderUsername,
              senderProfilePicture: sanitizeProfilePicture(sender?.profilePicture),
              content: message.content || '',
              fileUrl: imageCheck.url || '',
              audioUrl: audioCheck.url || '',
              createdAt: message.createdAt
            };
            io.to(`user:${peerId}`).emit('dmActivityUpdated', {
              ...activityBase,
              recipientMutedNotifications: recipientPrefs.mutedNotifications,
              recipientCallRinging: recipientPrefs.callRinging
            });
            if (!recipientPrefs.mutedNotifications) {
              backgroundPushHub.sendToUser(peerId, 'dm_message', {
                ...activityBase,
                recipientMutedNotifications: false,
                recipientCallRinging: recipientPrefs.callRinging
              });
            }
            if (peerId !== userId.toString()) {
              io.to(`user:${userId}`).emit('dmActivityUpdated', activityBase);
            }
          }
        }
        if (!sender?.isAdmin && !socket.data?.stealthAdmin) {
          socket.to(roomId.toString()).emit('userStoppedTyping', {
            roomId: roomId.toString(),
            userId: userId.toString(),
            username: senderUsername
          });
        }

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

        // Trigger bot auto-reaction only when autoReact is enabled for non-DM rooms
        if (
          !roomAccessCheck.isDM &&
          !filterResult.isFlagged &&
          !isBot &&
          trimmedContent.length > 0 &&
          roomAccessCheck.botConfig?.autoReact &&
          !isBotTriggerMessage(trimmedContent)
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

    // User leaves room
    socket.on('leaveRoom', async (data) => {
      try {
        const { roomId, userId } = data || {};
        if (!roomId || !userId || !isValidObjectId(roomId) || !isValidObjectId(userId)) {
          return;
        }
        if (userId !== socket.data.authenticatedUserId) {
          return;
        }

        const rid = roomId.toString();
        const isInThisRoom = socket.rooms.has(rid) || socket.data?.roomId?.toString() === rid;
        if (!isInThisRoom) {
          return;
        }

        await leaveSocketFromRoom({ socket, roomId: rid, userId, messageText: 'User left the room' });
        console.log(`User ${userId} left room ${roomId}`);
      } catch (error) {
        console.error('❌ leaveRoom error:', error);
      }
    });

    // Add reaction to message
    socket.on('reactToMessage', async (data) => {
      try {
        const { roomId, messageId, emoji, userId } = data || {};
        const normalizedEmoji = typeof emoji === 'string' ? emoji.trim() : '';

        // SECURITY: Verify user identity (Prevent spoofing reactions as other users)
        if (userId !== socket.data.authenticatedUserId) {
          return socket.emit('error', 'User ID mismatch for reaction');
        }
        if (!normalizedEmoji || normalizedEmoji.length > 24 || !isValidObjectId(messageId)) {
          return socket.emit('error', 'Invalid reaction payload');
        }

        const message = await Message.findById(messageId);
        if (!message) return;
        if (message.isDeleted) {
          return socket.emit('error', 'Cannot react to a deleted message');
        }

        const [roomCheck, actor] = await Promise.all([
          Room.findById(message.room).select('isPrivate isPersonal isDM dmParticipants owner users invitedUsers kickedUsers').lean(),
          getSocketUserSummary(socket, userId)
        ]);
        if (!roomCheck) return;
        const reactPerm = await evaluateDmRoomPermission({
          room: roomCheck,
          userId,
          preloadedUser: actor
        });
        if (!reactPerm.allowed || !reactPerm.canWrite) {
          return socket.emit(
            'error',
            reactPerm.isDM && reactPerm.isParticipant
              ? 'This DM is read-only because you are no longer friends.'
              : 'Access denied'
          );
        }

        let reactionIndex = message.reactions.findIndex(r => r.emoji === normalizedEmoji);

        if (reactionIndex === -1) {
          message.reactions.push({ emoji: normalizedEmoji, users: [userId] });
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
        await message.populate('seenBy.user', 'username profilePicture isAdmin');

        const messageObj = message.toObject();
        if (messageObj.sender) {
          messageObj.sender = sanitizeUserAvatarFields(messageObj.sender);
        }
        messageObj.seenBy = formatPopulatedSeenBy(messageObj.seenBy, messageObj.sender?._id);

        // Broadcast reaction to all users in room
        io.to(roomId).emit('messageReactionUpdated', messageObj);
      } catch (error) {
        console.error('❌ Reaction error:', error);
      }
    });

    // Mark messages as seen by a visible (non-admin) room member
    socket.on('markMessagesSeen', async (data) => {
      try {
        const { roomId, messageIds } = data || {};
        const userId = socket.data.authenticatedUserId;
        if (!roomId || !userId || !isValidObjectId(roomId) || !Array.isArray(messageIds) || messageIds.length === 0) {
          return;
        }

        // Stealth admins never appear in read receipts
        if (socket.data?.stealthAdmin || socket.data?.isAdmin) {
          return;
        }

        const reader = await getSocketUserSummary(socket, userId);
        if (!reader || reader.isAdmin) {
          return;
        }

        const validIds = [...new Set(messageIds.filter((id) => isValidObjectId(id)))].slice(0, 100);
        if (validIds.length === 0) return;

        // Verify room access when marking messages seen
        const roomCheck = await Room.findById(roomId).select('isPrivate isPersonal isDM dmParticipants owner users invitedUsers kickedUsers').lean();
        if (!roomCheck) return;
        const access = await checkRoomAccess(roomCheck, userId, reader);
        if (!access.allowed) return;

        ensureRoomSocketPresence({
          socket,
          roomId,
          userId,
          roomDoc: roomCheck,
          userSummary: reader
        }).catch((err) => {
          console.error('⚠️ Presence self-heal error on markMessagesSeen:', err.message);
        });

        const unreadMessages = await Message.find({
          _id: { $in: validIds },
          room: roomId,
          isBot: { $ne: true },
          isDeleted: { $ne: true },
          sender: { $ne: userId },
          'seenBy.user': { $ne: userId }
        })
          .select('_id')
          .lean();

        if (unreadMessages.length === 0) return;

        const targetIds = unreadMessages.map((m) => m._id);
        const seenAt = new Date();

        await Message.updateMany(
          { _id: { $in: targetIds }, 'seenBy.user': { $ne: userId } },
          { $push: { seenBy: { user: userId, seenAt } } }
        );

        io.to(roomId).emit('messagesSeen', {
          roomId: roomId.toString(),
          messageIds: targetIds.map((id) => id.toString()),
          seenByUser: {
            _id: reader._id.toString(),
            username: reader.username,
            profilePicture: sanitizeProfilePicture(reader.profilePicture),
            seenAt: seenAt.toISOString()
          }
        });
      } catch (error) {
        console.error('❌ markMessagesSeen error:', error);
      }
    });

    // Disconnect
    socket.on('disconnect', async () => {
      console.log(`❌ User disconnected: ${socket.id}`);
      
      try {
        await callSignaling.handleDisconnect(socket);
        const userId = socket.data?.userId || socket.data?.authenticatedUserId;
        const roomId = socket.data?.roomId;

        if (socket.data?.stealthAdmin || socket.data?.isAdmin || socket.data?.userCache?.isAdmin) {
          return;
        }

        if (userId && roomId) {
          await leaveSocketFromRoom({ socket, roomId, userId, messageText: 'User disconnected' });
          console.log(`✅ User ${userId} disconnected from room ${roomId}`);
        } else if (userId) {
          const stillOnlineElsewhere = await hasActiveUserSocket(io, userId, null, socket.id);
          if (!stillOnlineElsewhere) {
            await syncUserPresenceState(userId, false);
          }
        }
      } catch (error) {
        console.error('❌ Disconnect error:', error);
      }
    });
  });
};

module.exports = socketHandler;
