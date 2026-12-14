import { registerPlugin } from '@capacitor/core';
import { isNativeAndroid } from './capacitorPlatform';

const NativeNotifications = registerPlugin('NativeNotifications');

export const isNativeNotificationsSupported = () => isNativeAndroid();

export const getNativeNotificationPermissionStatus = async () => {
  if (!isNativeNotificationsSupported()) return { handled: false, granted: false };
  try {
    const res = await NativeNotifications.getPermissionStatus();
    return { handled: true, ...res };
  } catch {
    return { handled: false, granted: false };
  }
};

export const requestNativeNotificationPermission = async () => {
  if (!isNativeNotificationsSupported()) return { handled: false, granted: false };
  try {
    const res = await NativeNotifications.requestPermission();
    return { handled: true, ...res };
  } catch {
    return { handled: false, granted: false };
  }
};

export const showNativeDmNotification = async ({ dmRoomId, senderUsername, previewText, dedupKey = '' }) => {
  if (!isNativeNotificationsSupported()) return { handled: false, shown: false };
  try {
    const res = await NativeNotifications.showDmNotification({
      dmRoomId: String(dmRoomId || ''),
      senderUsername: String(senderUsername || 'Direct Message'),
      previewText: String(previewText || 'Sent you a message'),
      dedupKey: String(dedupKey || '')
    });
    return { handled: true, ...res };
  } catch {
    return { handled: false, shown: false };
  }
};

export const clearNativeDmNotifications = async (dmRoomId = '') => {
  if (!isNativeNotificationsSupported()) return { handled: false };
  try {
    const res = await NativeNotifications.clearDmNotifications({
      dmRoomId: dmRoomId ? String(dmRoomId) : ''
    });
    return { handled: true, ...res };
  } catch {
    return { handled: false };
  }
};

export const startNativeIncomingCallRingtone = async ({
  callId = '',
  callerUsername = 'Friend',
  dmRoomId = '',
  soundEnabled = true,
  vibrateEnabled = true,
  showCallNotification = true,
  mutedNotifications = false,
  ringTimeoutMs = 30000
} = {}) => {
  if (!isNativeNotificationsSupported()) return { handled: false };
  try {
    const res = await NativeNotifications.startIncomingCallRingtone({
      callId: String(callId || ''),
      callerUsername: String(callerUsername || 'Friend'),
      dmRoomId: String(dmRoomId || ''),
      soundEnabled: Boolean(soundEnabled),
      vibrateEnabled: Boolean(vibrateEnabled),
      showCallNotification: Boolean(showCallNotification),
      mutedNotifications: Boolean(mutedNotifications),
      ringTimeoutMs: Number.isFinite(Number(ringTimeoutMs)) ? Math.round(Number(ringTimeoutMs)) : 30000
    });
    return { handled: true, ...res };
  } catch {
    return { handled: false };
  }
};

export const stopNativeIncomingCallRingtone = async (callId = '', { forceStop = false } = {}) => {
  if (!isNativeNotificationsSupported()) return { handled: false };
  try {
    const res = await NativeNotifications.stopIncomingCallRingtone({
      callId: callId ? String(callId) : '',
      forceStop: Boolean(forceStop)
    });
    return { handled: true, ...res };
  } catch {
    return { handled: false };
  }
};

export const startNativeOutgoingRingback = async ({ soundEnabled = true } = {}) => {
  if (!isNativeNotificationsSupported()) return { handled: false };
  try {
    const res = await NativeNotifications.startOutgoingRingback({
      soundEnabled: Boolean(soundEnabled)
    });
    return { handled: true, ...res };
  } catch {
    return { handled: false };
  }
};

export const stopNativeOutgoingRingback = async () => {
  if (!isNativeNotificationsSupported()) return { handled: false };
  try {
    const res = await NativeNotifications.stopOutgoingRingback();
    return { handled: true, ...res };
  } catch {
    return { handled: false };
  }
};

export const consumePendingNativeNotificationRoute = async () => {
  if (!isNativeNotificationsSupported()) return '';
  try {
    const res = await NativeNotifications.getPendingNotificationRoute();
    return typeof res?.dmRoomId === 'string' ? res.dmRoomId : '';
  } catch {
    return '';
  }
};

export const consumePendingNativeCallIntent = async () => {
  if (!isNativeNotificationsSupported()) return null;
  try {
    const res = await NativeNotifications.getPendingCallIntent();
    if (!res?.callId) return null;
    return {
      callId: String(res.callId),
      dmRoomId: String(res.dmRoomId || ''),
      action: String(res.action || 'open'),
      callerUsername: String(res.callerUsername || 'Friend')
    };
  } catch {
    return null;
  }
};

export const syncNativeBackgroundSession = async ({ token, apiBaseUrl, userId }) => {
  if (!isNativeNotificationsSupported()) return { handled: false };
  try {
    const res = await NativeNotifications.syncBackgroundSession({
      token: String(token || ''),
      apiBaseUrl: String(apiBaseUrl || ''),
      userId: String(userId || '')
    });
    return { handled: true, ...res };
  } catch {
    return { handled: false };
  }
};

export const setNativeUiSocketState = async (connected) => {
  if (!isNativeNotificationsSupported()) return { handled: false };
  try {
    const res = await NativeNotifications.setUiSocketState({ connected: Boolean(connected) });
    return { handled: true, ...res };
  } catch {
    return { handled: false };
  }
};

export const clearNativeBackgroundSession = async () => {
  if (!isNativeNotificationsSupported()) return { handled: false };
  try {
    const res = await NativeNotifications.clearBackgroundSession();
    return { handled: true, ...res };
  } catch {
    return { handled: false };
  }
};
