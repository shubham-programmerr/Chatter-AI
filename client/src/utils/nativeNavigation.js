import { registerPlugin } from '@capacitor/core';
import { isNativeAndroid } from './capacitorPlatform';

const AppNavigation = registerPlugin('AppNavigation');

export const isNativeAndroidNavigationAvailable = () => isNativeAndroid();

export const minimizeAndroidApp = async () => {
  if (!isNativeAndroid()) return false;
  try {
    await AppNavigation.minimizeApp();
    return true;
  } catch {
    return false;
  }
};

export const hideNativeStartupOverlay = async () => {
  if (!isNativeAndroid()) return false;
  try {
    await AppNavigation.hideStartupOverlay();
    return true;
  } catch {
    return false;
  }
};
