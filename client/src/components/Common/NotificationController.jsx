import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import useSocket from '../../hooks/useSocket';
import { UserAvatar } from './DemoPersonAvatar';
import { playDmMessageChime } from '../../utils/ringtone';
import { getDmPrefsForRoom, setDmPrefsForRoom } from '../../utils/dmNotificationPrefs';
import {
  clearNativeBackgroundSession,
  clearNativeDmNotifications,
  consumePendingNativeNotificationRoute,
  isNativeNotificationsSupported,
  requestNativeNotificationPermission,
  setNativeUiSocketState,
  showNativeDmNotification,
  syncNativeBackgroundSession
} from '../../utils/nativeNotifications';

const API_URL = (process.env.REACT_APP_API_URL || 'http://localhost:5000/api').replace(
  'localhost',
  typeof window !== 'undefined' && window.location.hostname !== 'localhost'
    ? window.location.hostname
    : 'localhost'
);

const ANDROID_PROMPTED_PREFIX = 'chatterai_android_notif_prompted_v1_';

const buildDmPreviewText = (payload = {}) => {
  if (payload.messageType === 'call' && payload.callInfo?.status === 'missed') {
    return '📵 Missed voice call';
  }
  const hasPhoto = Boolean(payload.fileUrl);
  const hasAudio = Boolean(payload.audioUrl);
  const text = typeof payload.content === 'string' ? payload.content.trim() : '';
  if (hasPhoto && !text) return '📷 Sent a photo';
  if (hasAudio && !text) return '🎤 Sent a voice message';
  if (hasPhoto && text) return `📷 ${text}`;
  if (hasAudio && text) return `🎤 ${text}`;
  return text || 'Sent you a message';
};

const NotificationController = () => {
  const { token, user, isAuthenticated } = useAuth();
  const { socket, isConnected, onDmActivityUpdated, onDmNotificationPrefsUpdated } = useSocket(
    isAuthenticated ? token : null
  );
  const location = useLocation();
  const navigate = useNavigate();

  const [toastNotice, setToastNotice] = useState(null);
  const locationPathRef = useRef(location.pathname || '/');
  const toastTimerRef = useRef(null);
  const seenKeysRef = useRef(new Set());
  const userIdRef = useRef(user?._id ? String(user._id) : '');

  locationPathRef.current = location.pathname || '/';
  userIdRef.current = user?._id ? String(user._id) : '';

  const dismissToast = useCallback(() => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setToastNotice(null);
  }, []);

  const showToast = useCallback((nextToast) => {
    if (!nextToast?.roomId) return;
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setToastNotice(nextToast);
    toastTimerRef.current = setTimeout(() => {
      setToastNotice(null);
      toastTimerRef.current = null;
    }, 4800);
  }, []);

  // Request Android POST_NOTIFICATIONS + sync closed-app background session + handle notification tap routes
  useEffect(() => {
    if (!isAuthenticated || !token || !user?._id) {
      if (isNativeNotificationsSupported()) {
        clearNativeBackgroundSession().catch(() => {});
      }
      return undefined;
    }

    const uid = String(user._id);
    if (isNativeNotificationsSupported()) {
      syncNativeBackgroundSession({
        token,
        apiBaseUrl: API_URL,
        userId: uid
      }).catch(() => {});

      consumePendingNativeNotificationRoute().then((pendingRoomId) => {
        if (pendingRoomId && locationPathRef.current !== `/chat/${pendingRoomId}`) {
          navigate(`/chat/${pendingRoomId}`);
        }
      });

      try {
        const promptedKey = `${ANDROID_PROMPTED_PREFIX}${uid}`;
        if (typeof localStorage !== 'undefined' && !localStorage.getItem(promptedKey)) {
          localStorage.setItem(promptedKey, '1');
          requestNativeNotificationPermission().catch(() => {});
        }
      } catch {
        // Ignore storage / permission edge errors
      }
    }

    const handleNativeTap = (event) => {
      const dmRoomId = event?.detail?.dmRoomId || event?.dmRoomId;
      if (dmRoomId && locationPathRef.current !== `/chat/${dmRoomId}`) {
        navigate(`/chat/${dmRoomId}`);
      }
    };

    window.addEventListener('chatteraiNotificationTap', handleNativeTap);
    return () => {
      window.removeEventListener('chatteraiNotificationTap', handleNativeTap);
    };
  }, [isAuthenticated, token, user?._id, navigate]);

  // Keep native background service informed whether WebView Socket.IO is actively connected
  useEffect(() => {
    if (!isNativeNotificationsSupported()) return;
    setNativeUiSocketState(Boolean(isAuthenticated && isConnected)).catch(() => {});
  }, [isAuthenticated, isConnected]);

  // Clear unread notifications when viewing the target DM chat route
  useEffect(() => {
    const path = location.pathname || '';
    if (!path.startsWith('/chat/')) return;
    const activeRoomId = path.slice('/chat/'.length).split('/')[0];
    if (!activeRoomId) return;
    if (toastNotice?.roomId === activeRoomId) {
      dismissToast();
    }
    if (isNativeNotificationsSupported()) {
      clearNativeDmNotifications(activeRoomId).catch(() => {});
    }
  }, [location.pathname, toastNotice?.roomId, dismissToast]);

  // Listen to live DM activity and pref updates
  useEffect(() => {
    if (!socket || !isAuthenticated || !user?._id) return undefined;

    const offPrefs = onDmNotificationPrefsUpdated((payload) => {
      const uid = userIdRef.current;
      if (!uid || !payload?.roomId) return;
      setDmPrefsForRoom(uid, payload.roomId, payload);
    });

    const offDm = onDmActivityUpdated((payload) => {
      const uid = userIdRef.current;
      const rid = payload?.roomId ? String(payload.roomId) : '';
      const senderId = payload?.senderId ? String(payload.senderId) : '';
      if (!uid || !rid || !senderId || senderId === uid) return;

      // Ignore regular ended/declined call-history summaries; notify only on actual messages, invites, or missed calls
      if (payload.messageType === 'call' && payload.callInfo?.status !== 'missed') {
        return;
      }

      if (
        typeof payload.recipientMutedNotifications === 'boolean' ||
        typeof payload.recipientCallRinging === 'boolean'
      ) {
        const current = getDmPrefsForRoom(uid, rid);
        setDmPrefsForRoom(uid, rid, {
          ...current,
          ...(typeof payload.recipientMutedNotifications === 'boolean'
            ? { mutedNotifications: payload.recipientMutedNotifications }
            : {}),
          ...(typeof payload.recipientCallRinging === 'boolean'
            ? { callRinging: payload.recipientCallRinging }
            : {})
        });
      }

      const prefs = getDmPrefsForRoom(uid, rid);
      const isMuted =
        typeof payload.recipientMutedNotifications === 'boolean'
          ? payload.recipientMutedNotifications
          : prefs.mutedNotifications;
      if (isMuted) return;

      const dedupKey = `${rid}:${senderId}:${payload.createdAt || ''}:${(payload.content || '').slice(0, 32)}:${
        payload.fileUrl ? '1' : '0'
      }:${payload.audioUrl ? '1' : '0'}:${payload.messageType || ''}`;
      if (seenKeysRef.current.has(dedupKey)) return;
      seenKeysRef.current.add(dedupKey);
      if (seenKeysRef.current.size > 250) {
        const oldest = seenKeysRef.current.values().next().value;
        if (oldest) seenKeysRef.current.delete(oldest);
      }

      const viewingThisDm = locationPathRef.current === `/chat/${rid}`;
      const isVisible =
        typeof document === 'undefined' || document.visibilityState === 'visible';
      const hasFocus =
        typeof document === 'undefined' ||
        typeof document.hasFocus !== 'function' ||
        document.hasFocus();
      const activelyReadingThisDm = viewingThisDm && isVisible && hasFocus;

      if (activelyReadingThisDm) {
        return;
      }

      const senderUsername = payload.senderUsername || 'Friend';
      const previewText = buildDmPreviewText(payload);

      if (isNativeNotificationsSupported()) {
        showNativeDmNotification({
          dmRoomId: rid,
          senderUsername,
          previewText,
          dedupKey
        }).catch(() => {});

        if (isVisible && !viewingThisDm) {
          showToast({
            id: dedupKey,
            roomId: rid,
            senderUsername,
            senderProfilePicture: payload.senderProfilePicture || '',
            previewText
          });
        }
        return;
      }

      playDmMessageChime().catch(() => {});

      if (!viewingThisDm) {
        showToast({
          id: dedupKey,
          roomId: rid,
          senderUsername,
          senderProfilePicture: payload.senderProfilePicture || '',
          previewText
        });
      }

      if (
        typeof window !== 'undefined' &&
        'Notification' in window &&
        window.Notification?.permission === 'granted' &&
        (!isVisible || !hasFocus || !viewingThisDm)
      ) {
        try {
          const browserNotif = new window.Notification(`@${senderUsername}`, {
            body: previewText,
            tag: `chatterai-dm-${rid}`
          });
          browserNotif.onclick = () => {
            try {
              window.focus();
            } catch {
              // Ignore browser focus block
            }
            browserNotif.close();
            navigate(`/chat/${rid}`);
          };
        } catch {
          // Ignore Notification constructor errors
        }
      }
    });

    return () => {
      offPrefs?.();
      offDm?.();
    };
  }, [
    socket,
    isAuthenticated,
    user?._id,
    onDmActivityUpdated,
    onDmNotificationPrefsUpdated,
    showToast,
    navigate
  ]);

  useEffect(() => {
    if (!isAuthenticated) {
      dismissToast();
      seenKeysRef.current.clear();
    }
  }, [isAuthenticated, dismissToast]);

  useEffect(() => () => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
  }, []);

  if (!toastNotice) return null;

  return (
    <div
      className="fixed top-3 left-1/2 -translate-x-1/2 z-[85] w-[calc(100vw-1.5rem)] max-w-sm animate-fadeIn select-none"
      style={{ paddingTop: 'env(safe-area-inset-top)' }}
      role="status"
      aria-live="polite"
    >
      <div className="flex items-center gap-3 rounded-2xl bg-slate-900/95 dark:bg-slate-800/95 text-white border border-blue-500/40 shadow-2xl px-3.5 py-2.5 backdrop-blur-md">
        <button
          type="button"
          onClick={() => {
            const targetRoomId = toastNotice.roomId;
            dismissToast();
            navigate(`/chat/${targetRoomId}`);
          }}
          className="flex items-center gap-2.5 min-w-0 flex-1 text-left"
        >
          <UserAvatar
            src={toastNotice.senderProfilePicture}
            alt={toastNotice.senderUsername}
            imgClassName="w-9 h-9 rounded-full object-cover border border-blue-400/70 flex-shrink-0"
            fallbackClassName="w-9 h-9 border border-blue-400/70 flex-shrink-0"
            clickableFallback={false}
          />
          <div className="min-w-0 flex-1">
            <p className="text-xs font-bold text-blue-300 truncate">
              @{toastNotice.senderUsername}
            </p>
            <p className="text-xs text-slate-100 truncate">
              {toastNotice.previewText}
            </p>
          </div>
        </button>
        <button
          type="button"
          onClick={dismissToast}
          className="text-slate-300 hover:text-white text-xs font-bold p-1.5 flex-shrink-0"
          aria-label="Dismiss DM notification"
        >
          ✕
        </button>
      </div>
    </div>
  );
};

export default NotificationController;
