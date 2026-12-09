import { Capacitor } from '@capacitor/core';

export const isNativeAndroid = () => {
  try {
    return Boolean(
      typeof Capacitor?.isNativePlatform === 'function' &&
        Capacitor.isNativePlatform() &&
        typeof Capacitor?.getPlatform === 'function' &&
        Capacitor.getPlatform() === 'android'
    );
  } catch {
    return false;
  }
};
