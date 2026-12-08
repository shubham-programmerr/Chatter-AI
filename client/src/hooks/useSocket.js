import { useEffect, useState, useRef, useCallback } from 'react';
import io from 'socket.io-client';

const SOCKET_URL = (process.env.REACT_APP_SOCKET_URL || 'http://localhost:5000').replace('localhost', window.location.hostname !== 'localhost' ? window.location.hostname : 'localhost');

const useSocket = () => {
  const [socket, setSocket] = useState(null);
  const [isConnected, setIsConnected] = useState(false);
  const socketRef = useRef(null);

  useEffect(() => {
    // SECURITY: Get token for authenticated socket connection
    const token = localStorage.getItem('token');
    
    if (!token) {
      console.log('⚠️ No token found, socket connection skipped');
      return;
    }

    // Create socket connection with JWT auth (WebSocket-first for low latency + resilient reconnects)
    const newSocket = io(SOCKET_URL, {
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionDelay: 500,
      reconnectionDelayMax: 3000,
      reconnectionAttempts: Infinity,
      timeout: 15000,
      auth: {
        token: token
      }
    });

    newSocket.on('connect', () => {
      console.log('✅ Socket connected:', newSocket.id);
      setIsConnected(true);
    });

    newSocket.on('disconnect', () => {
      console.log('❌ Socket disconnected');
      setIsConnected(false);
    });

    newSocket.on('error', (error) => {
      console.error('Socket error:', error);
    });

    newSocket.on('ipBanned', (payload) => {
      console.warn('🚫 Socket notified IP ban:', payload);
      window.dispatchEvent(new CustomEvent('chatterai:ip-banned', { detail: payload }));
    });

    const wakeReconnect = () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (newSocket.disconnected) {
        newSocket.connect();
      }
    };

    window.addEventListener('online', wakeReconnect);
    window.addEventListener('focus', wakeReconnect);
    document.addEventListener('visibilitychange', wakeReconnect);

    socketRef.current = newSocket;
    setSocket(newSocket);

    return () => {
      window.removeEventListener('online', wakeReconnect);
      window.removeEventListener('focus', wakeReconnect);
      document.removeEventListener('visibilitychange', wakeReconnect);
      newSocket.disconnect();
    };
  }, []);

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

  const onMessageReceived = useCallback((callback) => {
    socketRef.current?.on('messageReceived', callback);
    return () => socketRef.current?.off('messageReceived', callback);
  }, []);

  const onUserTyping = useCallback((callback) => {
    socketRef.current?.on('userTyping', callback);
    return () => socketRef.current?.off('userTyping', callback);
  }, []);

  const onUserStoppedTyping = useCallback((callback) => {
    socketRef.current?.on('userStoppedTyping', callback);
    return () => socketRef.current?.off('userStoppedTyping', callback);
  }, []);

  const onUserJoined = useCallback((callback) => {
    socketRef.current?.on('userJoined', callback);
    return () => socketRef.current?.off('userJoined', callback);
  }, []);

  const onUserLeft = useCallback((callback) => {
    socketRef.current?.on('userLeft', callback);
    return () => socketRef.current?.off('userLeft', callback);
  }, []);

  const onRoomUsersUpdated = useCallback((callback) => {
    socketRef.current?.on('roomUsersUpdated', callback);
    return () => socketRef.current?.off('roomUsersUpdated', callback);
  }, []);

  const reactToMessage = useCallback((roomId, messageId, emoji, userId) => {
    socketRef.current?.emit('reactToMessage', { roomId, messageId, emoji, userId });
  }, []);

  const onMessageReactionUpdated = useCallback((callback) => {
    socketRef.current?.on('messageReactionUpdated', callback);
    return () => socketRef.current?.off('messageReactionUpdated', callback);
  }, []);

  const markMessagesSeen = useCallback((roomId, messageIds) => {
    if (!roomId || !Array.isArray(messageIds) || messageIds.length === 0) return;
    socketRef.current?.emit('markMessagesSeen', { roomId, messageIds });
  }, []);

  const onMessagesSeen = useCallback((callback) => {
    socketRef.current?.on('messagesSeen', callback);
    return () => socketRef.current?.off('messagesSeen', callback);
  }, []);

  const onMessageDeleted = useCallback((callback) => {
    socketRef.current?.on('messageDeleted', callback);
    return () => socketRef.current?.off('messageDeleted', callback);
  }, []);

  const onMessageEdited = useCallback((callback) => {
    socketRef.current?.on('messageEdited', callback);
    return () => socketRef.current?.off('messageEdited', callback);
  }, []);

  const onRoomPinnedMessageUpdated = useCallback((callback) => {
    socketRef.current?.on('roomPinnedMessageUpdated', callback);
    return () => socketRef.current?.off('roomPinnedMessageUpdated', callback);
  }, []);

  const onFriendshipUpdated = useCallback((callback) => {
    socketRef.current?.on('friendshipUpdated', callback);
    return () => socketRef.current?.off('friendshipUpdated', callback);
  }, []);

  const onDmFriendshipStatusChanged = useCallback((callback) => {
    socketRef.current?.on('dmFriendshipStatusChanged', callback);
    return () => socketRef.current?.off('dmFriendshipStatusChanged', callback);
  }, []);

  const onDmActivityUpdated = useCallback((callback) => {
    socketRef.current?.on('dmActivityUpdated', callback);
    return () => socketRef.current?.off('dmActivityUpdated', callback);
  }, []);

  const onRoomInviteReceived = useCallback((callback) => {
    socketRef.current?.on('roomInviteReceived', callback);
    return () => socketRef.current?.off('roomInviteReceived', callback);
  }, []);

  const onRoomInviteUpdated = useCallback((callback) => {
    socketRef.current?.on('roomInviteUpdated', callback);
    return () => socketRef.current?.off('roomInviteUpdated', callback);
  }, []);

  const onRoomMemberCountUpdated = useCallback((callback) => {
    socketRef.current?.on('roomMemberCountUpdated', callback);
    return () => socketRef.current?.off('roomMemberCountUpdated', callback);
  }, []);

  const onUserPresenceChanged = useCallback((callback) => {
    socketRef.current?.on('userPresenceChanged', callback);
    return () => socketRef.current?.off('userPresenceChanged', callback);
  }, []);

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
    onMessageReactionUpdated,
    onMessagesSeen,
    onMessageDeleted,
    onMessageEdited,
    onRoomPinnedMessageUpdated,
    onFriendshipUpdated,
    onDmFriendshipStatusChanged,
    onDmActivityUpdated,
    onRoomInviteReceived,
    onRoomInviteUpdated
  };
};

export default useSocket;
