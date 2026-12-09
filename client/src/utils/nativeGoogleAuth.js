import { registerPlugin } from '@capacitor/core';
import { isNativeAndroid } from './capacitorPlatform';

const NativeGoogleAuth = registerPlugin('NativeGoogleAuth');

export const isNativeAndroidGoogleAuthAvailable = () => isNativeAndroid();

export const signInWithNativeGoogle = async (serverClientId) => {
  if (!isNativeAndroidGoogleAuthAvailable()) {
    throw new Error('Native Google Sign-In is only available inside the Android app.');
  }
  if (!serverClientId) {
    throw new Error('Google Client ID is not configured in this build.');
  }
  return NativeGoogleAuth.signIn({ serverClientId });
};
