import { registerPlugin } from '@capacitor/core';
import { isNativeAndroid } from './capacitorPlatform';

const CallAudio = registerPlugin('CallAudio');

export const isNativeCallAudioSupported = () => isNativeAndroid();

export const startNativeCallAudio = async (speakerOn = false) => {
  if (!isNativeCallAudioSupported()) return { handled: false };
  try {
    const res = await CallAudio.startCallAudioSession({ speakerOn: Boolean(speakerOn) });
    return { handled: true, ...res };
  } catch {
    return { handled: false };
  }
};

export const setNativeSpeakerOn = async (speakerOn) => {
  if (!isNativeCallAudioSupported()) return { handled: false };
  try {
    const res = await CallAudio.setSpeakerOn({ speakerOn: Boolean(speakerOn) });
    return { handled: true, ...res };
  } catch {
    return { handled: false };
  }
};

export const resetNativeCallAudio = async () => {
  if (!isNativeCallAudioSupported()) return { handled: false };
  try {
    const res = await CallAudio.resetAudioSession();
    return { handled: true, ...res };
  } catch {
    return { handled: false };
  }
};
