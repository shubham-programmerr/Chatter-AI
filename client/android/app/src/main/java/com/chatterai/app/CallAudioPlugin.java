package com.chatterai.app;

import android.app.Activity;
import android.content.Context;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.os.Build;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.List;

/**
 * Native Android call audio router that sets MODE_IN_COMMUNICATION and switches between
 * earpiece, loudspeaker, and wired/Bluetooth headsets via AudioManager.
 */
@CapacitorPlugin(name = "CallAudio")
public class CallAudioPlugin extends Plugin {

    private AudioManager getAudioManager() {
        Context ctx = getContext();
        if (ctx == null) return null;
        return (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
    }

    private boolean isExternalHeadsetDevice(AudioDeviceInfo device) {
        if (device == null) return false;
        int type = device.getType();
        if (
            type == AudioDeviceInfo.TYPE_WIRED_HEADSET ||
            type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
            type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO
        ) {
            return true;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && type == AudioDeviceInfo.TYPE_USB_HEADSET) {
            return true;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && type == AudioDeviceInfo.TYPE_BLE_HEADSET) {
            return true;
        }
        return false;
    }

    private boolean hasExternalHeadset(AudioManager am) {
        if (am == null) return false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            AudioDeviceInfo[] outputs = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS);
            for (AudioDeviceInfo dev : outputs) {
                if (isExternalHeadsetDevice(dev)) {
                    return true;
                }
            }
            return false;
        }
        return am.isWiredHeadsetOn() || am.isBluetoothScoOn();
    }

    private String applySpeakerRoute(AudioManager am, boolean speakerOn) {
        am.setMode(AudioManager.MODE_IN_COMMUNICATION);
        am.setSpeakerphoneOn(speakerOn);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            List<AudioDeviceInfo> devices = am.getAvailableCommunicationDevices();
            AudioDeviceInfo speakerDev = null;
            AudioDeviceInfo earpieceDev = null;
            AudioDeviceInfo headsetDev = null;

            for (AudioDeviceInfo dev : devices) {
                int type = dev.getType();
                if (type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER && speakerDev == null) {
                    speakerDev = dev;
                } else if (type == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE && earpieceDev == null) {
                    earpieceDev = dev;
                } else if (isExternalHeadsetDevice(dev) && headsetDev == null) {
                    headsetDev = dev;
                }
            }

            if (speakerOn) {
                if (speakerDev != null) {
                    am.setCommunicationDevice(speakerDev);
                }
                return "speaker";
            }

            if (headsetDev != null) {
                am.setCommunicationDevice(headsetDev);
                return "headset";
            }
            if (earpieceDev != null) {
                am.setCommunicationDevice(earpieceDev);
                return "earpiece";
            }
            am.clearCommunicationDevice();
            return "default";
        }

        if (speakerOn) return "speaker";
        return hasExternalHeadset(am) ? "headset" : "earpiece";
    }

    private void applyAndResolveSpeaker(PluginCall call, String errorMessage) {
        AudioManager am = getAudioManager();
        if (am == null) {
            call.reject("AudioManager unavailable");
            return;
        }

        boolean speakerOn = Boolean.TRUE.equals(call.getBoolean("speakerOn", false));
        try {
            String route = applySpeakerRoute(am, speakerOn);
            JSObject result = new JSObject();
            result.put("ok", true);
            result.put("speakerOn", speakerOn);
            result.put("route", route);
            result.put("hasExternalHeadset", hasExternalHeadset(am));
            call.resolve(result);
        } catch (Exception err) {
            call.reject(errorMessage, err);
        }
    }

    private void resetAudioInternal() {
        AudioManager am = getAudioManager();
        if (am == null) return;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                am.clearCommunicationDevice();
            }
            am.setSpeakerphoneOn(false);
            am.setMode(AudioManager.MODE_NORMAL);
        } catch (Exception ignored) {
            // Avoid failing lifecycle teardown if audio focus already released
        }
    }

    @PluginMethod
    public void startCallAudioSession(PluginCall call) {
        applyAndResolveSpeaker(call, "Failed to configure call audio session");
    }

    @PluginMethod
    public void setSpeakerOn(PluginCall call) {
        applyAndResolveSpeaker(call, "Failed to update speakerphone state");
    }

    @PluginMethod
    public void resetAudioSession(PluginCall call) {
        resetAudioInternal();
        Activity activity = getActivity();
        if (activity instanceof MainActivity) {
            ((MainActivity) activity).clearLockScreenCallFlags();
        }
        JSObject result = new JSObject();
        result.put("ok", true);
        call.resolve(result);
    }

    @Override
    protected void handleOnDestroy() {
        resetAudioInternal();
        super.handleOnDestroy();
    }
}
