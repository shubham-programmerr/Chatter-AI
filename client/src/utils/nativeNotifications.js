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

export const showNativeDmNotification = async ({ dmRoomId, senderUsername, previewText }) => {
  if (!isNativeNotificationsSupported()) return { handled: false, shown: false };
  try {
    const res = await NativeNotifications.showDmNotification({
      dmRoomId: String(dmRoomId || ''),
      senderUsername: String(senderUsername || 'Direct Message'),
      previewText: String(previewText || 'Sent you a message')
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
  showCallNotification = true
} = {}) => {
  if (!isNativeNotificationsSupported()) return { handled: false };
  try {
    const res = await NativeNotifications.startIncomingCallRingtone({
      callId: String(callId || ''),
      callerUsername: String(callerUsername || 'Friend'),
      dmRoomId: String(dmRoomId || ''),
      soundEnabled: Boolean(soundEnabled),
      vibrateEnabled: Boolean(vibrateEnabled),
      showCallNotification: Boolean(showCallNotification)
    });
    return { handled: true, ...res };
  } catch {
    return { handled: false };
  }
};

export const stopNativeIncomingCallRingtone = async () => {
  if (!isNativeNotificationsSupported()) return { handled: false };
  try {
    const res = await NativeNotifications.stopIncomingCallRingtone();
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
