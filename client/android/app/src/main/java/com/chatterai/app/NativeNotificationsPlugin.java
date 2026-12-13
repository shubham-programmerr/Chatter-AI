package com.chatterai.app;

import android.app.Activity;
import android.content.Context;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import android.Manifest;

/**
 * Native Android notification, ringtone, and closed-app background session bridge for ChatterAI.
 */
@CapacitorPlugin(
    name = "NativeNotifications",
    permissions = {
        @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
    }
)
public class NativeNotificationsPlugin extends Plugin {

    @PluginMethod
    public void getPermissionStatus(PluginCall call) {
        Context ctx = getContext();
        CallAlertManager.ensureChannels(ctx);
        boolean granted = CallAlertManager.isPostNotificationsGranted(ctx);
        JSObject res = new JSObject();
        res.put("granted", granted);
        res.put("state", granted ? "granted" : getPermissionState("notifications").toString());
        call.resolve(res);
    }

    @PluginMethod
    public void requestPermission(PluginCall call) {
        Context ctx = getContext();
        CallAlertManager.ensureChannels(ctx);
        if (CallAlertManager.isPostNotificationsGranted(ctx)) {
            JSObject res = new JSObject();
            res.put("granted", true);
            res.put("state", "granted");
            call.resolve(res);
            return;
        }
        requestPermissionForAlias("notifications", call, "notificationsPermissionsCallback");
    }

    @PermissionCallback
    private void notificationsPermissionsCallback(PluginCall call) {
        boolean granted =
            CallAlertManager.isPostNotificationsGranted(getContext()) ||
            getPermissionState("notifications") == PermissionState.GRANTED;
        JSObject res = new JSObject();
        res.put("granted", granted);
        res.put("state", granted ? "granted" : getPermissionState("notifications").toString());
        call.resolve(res);
    }

    @PluginMethod
    public void showDmNotification(PluginCall call) {
        Context ctx = getContext();
        String dmRoomId = call.getString("dmRoomId", "");
        String senderUsername = call.getString("senderUsername", "Direct Message");
        String previewText = call.getString("previewText", "Sent a message");
        String dedupKey = call.getString("dedupKey", "");

        if (ctx == null || !CallAlertManager.isPostNotificationsGranted(ctx)) {
            call.resolve(new JSObject().put("ok", false).put("shown", false).put("reason", "permission_denied"));
            return;
        }
        boolean shown = CallAlertManager.showDmNotification(ctx, dmRoomId, senderUsername, previewText, dedupKey);
        call.resolve(new JSObject().put("ok", shown).put("shown", shown));
    }

    @PluginMethod
    public void clearDmNotifications(PluginCall call) {
        CallAlertManager.clearDmNotifications(getContext(), call.getString("dmRoomId", ""));
        call.resolve(new JSObject().put("ok", true));
    }

    @PluginMethod
    public void startIncomingCallRingtone(PluginCall call) {
        boolean soundEnabled = !Boolean.FALSE.equals(call.getBoolean("soundEnabled", true));
        boolean vibrateEnabled = !Boolean.FALSE.equals(call.getBoolean("vibrateEnabled", true));
        boolean showCallNotification = !Boolean.FALSE.equals(call.getBoolean("showCallNotification", true));
        String callId = call.getString("callId", "");
        String callerUsername = call.getString("callerUsername", "Friend");
        String dmRoomId = call.getString("dmRoomId", "");
        Integer rawTimeout = call.getInt("ringTimeoutMs", 30000);
        long timeoutMs = rawTimeout != null ? rawTimeout.longValue() : CallAlertManager.DEFAULT_RING_TIMEOUT_MS;

        CallAlertManager.showIncomingCallAlert(
            getContext(),
            callId,
            callerUsername,
            dmRoomId,
            soundEnabled,
            vibrateEnabled,
            showCallNotification,
            timeoutMs,
            false
        );
        call.resolve(new JSObject().put("ok", true));
    }

    @PluginMethod
    public void stopIncomingCallRingtone(PluginCall call) {
        CallAlertManager.stopIncomingCallAlert(getContext(), call.getString("callId", ""));
        call.resolve(new JSObject().put("ok", true));
    }

    @PluginMethod
    public void startOutgoingRingback(PluginCall call) {
        boolean soundEnabled = !Boolean.FALSE.equals(call.getBoolean("soundEnabled", true));
        boolean ok = CallAlertManager.startOutgoingRingback(soundEnabled);
        call.resolve(new JSObject().put("ok", ok));
    }

    @PluginMethod
    public void stopOutgoingRingback(PluginCall call) {
        CallAlertManager.stopOutgoingRingback();
        call.resolve(new JSObject().put("ok", true));
    }

    @PluginMethod
    public void getPendingNotificationRoute(PluginCall call) {
        Activity activity = getActivity();
        String dmRoomId = "";
        if (activity instanceof MainActivity) {
            dmRoomId = ((MainActivity) activity).consumePendingDmRoomId();
        }
        JSObject res = new JSObject();
        res.put("dmRoomId", dmRoomId != null ? dmRoomId : "");
        call.resolve(res);
    }

    @PluginMethod
    public void getPendingCallIntent(PluginCall call) {
        Activity activity = getActivity();
        JSObject res = new JSObject();
        if (activity instanceof MainActivity) {
            MainActivity.PendingCallIntent pending = ((MainActivity) activity).consumePendingCallIntent();
            if (pending != null) {
                res.put("callId", pending.callId);
                res.put("dmRoomId", pending.dmRoomId);
                res.put("action", pending.action);
                res.put("callerUsername", pending.callerUsername);
                call.resolve(res);
                return;
            }
        }
        res.put("callId", "");
        res.put("dmRoomId", "");
        res.put("action", "");
        res.put("callerUsername", "");
        call.resolve(res);
    }

    @PluginMethod
    public void syncBackgroundSession(PluginCall call) {
        Context ctx = getContext();
        String token = call.getString("token", "");
        String apiBaseUrl = call.getString("apiBaseUrl", "");
        String userId = call.getString("userId", "");
        if (ctx != null && !token.trim().isEmpty() && !apiBaseUrl.trim().isEmpty()) {
            ChatterSessionStore.saveSession(ctx, token, apiBaseUrl, userId);
            ChatterBackgroundService.ensureStarted(ctx);
            call.resolve(new JSObject().put("ok", true));
            return;
        }
        call.resolve(new JSObject().put("ok", false));
    }

    @PluginMethod
    public void setUiSocketState(PluginCall call) {
        boolean connected = Boolean.TRUE.equals(call.getBoolean("connected", false));
        ChatterSessionStore.setUiSocketConnected(connected);
        call.resolve(new JSObject().put("ok", true).put("connected", connected));
    }

    @PluginMethod
    public void clearBackgroundSession(PluginCall call) {
        Context ctx = getContext();
        ChatterSessionStore.clearSession(ctx);
        ChatterBackgroundService.stopService(ctx);
        call.resolve(new JSObject().put("ok", true));
    }

    @Override
    protected void handleOnDestroy() {
        CallAlertManager.stopOutgoingRingback();
        super.handleOnDestroy();
    }
}
