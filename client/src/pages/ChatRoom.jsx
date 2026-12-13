import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useCall } from '../context/CallContext';
import useSocket from '../hooks/useSocket';
import useVisualViewport from '../hooks/useVisualViewport';
import ChatWindow from '../components/Chat/ChatWindow';
import { DoubleCheckIcon } from '../components/Chat/MessageBubble';
import EmojiPickerModal from '../components/Chat/EmojiPickerModal';
import InviteFriendsModal from '../components/Chat/InviteFriendsModal';
import RoomSettings from '../components/Chat/RoomSettings';
import OnlineUsers from '../components/Sidebar/OnlineUsers';
import { UserAvatar } from '../components/Common/DemoPersonAvatar';
import RoomPasswordModal from '../components/Common/RoomPasswordModal';
import ChatterAiBrand from '../components/Common/ChatterAiBrand';
import ThemeToggleButton from '../components/Common/ThemeToggleButton';
import axios from 'axios';
import { getCustomBranding } from '../utils/customBranding';
import { getCustomAvatarUrl, sanitizeAvatarUrl } from '../utils/avatar';
import { isBotTriggerMessage } from '../utils/mentions';
import { buildOptimisticReplySnapshot } from '../utils/replyPreview';
import {
  getDmPrefsForRoom,
  setDmPrefsForRoom,
  subscribeDmPrefsChanged,
  normalizeDmPrefs
} from '../utils/dmNotificationPrefs';
import {
  isNativeNotificationsSupported,
  requestNativeNotificationPermission
} from '../utils/nativeNotifications';
import {
  getCachedChatState,
  setCachedChatState,
  clearCachedChatState,
  fetchRoomBootstrapDeduplicated,
  hydrateCompactMessages,
  prefetchFriendsOverview
} from '../utils/roomCache';

const API_URL = (process.env.REACT_APP_API_URL || 'http://localhost:5000/api').replace('localhost', window.location.hostname !== 'localhost' ? window.location.hostname : 'localhost');

const PLACEHOLDER_USERNAMES = new Set(['User', 'Unknown', 'Anonymous']);

const getValidUsername = (entity) => {
  const name = typeof entity?.username === 'string' ? entity.username.trim() : '';
  return name && !PLACEHOLDER_USERNAMES.has(name) ? name : '';
};

const resolveEntityProfile = (entity, userDPs, userNames = {}) => {
  if (!entity) return entity;
  const id = entity._id ? String(entity._id) : '';
  const dp = getCustomAvatarUrl(entity) || (id ? userDPs[id] : '') || '';
  const fallbackName = !getValidUsername(entity) && id ? userNames[id] : '';
  const dpChanged = (entity.profilePicture || '') !== dp;
  const nameChanged = Boolean(fallbackName && entity.username !== fallbackName);
  if (!dpChanged && !nameChanged) return entity;
  return {
    ...entity,
    ...(dpChanged ? { profilePicture: dp } : {}),
    ...(nameChanged ? { username: fallbackName } : {}),
  };
};

const formatLastSeenLabel = (lastSeenValue, nowMs = Date.now()) => {
  if (!lastSeenValue) return '⚫ Offline';
  const ts = new Date(lastSeenValue).getTime();
  if (!Number.isFinite(ts) || ts <= 0) return '⚫ Offline';
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) return '⚫ Last seen just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `⚫ Last seen ${diffMin}m ago`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `⚫ Last seen ${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays === 1) return '⚫ Last seen yesterday';
  if (diffDays < 7) return `⚫ Last seen ${diffDays}d ago`;
  return `⚫ Last seen ${new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric' })}`;
};

const ChatRoom = () => {
  const { roomId } = useParams();
  const { user, token } = useAuth();
  const { callState, startCall, endCall } = useCall();
  const navigate = useNavigate();
  const location = useLocation();
  const viewport = useVisualViewport({ lockBodyScroll: true });
  const { joinRoom, sendMessage, leaveRoom, startTyping, stopTyping, reactToMessage, markMessagesSeen, onMessageReceived, onUserTyping, onUserStoppedTyping, onUserJoined, onUserLeft, onRoomUsersUpdated, onUserPresenceChanged, onRoomKicked, onRoomKickLifted, onMessageReactionUpdated, onMessagesSeen, onMessageDeleted, onMessageEdited, onRoomPinnedMessageUpdated, onFriendshipUpdated, onDmFriendshipStatusChanged, onDmNotificationPrefsUpdated, onRoomInviteReceived, onRoomInviteUpdated, isConnected } = useSocket();

  const [room, setRoom] = useState(null);
  const [messages, setMessages] = useState([]);
  const [hasMoreOlder, setHasMoreOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [syncingInitialMessages, setSyncingInitialMessages] = useState(false);
  const [typing, setTyping] = useState([]);
  const [loading, setLoading] = useState(true);
  const [togglingPrivacy, setTogglingPrivacy] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [hasToggledSidebar, setHasToggledSidebar] = useState(false);
  const [replyingTo, setReplyingTo] = useState(null);
  const [editingMessage, setEditingMessage] = useState(null);

  useEffect(() => {
    setReplyingTo(null);
    setEditingMessage(null);
    setShowInviteModal(false);
    setShowDmMenu(false);
    setFriendError('');
    setBotError('');
    setKickGate(null);
    setKickConfirmTarget(null);
  }, [roomId]);
  const [showDmMenu, setShowDmMenu] = useState(false);
  const [savingDmPrefKey, setSavingDmPrefKey] = useState('');
  const [dmNotificationPrefs, setDmNotificationPrefs] = useState(() =>
    getDmPrefsForRoom(user?._id, roomId)
  );
  const dmMenuRef = useRef(null);
  const [botError, setBotError] = useState('');
  const [kickGate, setKickGate] = useState(null);
  const [kickConfirmTarget, setKickConfirmTarget] = useState(null);
  const [busyKickId, setBusyKickId] = useState('');
  const [previewProfile, setPreviewProfile] = useState(null);
  const [previewImage, setPreviewImage] = useState(null);
  const [emojiPickerMessage, setEmojiPickerMessage] = useState(null);
  const [confirmDeleteImage, setConfirmDeleteImage] = useState(false);
  const [deletingImage, setDeletingImage] = useState(false);
  const [deleteImageError, setDeleteImageError] = useState('');
  const [seenModalData, setSeenModalData] = useState(null);
  const [passwordGate, setPasswordGate] = useState(null);
  const [privacyPasswordModal, setPrivacyPasswordModal] = useState(false);
  const [privacyModalError, setPrivacyModalError] = useState('');
  const [pendingMention, setPendingMention] = useState(null);
  const [isStealthSession, setIsStealthSession] = useState(false);
  const [friendStatuses, setFriendStatuses] = useState({});
  const [busyFriendId, setBusyFriendId] = useState('');
  const [friendError, setFriendError] = useState('');
  const [presenceNowMs, setPresenceNowMs] = useState(() => Date.now());
  const [showInviteModal, setShowInviteModal] = useState(false);
  const [roomInviteNotice, setRoomInviteNotice] = useState(null);
  const mentionNonceRef = useRef(0);
  const seenEmittedIdsRef = useRef(new Set());
  const typingTimersRef = useRef({});
  const initialProfilesRef = useRef({});
  const activeRoomIdRef = useRef(roomId);
  const preloadedRoomRef = useRef(null);
  const joinedRoomRef = useRef(null);
  const roomUsersSyncedRef = useRef(false);
  const lastJoinEmitAtRef = useRef(0);
  const branding = getCustomBranding(user?.email);

  activeRoomIdRef.current = roomId;
  preloadedRoomRef.current =
    location.state?.preloadedRoom && String(location.state.preloadedRoom._id) === String(roomId)
      ? location.state.preloadedRoom
      : null;

  useEffect(() => {
    document.title = branding.isCustom
      ? branding.appTitle
      : 'ChatterAI - Real-Time Chat with AI Bot';
  }, [branding.appTitle, branding.isCustom]);

  const handleOpenPhotoPreview = useCallback((img) => {
    setConfirmDeleteImage(false);
    setDeleteImageError('');
    setPreviewImage(img);
  }, []);

  const closePreviewImage = useCallback(() => {
    if (deletingImage) return;
    setPreviewImage(null);
    setConfirmDeleteImage(false);
    setDeleteImageError('');
  }, [deletingImage]);

  useEffect(() => {
    if (!previewProfile && !previewImage && !seenModalData && !emojiPickerMessage) return;
    const onKeyDown = (e) => {
      if (showDmMenu) {
        setShowDmMenu(false);
      }
      if (e.key === 'Escape') {
        setPreviewProfile(null);
        closePreviewImage();
        setSeenModalData(null);
        setEmojiPickerMessage(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [previewProfile, previewImage, seenModalData, emojiPickerMessage, showDmMenu, closePreviewImage]);

  useEffect(() => {
    if (!showDmMenu) return undefined;
    const handleOutsideClick = (e) => {
      if (dmMenuRef.current && !dmMenuRef.current.contains(e.target)) {
        setShowDmMenu(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('touchstart', handleOutsideClick);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('touchstart', handleOutsideClick);
    };
  }, [showDmMenu]);

  useEffect(() => {
    const handleNativeBack = (e) => {
      if (showDmMenu) {
        e.preventDefault();
        setShowDmMenu(false);
        return;
      }
      if (previewImage) {
        e.preventDefault();
        closePreviewImage();
        return;
      }
      if (emojiPickerMessage) {
        e.preventDefault();
        setEmojiPickerMessage(null);
        return;
      }
      if (seenModalData) {
        e.preventDefault();
        setSeenModalData(null);
        return;
      }
      if (previewProfile) {
        e.preventDefault();
        setPreviewProfile(null);
        return;
      }
      if (kickConfirmTarget) {
        e.preventDefault();
        setKickConfirmTarget(null);
        return;
      }
      if (showInviteModal) {
        e.preventDefault();
        setShowInviteModal(false);
        return;
      }
      if (privacyPasswordModal) {
        e.preventDefault();
        setPrivacyPasswordModal(false);
        return;
      }
      if (showSettings) {
        e.preventDefault();
        setShowSettings(false);
        return;
      }
      if (!room?.isDM && sidebarOpen) {
        e.preventDefault();
        setSidebarOpen(false);
      }
    };
    window.addEventListener('chatterai:back', handleNativeBack);
    return () => window.removeEventListener('chatterai:back', handleNativeBack);
  }, [
    previewImage,
    closePreviewImage,
    emojiPickerMessage,
    seenModalData,
    previewProfile,
    kickConfirmTarget,
    showInviteModal,
    privacyPasswordModal,
    showSettings,
    room?.isDM,
    sidebarOpen,
    showDmMenu
  ]);

  const fetchData = useCallback(async () => {
    if (!roomId || !token) return;
    const requestedRoomId = roomId;
    try {
      const {
        room: fetchedRoom,
        messages: hydrated = [],
        profiles = {},
        hasMore = false
      } = await fetchRoomBootstrapDeduplicated({
        roomId: requestedRoomId,
        token,
        userId: user?._id,
        apiUrl: API_URL
      });
      if (activeRoomIdRef.current !== requestedRoomId) return;

      setPasswordGate(null);
      setKickGate(null);
      setRoom((prev) => {
        if (prev && prev._id === fetchedRoom?._id && roomUsersSyncedRef.current) {
          return { ...fetchedRoom, users: prev.users };
        }
        return fetchedRoom;
      });

      initialProfilesRef.current = profiles;
      setMessages(hydrated);
      setHasMoreOlder(Boolean(hasMore));

      setSyncingInitialMessages(false);
      setLoading(false);
    } catch (error) {
      if (activeRoomIdRef.current !== requestedRoomId) return;
      if (error.response?.status === 403 && error.response?.data?.isKicked) {
        clearCachedChatState(user?._id, requestedRoomId);
        setRoom(null);
        setMessages([]);
        setPasswordGate(null);
        setKickGate({
          roomName: error.response.data.roomName || 'this room',
          kickedUntil: error.response.data.kickedUntil || null,
          message: error.response.data.error || 'You are temporarily removed from this room for 6 hours.'
        });
      } else if (error.response?.status === 403 && error.response?.data?.requiresPassword) {
        clearCachedChatState(user?._id, requestedRoomId);
        setRoom(null);
        setMessages([]);
        setPasswordGate({
          roomName: error.response.data.roomName || 'Private Room',
          error: '',
          submitting: false
        });
      } else {
        if (error.response?.status === 403 || error.response?.status === 404) {
          clearCachedChatState(user?._id, requestedRoomId);
          setRoom(null);
          setMessages([]);
        }
        console.error('Failed to fetch data', error);
      }
      setSyncingInitialMessages(false);
      setLoading(false);
    }
  }, [roomId, token, user?._id]);

  // Seed instant room UI from session cache or Home navigation state, then refresh live via single bootstrap request
  useEffect(() => {
    seenEmittedIdsRef.current = new Set();
    Object.values(typingTimersRef.current).forEach(clearTimeout);
    typingTimersRef.current = {};
    setTyping([]);
    roomUsersSyncedRef.current = false;
    setIsStealthSession(false);
    setPasswordGate(null);
    setSidebarOpen(false);
    setHasToggledSidebar(false);
    setPreviewImage(null);
    setEmojiPickerMessage(null);
    setSeenModalData(null);

    const cached = getCachedChatState(user?._id, roomId);
    const preloaded = preloadedRoomRef.current;

    if (cached?.room) {
      setRoom(cached.room);
      if (Array.isArray(cached.messages)) {
        initialProfilesRef.current = cached.profiles || {};
        setMessages(cached.messages);
        setHasMoreOlder(Boolean(cached.hasMore));
        setSyncingInitialMessages(false);
      } else {
        setMessages([]);
        setHasMoreOlder(false);
        setSyncingInitialMessages(true);
      }
      setLoading(false);
    } else if (preloaded) {
      setRoom(preloaded);
      setMessages([]);
      setHasMoreOlder(false);
      setSyncingInitialMessages(true);
      setLoading(false);
    } else {
      setRoom(null);
      setMessages([]);
      setHasMoreOlder(false);
      setSyncingInitialMessages(false);
      setLoading(true);
    }

    fetchData();
  }, [fetchData, roomId, user?._id]);

  // Keep session cache warm with latest live messages/metadata so re-opening DMs/rooms renders in 0ms
  useEffect(() => {
    if (!user?._id || !roomId || !room?._id || String(room._id) !== String(roomId)) return;
    if (loading || syncingInitialMessages) return;
    const settled = messages.filter((m) => m && m._id && !String(m._id).startsWith('tmp-'));
    setCachedChatState(user._id, roomId, {
      room,
      messages: settled,
      profiles: initialProfilesRef.current,
      hasMore: hasMoreOlder
    });
  }, [user?._id, roomId, room, messages, hasMoreOlder, loading, syncingInitialMessages]);

  const handleLoadOlderMessages = useCallback(async () => {
    if (!roomId || !token || loadingOlder || !hasMoreOlder || messages.length === 0) return;
    const oldest = messages[0];
    if (!oldest?.createdAt) return;
    const requestedRoomId = roomId;
    setLoadingOlder(true);
    try {
      const res = await axios.get(
        `${API_URL}/messages/room/${requestedRoomId}?compact=1&limit=30&before=${encodeURIComponent(oldest.createdAt)}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (activeRoomIdRef.current !== requestedRoomId) return;
      const data = res.data || {};
      const mergedProfiles = { ...initialProfilesRef.current, ...(data.profiles || {}) };
      initialProfilesRef.current = mergedProfiles;
      const olderHydrated = hydrateCompactMessages(data.messages || [], mergedProfiles);
      setMessages((prev) => {
        const existingIds = new Set(prev.map((m) => String(m._id || m.clientMsgId)));
        const freshOlder = olderHydrated.filter((m) => !existingIds.has(String(m._id)));
        return freshOlder.length > 0 ? [...freshOlder, ...prev] : prev;
      });
      setHasMoreOlder(Boolean(data.hasMore));
    } catch (error) {
      console.error('Failed to load older messages:', error);
    } finally {
      if (activeRoomIdRef.current === requestedRoomId) {
        setLoadingOlder(false);
      }
    }
  }, [roomId, token, loadingOlder, hasMoreOlder, messages]);

  const applyLiveRoomUsers = useCallback((users) => {
    if (!Array.isArray(users)) return;
    roomUsersSyncedRef.current = true;
    setRoom((prev) => (prev ? { ...prev, users } : prev));
  }, []);

  const emitJoinRoomNow = useCallback((force = false) => {
    const authorizedRoomId = room?._id;
    if (!isConnected || !authorizedRoomId || !roomId || !user?._id) return;
    const now = Date.now();
    if (!force && now - lastJoinEmitAtRef.current < 1500) return;

    lastJoinEmitAtRef.current = now;
    joinedRoomRef.current = roomId;
    joinRoom(roomId, user._id, (ack) => {
      if (activeRoomIdRef.current !== roomId) return;
      if (ack?.ok) {
        setIsStealthSession(Boolean(ack.stealth));
        if (Array.isArray(ack.users)) {
          applyLiveRoomUsers(ack.users);
        }
      }
    });
  }, [isConnected, room?._id, roomId, user?._id, joinRoom, applyLiveRoomUsers]);

  // Join / re-join room immediately when authorized and socket connected
  useEffect(() => {
    if (!isConnected || !room?._id || !roomId || !user?._id) return;
    emitJoinRoomNow(true);
  }, [isConnected, room?._id, roomId, user?._id, emitJoinRoomNow]);

  // Only emit leaveRoom when leaving the room route / logging out / unmounting (never on temporary socket drops)
  useEffect(() => {
    const currentRoomId = roomId;
    const currentUserId = user?._id;
    return () => {
      if (joinedRoomRef.current === currentRoomId && currentRoomId && currentUserId) {
        console.log('🔓 Leaving room:', { roomId: currentRoomId, userId: currentUserId });
        leaveRoom(currentRoomId, currentUserId);
        joinedRoomRef.current = null;
      }
    };
  }, [roomId, user?._id, leaveRoom]);

  const clearTypingEntry = useCallback((idOrName) => {
    if (!idOrName) return;
    const key = String(idOrName);
    if (typingTimersRef.current[key]) {
      clearTimeout(typingTimersRef.current[key]);
      delete typingTimersRef.current[key];
    }
    setTyping((prev) => prev.filter((entry) => entry.userId !== key && entry.username !== key));
  }, []);

  // Listen for new messages (reconciling optimistic pending sends seamlessly)
  useEffect(() => {
    const unsubscribe = onMessageReceived((message) => {
      clearTypingEntry(message?.isBot ? 'bot' : message?.sender?._id);
      setMessages((prev) => {
        if (message?.clientMsgId) {
          const idx = prev.findIndex(
            (m) => m.clientMsgId === message.clientMsgId || m._id === message.clientMsgId
          );
          if (idx !== -1) {
            const next = [...prev];
            next[idx] = {
              ...message,
              seenBy: Array.isArray(message.seenBy) && message.seenBy.length > 0 ? message.seenBy : (prev[idx].seenBy || [])
            };
            return next;
          }
        }
        if (message?._id && prev.some((m) => m._id === message._id)) {
          return prev;
        }
        return [...prev, message];
      });
    });

    return unsubscribe;
  }, [onMessageReceived, clearTypingEntry]);

  // Listen for real-time typing indicators (reset per-user idle timer cleanly)
  useEffect(() => {
    const myId = user?._id ? String(user._id) : '';

    const offStart = onUserTyping((data) => {
      if (!data?.username) return;
      if (data.roomId && data.roomId !== roomId) return;
      if (data.userId && myId && String(data.userId) === myId) return;

      const key = String(data.userId || data.username);
      if (typingTimersRef.current[key]) {
        clearTimeout(typingTimersRef.current[key]);
      }

      const activity = data.activity === 'recording' ? 'recording' : 'typing';
      setTyping((prev) => {
        const idx = prev.findIndex((entry) => entry.userId === key);
        if (idx !== -1) {
          if (prev[idx].username === data.username && prev[idx].activity === activity) return prev;
          const next = [...prev];
          next[idx] = { userId: key, username: data.username, activity };
          return next;
        }
        return [...prev, { userId: key, username: data.username, activity }];
      });

      typingTimersRef.current[key] = setTimeout(() => {
        delete typingTimersRef.current[key];
        setTyping((prev) => prev.filter((entry) => entry.userId !== key));
      }, 3200);
    });

    const offStop = onUserStoppedTyping((data) => {
      if (data?.roomId && data.roomId !== roomId) return;
      clearTypingEntry(data?.userId || data?.username);
    });

    const timersMap = typingTimersRef.current;
    return () => {
      offStart?.();
      offStop?.();
      Object.values(timersMap).forEach(clearTimeout);
    };
  }, [roomId, user?._id, onUserTyping, onUserStoppedTyping, clearTypingEntry]);

  // Listen for user joined
  useEffect(() => {
    const unsubscribe = onUserJoined((data) => {
      console.log('👤 User joined:', data);
    });

    return unsubscribe;
  }, [onUserJoined]);

  // Listen for user left
  useEffect(() => {
    const unsubscribe = onUserLeft((data) => {
      console.log('👤 User left:', data);
      clearTypingEntry(data?.userId);
    });

    return unsubscribe;
  }, [onUserLeft, clearTypingEntry]);

  // Listen for room users updated
  useEffect(() => {
    const unsubscribe = onRoomUsersUpdated((users) => {
      console.log('👥 Room users updated:', users);
      applyLiveRoomUsers(users || []);
    });

    return unsubscribe;
  }, [onRoomUsersUpdated, applyLiveRoomUsers]);

  const isSelfListedOnline = useMemo(() => {
    if (!user?._id || !Array.isArray(room?.users)) return false;
    const myId = String(user._id);
    return room.users.some((u) => u && String(u._id) === myId && Boolean(u.isOnline));
  }, [room?.users, user?._id]);

  // Self-heal server presence if connected non-admin user is missing from room.users, or on tab/network recovery
  useEffect(() => {
    if (!isConnected || !room?._id || !roomId || !user?._id || user?.isAdmin || isStealthSession) {
      return undefined;
    }

    let healTimer = null;
    if (!isSelfListedOnline) {
      healTimer = setTimeout(() => {
        if (Date.now() - lastJoinEmitAtRef.current >= 2000) {
          emitJoinRoomNow(true);
        }
      }, 2500);
    }

    const handleResync = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (!isSelfListedOnline || Date.now() - lastJoinEmitAtRef.current >= 30000) {
        emitJoinRoomNow(!isSelfListedOnline);
      }
    };

    document.addEventListener('visibilitychange', handleResync);
    window.addEventListener('focus', handleResync);
    window.addEventListener('online', handleResync);
    return () => {
      if (healTimer) clearTimeout(healTimer);
      document.removeEventListener('visibilitychange', handleResync);
      window.removeEventListener('focus', handleResync);
      window.removeEventListener('online', handleResync);
    };
  }, [isConnected, room?._id, roomId, user?._id, user?.isAdmin, isStealthSession, isSelfListedOnline, emitJoinRoomNow]);

  // Listen for message reactions
  useEffect(() => {
    const unsubscribe = onMessageReactionUpdated((updatedMessage) => {
      console.log('😊 Message reaction updated:', updatedMessage);
      setMessages((prev) =>
        prev.map((msg) => {
          if (msg._id !== updatedMessage._id) return msg;
          const nextSeenBy = Array.isArray(updatedMessage.seenBy) && updatedMessage.seenBy.every((s) => s?.username)
            ? updatedMessage.seenBy
            : (msg.seenBy || []);
          return { ...updatedMessage, seenBy: nextSeenBy };
        })
      );
    });

    return unsubscribe;
  }, [onMessageReactionUpdated]);

  const applySoftDeleteToState = useCallback(
    ({ messageId, deletedAt, deletedBy, vanished = false }) => {
      if (!messageId) return;
      const targetId = String(messageId);
      const isAdminViewer = Boolean(user?.isAdmin);
      const resolvedDeletedAt = deletedAt || new Date().toISOString();

      setMessages((prev) => {
        const filtered = vanished
          ? prev.filter((m) => String(m._id) !== targetId)
          : prev;

        return filtered.map((m) => {
          if (!vanished && String(m._id) === targetId) {
            if (isAdminViewer) {
              return {
                ...m,
                isDeleted: true,
                deletedAt: resolvedDeletedAt,
                ...(deletedBy ? { deletedBy } : {})
              };
            }
            return {
              ...m,
              isDeleted: true,
              deletedAt: resolvedDeletedAt,
              content: '',
              fileUrl: '',
              audioUrl: '',
              audioDuration: 0,
              reactions: []
            };
          }
          if ((!isAdminViewer || vanished) && m.replyTo?.messageId && String(m.replyTo.messageId) === targetId) {
            return {
              ...m,
              replyTo: {
                ...m.replyTo,
                content: 'This message was deleted',
                mediaType: '',
                isDeleted: true
              }
            };
          }
          return m;
        });
      });

      setReplyingTo((prev) => (prev?._id && String(prev._id) === targetId ? null : prev));
      setEditingMessage((prev) => (prev?._id && String(prev._id) === targetId ? null : prev));
      setRoom((prev) =>
        prev?.pinnedMessage?.messageId && String(prev.pinnedMessage.messageId) === targetId
          ? { ...prev, pinnedMessage: null }
          : prev
      );
      setEmojiPickerMessage((prev) => (prev?._id && String(prev._id) === targetId ? null : prev));
      setSeenModalData((prev) => {
        if (!prev?.message?._id || String(prev.message._id) !== targetId) {
          return prev;
        }
        if (vanished) return null;
        if (isAdminViewer) return prev;
        return {
          ...prev,
          message: { ...prev.message, isDeleted: true, content: '', fileUrl: '', audioUrl: '' }
        };
      });
      if (!isAdminViewer || vanished) {
        setPreviewImage((prev) => (prev?.messageId && String(prev.messageId) === targetId ? null : prev));
      }
    },
    [user?.isAdmin]
  );

  // Listen for real-time deleted / vanished messages
  useEffect(() => {
    const unsubscribe = onMessageDeleted(({ roomId: evtRoomId, messageId, deletedAt, deletedBy, vanished }) => {
      if (evtRoomId !== roomId || !messageId) return;
      applySoftDeleteToState({ messageId, deletedAt, deletedBy, vanished: Boolean(vanished) });
    });

    return unsubscribe;
  }, [roomId, onMessageDeleted, applySoftDeleteToState]);

  const applyEditToState = useCallback(({ messageId, content, isEdited, editedAt, replySnippet }) => {
    if (!messageId) return;
    const targetId = String(messageId);
    const nextSnippet = typeof replySnippet === 'string' ? replySnippet : content;

    setMessages((prev) =>
      prev.map((m) => {
        if (String(m._id) === targetId) {
          return {
            ...m,
            content,
            isEdited: Boolean(isEdited ?? true),
            editedAt: editedAt || new Date().toISOString()
          };
        }
        if (m.replyTo?.messageId && String(m.replyTo.messageId) === targetId) {
          return {
            ...m,
            replyTo: {
              ...m.replyTo,
              content: nextSnippet
            }
          };
        }
        return m;
      })
    );

    setReplyingTo((prev) =>
      prev?._id && String(prev._id) === targetId ? { ...prev, content } : prev
    );
    setEditingMessage((prev) => (prev?._id && String(prev._id) === targetId ? null : prev));
    setRoom((prev) =>
      prev?.pinnedMessage?.messageId && String(prev.pinnedMessage.messageId) === targetId
        ? { ...prev, pinnedMessage: { ...prev.pinnedMessage, content: nextSnippet } }
        : prev
    );
  }, []);

  // Listen for real-time message edits
  useEffect(() => {
    const unsubscribe = onMessageEdited((data) => {
      if (!data?.messageId || (data.roomId && data.roomId !== roomId)) return;
      applyEditToState(data);
    });
    return unsubscribe;
  }, [roomId, onMessageEdited, applyEditToState]);

  // Listen for real-time pinned message updates
  useEffect(() => {
    const unsubscribe = onRoomPinnedMessageUpdated((data) => {
      if (!data || (data.roomId && data.roomId !== roomId)) return;
      setRoom((prev) => (prev ? { ...prev, pinnedMessage: data.pinnedMessage || null } : prev));
    });
    return unsubscribe;
  }, [roomId, onRoomPinnedMessageUpdated]);

  const fetchRoomFriendStatuses = useCallback(async () => {
    if (!roomId || !token || !room?._id || room?.isDM) return;
    try {
      const res = await axios.get(`${API_URL}/friends/room-statuses/${roomId}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (activeRoomIdRef.current === roomId) {
        setFriendStatuses(res.data?.statuses || {});
      }
    } catch (err) {
      console.error('Failed to fetch room friend statuses:', err);
    }
  }, [roomId, token, room?._id, room?.isDM]);

  useEffect(() => {
    if (room?._id && !room.isDM) {
      fetchRoomFriendStatuses();
    } else {
      setFriendStatuses({});
    }
  }, [room?._id, room?.isDM, fetchRoomFriendStatuses]);

  // Sync per-DM notification & call ringing preferences cleanly across store, bootstrap, and socket updates
  useEffect(() => {
    if (!user?._id || !roomId) return undefined;
    const fromRoom = room?.dmMeta?.notificationPrefs;
    if (fromRoom) {
      const normalized = setDmPrefsForRoom(user._id, roomId, fromRoom);
      setDmNotificationPrefs(normalized);
    } else {
      setDmNotificationPrefs(getDmPrefsForRoom(user._id, roomId));
    }

    const offLocal = subscribeDmPrefsChanged((detail) => {
      if (!detail?.roomId || String(detail.roomId) === String(roomId)) {
        setDmNotificationPrefs(getDmPrefsForRoom(user._id, roomId));
      }
    });
    return offLocal;
  }, [user?._id, roomId, room?.dmMeta?.notificationPrefs]);

  useEffect(() => {
    if (!token || !roomId) return undefined;
    const offFriend = onFriendshipUpdated(() => {
      if (room?.isDM) {
        fetchData();
      } else {
        fetchRoomFriendStatuses();
      }
    });
    const offDmPrefs = onDmNotificationPrefsUpdated((payload) => {
      if (!payload?.roomId || String(payload.roomId) !== String(roomId)) return;
      const normalized = setDmPrefsForRoom(user?._id, roomId, payload);
      setDmNotificationPrefs(normalized);
      setRoom((prev) =>
        prev?.dmMeta
          ? {
              ...prev,
              dmMeta: {
                ...prev.dmMeta,
                notificationPrefs: normalized
              }
            }
          : prev
      );
    });
    const offDmStatus = onDmFriendshipStatusChanged((payload) => {
      if (!payload?.roomId || payload.roomId !== roomId) return;
      if (typeof payload.areFriends === 'boolean') {
        setRoom((prev) => {
          if (!prev?.dmMeta) return prev;
          const nextFriends = Boolean(payload.areFriends);
          const nextCanSend = Boolean(nextFriends && !prev.dmMeta.isModeratorView);
          return {
            ...prev,
            dmMeta: {
              ...prev.dmMeta,
              areFriends: nextFriends,
              canSend: nextCanSend,
              isReadOnly: !nextCanSend
            }
          };
        });
      }
    });
    const offKicked = onRoomKicked((payload) => {
      if (!payload?.roomId || String(payload.roomId) !== String(roomId) || user?.isAdmin) return;
      joinedRoomRef.current = null;
      clearCachedChatState(user?._id, roomId);
      setRoom(null);
      setMessages([]);
      setPasswordGate(null);
      setShowSettings(false);
      setPreviewProfile(null);
      setKickConfirmTarget(null);
      setKickGate({
        roomName: payload.roomName || room?.name || 'this room',
        kickedUntil: payload.kickedUntil || null,
        message: payload.message || 'You were kicked from this room by the owner for 6 hours.'
      });
    });
    const offKickLifted = onRoomKickLifted((payload) => {
      if (!payload?.roomId || String(payload.roomId) !== String(roomId)) return;
      setKickGate(null);
      fetchData();
    });
    return () => {
      offFriend?.();
      offDmPrefs?.();
      offDmStatus?.();
      offKicked?.();
      offKickLifted?.();
    };
  }, [token, roomId, room?.isDM, room?.name, user?._id, user?.isAdmin, onFriendshipUpdated, onDmNotificationPrefsUpdated, onDmFriendshipStatusChanged, onRoomKicked, onRoomKickLifted, fetchRoomFriendStatuses, fetchData]);

  useEffect(() => {
    if (!room?.isDM) return undefined;
    const offPresence = onUserPresenceChanged((payload) => {
      const targetUid = payload?.userId ? String(payload.userId) : '';
      if (!targetUid) return;
      setRoom((prev) => {
        if (!prev?.dmMeta) return prev;
        const peerMatches = prev.dmMeta.peerUser?._id && String(prev.dmMeta.peerUser._id) === targetUid;
        const partMatches =
          Array.isArray(prev.dmMeta.participants) &&
          prev.dmMeta.participants.some((p) => p && String(p._id) === targetUid);
        if (!peerMatches && !partMatches) return prev;

        const patchUser = (u) =>
          u && String(u._id) === targetUid
            ? {
                ...u,
                isOnline: Boolean(payload.isOnline),
                ...(payload.lastSeen ? { lastSeen: payload.lastSeen } : {})
              }
            : u;

        return {
          ...prev,
          dmMeta: {
            ...prev.dmMeta,
            peerUser: patchUser(prev.dmMeta.peerUser),
            participants: Array.isArray(prev.dmMeta.participants)
              ? prev.dmMeta.participants.map(patchUser)
              : prev.dmMeta.participants
          }
        };
      });
    });
    return offPresence;
  }, [room?.isDM, onUserPresenceChanged]);

  useEffect(() => {
    if (!token) return undefined;
    const offInvite = onRoomInviteReceived((payload) => {
      if (!payload?.roomId || !payload?.dmRoomId) return;
      if (String(payload.dmRoomId) === String(roomId)) return;
      setRoomInviteNotice(payload);
    });
    const offInviteUpdated = onRoomInviteUpdated((payload) => {
      if (!payload?.inviteId) return;
      const targetInviteId = String(payload.inviteId);
      setMessages((prev) =>
        prev.map((m) =>
          m.roomInvite?.inviteId && String(m.roomInvite.inviteId) === targetInviteId
            ? {
                ...m,
                roomInvite: {
                  ...m.roomInvite,
                  status: payload.status || m.roomInvite.status,
                  respondedAt: payload.respondedAt || m.roomInvite.respondedAt
                }
              }
            : m
        )
      );
    });
    return () => {
      offInvite?.();
      offInviteUpdated?.();
    };
  }, [token, roomId, onRoomInviteReceived, onRoomInviteUpdated]);

  const handleRespondRoomInvite = useCallback(
    async (inviteId, action) => {
      if (!inviteId || !token) return;
      const res = await axios.post(
        `${API_URL}/friends/room-invites/${inviteId}/respond`,
        { action },
        { headers: { Authorization: `Bearer ${token}` } }
      );
      const updated = res.data || {};
      const nextStatus = updated.status || (action === 'accept' ? 'accepted' : 'rejected');
      setMessages((prev) =>
        prev.map((m) =>
          m.roomInvite?.inviteId && String(m.roomInvite.inviteId) === String(inviteId)
            ? {
                ...m,
                roomInvite: {
                  ...m.roomInvite,
                  status: nextStatus,
                  respondedAt: updated.respondedAt || new Date().toISOString()
                }
              }
            : m
        )
      );
      if (action === 'accept' && updated.roomId) {
        navigate(`/chat/${updated.roomId}`);
      }
    },
    [token, navigate]
  );

  const handleSendFriendRequest = useCallback(
    async (targetUser) => {
      const targetId = targetUser?._id || targetUser?.userId;
      if (!targetId || !roomId || !token) return;
      setBusyFriendId(String(targetId));
      setFriendError('');
      try {
        const res = await axios.post(
          `${API_URL}/friends/request`,
          { recipientId: targetId, roomId },
          { headers: { Authorization: `Bearer ${token}` } }
        );
        const status = res.data?.status || 'outgoing';
        setFriendStatuses((prev) => ({
          ...prev,
          [String(targetId)]: { status, requestId: res.data?.requestId || null }
        }));
      } catch (err) {
        setFriendError(err.response?.data?.error || 'Failed to send friend request');
      } finally {
        setBusyFriendId('');
      }
    },
    [roomId, token]
  );

  const handleAcceptFriendRequest = useCallback(
    async (requestId, targetUser) => {
      const targetId = targetUser?._id || targetUser?.userId;
      if (!requestId || !token) return;
      setBusyFriendId(String(targetId || requestId));
      setFriendError('');
      try {
        await axios.post(
          `${API_URL}/friends/requests/${requestId}/accept`,
          {},
          { headers: { Authorization: `Bearer ${token}` } }
        );
        if (targetId) {
          setFriendStatuses((prev) => ({
            ...prev,
            [String(targetId)]: { status: 'friends', requestId }
          }));
        } else {
          fetchRoomFriendStatuses();
        }
      } catch (err) {
        setFriendError(err.response?.data?.error || 'Failed to accept friend request');
      } finally {
        setBusyFriendId('');
      }
    },
    [token, fetchRoomFriendStatuses]
  );

  const handleDeclineFriendRequest = useCallback(
    async (requestId, targetUserId) => {
      if (!requestId || !token) return;
      setBusyFriendId(String(targetUserId || requestId));
      setFriendError('');
      try {
        await axios.post(
          `${API_URL}/friends/requests/${requestId}/decline`,
          {},
          { headers: { Authorization: `Bearer ${token}` } }
        );
        if (targetUserId) {
          setFriendStatuses((prev) => {
            const next = { ...prev };
            delete next[String(targetUserId)];
            return next;
          });
        } else {
          fetchRoomFriendStatuses();
        }
      } catch (err) {
        setFriendError(err.response?.data?.error || 'Failed to update friend request');
      } finally {
        setBusyFriendId('');
      }
    },
    [token, fetchRoomFriendStatuses]
  );

  const handleOpenDmWithUser = useCallback(
    async (targetUser) => {
      const targetId = targetUser?._id || targetUser?.userId;
      if (!targetId || !token) return;
      setBusyFriendId(String(targetId));
      setFriendError('');
      try {
        const res = await axios.post(
          `${API_URL}/friends/dm/${targetId}`,
          {},
          { headers: { Authorization: `Bearer ${token}` } }
        );
        if (res.data?.roomId) {
          setPreviewProfile(null);
          navigate(`/chat/${res.data.roomId}`);
        }
      } catch (err) {
        setFriendError(err.response?.data?.error || 'Only friends can start 1v1 DMs');
      } finally {
        setBusyFriendId('');
      }
    },
    [token, navigate]
  );

  // Listen for real-time read receipts ("Seen by")
  useEffect(() => {
    const unsubscribe = onMessagesSeen(({ roomId: evtRoomId, messageIds, seenByUser }) => {
      if (evtRoomId !== roomId || !seenByUser?._id || !Array.isArray(messageIds) || messageIds.length === 0) {
        return;
      }
      const targetIdSet = new Set(messageIds.map(String));
      const readerId = String(seenByUser._id);

      setMessages((prev) =>
        prev.map((m) => {
          const msgId = m._id ? String(m._id) : '';
          if (!targetIdSet.has(msgId)) return m;
          const senderId = m.sender?._id ? String(m.sender._id) : '';
          if (senderId && senderId === readerId) return m;

          const existing = Array.isArray(m.seenBy) ? m.seenBy : [];
          if (existing.some((entry) => String(entry?._id || entry?.user?._id || entry?.user) === readerId)) {
            return m;
          }
          return { ...m, seenBy: [...existing, seenByUser] };
        })
      );
    });

    return unsubscribe;
  }, [roomId, onMessagesSeen]);

  // Mark incoming/loaded human messages as seen when visible in this room (excluding admins)
  useEffect(() => {
    if (!isConnected || !room?._id || !roomId || !user?._id || user?.isAdmin) return undefined;

    const flushVisibleSeen = () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      const myId = String(user._id);
      const unseenIds = [];

      for (const m of messages) {
        const id = m?._id ? String(m._id) : '';
        if (!id || id.startsWith('tmp-') || m.isBot || m.senderUsername === 'System') continue;
        if (m.sender?._id && String(m.sender._id) === myId) continue;
        if (seenEmittedIdsRef.current.has(id)) continue;

        const alreadySeen = Array.isArray(m.seenBy) && m.seenBy.some((s) => String(s?._id) === myId);
        if (alreadySeen) {
          seenEmittedIdsRef.current.add(id);
          continue;
        }
        seenEmittedIdsRef.current.add(id);
        unseenIds.push(id);
      }

      if (unseenIds.length > 0) {
        markMessagesSeen(roomId, unseenIds);
      }
    };

    flushVisibleSeen();
    document.addEventListener('visibilitychange', flushVisibleSeen);
    window.addEventListener('focus', flushVisibleSeen);
    return () => {
      document.removeEventListener('visibilitychange', flushVisibleSeen);
      window.removeEventListener('focus', flushVisibleSeen);
    };
  }, [isConnected, room?._id, roomId, user?._id, user?.isAdmin, messages, markMessagesSeen]);

  const handleConsumePendingMention = useCallback(() => {
    setPendingMention(null);
  }, []);

  const handleMentionFromSidebar = useCallback((targetUser) => {
    if (!targetUser?.username) return;
    mentionNonceRef.current += 1;
    setPendingMention({ username: targetUser.username, key: mentionNonceRef.current });
    setSidebarOpen(false);
  }, []);

  const handleStartTyping = useCallback(
    (activity = 'typing') => {
      if (!isConnected || !roomId || !user?._id || user?.isAdmin || isStealthSession) return;
      startTyping(roomId, user._id, user.username, activity);
    },
    [isConnected, roomId, user?._id, user?.username, user?.isAdmin, isStealthSession, startTyping]
  );

  const handleStopTyping = useCallback(() => {
    if (!isConnected || !roomId || !user?._id || user?.isAdmin || isStealthSession) return;
    stopTyping(roomId, user._id);
  }, [isConnected, roomId, user?._id, user?.isAdmin, isStealthSession, stopTyping]);

  const handleReact = (messageId, emoji) => {
    if (!roomId || !user?._id || String(messageId).startsWith('tmp-')) return;
    reactToMessage(roomId, messageId, emoji, user._id);
  };

  const handleDeleteMessage = useCallback(
    async (messageId) => {
      if (!messageId || String(messageId).startsWith('tmp-')) return;
      const res = await axios.delete(`${API_URL}/messages/${messageId}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      applySoftDeleteToState({
        messageId,
        deletedAt: res.data?.deletedAt,
        deletedBy: res.data?.deletedBy,
        vanished: Boolean(res.data?.vanished)
      });
    },
    [token, applySoftDeleteToState]
  );

  const handleStartReply = useCallback((msg) => {
    setEditingMessage(null);
    setReplyingTo(msg);
  }, []);

  const handleStartEdit = useCallback((msg) => {
    setReplyingTo(null);
    setEditingMessage(msg);
  }, []);

  const handleAskRivoAboutPhoto = useCallback(
    (targetMessage) => {
      if (room?.isDM) return;
      const targetId = targetMessage?._id || targetMessage?.messageId;
      if (!targetId || String(targetId).startsWith('tmp-')) return;
      const fullMsg = messages.find((m) => String(m._id) === String(targetId)) || targetMessage;
      if (fullMsg?.isDeleted) return;

      setEditingMessage(null);
      setReplyingTo(fullMsg);
      setPreviewImage(null);
      setConfirmDeleteImage(false);
      mentionNonceRef.current += 1;
      setPendingMention({
        username: 'rivo',
        key: mentionNonceRef.current,
        avoidDuplicateBotTag: true
      });
    },
    [messages, room?.isDM]
  );

  const handleEditMessage = useCallback(
    async (messageId, nextContent) => {
      if (!messageId || String(messageId).startsWith('tmp-')) return;
      const res = await axios.patch(
        `${API_URL}/messages/${messageId}`,
        { content: nextContent },
        { headers: { Authorization: `Bearer ${token}` } }
      );
      applyEditToState({
        messageId,
        content: res.data?.content ?? nextContent,
        isEdited: res.data?.isEdited ?? true,
        editedAt: res.data?.editedAt,
        replySnippet: res.data?.replySnippet
      });
      if (res.data?.pinnedMessage) {
        setRoom((prev) => (prev ? { ...prev, pinnedMessage: res.data.pinnedMessage } : prev));
      }
    },
    [token, applyEditToState]
  );

  const handlePinMessage = useCallback(
    async (messageId) => {
      if (!roomId || !messageId || String(messageId).startsWith('tmp-')) return;
      const res = await axios.post(
        `${API_URL}/rooms/${roomId}/pin`,
        { messageId },
        { headers: { Authorization: `Bearer ${token}` } }
      );
      setRoom((prev) => (prev ? { ...prev, pinnedMessage: res.data?.pinnedMessage || null } : prev));
    },
    [roomId, token]
  );

  const handleUnpinMessage = useCallback(async () => {
    if (!roomId) return;
    await axios.delete(`${API_URL}/rooms/${roomId}/pin`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    setRoom((prev) => (prev ? { ...prev, pinnedMessage: null } : prev));
  }, [roomId, token]);

  const handleDeletePreviewImage = async () => {
    const messageId = previewImage?.messageId;
    if (!messageId || !previewImage?.canDelete || deletingImage) return;
    setDeletingImage(true);
    setDeleteImageError('');
    try {
      await handleDeleteMessage(messageId);
      setPreviewImage(null);
      setConfirmDeleteImage(false);
    } catch (error) {
      setDeleteImageError(error.response?.data?.error || 'Failed to delete photo');
    } finally {
      setDeletingImage(false);
    }
  };

  const isDmRoom = Boolean(room?.isDM);
  const dmMeta = room?.dmMeta || null;
  const dmPeerUser = dmMeta?.peerUser || null;
  const isDmReadOnly = Boolean(isDmRoom && dmMeta && !dmMeta.canSend);
  const canCallDmPeer = Boolean(
    isDmRoom &&
      !dmMeta?.isModeratorView &&
      dmPeerUser?._id &&
      dmMeta?.areFriends !== false &&
      !isDmReadOnly
  );
  const isCallingThisPeer = Boolean(
    isDmRoom &&
      callState.status !== 'idle' &&
      callState.dmRoomId &&
      String(callState.dmRoomId) === String(roomId)
  );

  const handleStartDmVoiceCall = async () => {
    if (!canCallDmPeer) return;
    setFriendError('');
    const result = await startCall({ dmRoomId: roomId, peer: dmPeerUser });
    if (!result?.ok && result?.error) {
      setFriendError(result.error);
    }
  };

  const handleToggleDmPref = async (field) => {
    if (!isDmRoom || dmMeta?.isModeratorView || !roomId || !token || savingDmPrefKey) return;

    const current = normalizeDmPrefs(dmNotificationPrefs);
    const nextPrefs =
      field === 'notifications'
        ? normalizeDmPrefs({
            ...current,
            mutedNotifications: !current.mutedNotifications,
            messageNotifications: current.mutedNotifications
          })
        : normalizeDmPrefs({
            ...current,
            callRinging: !current.callRinging
          });

    if (field === 'notifications' && !nextPrefs.mutedNotifications) {
      if (isNativeNotificationsSupported()) {
        requestNativeNotificationPermission().catch(() => {});
      } else if (
        typeof window !== 'undefined' &&
        'Notification' in window &&
        window.Notification?.permission === 'default' &&
        typeof window.Notification.requestPermission === 'function'
      ) {
        window.Notification.requestPermission().catch(() => {});
      }
    }

    setSavingDmPrefKey(field);
    setFriendError('');
    setDmNotificationPrefs(nextPrefs);
    setDmPrefsForRoom(user?._id, roomId, nextPrefs);
    setRoom((prev) =>
      prev?.dmMeta
        ? {
            ...prev,
            dmMeta: {
              ...prev.dmMeta,
              notificationPrefs: nextPrefs
            }
          }
        : prev
    );

    try {
      const res = await axios.patch(
        `${API_URL}/friends/dm/${roomId}/notifications`,
        {
          mutedNotifications: nextPrefs.mutedNotifications,
          callRinging: nextPrefs.callRinging
        },
        { headers: { Authorization: `Bearer ${token}` } }
      );
      const saved = setDmPrefsForRoom(user?._id, roomId, res.data);
      setDmNotificationPrefs(saved);
      setRoom((prev) =>
        prev?.dmMeta
          ? {
              ...prev,
              dmMeta: {
                ...prev.dmMeta,
                notificationPrefs: saved
              }
            }
          : prev
      );
    } catch (err) {
      const reverted = setDmPrefsForRoom(user?._id, roomId, current);
      setDmNotificationPrefs(reverted);
      setRoom((prev) =>
        prev?.dmMeta
          ? {
              ...prev,
              dmMeta: {
                ...prev.dmMeta,
                notificationPrefs: reverted
              }
            }
          : prev
      );
      setFriendError(err.response?.data?.error || 'Failed to update DM alert settings.');
    } finally {
      setSavingDmPrefKey('');
    }
  };

  const handleSendMessage = (content = '', mediaOrFileUrl = '') => {
    if (isDmReadOnly) return;
    const trimmed = typeof content === 'string' ? content.trim() : '';
    const media =
      mediaOrFileUrl && typeof mediaOrFileUrl === 'object'
        ? mediaOrFileUrl
        : { fileUrl: typeof mediaOrFileUrl === 'string' ? mediaOrFileUrl : '' };
    const cleanFileUrl = typeof media.fileUrl === 'string' ? media.fileUrl.trim() : '';
    const cleanAudioUrl = typeof media.audioUrl === 'string' ? media.audioUrl.trim() : '';
    const rawDuration = Number(media.audioDuration);
    const cleanAudioDuration =
      cleanAudioUrl && Number.isFinite(rawDuration) && rawDuration > 0
        ? Math.min(Math.round(rawDuration * 10) / 10, 180)
        : 0;

    if ((!trimmed && !cleanFileUrl && !cleanAudioUrl) || !roomId || !user?._id) return;

    const isBotMessage = !isDmRoom && Boolean(trimmed) && isBotTriggerMessage(trimmed);
    const clientMsgId = `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const activeReplyTarget =
      replyingTo && !replyingTo.isDeleted && !String(replyingTo._id || '').startsWith('tmp-')
        ? replyingTo
        : null;
    const optimisticReplyTo = activeReplyTarget ? buildOptimisticReplySnapshot(activeReplyTarget) : null;
    const replyToId = activeReplyTarget ? activeReplyTarget._id : null;
    if (replyingTo) {
      setReplyingTo(null);
    }

    // Optimistic UI update so the message appears instantaneously for the sender
    const optimisticMessage = {
      _id: clientMsgId,
      clientMsgId,
      room: roomId,
      sender: {
        _id: user._id,
        username: user.username,
        profilePicture: sanitizeAvatarUrl(user.profilePicture) || ''
      },
      senderUsername: user.username,
      content: trimmed,
      fileUrl: cleanFileUrl,
      audioUrl: cleanAudioUrl,
      audioDuration: cleanAudioDuration,
      isBot: false,
      ...(optimisticReplyTo ? { replyTo: optimisticReplyTo } : {}),
      reactions: [],
      createdAt: new Date().toISOString(),
      isPending: true
    };
    setMessages((prev) => [...prev, optimisticMessage]);

    // Emit socket message right away
    sendMessage(
      roomId,
      user._id,
      trimmed,
      false,
      clientMsgId,
      cleanFileUrl,
      cleanAudioUrl,
      cleanAudioDuration,
      replyToId
    );

    if (isBotMessage) {
      setBotError('');
      axios.post(
        `${API_URL}/bot/chat`,
        {
          roomId,
          userId: user._id,
          messageContent: trimmed,
          ...(cleanFileUrl ? { imageUrl: cleanFileUrl } : {}),
          ...(replyToId ? { replyToId } : {})
        },
        {
          headers: { Authorization: `Bearer ${token}` }
        }
      ).catch(error => {
        const errorMsg = error.response?.data?.error || error.message || 'Failed to get bot response';
        console.error('❌ Bot API error:', error.response?.data || error.message);
        setBotError(`🤖 Bot error: ${errorMsg}`);
      });
    }
  };

  const canManageRoom = Boolean(
    !isDmRoom && room && (room.owner?._id === user?._id || room.owner?.toString?.() === user?._id || user?.isAdmin)
  );
  const canInviteFriends = Boolean(
    room && !isDmRoom && !room.isPersonal && (!room.isPrivate || canManageRoom)
  );
  const canPinMessages = isDmRoom
    ? Boolean(dmMeta?.areFriends && !dmMeta?.isModeratorView)
    : canManageRoom;

  const handleConfirmKickUser = async () => {
    const targetId = kickConfirmTarget?._id || kickConfirmTarget?.userId;
    if (!targetId || !roomId || !token || busyKickId) return;
    setBusyKickId(String(targetId));
    setFriendError('');
    try {
      const res = await axios.post(
        `${API_URL}/rooms/${roomId}/kick`,
        { userId: targetId },
        { headers: { Authorization: `Bearer ${token}` } }
      );
      setRoom((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          users: Array.isArray(prev.users)
            ? prev.users.filter((u) => String(u?._id || u) !== String(targetId))
            : prev.users,
          ...(Array.isArray(res.data?.kickedUsers) ? { kickedUsers: res.data.kickedUsers } : {})
        };
      });
      if (res.data?.kickMessage?._id) {
        const noticeMsg = res.data.kickMessage;
        setMessages((prev) =>
          prev.some((m) => String(m?._id) === String(noticeMsg._id)) ? prev : [...prev, noticeMsg]
        );
      }
      setKickConfirmTarget(null);
      setPreviewProfile(null);
    } catch (err) {
      setFriendError(err.response?.data?.error || 'Failed to kick member from room');
    } finally {
      setBusyKickId('');
    }
  };

  const applyPrivacyUpdate = async (nextPrivate, password = '') => {
    setTogglingPrivacy(true);
    setPrivacyModalError('');
    try {
      const payload = { isPrivate: nextPrivate };
      if (nextPrivate && password) {
        payload.password = password;
        localStorage.setItem(`room_password_${roomId}`, password);
      } else if (!nextPrivate) {
        localStorage.removeItem(`room_password_${roomId}`);
      }

      const response = await axios.put(
        `${API_URL}/rooms/${roomId}`,
        payload,
        {
          headers: { Authorization: `Bearer ${token}` }
        }
      );
      setRoom(response.data);
      setPrivacyPasswordModal(false);
      console.log('✅ Room privacy updated:', response.data.isPrivate ? 'Private' : 'Public');
    } catch (error) {
      const msg = error.response?.data?.error || 'Failed to update privacy';
      setPrivacyModalError(msg);
      console.error('❌ Failed to toggle privacy:', error);
    } finally {
      setTogglingPrivacy(false);
    }
  };

  const handleTogglePrivacy = async () => {
    if (!canManageRoom) return;
    if (!room.isPrivate) {
      setPrivacyModalError('');
      setPrivacyPasswordModal(true);
      return;
    }
    await applyPrivacyUpdate(false);
  };

  const handlePasswordGateSubmit = async (enteredPassword) => {
    if (!passwordGate) return;
    setPasswordGate((prev) => (prev ? { ...prev, error: '', submitting: true } : prev));
    try {
      await axios.post(
        `${API_URL}/rooms/${roomId}/join`,
        { password: enteredPassword },
        { headers: { Authorization: `Bearer ${token}` } }
      );
      setLoading(true);
      await fetchData();
    } catch (error) {
      const msg = error.response?.data?.error || 'Incorrect password. Access denied.';
      setPasswordGate((prev) => (prev ? { ...prev, error: msg, submitting: false } : prev));
    }
  };

  const handleRoomSettingsUpdate = (updatedRoom) => {
    setRoom(updatedRoom);
  };

  const handleOpenSettings = async () => {
    // Fetch latest room data to get the password
    try {
      const response = await axios.get(`${API_URL}/rooms/${roomId}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      setRoom(response.data);
    } catch (error) {
      console.error('Failed to fetch room details:', error);
    }
    setShowSettings(true);
  };

  const { userDPs, userNames } = useMemo(() => {
    const profilePics = {};
    const names = {};
    const record = (id, prof) => {
      const key = id ? String(id) : '';
      if (!key || !prof) return;
      const customUrl = getCustomAvatarUrl(prof);
      if (customUrl) {
        profilePics[key] = customUrl;
      }
      if (!prof.isBot) {
        const validName = getValidUsername(prof);
        if (validName && validName !== 'System') {
          names[key] = validName;
        }
      }
    };

    Object.entries(initialProfilesRef.current || {}).forEach(([id, prof]) => record(id, prof));
    messages.forEach((m) => {
      if (m.sender?._id) {
        record(m.sender._id, m.sender);
        if (!getValidUsername(m.sender) && m.senderUsername && !m.isBot) {
          record(m.sender._id, { username: m.senderUsername });
        }
      }
      (m.seenBy || []).forEach((s) => record(s?._id, s));
    });
    (room?.users || []).forEach((u) => record(u._id, u));
    record(user?._id, user);

    return { userDPs: profilePics, userNames: names };
  }, [messages, room?.users, user]);

  const messagesWithDPs = useMemo(
    () =>
      messages.map((m) => {
        const nextSender = resolveEntityProfile(m.sender, userDPs, userNames);
        const nextSeenBy = Array.isArray(m.seenBy)
          ? m.seenBy.map((s) => resolveEntityProfile(s, userDPs, userNames))
          : m.seenBy;
        const senderChanged = nextSender !== m.sender;
        const seenChanged =
          Array.isArray(nextSeenBy) &&
          Array.isArray(m.seenBy) &&
          nextSeenBy.some((entry, idx) => entry !== m.seenBy[idx]);
        if (!senderChanged && !seenChanged) return m;
        return {
          ...m,
          sender: nextSender,
          seenBy: nextSeenBy
        };
      }),
    [messages, userDPs, userNames]
  );

  const enrichedOnlineUsers = useMemo(() => {
    const resolved = (room?.users || []).map((u) => resolveEntityProfile(u, userDPs, userNames));
    const myId = user?._id ? String(user._id) : '';
    const shouldShowSelfOnline =
      Boolean(isConnected && room?._id && roomId && myId && !user?.isAdmin && !isStealthSession);

    if (!shouldShowSelfOnline) return resolved;

    const existingIndex = resolved.findIndex((u) => u && String(u._id) === myId);
    if (existingIndex !== -1) {
      if (resolved[existingIndex].isOnline) return resolved;
      const next = [...resolved];
      next[existingIndex] = { ...next[existingIndex], isOnline: true };
      return next;
    }

    return [
      ...resolved,
      resolveEntityProfile(
        {
          _id: user._id,
          username: user.username,
          profilePicture: sanitizeAvatarUrl(user.profilePicture) || '',
          isOnline: true
        },
        userDPs,
        userNames
      )
    ];
  }, [room?.users, room?._id, roomId, isConnected, isStealthSession, user, userDPs, userNames]);

  const dmPeerIsOnline = Boolean(
    isDmRoom &&
      dmPeerUser &&
      (enrichedOnlineUsers.some((u) => dmPeerUser._id && String(u._id) === String(dmPeerUser._id) && u.isOnline) ||
        dmPeerUser.isOnline)
  );

  useEffect(() => {
    if (!isDmRoom || dmPeerIsOnline || !dmPeerUser?.lastSeen) return undefined;
    setPresenceNowMs(Date.now());
    const timer = setInterval(() => {
      setPresenceNowMs(Date.now());
    }, 30000);
    return () => clearInterval(timer);
  }, [isDmRoom, dmPeerIsOnline, dmPeerUser?.lastSeen]);

  if (loading) {
    return (
      <div className="min-h-dvh-screen flex items-center justify-center bg-gray-100 dark:bg-slate-950">
        <div className="text-center">
          <div className="mb-4">
            <div className="inline-block">
              <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-500"></div>
            </div>
          </div>
          <p className="text-gray-600 dark:text-slate-300 font-medium">Loading chat room...</p>
        </div>
      </div>
    );
  }

  if (!room && kickGate) {
    const untilText = kickGate.kickedUntil
      ? new Date(kickGate.kickedUntil).toLocaleString([], {
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit'
        })
      : '';
    return (
      <div className="min-h-dvh-screen flex items-center justify-center bg-gradient-to-br from-red-50 to-amber-50 dark:from-slate-950 dark:to-slate-900 p-4">
        <div className="max-w-md w-full bg-white dark:bg-slate-900 border border-red-200 dark:border-red-900/70 rounded-2xl shadow-xl p-6 text-center">
          <div className="text-5xl mb-3">🚫</div>
          <h2 className="text-xl font-bold text-gray-900 dark:text-slate-100 mb-2">
            Removed from #{kickGate.roomName || 'Room'}
          </h2>
          <p className="text-sm text-gray-600 dark:text-slate-300 mb-2">
            {kickGate.message}
          </p>
          {untilText && (
            <p className="text-xs font-semibold text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/50 inline-block px-3 py-1 rounded-full mb-5">
              ⏳ Access restores: {untilText}
            </p>
          )}
          <div>
            <button
              type="button"
              onClick={() => navigate('/')}
              className="w-full bg-gradient-to-r from-blue-500 to-blue-600 hover:from-blue-600 hover:to-blue-700 text-white px-6 py-3 rounded-xl transition font-semibold shadow-sm"
            >
              Back to Rooms
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!room && passwordGate) {
    return (
      <div className="min-h-dvh-screen flex items-center justify-center bg-gradient-to-br from-blue-50 to-purple-50 dark:from-slate-950 dark:to-slate-900 p-4">
        <RoomPasswordModal
          isOpen={true}
          title={`🔐 Join #${passwordGate.roomName}`}
          subtitle="This private room is password protected. Enter the password to enter."
          confirmLabel="Unlock & Join"
          error={passwordGate.error}
          submitting={passwordGate.submitting}
          onSubmit={handlePasswordGateSubmit}
          onClose={() => navigate('/')}
        />
      </div>
    );
  }

  if (!room) {
    return (
      <div className="min-h-dvh-screen flex items-center justify-center bg-gray-100 dark:bg-slate-950">
        <div className="text-center">
          <div className="text-6xl mb-4">😕</div>
          <p className="text-gray-600 dark:text-slate-300 mb-4 text-lg">Room not found</p>
          <button
            onClick={() => navigate('/')}
            className="bg-gradient-to-r from-blue-500 to-blue-600 hover:from-blue-600 hover:to-blue-700 text-white px-6 py-3 rounded-lg transition font-semibold"
          >
            Go to Home
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className="fixed inset-x-0 flex bg-gray-100 dark:bg-slate-950 overflow-hidden overscroll-none"
      style={{
        top: `${viewport.top}px`,
        height: viewport.height ? `${viewport.height}px` : '100dvh'
      }}
    >
      {/* Sidebar - Overlay within chat viewport on mobile, flex column on desktop (hidden in 1v1 DM) */}
      {!isDmRoom && (
      <div
        className={`w-72 flex flex-col overflow-hidden border-r border-gray-200 dark:border-slate-800 ${
          hasToggledSidebar ? 'transition-[transform,opacity,visibility] duration-200 ease-out' : ''
        } ${
          sidebarOpen
            ? 'translate-x-0 visible opacity-100 pointer-events-auto'
            : '-translate-x-full invisible opacity-0 pointer-events-none md:visible md:opacity-100 md:pointer-events-auto md:translate-x-0'
        } absolute md:relative inset-y-0 left-0 h-full z-30 md:z-auto bg-white dark:bg-slate-900 shadow-xl`}
        style={{ WebkitOverflowScrolling: 'touch' }}
      >
        {/* Logo */}
        <div className="p-2 md:p-3 border-b border-gray-200 dark:border-slate-800 bg-gradient-to-r from-blue-50 to-purple-50 dark:from-slate-900 dark:to-slate-900 flex-shrink-0">
          <div className="flex items-center justify-between">
            <div className="flex flex-col min-w-0">
              <ChatterAiBrand size="sm" showAccentBar={false} />
              <p className="text-xs text-gray-500 dark:text-slate-400 hidden md:block mt-0.5">
                {room.isPersonal ? 'Personal Space' : 'Chat'}
              </p>
            </div>
            {/* Close button on mobile */}
            <button
              onClick={() => {
                setHasToggledSidebar(true);
                setSidebarOpen(false);
              }}
              className="md:hidden text-gray-500 dark:text-slate-400 hover:text-gray-700 dark:hover:text-slate-200 text-xl"
            >
              ✕
            </button>
          </div>
        </div>

        {/* Content Area - OnlineUsers focus */}
        <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
          {/* Online Users - Main focus of sidebar */}
          <div className="flex-1 overflow-y-auto overscroll-contain touch-pan-y min-h-0 bg-gradient-to-b from-blue-50 to-white dark:from-slate-900 dark:to-slate-950 pb-2">
            <OnlineUsers
              users={enrichedOnlineUsers}
              currentUserId={user?._id}
              onViewProfile={setPreviewProfile}
              onMentionUser={handleMentionFromSidebar}
              isDM={isDmRoom}
              friendStatuses={friendStatuses}
              busyFriendId={busyFriendId}
              onSendFriendRequest={handleSendFriendRequest}
              onAcceptFriendRequest={handleAcceptFriendRequest}
              onOpenDm={handleOpenDmWithUser}
              canKickMembers={Boolean(canManageRoom && !room?.isPersonal)}
              roomOwnerId={room?.owner?._id || room?.owner || ''}
              busyKickUserId={busyKickId}
              onKickUser={(target) => {
                setFriendError('');
                setKickConfirmTarget(target);
              }}
            />
          </div>

          {/* Navigation Buttons */}
          <div
            className="border-t border-gray-200 dark:border-slate-800 flex-shrink-0 p-2 md:p-3 bg-white dark:bg-slate-900 shadow-lg md:shadow-none space-y-2"
            style={{ paddingBottom: 'max(0.5rem, env(safe-area-inset-bottom))' }}
          >
            <button
              onPointerEnter={() => prefetchFriendsOverview({ token, userId: user?._id, apiUrl: API_URL })}
              onTouchStart={() => prefetchFriendsOverview({ token, userId: user?._id, apiUrl: API_URL })}
              onFocus={() => prefetchFriendsOverview({ token, userId: user?._id, apiUrl: API_URL })}
              onClick={() => navigate('/?tab=friends')}
              className="w-full bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-600 hover:to-teal-700 text-white px-3 md:px-4 py-2 rounded-lg transition font-semibold shadow-sm hover:shadow text-xs md:text-sm"
            >
              💬 Friends & DMs
            </button>
            <button
              onClick={() => navigate('/')}
              className="w-full bg-gradient-to-r from-blue-500 to-purple-500 hover:from-blue-600 hover:to-purple-600 text-white px-3 md:px-4 py-2 md:py-2.5 rounded-lg transition font-semibold shadow-md hover:shadow-lg text-xs md:text-sm"
            >
              🌐 Browse Rooms
            </button>
          </div>
        </div>
      </div>
      )}

      {/* Overlay on mobile when sidebar is open */}
      {!isDmRoom && sidebarOpen && (
        <div
          className="absolute inset-0 bg-black/50 md:hidden z-20"
          onClick={() => {
            setHasToggledSidebar(true);
            setSidebarOpen(false);
          }}
        />
      )}

      {/* Main Chat Area */}
      <div className="flex-1 flex flex-col w-full h-full min-h-0 overflow-hidden">
        {/* Chat Container - Full height flex layout */}
        <div className="flex-1 flex flex-col h-full min-h-0 overflow-hidden">
          {/* Header - Pinned above scrollable messages */}
          <div className="bg-white dark:bg-slate-900 shadow-sm px-3 md:px-6 py-1.5 md:py-3 border-b border-gray-200 dark:border-slate-800 flex-shrink-0 z-10 touch-none">
          <div className="flex items-center justify-between gap-2 md:gap-4">
            {/* Mobile menu button */}
            {!isDmRoom && (
            <button
              onClick={() => {
                setHasToggledSidebar(true);
                setSidebarOpen(true);
              }}
              className="md:hidden text-gray-600 dark:text-slate-300 hover:text-gray-800 dark:hover:text-white p-1 -ml-1 flex-shrink-0 text-xl"
              aria-label="Open online users"
            >
              ☰
            </button>
            )}

            <div
              className="flex-1 min-w-0 select-none"
              style={{ WebkitUserSelect: 'none', WebkitTouchCallout: 'none' }}
              onContextMenu={(e) => e.preventDefault()}
            >
              {isDmRoom ? (
                <div className="flex items-center gap-2 min-w-0">
                  <button
                    type="button"
                    onPointerEnter={() => prefetchFriendsOverview({ token, userId: user?._id, apiUrl: API_URL })}
                    onTouchStart={() => prefetchFriendsOverview({ token, userId: user?._id, apiUrl: API_URL })}
                    onFocus={() => prefetchFriendsOverview({ token, userId: user?._id, apiUrl: API_URL })}
                    onClick={() => navigate('/?tab=friends')}
                    className="p-1.5 -ml-1.5 rounded-full text-gray-600 dark:text-slate-300 hover:text-gray-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-slate-800 transition flex-shrink-0"
                    title="Back"
                    aria-label="Back to Friends & DMs"
                  >
                    <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2.2" viewBox="0 0 24 24" aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M10.5 19.5L3 12m0 0l7.5-7.5M3 12h18" />
                    </svg>
                  </button>
                  <UserAvatar
                    src={dmPeerUser?.profilePicture}
                    alt={dmPeerUser?.username || 'Friend'}
                    imgClassName="w-9 h-9 md:w-10 md:h-10 rounded-full object-cover border border-gray-200 dark:border-slate-700 flex-shrink-0"
                    fallbackClassName="w-9 h-9 md:w-10 md:h-10 border border-gray-200 dark:border-slate-700 flex-shrink-0"
                    clickableFallback={false}
                  />
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <h1 className="text-base md:text-lg font-bold text-gray-800 dark:text-slate-100 truncate">
                        {dmMeta?.isModeratorView && Array.isArray(dmMeta.participants) && dmMeta.participants.length === 2
                          ? `@${dmMeta.participants[0].username} ↔ @${dmMeta.participants[1].username}`
                          : `@${dmPeerUser?.username || 'Direct Message'}`}
                      </h1>
                      {!dmMeta?.isModeratorView && dmNotificationPrefs.mutedNotifications && (
                        <span
                          className="text-xs text-gray-400 dark:text-slate-400 flex-shrink-0"
                          title="DM notifications off"
                          aria-label="DM notifications off"
                        >
                          🔕
                        </span>
                      )}
                      {isDmReadOnly && (
                        <span className="text-[11px] font-semibold bg-amber-100 dark:bg-amber-950/70 text-amber-700 dark:text-amber-300 px-2 py-0.5 rounded-full">
                          🔒 Read-only
                        </span>
                      )}
                    </div>
                    <p
                      className={`text-xs truncate ${
                        !dmMeta?.isModeratorView && !isDmReadOnly && dmPeerIsOnline
                          ? 'text-green-600 dark:text-green-400 font-medium'
                          : 'text-gray-500 dark:text-slate-400'
                      }`}
                    >
                      {dmMeta?.isModeratorView
                        ? '🛡️ Admin moderation view'
                        : isDmReadOnly
                        ? 'Not friends — past messages remain visible'
                        : dmPeerIsOnline
                        ? '● Online'
                        : formatLastSeenLabel(dmPeerUser?.lastSeen, presenceNowMs)}
                    </p>
                  </div>
                </div>
              ) : (
                <>
                  <div className="flex items-center gap-1.5 md:gap-3 flex-wrap">
                    <h1 className="text-xl font-bold text-gray-800 dark:text-slate-100 truncate">
                      #{room.name}
                    </h1>
                    {room.isPersonal ? (
                      <span className="text-xs font-semibold bg-indigo-100 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300 px-2 py-0.5 rounded-full" title="Personal room">
                        🛡️ Personal
                      </span>
                    ) : room.isPrivate ? (
                      <span className="text-base md:text-lg" title="Private room">🔒</span>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-2 mt-0.5 flex-wrap text-sm">
                    <p className="text-gray-500 dark:text-slate-400 truncate">
                      👤 <span className="font-semibold text-gray-700 dark:text-slate-200">{room.owner?.username || 'Unknown'}</span>
                    </p>
                  </div>
                  {room.description && (
                    <p className="hidden lg:block text-gray-500 dark:text-slate-400 text-xs md:text-sm mt-1 line-clamp-1">{room.description}</p>
                  )}
                </>
              )}
            </div>

            <div className="flex items-center gap-1.5 md:gap-2 flex-shrink-0">
              {isDmRoom && !dmMeta?.isModeratorView && (
                <>
                  {isCallingThisPeer ? (
                    <button
                      type="button"
                      onClick={() => endCall('ended')}
                      className="flex items-center justify-center gap-1.5 h-9 px-3 rounded-full bg-red-600 hover:bg-red-700 text-white text-xs font-semibold shadow-sm transition flex-shrink-0 animate-pulse"
                      title="End active voice call"
                      aria-label="End active voice call"
                    >
                      <span className="w-2 h-2 rounded-full bg-white" aria-hidden="true" />
                      <span>In call</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleStartDmVoiceCall}
                      disabled={!canCallDmPeer || callState.status !== 'idle'}
                      className={`flex items-center justify-center w-9 h-9 md:w-10 md:h-10 rounded-full border transition flex-shrink-0 ${
                        canCallDmPeer && callState.status === 'idle'
                          ? 'bg-emerald-50 dark:bg-emerald-950/60 hover:bg-emerald-100 dark:hover:bg-emerald-900/70 border-emerald-200 dark:border-emerald-800 text-emerald-600 dark:text-emerald-400 shadow-sm active:scale-95 cursor-pointer'
                          : 'bg-gray-100 dark:bg-slate-800 border-gray-200 dark:border-slate-700 text-gray-400 dark:text-slate-500 cursor-not-allowed opacity-60'
                      }`}
                      title={
                        canCallDmPeer
                          ? callState.status !== 'idle'
                            ? 'Finish your active call first'
                            : `Voice call @${dmPeerUser?.username || 'friend'}`
                          : 'Voice calls are only enabled when you are friends'
                      }
                      aria-label={
                        canCallDmPeer
                          ? `Start voice call with ${dmPeerUser?.username || 'friend'}`
                          : 'Voice call unavailable (friends only)'
                      }
                    >
                      <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" aria-hidden="true">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 6.75c0 8.284 6.716 15 15 15h2.25a2.25 2.25 0 002.25-2.25v-1.372c0-.516-.351-.966-.852-1.091l-4.423-1.106c-.44-.11-.902.055-1.173.417l-.97 1.293c-.282.376-.769.542-1.21.38a12.035 12.035 0 01-7.143-7.143c-.162-.441.004-.928.38-1.21l1.293-.97c.363-.271.527-.734.417-1.173L6.963 3.102a1.125 1.125 0 00-1.091-.852H4.5A2.25 2.25 0 002.25 4.5v2.25z" />
                      </svg>
                    </button>
                  )}

                  <div className="relative flex-shrink-0" ref={dmMenuRef}>
                    <button
                      type="button"
                      onClick={() => setShowDmMenu((prev) => !prev)}
                      aria-label="DM notifications and call options"
                      aria-haspopup="menu"
                      aria-expanded={showDmMenu}
                      title="Notifications & call ringing"
                      className={`relative flex items-center justify-center w-9 h-9 md:w-10 md:h-10 rounded-full border transition active:scale-95 ${
                        showDmMenu
                          ? 'bg-slate-200 dark:bg-slate-700 border-slate-300 dark:border-slate-600 text-gray-900 dark:text-white'
                          : 'bg-gray-50 dark:bg-slate-800 hover:bg-gray-100 dark:hover:bg-slate-700 border-gray-200 dark:border-slate-700 text-gray-700 dark:text-slate-200'
                      }`}
                    >
                      <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M12 6.75a1.5 1.5 0 110-3 1.5 1.5 0 010 3zm0 6.75a1.5 1.5 0 110-3 1.5 1.5 0 010 3zm0 6.75a1.5 1.5 0 110-3 1.5 1.5 0 010 3z" />
                      </svg>
                      {(dmNotificationPrefs.mutedNotifications || !dmNotificationPrefs.callRinging) && (
                        <span
                          className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-amber-500 ring-2 ring-white dark:ring-slate-900"
                          aria-hidden="true"
                        />
                      )}
                    </button>

                    {showDmMenu && (
                      <div
                        role="menu"
                        aria-label="DM notification and call options"
                        className="absolute right-0 mt-2 w-64 rounded-2xl bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-700 shadow-2xl p-2 z-50 animate-fadeIn select-none"
                      >
                        <p className="px-2.5 pt-1 pb-2 text-[11px] font-bold uppercase tracking-wider text-gray-400 dark:text-slate-500 border-b border-gray-100 dark:border-slate-800 mb-1.5">
                          DM Alerts &amp; Calls
                        </p>

                        <button
                          type="button"
                          role="menuitemcheckbox"
                          aria-checked={!dmNotificationPrefs.mutedNotifications}
                          disabled={savingDmPrefKey === 'notifications'}
                          onClick={() => handleToggleDmPref('notifications')}
                          className="w-full flex items-center justify-between gap-2.5 px-2.5 py-2.5 rounded-xl hover:bg-gray-100 dark:hover:bg-slate-800 transition text-left disabled:opacity-60"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span className="text-lg leading-none flex-shrink-0" aria-hidden="true">
                              {dmNotificationPrefs.mutedNotifications ? '🔕' : '🔔'}
                            </span>
                            <div className="min-w-0">
                              <p className="text-sm font-semibold text-gray-800 dark:text-slate-100 truncate">
                                Notifications
                              </p>
                              <p className="text-[11px] text-gray-500 dark:text-slate-400 truncate">
                                {dmNotificationPrefs.mutedNotifications
                                  ? 'Off — DM alerts muted'
                                  : 'On — notify on new DM'}
                              </p>
                            </div>
                          </div>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[11px] font-bold flex-shrink-0 ${
                              dmNotificationPrefs.mutedNotifications
                                ? 'bg-gray-200 dark:bg-slate-700 text-gray-600 dark:text-slate-300'
                                : 'bg-emerald-100 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300'
                            }`}
                          >
                            {dmNotificationPrefs.mutedNotifications ? 'Off' : 'On'}
                          </span>
                        </button>

                        <button
                          type="button"
                          role="menuitemcheckbox"
                          aria-checked={Boolean(dmNotificationPrefs.callRinging)}
                          disabled={savingDmPrefKey === 'callRinging'}
                          onClick={() => handleToggleDmPref('callRinging')}
                          className="w-full flex items-center justify-between gap-2.5 px-2.5 py-2.5 rounded-xl hover:bg-gray-100 dark:hover:bg-slate-800 transition text-left disabled:opacity-60 mt-0.5"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span className="text-lg leading-none flex-shrink-0" aria-hidden="true">
                              {dmNotificationPrefs.callRinging ? '📳' : '🔇'}
                            </span>
                            <div className="min-w-0">
                              <p className="text-sm font-semibold text-gray-800 dark:text-slate-100 truncate">
                                Call ringing
                              </p>
                              <p className="text-[11px] text-gray-500 dark:text-slate-400 truncate">
                                {dmNotificationPrefs.callRinging
                                  ? 'On — ring on DM calls'
                                  : 'Off — silent DM calls'}
                              </p>
                            </div>
                          </div>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[11px] font-bold flex-shrink-0 ${
                              dmNotificationPrefs.callRinging
                                ? 'bg-emerald-100 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300'
                                : 'bg-gray-200 dark:bg-slate-700 text-gray-600 dark:text-slate-300'
                            }`}
                          >
                            {dmNotificationPrefs.callRinging ? 'On' : 'Off'}
                          </span>
                        </button>
                      </div>
                    )}
                  </div>
                </>
              )}
              {!isDmRoom && (
                <ThemeToggleButton className="w-9 h-9 md:w-auto md:px-2.5 flex-shrink-0" />
              )}
              {canManageRoom && (
                <>
                  <button
                    onClick={handleTogglePrivacy}
                    disabled={togglingPrivacy}
                    className="flex items-center justify-center gap-1.5 w-9 h-9 md:w-auto md:min-w-[68px] md:px-3 rounded-lg bg-gradient-to-r from-purple-100 to-pink-100 dark:from-purple-950/70 dark:to-pink-950/70 hover:from-purple-200 hover:to-pink-200 dark:hover:from-purple-900/70 dark:hover:to-pink-900/70 border border-purple-300 dark:border-purple-800 hover:border-purple-400 transition disabled:opacity-50 font-medium text-purple-700 dark:text-purple-300 text-xs leading-none flex-shrink-0"
                    title="Toggle room privacy"
                    aria-label="Toggle room privacy"
                  >
                    <span className="text-base leading-none">{room.isPrivate ? '🔒' : '🌐'}</span>
                    <span className="hidden md:inline text-xs">{room.isPrivate ? 'Pvt' : 'Pub'}</span>
                  </button>
                  <button
                    onClick={handleOpenSettings}
                    className="flex items-center justify-center gap-1.5 w-9 h-9 md:w-auto md:min-w-[68px] md:px-3 rounded-lg bg-gradient-to-r from-blue-100 to-cyan-100 dark:from-blue-950/70 dark:to-cyan-950/70 hover:from-blue-200 hover:to-cyan-200 dark:hover:from-blue-900/70 dark:hover:to-cyan-900/70 border border-blue-300 dark:border-blue-800 hover:border-blue-400 transition font-medium text-blue-700 dark:text-blue-300 text-xs leading-none flex-shrink-0"
                    title="Room settings"
                    aria-label="Room settings"
                  >
                    <span className="text-base leading-none">⚙️</span>
                    <span className="hidden md:inline text-xs">Set</span>
                  </button>
                </>
              )}
              {!isDmRoom && (() => {
                const liveMemberCount = enrichedOnlineUsers.filter((u) => u && u.isOnline).length;
                return (
                <button
                  type="button"
                  onClick={() => {
                    if (typeof window !== 'undefined' && window.innerWidth < 768) {
                      setHasToggledSidebar(true);
                      setSidebarOpen((prev) => !prev);
                    }
                  }}
                  className="flex items-center justify-center gap-1.5 h-9 px-1 text-gray-700 dark:text-slate-200 hover:text-gray-900 dark:hover:text-white md:hover:text-gray-700 dark:md:hover:text-slate-200 transition font-semibold leading-none flex-shrink-0 md:cursor-default"
                  title="Room members"
                  aria-label={`${liveMemberCount} room members`}
                >
                  <span className="text-xl leading-none">👥</span>
                  <span className="text-base md:text-lg font-bold tabular-nums leading-none">
                    {liveMemberCount}
                  </span>
                </button>
                );
              })()}
            </div>
          </div>
        </div>

          {/* Chat Window - Scrollable messages and input */}
          <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
            {roomInviteNotice && (
              <div className="bg-emerald-50 dark:bg-emerald-950/60 border-b border-emerald-200 dark:border-emerald-900 text-emerald-800 dark:text-emerald-200 px-4 py-2 text-xs md:text-sm flex items-center justify-between gap-2 flex-shrink-0">
                <span className="truncate">
                  📩 <span className="font-bold">@{roomInviteNotice.senderUsername || 'Friend'}</span> invited you to{' '}
                  <span className="font-bold">#{roomInviteNotice.roomName}</span>
                </span>
                <div className="flex items-center gap-2 flex-shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      const targetDm = roomInviteNotice.dmRoomId;
                      setRoomInviteNotice(null);
                      if (targetDm) navigate(`/chat/${targetDm}`);
                    }}
                    className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition"
                  >
                    Open DM
                  </button>
                  <button
                    type="button"
                    onClick={() => setRoomInviteNotice(null)}
                    className="text-emerald-600 dark:text-emerald-300 hover:text-emerald-900 font-bold px-1"
                    aria-label="Dismiss invite notification"
                  >
                    ✕
                  </button>
                </div>
              </div>
            )}
            {(botError || friendError) && (
              <div className="bg-red-50 dark:bg-red-950/60 border-b border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 px-4 py-2 text-xs md:text-sm flex items-center justify-between gap-3 flex-shrink-0">
                <span>{friendError || botError}</span>
                <button
                  onClick={() => {
                    setBotError('');
                    setFriendError('');
                  }}
                  className="text-red-500 hover:text-red-700 font-bold"
                  aria-label="Dismiss alert"
                >
                  ✕
                </button>
              </div>
            )}
            <ChatWindow
              messages={messagesWithDPs}
              typing={typing}
              currentUser={user}
              onlineUsers={enrichedOnlineUsers}
              isDM={isDmRoom}
              isReadOnly={isDmReadOnly}
              readOnlyBanner={
                dmMeta?.isModeratorView
                  ? 'Admin moderation view (read-only).'
                  : dmPeerUser?.username
                  ? `You and @${dmPeerUser.username} are no longer friends — this DM is read-only. Re-add them from a shared room to message again.`
                  : 'You are no longer friends — this 1v1 DM is read-only.'
              }
              dmPeerUsername={dmPeerUser?.username || ''}
              pendingMention={pendingMention}
              onPendingMentionConsumed={handleConsumePendingMention}
              onSendMessage={handleSendMessage}
              onReact={handleReact}
              onDeleteMessage={handleDeleteMessage}
              onEditMessage={handleEditMessage}
              onStartEditMessage={handleStartEdit}
              onCancelEdit={() => setEditingMessage(null)}
              editingMessage={editingMessage}
              pinnedMessage={room?.pinnedMessage || null}
              canManageRoom={canPinMessages}
              canInviteFriends={canInviteFriends}
              onPinMessage={handlePinMessage}
              onUnpinMessage={handleUnpinMessage}
              onAskBotPhoto={isDmRoom ? undefined : handleAskRivoAboutPhoto}
              onOpenInviteFriends={() => setShowInviteModal(true)}
              onRespondRoomInvite={handleRespondRoomInvite}
              onEnterInvitedRoom={(targetRoomId) => navigate(`/chat/${targetRoomId}`)}
              onViewProfile={setPreviewProfile}
              onViewSeenBy={setSeenModalData}
              onViewImage={handleOpenPhotoPreview}
              onOpenEmojiPicker={setEmojiPickerMessage}
              replyingTo={replyingTo}
              onReplyMessage={handleStartReply}
              onCancelReply={() => setReplyingTo(null)}
              onStartTyping={handleStartTyping}
              onStopTyping={handleStopTyping}
              hasMoreOlder={hasMoreOlder}
              loadingOlder={loadingOlder}
              onLoadOlder={handleLoadOlderMessages}
              isSyncingMessages={syncingInitialMessages}
            />
          </div>
        </div>
      </div>

      {/* User DP Preview Modal */}
      {previewProfile && (
        <div
          className="fixed inset-0 bg-black/75 flex items-center justify-center z-50 p-4"
          onClick={() => setPreviewProfile(null)}
        >
          <div
            className="bg-white dark:bg-slate-900 border border-transparent dark:border-slate-700 rounded-2xl shadow-2xl max-w-sm w-full overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200 dark:border-slate-800 bg-gradient-to-r from-blue-50 to-purple-50 dark:from-slate-800 dark:to-slate-900">
              <p className="font-bold text-gray-800 dark:text-slate-100 truncate">{previewProfile.username}</p>
              <button
                type="button"
                onClick={() => setPreviewProfile(null)}
                className="text-gray-500 dark:text-slate-400 hover:text-gray-800 dark:hover:text-white rounded-lg px-2 py-1 transition font-bold"
                aria-label="Close profile picture"
              >
                ✕
              </button>
            </div>
            <div className="p-6 flex flex-col items-center justify-center bg-gray-50 dark:bg-slate-950">
              <UserAvatar
                src={previewProfile.dpUrl}
                alt={previewProfile.username}
                imgClassName="max-h-80 w-full object-contain rounded-xl shadow-md bg-white dark:bg-slate-900"
                fallbackClassName="w-36 h-36 shadow-lg"
                iconClassName="w-20 h-20"
              />
              {!sanitizeAvatarUrl(previewProfile.dpUrl) && (
                <p className="text-xs text-gray-500 dark:text-slate-400 mt-4">No profile photo uploaded yet</p>
              )}
              {!isDmRoom &&
                previewProfile.userId &&
                user?._id &&
                String(previewProfile.userId) !== String(user._id) &&
                previewProfile.username !== 'System' && (() => {
                  const targetId = String(previewProfile.userId);
                  const rel = friendStatuses[targetId];
                  const relStatus = rel?.status || 'none';
                  const isBusy = Boolean(busyFriendId && (busyFriendId === targetId || busyFriendId === rel?.requestId));
                  return (
                    <div className="mt-5 w-full flex flex-col items-center gap-2">
                      {friendError && (
                        <p className="text-xs text-red-600 dark:text-red-400 text-center">{friendError}</p>
                      )}
                      {relStatus === 'friends' ? (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleOpenDmWithUser({ _id: targetId, username: previewProfile.username })}
                          className="w-full py-2.5 px-4 rounded-xl bg-gradient-to-r from-blue-500 to-blue-600 hover:from-blue-600 hover:to-blue-700 text-white text-sm font-semibold shadow-sm transition disabled:opacity-50"
                        >
                          💬 Send 1v1 DM
                        </button>
                      ) : relStatus === 'incoming' ? (
                        <div className="w-full flex items-center gap-2">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleAcceptFriendRequest(rel?.requestId, { _id: targetId, username: previewProfile.username })}
                            className="flex-1 py-2 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs md:text-sm font-semibold transition disabled:opacity-50"
                          >
                            ✓ Accept Friend
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleDeclineFriendRequest(rel?.requestId, targetId)}
                            className="py-2 px-3 rounded-xl bg-gray-200 dark:bg-slate-800 hover:bg-gray-300 dark:hover:bg-slate-700 text-gray-700 dark:text-slate-200 text-xs md:text-sm font-semibold transition disabled:opacity-50"
                          >
                            Decline
                          </button>
                        </div>
                      ) : relStatus === 'outgoing' ? (
                        <div className="w-full flex items-center gap-2">
                          <span className="flex-1 text-center py-2 px-3 rounded-xl bg-amber-100 dark:bg-amber-950/70 text-amber-700 dark:text-amber-300 text-xs font-semibold">
                            ⏳ Friend Request Sent
                          </span>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleDeclineFriendRequest(rel?.requestId, targetId)}
                            className="py-2 px-3 rounded-xl bg-gray-200 dark:bg-slate-800 hover:bg-gray-300 dark:hover:bg-slate-700 text-gray-700 dark:text-slate-200 text-xs font-semibold transition disabled:opacity-50"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleSendFriendRequest({ _id: targetId, username: previewProfile.username })}
                          className="w-full py-2.5 px-4 rounded-xl bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-700 hover:to-indigo-700 text-white text-sm font-semibold shadow-sm transition disabled:opacity-50"
                        >
                          {isBusy ? 'Sending...' : '➕ Add Friend (to unlock 1v1 DMs)'}
                        </button>
                      )}
                      {canManageRoom &&
                        !room?.isPersonal &&
                        targetId !== String(room?.owner?._id || room?.owner || '') && (
                          <button
                            type="button"
                            disabled={busyKickId === targetId}
                            onClick={() => {
                              setFriendError('');
                              setKickConfirmTarget({ _id: targetId, username: previewProfile.username });
                            }}
                            className="w-full py-2 px-4 rounded-xl bg-red-50 dark:bg-red-950/60 hover:bg-red-100 dark:hover:bg-red-900/70 border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 text-xs font-semibold transition disabled:opacity-50"
                          >
                            🚫 Kick from room (6 hours)
                          </button>
                        )}
                    </div>
                  );
                })()}
            </div>
          </div>
        </div>
      )}

      {/* Full-Screen Shared Photo Preview Modal */}
      {previewImage && (
        <div
          className="fixed inset-0 bg-black/85 flex items-center justify-center z-50 p-4"
          onClick={closePreviewImage}
        >
          <div
            className="bg-white dark:bg-slate-900 border border-transparent dark:border-slate-700 rounded-2xl shadow-2xl max-w-2xl w-full max-h-dvh-modal overflow-hidden flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200 dark:border-slate-800 bg-gradient-to-r from-blue-50 to-purple-50 dark:from-slate-800 dark:to-slate-900 gap-2">
              <div className="min-w-0">
                <p className="font-bold text-gray-800 dark:text-slate-100 truncate">{previewImage.senderName || 'Shared photo'}</p>
                {previewImage.createdAt && (
                  <p className="text-xs text-gray-500 dark:text-slate-400">
                    {new Date(previewImage.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-2 flex-shrink-0">
                {!isDmRoom && previewImage.messageId && !String(previewImage.messageId).startsWith('tmp-') && (
                  <button
                    type="button"
                    onClick={() =>
                      handleAskRivoAboutPhoto({
                        _id: previewImage.messageId,
                        senderUsername: previewImage.senderName,
                        fileUrl: previewImage.url,
                        content: previewImage.caption || ''
                      })
                    }
                    className="text-xs font-semibold bg-purple-100 dark:bg-purple-950/70 hover:bg-purple-200 dark:hover:bg-purple-900/70 text-purple-700 dark:text-purple-300 px-3 py-1.5 rounded-lg transition"
                    title="Ask Rivo AI about this photo"
                  >
                    🤖 Ask Rivo
                  </button>
                )}
                <a
                  href={previewImage.url}
                  download={`chatter-photo-${Date.now()}.jpg`}
                  className="text-xs font-semibold bg-blue-100 dark:bg-blue-950/70 hover:bg-blue-200 dark:hover:bg-blue-900/70 text-blue-700 dark:text-blue-300 px-3 py-1.5 rounded-lg transition"
                >
                  ⬇ Save
                </a>
                {previewImage.canDelete && (
                  <button
                    type="button"
                    onClick={() => {
                      setDeleteImageError('');
                      setConfirmDeleteImage((prev) => !prev);
                    }}
                    disabled={deletingImage}
                    className={`text-xs font-semibold px-3 py-1.5 rounded-lg transition disabled:opacity-50 ${
                      confirmDeleteImage
                        ? 'bg-red-600 text-white'
                        : 'bg-red-50 dark:bg-red-950/60 hover:bg-red-100 dark:hover:bg-red-900/60 text-red-600 dark:text-red-400'
                    }`}
                    aria-label="Delete photo"
                  >
                    🗑️ Delete
                  </button>
                )}
                <button
                  type="button"
                  onClick={closePreviewImage}
                  disabled={deletingImage}
                  className="text-gray-500 dark:text-slate-400 hover:text-gray-800 dark:hover:text-white rounded-lg px-2 py-1 transition font-bold disabled:opacity-50"
                  aria-label="Close photo preview"
                >
                  ✕
                </button>
              </div>
            </div>
            {(confirmDeleteImage || deleteImageError) && (
              <div className="px-4 py-2.5 bg-red-50 dark:bg-red-950/50 border-b border-red-100 dark:border-red-900 flex items-center justify-between gap-2 flex-wrap">
                <p className="text-xs md:text-sm font-medium text-red-700 dark:text-red-300">
                  {deleteImageError || 'Delete this photo for everyone in chat?'}
                </p>
                {confirmDeleteImage && (
                  <div className="flex items-center gap-2 flex-shrink-0">
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteImage(false)}
                      disabled={deletingImage}
                      className="text-xs font-semibold px-2.5 py-1 rounded-md bg-white dark:bg-slate-800 border border-gray-300 dark:border-slate-700 text-gray-700 dark:text-slate-200 hover:bg-gray-50 dark:hover:bg-slate-700 transition disabled:opacity-50"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={handleDeletePreviewImage}
                      disabled={deletingImage}
                      className="text-xs font-semibold px-3 py-1 rounded-md bg-red-600 hover:bg-red-700 text-white transition disabled:opacity-50"
                    >
                      {deletingImage ? 'Deleting...' : 'Yes, Delete'}
                    </button>
                  </div>
                )}
              </div>
            )}
            <div className="p-3 md:p-4 flex items-center justify-center bg-gray-900 dark:bg-slate-950 overflow-auto">
              <img
                src={previewImage.url}
                alt={previewImage.caption || 'Shared photo'}
                className="max-h-[70vh] w-auto max-w-full object-contain rounded-lg"
              />
            </div>
            {previewImage.caption && (
              <div className="px-4 py-3 bg-white dark:bg-slate-900 border-t border-gray-100 dark:border-slate-800 text-sm text-gray-800 dark:text-slate-100 break-words whitespace-pre-wrap">
                {previewImage.caption}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Room Settings Modal */}
      {showSettings && (
        <RoomSettings
          room={room}
          token={token}
          onUpdate={handleRoomSettingsUpdate}
          onClose={() => setShowSettings(false)}
          navigate={navigate}
        />
      )}

      {/* Seen By Details Modal */}
      {seenModalData && (
        <div
          className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4"
          onClick={() => setSeenModalData(null)}
        >
          <div
            className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl max-w-sm w-full max-h-dvh-modal overflow-hidden flex flex-col border border-gray-200 dark:border-slate-700"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200 dark:border-slate-800 bg-gradient-to-r from-blue-50 to-purple-50 dark:from-slate-800 dark:to-slate-900">
              <p className="font-bold text-gray-800 dark:text-slate-100">
                👁️ Seen by ({seenModalData.seenUsers?.length || 0})
              </p>
              <button
                type="button"
                onClick={() => setSeenModalData(null)}
                className="text-gray-500 dark:text-slate-400 hover:text-gray-800 dark:hover:text-white rounded-lg px-2 py-1 transition font-bold"
                aria-label="Close seen list"
              >
                ✕
              </button>
            </div>
            {(seenModalData.message?.isDeleted ||
              seenModalData.message?.content ||
              seenModalData.message?.fileUrl ||
              seenModalData.message?.audioUrl) && (
              <div className="px-4 py-2 bg-gray-50 dark:bg-slate-950 border-b border-gray-100 dark:border-slate-800 text-xs text-gray-600 dark:text-slate-300 truncate">
                {seenModalData.message?.isDeleted && !user?.isAdmin
                  ? '🚫 This message was deleted'
                  : seenModalData.message?.content
                  ? `“${seenModalData.message.content}”`
                  : seenModalData.message?.audioUrl
                  ? '🎤 Voice message'
                  : '📷 Photo'}
              </div>
            )}
            <div className="overflow-y-auto overscroll-contain divide-y divide-gray-100 dark:divide-slate-800">
              {(seenModalData.seenUsers || []).map((rawViewer) => {
                const viewer = resolveEntityProfile(rawViewer, userDPs, userNames);
                return (
                  <div key={viewer._id} className="flex items-center gap-3 px-4 py-3">
                    <UserAvatar
                      src={viewer.profilePicture}
                      alt={viewer.username}
                      imgClassName="w-9 h-9 rounded-full object-cover border border-gray-200 dark:border-slate-700 flex-shrink-0"
                      fallbackClassName="w-9 h-9 border border-gray-200 dark:border-slate-700 flex-shrink-0"
                    />
                    <div
              className="flex-1 min-w-0 select-none"
              style={{ WebkitUserSelect: 'none', WebkitTouchCallout: 'none' }}
              onContextMenu={(e) => e.preventDefault()}
            >
                      <p className="font-semibold text-sm text-gray-800 dark:text-slate-100 truncate">{viewer.username}</p>
                      {viewer.seenAt && (
                        <p className="text-xs text-gray-500 dark:text-slate-400">
                          Seen at {new Date(viewer.seenAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </p>
                      )}
                    </div>
                    <DoubleCheckIcon className="w-4 h-3 text-blue-600 dark:text-blue-400 flex-shrink-0" />
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Privacy Password Setup Modal (when switching Public -> Private via header button) */}
      <RoomPasswordModal
        isOpen={privacyPasswordModal}
        title="🔒 Make Room Private"
        subtitle="Private rooms require a password. Set a password/PIN that members will use to join."
        confirmLabel="🔐 Make Private with Password"
        allowEmpty={false}
        error={privacyModalError}
        submitting={togglingPrivacy}
        onSubmit={(pwd) => applyPrivacyUpdate(true, pwd)}
        onClose={() => setPrivacyPasswordModal(false)}
      />

      {/* Invite Friends Modal (opened from composer + button) */}
      <InviteFriendsModal
        isOpen={showInviteModal}
        roomId={room?._id || roomId}
        roomName={room?.name}
        isPrivate={Boolean(room?.isPrivate)}
        token={token}
        onClose={() => setShowInviteModal(false)}
      />

      {/* Full Emoji Reaction Picker Modal (opened from + button) */}
      {emojiPickerMessage && (
        <EmojiPickerModal
          message={emojiPickerMessage}
          onSelectEmoji={handleReact}
          onClose={() => setEmojiPickerMessage(null)}
        />
      )}

      {/* Owner 6-Hour Room Kick Confirmation Modal */}
      {kickConfirmTarget && (
        <div
          className="fixed inset-0 bg-black/70 flex items-center justify-center z-[60] p-4"
          onClick={() => !busyKickId && setKickConfirmTarget(null)}
        >
          <div
            className="bg-white dark:bg-slate-900 border border-red-200 dark:border-red-900/80 rounded-2xl shadow-2xl max-w-sm w-full p-5"
            onClick={(e) => e.stopPropagation()}
          >
            <p className="text-lg font-bold text-gray-900 dark:text-slate-100 flex items-center gap-2">
              <span>🚫</span>
              <span>Kick @{kickConfirmTarget.username}?</span>
            </p>
            <p className="text-sm text-gray-600 dark:text-slate-300 mt-2">
              They will be removed from <span className="font-semibold">#{room?.name}</span> immediately and blocked from rejoining for <span className="font-semibold text-red-600 dark:text-red-400">6 hours</span>.
            </p>
            {friendError && (
              <p className="text-xs text-red-600 dark:text-red-400 mt-2">{friendError}</p>
            )}
            <div className="mt-5 flex items-center gap-2.5">
              <button
                type="button"
                disabled={Boolean(busyKickId)}
                onClick={() => setKickConfirmTarget(null)}
                className="flex-1 py-2.5 px-4 rounded-xl bg-gray-100 dark:bg-slate-800 hover:bg-gray-200 dark:hover:bg-slate-700 text-gray-700 dark:text-slate-200 text-sm font-semibold transition disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={Boolean(busyKickId)}
                onClick={handleConfirmKickUser}
                className="flex-1 py-2.5 px-4 rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-semibold shadow-sm transition disabled:opacity-50"
              >
                {busyKickId ? 'Kicking...' : 'Kick for 6h'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default ChatRoom;
