import { useEffect, useState, useRef, useCallback } from 'react';
import io from 'socket.io-client';

const SOCKET_URL = (process.env.REACT_APP_SOCKET_URL || 'http://localhost:5000').replace(
  'localhost',
  window.location.hostname !== 'localhost' ? window.location.hostname : 'localhost'
);

const TEARDOWN_GRACE_MS = 1500;

let sharedSocket = null;
let sharedToken = null;
let sharedConnected = false;
let subscriberCount = 0;
let teardownTimer = null;
let wakeListenersAttached = false;
const statusListeners = new Set();

const notifyStatusListeners = () => {
  statusListeners.forEach((listener) => {
    try {
      listener(sharedSocket, sharedConnected);
    } catch {
      // Ignore unmounted listener failures
    }
  });
};

const wakeReconnect = () => {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
  if (sharedSocket && sharedSocket.disconnected) {
    sharedSocket.connect();
  }
};

const attachGlobalWakeListeners = () => {
  if (wakeListenersAttached || typeof window === 'undefined') return;
  wakeListenersAttached = true;
  window.addEventListener('online', wakeReconnect);
  window.addEventListener('focus', wakeReconnect);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', wakeReconnect);
  }
};

const detachGlobalWakeListeners = () => {
  if (!wakeListenersAttached || typeof window === 'undefined') return;
  wakeListenersAttached = false;
  window.removeEventListener('online', wakeReconnect);
  window.removeEventListener('focus', wakeReconnect);
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', wakeReconnect);
  }
};

export const disconnectSharedSocket = () => {
  if (teardownTimer) {
    clearTimeout(teardownTimer);
    teardownTimer = null;
  }
  detachGlobalWakeListeners();
  if (sharedSocket) {
    try {
      sharedSocket.disconnect();
    } catch {
      // Ignore disconnect cleanup error
    }
    sharedSocket = null;
  }
  sharedToken = null;
  sharedConnected = false;
  notifyStatusListeners();
};

const ensureSharedSocket = (token) => {
  if (!token) {
    disconnectSharedSocket();
    return null;
  }

  if (sharedSocket && sharedToken === token) {
    return sharedSocket;
  }

  disconnectSharedSocket();

  const newSocket = io(SOCKET_URL, {
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionDelay: 500,
    reconnectionDelayMax: 3000,
    reconnectionAttempts: Infinity,
    timeout: 15000,
    auth: { token }
  });

  sharedSocket = newSocket;
  sharedToken = token;
  sharedConnected = Boolean(newSocket.connected);

  newSocket.on('connect', () => {
    if (sharedSocket !== newSocket) return;
    console.log('✅ Socket connected:', newSocket.id);
    sharedConnected = true;
    notifyStatusListeners();
  });

  newSocket.on('disconnect', () => {
    if (sharedSocket !== newSocket) return;
    console.log('❌ Socket disconnected');
    sharedConnected = false;
    notifyStatusListeners();
  });

  newSocket.on('error', (error) => {
    console.error('Socket error:', error);
  });

  newSocket.on('ipBanned', (payload) => {
    console.warn('🚫 Socket notified IP ban:', payload);
    window.dispatchEvent(new CustomEvent('chatterai:ip-banned', { detail: payload }));
  });

  attachGlobalWakeListeners();
  return newSocket;
};

const useSocket = (explicitToken) => {
  const initialToken =
    explicitToken !== undefined
      ? explicitToken
      : typeof localStorage !== 'undefined'
        ? localStorage.getItem('token')
        : null;
  const activeExisting =
    initialToken && sharedSocket && sharedToken === initialToken ? sharedSocket : null;

  const [socket, setSocket] = useState(() => activeExisting);
  const [isConnected, setIsConnected] = useState(() =>
    Boolean(activeExisting && sharedConnected)
  );
  const socketRef = useRef(activeExisting);

  useEffect(() => {
    if (teardownTimer) {
      clearTimeout(teardownTimer);
      teardownTimer = null;
    }

    const token =
      explicitToken !== undefined
        ? explicitToken
        : typeof localStorage !== 'undefined'
          ? localStorage.getItem('token')
          : null;

    if (!token) {
      console.log('⚠️ No token found, socket connection skipped');
      if (explicitToken !== undefined || (typeof localStorage !== 'undefined' && !localStorage.getItem('token'))) {
        disconnectSharedSocket();
      }
      socketRef.current = null;
      setSocket(null);
      setIsConnected(false);
      return undefined;
    }

    subscriberCount += 1;
    const s = ensureSharedSocket(token);
    socketRef.current = s;
    setSocket(s);
    setIsConnected(Boolean(s?.connected));

    const handleStatus = (nextSocket, nextConnected) => {
      socketRef.current = nextSocket;
      setSocket(nextSocket);
      setIsConnected(Boolean(nextConnected));
    };
    statusListeners.add(handleStatus);

    return () => {
      statusListeners.delete(handleStatus);
      subscriberCount = Math.max(0, subscriberCount - 1);
      if (subscriberCount === 0) {
        if (!localStorage.getItem('token')) {
          disconnectSharedSocket();
        } else {
          teardownTimer = setTimeout(() => {
            if (subscriberCount === 0) {
              disconnectSharedSocket();
            }
          }, TEARDOWN_GRACE_MS);
        }
      }
    };
  }, [explicitToken]);

  const joinRoom = useCallback((roomId, userId, onAck) => {
    console.log('📤 Emitting joinRoom:', { roomId, userId });
    if (typeof onAck === 'function') {
      socketRef.current?.emit('joinRoom', { roomId, userId }, onAck);
    } else {
      socketRef.current?.emit('joinRoom', { roomId, userId });
    }
  }, []);

  const sendMessage = useCallback((roomId, userId, content, isBot = false, clientMsgId = null, fileUrl = '', audioUrl = '', audioDuration = 0, replyToId = null) => {
    socketRef.current?.emit('sendMessage', {
      roomId,
      userId,
      content,
      isBot,
      ...(clientMsgId ? { clientMsgId } : {}),
      ...(fileUrl ? { fileUrl } : {}),
      ...(audioUrl ? { audioUrl, audioDuration } : {}),
      ...(replyToId ? { replyToId } : {})
    });
  }, []);

  const startTyping = useCallback((roomId, userId, username, activity = 'typing') => {
    socketRef.current?.emit('typing', { roomId, userId, username, activity });
  }, []);

  const stopTyping = useCallback((roomId, userId) => {
    socketRef.current?.emit('stopTyping', { roomId, userId });
  }, []);

  const leaveRoom = useCallback((roomId, userId) => {
    socketRef.current?.emit('leaveRoom', { roomId, userId });
  }, []);

  const subscribeSocketEvent = useCallback((eventName, callback) => {
    const target = socketRef.current;
    if (!target || typeof callback !== 'function') return () => {};
    target.on(eventName, callback);
    return () => target.off(eventName, callback);
  }, []);

  const onMessageReceived = useCallback((callback) => subscribeSocketEvent('messageReceived', callback), [subscribeSocketEvent]);
  const onUserTyping = useCallback((callback) => subscribeSocketEvent('userTyping', callback), [subscribeSocketEvent]);
  const onUserStoppedTyping = useCallback((callback) => subscribeSocketEvent('userStoppedTyping', callback), [subscribeSocketEvent]);
  const onUserJoined = useCallback((callback) => subscribeSocketEvent('userJoined', callback), [subscribeSocketEvent]);
  const onUserLeft = useCallback((callback) => subscribeSocketEvent('userLeft', callback), [subscribeSocketEvent]);
  const onRoomUsersUpdated = useCallback((callback) => subscribeSocketEvent('roomUsersUpdated', callback), [subscribeSocketEvent]);

  const reactToMessage = useCallback((roomId, messageId, emoji, userId) => {
    socketRef.current?.emit('reactToMessage', { roomId, messageId, emoji, userId });
  }, []);

  const onMessageReactionUpdated = useCallback((callback) => subscribeSocketEvent('messageReactionUpdated', callback), [subscribeSocketEvent]);

  const markMessagesSeen = useCallback((roomId, messageIds) => {
    if (!roomId || !Array.isArray(messageIds) || messageIds.length === 0) return;
    socketRef.current?.emit('markMessagesSeen', { roomId, messageIds });
  }, []);

  const onMessagesSeen = useCallback((callback) => subscribeSocketEvent('messagesSeen', callback), [subscribeSocketEvent]);
  const onMessageDeleted = useCallback((callback) => subscribeSocketEvent('messageDeleted', callback), [subscribeSocketEvent]);
  const onMessageEdited = useCallback((callback) => subscribeSocketEvent('messageEdited', callback), [subscribeSocketEvent]);
  const onRoomPinnedMessageUpdated = useCallback((callback) => subscribeSocketEvent('roomPinnedMessageUpdated', callback), [subscribeSocketEvent]);
  const onFriendshipUpdated = useCallback((callback) => subscribeSocketEvent('friendshipUpdated', callback), [subscribeSocketEvent]);
  const onDmFriendshipStatusChanged = useCallback((callback) => subscribeSocketEvent('dmFriendshipStatusChanged', callback), [subscribeSocketEvent]);
  const onDmActivityUpdated = useCallback((callback) => subscribeSocketEvent('dmActivityUpdated', callback), [subscribeSocketEvent]);
  const onDmNotificationPrefsUpdated = useCallback((callback) => subscribeSocketEvent('dmNotificationPrefsUpdated', callback), [subscribeSocketEvent]);
  const onRoomInviteReceived = useCallback((callback) => subscribeSocketEvent('roomInviteReceived', callback), [subscribeSocketEvent]);
  const onRoomInviteUpdated = useCallback((callback) => subscribeSocketEvent('roomInviteUpdated', callback), [subscribeSocketEvent]);
  const onRoomMemberCountUpdated = useCallback((callback) => subscribeSocketEvent('roomMemberCountUpdated', callback), [subscribeSocketEvent]);
  const onUserPresenceChanged = useCallback((callback) => subscribeSocketEvent('userPresenceChanged', callback), [subscribeSocketEvent]);
  const onRoomKicked = useCallback((callback) => subscribeSocketEvent('roomKicked', callback), [subscribeSocketEvent]);
  const onRoomKickLifted = useCallback((callback) => subscribeSocketEvent('roomKickLifted', callback), [subscribeSocketEvent]);

  return {
    socket,
    isConnected,
    joinRoom,
    sendMessage,
    startTyping,
    stopTyping,
    leaveRoom,
    reactToMessage,
    markMessagesSeen,
    onMessageReceived,
    onUserTyping,
    onUserStoppedTyping,
    onUserJoined,
    onUserLeft,
    onRoomUsersUpdated,
    onRoomMemberCountUpdated,
    onUserPresenceChanged,
    onRoomKicked,
    onRoomKickLifted,
    onMessageReactionUpdated,
    onMessagesSeen,
    onMessageDeleted,
    onMessageEdited,
    onRoomPinnedMessageUpdated,
    onFriendshipUpdated,
    onDmFriendshipStatusChanged,
    onDmActivityUpdated,
    onDmNotificationPrefsUpdated,
    onRoomInviteReceived,
    onRoomInviteUpdated
  };
};

export default useSocket;
