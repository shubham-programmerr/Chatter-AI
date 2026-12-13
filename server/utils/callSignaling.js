const crypto = require('crypto');
const mongoose = require('mongoose');
const Room = require('../models/Room');
const User = require('../models/User');
const Message = require('../models/Message');
const { evaluateDmRoomPermission, getDmPeerId, getDmNotificationPrefsForUser } = require('./friendship');
const { sanitizeProfilePicture } = require('./avatarFilter');
const { isIPBannedFast } = require('../middleware/ipBanMiddleware');
const backgroundPushHub = require('./backgroundPushHub');

const NO_ANSWER_TIMEOUT_MS = 30 * 1000;

const formatCallDurationText = (totalSeconds) => {
  const safe = Number.isFinite(Number(totalSeconds)) && Number(totalSeconds) > 0
    ? Math.floor(Number(totalSeconds))
    : 0;
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
};

const buildCallLogContent = (status, durationSec) => {
  switch (status) {
    case 'completed':
      return `📞 Voice call · ${formatCallDurationText(durationSec)}`;
    case 'declined':
      return '📞 Call declined';
    case 'canceled':
      return '📞 Call canceled';
    case 'failed':
      return '📞 Call failed';
    case 'missed':
    default:
      return '📵 Missed voice call';
  }
};

const normalizeUserSummary = (userDoc) => {
  if (!userDoc) return null;
  return {
    _id: userDoc._id?.toString?.() || '',
    username: userDoc.username || 'User',
    profilePicture: sanitizeProfilePicture(userDoc.profilePicture),
    uniqueId: userDoc.uniqueId || '',
    isAdmin: Boolean(userDoc.isAdmin)
  };
};

const fetchUserSummary = async (userId) => {
  if (!userId) return null;
  const query = User.findById(userId).select('username avatar profilePicture uniqueId isAdmin');
  const doc = typeof query?.lean === 'function' ? await query.lean() : await query;
  return normalizeUserSummary(doc);
};

const fetchConnectedUserSockets = async (io, userId) => {
  if (!io || !userId || typeof io.in !== 'function') return [];
  try {
    const roomHandle = io.in(`user:${userId}`);
    if (typeof roomHandle?.fetchSockets !== 'function') return [];
    const sockets = await roomHandle.fetchSockets();
    return Array.isArray(sockets) ? sockets.filter((s) => s && s.connected !== false) : [];
  } catch {
    return [];
  }
};

/**
 * Create a scoped 1v1 WebRTC signaling and call-history coordinator bound to one Socket.IO instance.
 */
const createCallSignalingManager = (io, { ringTimeoutMs = NO_ANSWER_TIMEOUT_MS } = {}) => {
  const activeCalls = new Map();
  const userActiveCall = new Map();
  const recentEndedCalls = new Map();
  const RECENT_ENDED_TTL_MS = 10 * 60 * 1000;

  const pruneRecentEndedCalls = () => {
    const cutoff = Date.now() - RECENT_ENDED_TTL_MS;
    for (const [key, entry] of recentEndedCalls.entries()) {
      if (!entry || entry.endedAt < cutoff) {
        recentEndedCalls.delete(key);
      }
    }
  };

  const clearRingTimer = (call) => {
    if (call?.ringTimer) {
      clearTimeout(call.ringTimer);
      call.ringTimer = null;
    }
  };

  const releaseCallTracking = (call) => {
    if (!call) return;
    clearRingTimer(call);
    if (activeCalls.get(call.callId) === call) {
      activeCalls.delete(call.callId);
    }
    if (userActiveCall.get(call.callerId) === call.callId) {
      userActiveCall.delete(call.callerId);
    }
    if (userActiveCall.get(call.recipientId) === call.callId) {
      userActiveCall.delete(call.recipientId);
    }
  };

  const persistCallHistoryMessage = async ({ call, status, durationSec = 0 }) => {
    if (!call || call.historyPersisted) return null;
    call.historyPersisted = true;

    const now = new Date();
    const seenBy =
      status === 'completed' || status === 'declined'
        ? [
            { user: call.callerId, seenAt: now },
            { user: call.recipientId, seenAt: now }
          ]
        : [{ user: call.callerId, seenAt: now }];

    const content = buildCallLogContent(status, durationSec);
    const callInfo = {
      callId: call.callId,
      status,
      durationSec: Number(durationSec) || 0,
      callerId: call.callerId,
      recipientId: call.recipientId
    };

    try {
      const created = await Message.create({
        room: call.dmRoomId,
        sender: call.callerId,
        senderUsername: call.callerUsername || 'User',
        content,
        messageType: 'call',
        callInfo,
        isBot: false,
        seenBy
      });

      const plain = typeof created?.toObject === 'function' ? created.toObject() : { ...created };
      const broadcastSeenBy =
        status === 'completed' || status === 'declined'
          ? [
              {
                _id: call.callerId,
                username: call.callerUsername || 'User',
                profilePicture: call.callerProfilePicture || '',
                seenAt: now.toISOString()
              },
              {
                _id: call.recipientId,
                username: call.recipientUsername || 'User',
                profilePicture: call.recipientProfilePicture || '',
                seenAt: now.toISOString()
              }
            ]
          : [
              {
                _id: call.callerId,
                username: call.callerUsername || 'User',
                profilePicture: call.callerProfilePicture || '',
                seenAt: now.toISOString()
              }
            ];

      const messagePayload = {
        ...plain,
        seenBy: broadcastSeenBy,
        sender: {
          _id: call.callerId,
          username: call.callerUsername || 'User',
          avatar: '',
          profilePicture: call.callerProfilePicture || ''
        }
      };

      io.to(call.dmRoomId).emit('messageReceived', messagePayload);
      const callActivityBase = {
        roomId: call.dmRoomId,
        senderId: call.callerId,
        senderUsername: call.callerUsername || 'User',
        senderProfilePicture: call.callerProfilePicture || '',
        content,
        messageType: 'call',
        callInfo,
        createdAt: messagePayload.createdAt || now
      };
      io.to(`user:${call.recipientId}`).emit('dmActivityUpdated', {
        ...callActivityBase,
        recipientMutedNotifications: Boolean(call.recipientMutedNotifications),
        recipientCallRinging: call.recipientCallRinging !== undefined ? Boolean(call.recipientCallRinging) : true
      });
      io.to(`user:${call.callerId}`).emit('dmActivityUpdated', callActivityBase);
      if (status === 'missed' && !call.recipientMutedNotifications) {
        backgroundPushHub.sendToUser(call.recipientId, 'dm_message', {
          ...callActivityBase,
          recipientMutedNotifications: false,
          recipientCallRinging: call.recipientCallRinging !== undefined ? Boolean(call.recipientCallRinging) : true
        });
      }

      return messagePayload;
    } catch (err) {
      console.error('❌ Failed to persist DM call history entry:', err.message);
      return null;
    }
  };

  const finalizeCall = async (callId, { status, endedBy = null, reason = '' } = {}) => {
    const call = activeCalls.get(callId);
    if (!call || call.status === 'ended') return null;

    const wasConnected = call.status === 'connected' && Number.isFinite(call.connectedAt);
    const durationSec = wasConnected
      ? Math.max(0, Math.round((Date.now() - call.connectedAt) / 1000))
      : 0;

    call.status = 'ended';
    releaseCallTracking(call);
    pruneRecentEndedCalls();
    recentEndedCalls.set(call.callId, {
      callId: call.callId,
      dmRoomId: call.dmRoomId,
      callerId: call.callerId,
      recipientId: call.recipientId,
      durationSec,
      status,
      endedAt: Date.now()
    });

    const endPayload = {
      callId: call.callId,
      dmRoomId: call.dmRoomId,
      status,
      reason: reason || status,
      durationSec,
      endedBy: endedBy ? String(endedBy) : null
    };

    io.to(`user:${call.callerId}`).to(`user:${call.recipientId}`).emit('call:ended', endPayload);
    backgroundPushHub.sendToUser(call.recipientId, 'call_ended', {
      ...endPayload,
      callerUsername: call.callerUsername || 'Friend',
      mutedNotifications: Boolean(call.recipientMutedNotifications)
    });
    await persistCallHistoryMessage({ call, status, durationSec });
    return endPayload;
  };

  const registerSocketHandlers = (socket) => {
    socket.on('call:initiate', async (data, callback) => {
      const sendAck = (payload) => {
        if (typeof callback === 'function') callback(payload);
      };

      try {
        const callerId = socket.data?.authenticatedUserId?.toString?.();
        const { dmRoomId, targetUserId } = data || {};

        if (!callerId || !mongoose.Types.ObjectId.isValid(dmRoomId)) {
          return sendAck({ ok: false, error: 'Valid DM room is required to place a call.' });
        }

        if (socket.data?.stealthAdmin) {
          return sendAck({ ok: false, error: 'Moderator mode cannot initiate voice calls.' });
        }

        const callerBanned = await isIPBannedFast(socket.data?.clientIP);
        if (callerBanned && !socket.data?.isAdmin) {
          return sendAck({ ok: false, error: 'Your IP is restricted from calling.' });
        }

        if (userActiveCall.has(callerId)) {
          return sendAck({ ok: false, error: 'You are already on an active call.' });
        }

        const roomQuery = Room.findById(dmRoomId).select('isDM dmParticipants dmNotificationPrefs isPrivate isPersonal owner users invitedUsers');
        const roomCheck = typeof roomQuery?.lean === 'function' ? await roomQuery.lean() : await roomQuery;

        if (!roomCheck || !roomCheck.isDM) {
          return sendAck({ ok: false, error: 'Voice calls are only available inside 1v1 friend DMs.' });
        }

        const permission = await evaluateDmRoomPermission({ room: roomCheck, userId: callerId });
        if (!permission.allowed || !permission.isParticipant || !permission.areFriends || !permission.canWrite) {
          return sendAck({ ok: false, error: 'Voice calls are only enabled when you are friends.' });
        }

        const peerId = getDmPeerId(roomCheck, callerId);
        if (!peerId || peerId === callerId) {
          return sendAck({ ok: false, error: 'Friend recipient could not be found.' });
        }
        if (targetUserId && String(targetUserId) !== peerId) {
          return sendAck({ ok: false, error: 'Call recipient mismatch for this DM.' });
        }

        const [callerSummary, recipientSummary, recipientSockets] = await Promise.all([
          fetchUserSummary(callerId),
          fetchUserSummary(peerId),
          fetchConnectedUserSockets(io, peerId)
        ]);

        if (!callerSummary || !recipientSummary) {
          return sendAck({ ok: false, error: 'Call user profile could not be loaded.' });
        }

        const ridStr = roomCheck._id?.toString?.() || dmRoomId.toString();

        if (userActiveCall.has(peerId)) {
          return sendAck({
            ok: false,
            busy: true,
            error: `@${recipientSummary.username} is currently on another call.`
          });
        }

        const recipientPrefs = getDmNotificationPrefsForUser(roomCheck, peerId);
        const callId = crypto.randomUUID ? crypto.randomUUID() : new mongoose.Types.ObjectId().toString();
        const callRecord = {
          callId,
          dmRoomId: ridStr,
          callerId,
          callerSocketId: socket.id,
          callerUsername: callerSummary.username,
          callerProfilePicture: callerSummary.profilePicture,
          callerUniqueId: callerSummary.uniqueId,
          recipientId: peerId,
          recipientSocketId: null,
          recipientUsername: recipientSummary.username,
          recipientProfilePicture: recipientSummary.profilePicture,
          recipientUniqueId: recipientSummary.uniqueId,
          recipientMutedNotifications: recipientPrefs.mutedNotifications,
          recipientCallRinging: recipientPrefs.callRinging,
          status: 'ringing',
          startedAt: Date.now(),
          connectedAt: null,
          historyPersisted: false,
          ringTimer: null
        };

        if (recipientSockets.length === 0 && !backgroundPushHub.hasActiveSubscriber(peerId)) {
          await persistCallHistoryMessage({ call: callRecord, status: 'missed', durationSec: 0 });
          return sendAck({
            ok: false,
            offline: true,
            error: `@${recipientSummary.username} is currently offline.`
          });
        }

        activeCalls.set(callId, callRecord);
        userActiveCall.set(callerId, callId);
        userActiveCall.set(peerId, callId);

        callRecord.ringTimer = setTimeout(() => {
          const current = activeCalls.get(callId);
          if (current && current.status === 'ringing') {
            finalizeCall(callId, { status: 'missed', reason: 'no_answer' }).catch(() => {});
          }
        }, ringTimeoutMs);
        if (typeof callRecord.ringTimer.unref === 'function') {
          callRecord.ringTimer.unref();
        }

        const incomingPayload = {
          callId,
          dmRoomId: ridStr,
          caller: callerSummary,
          callRinging: recipientPrefs.callRinging,
          mutedNotifications: recipientPrefs.mutedNotifications,
          ringTimeoutMs,
          expiresAt: new Date(callRecord.startedAt + ringTimeoutMs).toISOString(),
          createdAt: new Date().toISOString()
        };
        io.to(`user:${peerId}`).emit('call:incoming', incomingPayload);
        backgroundPushHub.sendToUser(peerId, 'incoming_call', incomingPayload);

        return sendAck({
          ok: true,
          call: {
            callId,
            dmRoomId: ridStr,
            peer: recipientSummary,
            status: 'outgoing',
            ringTimeoutMs,
            expiresAt: incomingPayload.expiresAt
          }
        });
      } catch (err) {
        console.error('❌ call:initiate error:', err);
        return sendAck({ ok: false, error: 'Failed to start call.' });
      }
    });

    socket.on('call:accept', async (data, callback) => {
      const sendAck = (payload) => {
        if (typeof callback === 'function') callback(payload);
      };

      try {
        const userId = socket.data?.authenticatedUserId?.toString?.();
        const { callId } = data || {};
        const call = activeCalls.get(callId);

        if (!userId || !call || call.recipientId !== userId) {
          return sendAck({ ok: false, error: 'Incoming call is no longer available.' });
        }
        if (call.status !== 'ringing') {
          return sendAck({ ok: false, error: 'Call was already answered or ended.' });
        }

        const stillFriends = await evaluateDmRoomPermission({
          room: { _id: call.dmRoomId, isDM: true, dmParticipants: [call.callerId, call.recipientId] },
          userId
        });
        if (!stillFriends.areFriends) {
          await finalizeCall(callId, { status: 'failed', reason: 'not_friends', endedBy: userId });
          return sendAck({ ok: false, error: 'Voice calls are only available between friends.' });
        }

        clearRingTimer(call);
        call.status = 'connected';
        call.recipientSocketId = socket.id;
        call.connectedAt = Date.now();

        io.to(call.callerSocketId).emit('call:accepted', {
          callId: call.callId,
          dmRoomId: call.dmRoomId,
          acceptedBySocketId: socket.id
        });

        socket.to(`user:${call.recipientId}`).emit('call:handled', {
          callId: call.callId,
          action: 'accepted',
          handledBySocketId: socket.id
        });
        backgroundPushHub.sendToUser(call.recipientId, 'call_handled', {
          callId: call.callId,
          action: 'accepted'
        });

        return sendAck({
          ok: true,
          call: {
            callId: call.callId,
            dmRoomId: call.dmRoomId
          }
        });
      } catch (err) {
        console.error('❌ call:accept error:', err);
        return sendAck({ ok: false, error: 'Failed to accept call.' });
      }
    });

    socket.on('call:decline', async (data) => {
      try {
        const userId = socket.data?.authenticatedUserId?.toString?.();
        const { callId } = data || {};
        const call = activeCalls.get(callId);
        if (!userId || !call || call.recipientId !== userId || call.status !== 'ringing') {
          return;
        }

        socket.to(`user:${call.recipientId}`).emit('call:handled', {
          callId: call.callId,
          action: 'declined',
          handledBySocketId: socket.id
        });
        backgroundPushHub.sendToUser(call.recipientId, 'call_handled', {
          callId: call.callId,
          action: 'declined'
        });

        await finalizeCall(callId, { status: 'declined', endedBy: userId, reason: 'declined' });
      } catch (err) {
        console.error('❌ call:decline error:', err);
      }
    });

    socket.on('call:offer', ({ callId, sdp } = {}) => {
      const userId = socket.data?.authenticatedUserId?.toString?.();
      const call = activeCalls.get(callId);
      if (!userId || !call || call.status !== 'connected' || !sdp) return;
      if (call.callerId !== userId || socket.id !== call.callerSocketId || !call.recipientSocketId) return;

      io.to(call.recipientSocketId).emit('call:offer', { callId, sdp });
    });

    socket.on('call:answer', ({ callId, sdp } = {}) => {
      const userId = socket.data?.authenticatedUserId?.toString?.();
      const call = activeCalls.get(callId);
      if (!userId || !call || call.status !== 'connected' || !sdp) return;
      if (call.recipientId !== userId || socket.id !== call.recipientSocketId || !call.callerSocketId) return;

      io.to(call.callerSocketId).emit('call:answer', { callId, sdp });
    });

    socket.on('call:ice-candidate', ({ callId, candidate } = {}) => {
      const userId = socket.data?.authenticatedUserId?.toString?.();
      const call = activeCalls.get(callId);
      if (!userId || !call || call.status !== 'connected' || !candidate) return;

      if (userId === call.callerId && socket.id === call.callerSocketId && call.recipientSocketId) {
        io.to(call.recipientSocketId).emit('call:ice-candidate', { callId, candidate });
      } else if (userId === call.recipientId && socket.id === call.recipientSocketId && call.callerSocketId) {
        io.to(call.callerSocketId).emit('call:ice-candidate', { callId, candidate });
      }
    });

    socket.on('call:mute-state', ({ callId, isMuted } = {}) => {
      const userId = socket.data?.authenticatedUserId?.toString?.();
      const call = activeCalls.get(callId);
      if (!userId || !call || call.status !== 'connected') return;

      if (userId === call.callerId && socket.id === call.callerSocketId && call.recipientSocketId) {
        io.to(call.recipientSocketId).emit('call:peer-mute-state', {
          callId,
          isMuted: Boolean(isMuted)
        });
      } else if (userId === call.recipientId && socket.id === call.recipientSocketId && call.callerSocketId) {
        io.to(call.callerSocketId).emit('call:peer-mute-state', {
          callId,
          isMuted: Boolean(isMuted)
        });
      }
    });

    socket.on('call:end', async ({ callId, reason } = {}) => {
      try {
        const userId = socket.data?.authenticatedUserId?.toString?.();
        const call = activeCalls.get(callId);
        if (!userId || !call || (call.callerId !== userId && call.recipientId !== userId)) {
          return;
        }

        if (call.status === 'ringing') {
          const nextStatus = userId === call.callerId ? 'canceled' : 'declined';
          if (userId === call.recipientId) {
            socket.to(`user:${call.recipientId}`).emit('call:handled', {
              callId: call.callId,
              action: 'declined',
              handledBySocketId: socket.id
            });
          }
          await finalizeCall(callId, { status: nextStatus, endedBy: userId, reason: reason || nextStatus });
          return;
        }

        if (call.status === 'connected') {
          const isValidSocket = socket.id === call.callerSocketId || socket.id === call.recipientSocketId;
          if (!isValidSocket) return;
          const nextStatus = reason === 'failed' ? 'failed' : 'completed';
          await finalizeCall(callId, { status: nextStatus, endedBy: userId, reason: reason || nextStatus });
        }
      } catch (err) {
        console.error('❌ call:end error:', err);
      }
    });
  };

  const handleDisconnect = async (socket) => {
    const userId = socket.data?.authenticatedUserId?.toString?.();
    if (!userId) return;

    const activeId = userActiveCall.get(userId);
    if (!activeId) return;
    const call = activeCalls.get(activeId);
    if (!call) return;

    if (call.status === 'ringing') {
      if (socket.id === call.callerSocketId) {
        await finalizeCall(call.callId, {
          status: 'canceled',
          endedBy: userId,
          reason: 'caller_disconnected'
        });
      } else if (call.recipientId === userId) {
        const remaining = (await fetchConnectedUserSockets(io, userId)).filter((s) => s.id !== socket.id);
        if (remaining.length === 0 && !backgroundPushHub.hasActiveSubscriber(userId)) {
          await finalizeCall(call.callId, {
            status: 'missed',
            endedBy: userId,
            reason: 'recipient_disconnected'
          });
        }
      }
      return;
    }

    if (call.status === 'connected') {
      if (socket.id === call.callerSocketId || socket.id === call.recipientSocketId) {
        await finalizeCall(call.callId, {
          status: 'completed',
          endedBy: userId,
          reason: 'peer_disconnected'
        });
      }
    }
  };

  const verifyCallParticipant = (callId, userId) => {
    if (!callId || !userId) return null;
    const uid = userId.toString();
    const active = activeCalls.get(callId);
    if (active && (active.callerId === uid || active.recipientId === uid)) {
      return {
        callId: active.callId,
        dmRoomId: active.dmRoomId,
        callerId: active.callerId,
        recipientId: active.recipientId,
        durationSec: active.connectedAt
          ? Math.max(0, Math.round((Date.now() - active.connectedAt) / 1000))
          : 0
      };
    }
    pruneRecentEndedCalls();
    const ended = recentEndedCalls.get(callId);
    if (ended && (ended.callerId === uid || ended.recipientId === uid)) {
      return ended;
    }
    return null;
  };

  const getPendingIncomingCall = (userId) => {
    if (!userId) return null;
    const uid = userId.toString();
    const callId = userActiveCall.get(uid);
    if (!callId) return null;
    const call = activeCalls.get(callId);
    if (!call || call.status !== 'ringing' || call.recipientId !== uid) {
      return null;
    }
    const elapsedMs = Math.max(0, Date.now() - (call.startedAt || Date.now()));
    const remainingMs = Math.max(1000, ringTimeoutMs - elapsedMs);
    return {
      callId: call.callId,
      dmRoomId: call.dmRoomId,
      caller: {
        _id: call.callerId,
        username: call.callerUsername || 'Friend',
        profilePicture: call.callerProfilePicture || '',
        uniqueId: call.callerUniqueId || ''
      },
      callRinging: call.recipientCallRinging !== undefined ? Boolean(call.recipientCallRinging) : true,
      mutedNotifications: Boolean(call.recipientMutedNotifications),
      ringTimeoutMs: remainingMs,
      expiresAt: new Date((call.startedAt || Date.now()) + ringTimeoutMs).toISOString(),
      createdAt: new Date(call.startedAt || Date.now()).toISOString()
    };
  };

  const declineCallFromHttp = async (callId, userId) => {
    if (!callId || !userId) return { ok: false, reason: 'invalid' };
    const uid = userId.toString();
    const call = activeCalls.get(callId);
    if (!call || call.recipientId !== uid || call.status !== 'ringing') {
      return { ok: false, reason: 'not_found' };
    }
    io.to(`user:${call.recipientId}`).emit('call:handled', {
      callId: call.callId,
      action: 'declined',
      handledBySocketId: null
    });
    backgroundPushHub.sendToUser(call.recipientId, 'call_handled', {
      callId: call.callId,
      action: 'declined'
    });
    await finalizeCall(callId, { status: 'declined', endedBy: uid, reason: 'declined' });
    return { ok: true, callId: call.callId };
  };

  return {
    registerSocketHandlers,
    handleDisconnect,
    verifyCallParticipant,
    getPendingIncomingCall,
    declineCallFromHttp,
    getActiveCallCount: () => activeCalls.size
  };
};

module.exports = {
  NO_ANSWER_TIMEOUT_MS,
  formatCallDurationText,
  buildCallLogContent,
  createCallSignalingManager
};
