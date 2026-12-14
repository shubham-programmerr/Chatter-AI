package com.chatterai.app;

import android.content.Intent;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.WindowManager;
import androidx.activity.OnBackPressedCallback;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;
import java.util.concurrent.atomic.AtomicBoolean;

public class MainActivity extends BridgeActivity {

    public static final String EXTRA_DM_ROOM_ID = "chatterai_dm_room_id";
    public static final String EXTRA_CALL_ID = "chatterai_call_id";
    public static final String EXTRA_CALL_ACTION = "chatterai_call_action";
    public static final String EXTRA_CALLER_USERNAME = "chatterai_caller_username";

    public static class PendingCallIntent {
        public final String callId;
        public final String dmRoomId;
        public final String action;
        public final String callerUsername;

        public PendingCallIntent(String callId, String dmRoomId, String action, String callerUsername) {
            this.callId = callId;
            this.dmRoomId = dmRoomId;
            this.action = action;
            this.callerUsername = callerUsername;
        }
    }

    private final AtomicBoolean isStartupReady = new AtomicBoolean(false);
    private final Handler startupHandler = new Handler(Looper.getMainLooper());
    private final Runnable failsafeHideRunnable = this::hideStartupOverlay;
    private volatile String pendingDmRoomId = "";
    private volatile PendingCallIntent pendingCallIntent = null;
    private volatile boolean showingOverLockScreenForCall = false;

    private static String sanitizeRouteToken(String raw) {
        if (raw == null) return "";
        return raw.replaceAll("[^A-Za-z0-9_-]", "");
    }

    private static String sanitizeCallAction(String raw) {
        if (raw == null) return "";
        return "accept".equals(raw) ? "accept" : "open".equals(raw) ? "open" : "";
    }

    private void enableLockScreenTurnOnIfNeeded(Intent intent) {
        if (intent == null) return;
        String callId = sanitizeRouteToken(intent.getStringExtra(EXTRA_CALL_ID));
        String action = sanitizeCallAction(intent.getStringExtra(EXTRA_CALL_ACTION));
        if (callId.isEmpty() || !"accept".equals(action)) return;
        showingOverLockScreenForCall = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        } else {
            getWindow().addFlags(
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED |
                WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
            );
        }
    }

    public void clearLockScreenCallFlags() {
        if (!showingOverLockScreenForCall || pendingCallIntent != null) return;
        showingOverLockScreenForCall = false;
        runOnUiThread(() -> {
            if (isFinishing() || isDestroyed()) return;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
                setShowWhenLocked(false);
                setTurnScreenOn(false);
            } else {
                getWindow().clearFlags(
                    WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED |
                    WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
                );
            }
        });
    }

    private void handleNotificationIntent(Intent intent, boolean dispatchToBridge) {
        if (intent == null) return;
        enableLockScreenTurnOnIfNeeded(intent);

        String cleanCallId = sanitizeRouteToken(intent.getStringExtra(EXTRA_CALL_ID));
        String cleanCallAction = sanitizeCallAction(intent.getStringExtra(EXTRA_CALL_ACTION));
        String cleanCaller = intent.getStringExtra(EXTRA_CALLER_USERNAME);
        String cleanDmRoomId = sanitizeRouteToken(intent.getStringExtra(EXTRA_DM_ROOM_ID));

        if (!cleanCallId.isEmpty()) {
            intent.removeExtra(EXTRA_CALL_ID);
            intent.removeExtra(EXTRA_CALL_ACTION);
            intent.removeExtra(EXTRA_CALLER_USERNAME);
            intent.removeExtra(EXTRA_DM_ROOM_ID);

            if ("accept".equals(cleanCallAction)) {
                CallAlertManager.stopIncomingCallAlert(this, cleanCallId, true);
            }
            String safeCaller = cleanCaller != null ? cleanCaller.replaceAll("[\"\\\\]", "") : "Friend";
            pendingCallIntent = new PendingCallIntent(
                cleanCallId,
                cleanDmRoomId,
                cleanCallAction.isEmpty() ? "open" : cleanCallAction,
                safeCaller
            );

            if (dispatchToBridge && bridge != null) {
                bridge.triggerWindowJSEvent(
                    "chatteraiCallIntent",
                    "{\"callId\":\"" + cleanCallId + "\",\"dmRoomId\":\"" + cleanDmRoomId + "\",\"action\":\"" +
                    (cleanCallAction.isEmpty() ? "open" : cleanCallAction) + "\"}"
                );
            }
            return;
        }

        if (cleanDmRoomId.isEmpty()) return;
        intent.removeExtra(EXTRA_DM_ROOM_ID);
        pendingDmRoomId = cleanDmRoomId;
        if (dispatchToBridge && bridge != null) {
            bridge.triggerWindowJSEvent(
                "chatteraiNotificationTap",
                "{\"dmRoomId\":\"" + cleanDmRoomId + "\"}"
            );
        }
    }

    public String consumePendingDmRoomId() {
        String current = pendingDmRoomId;
        pendingDmRoomId = "";
        return current != null ? current : "";
    }

    public PendingCallIntent consumePendingCallIntent() {
        PendingCallIntent current = pendingCallIntent;
        pendingCallIntent = null;
        return current;
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        SplashScreen splashScreen = SplashScreen.installSplashScreen(this);
        splashScreen.setKeepOnScreenCondition(() -> !isStartupReady.get());

        registerPlugin(CallAudioPlugin.class);
        registerPlugin(NativeGoogleAuthPlugin.class);
        registerPlugin(AppNavigationPlugin.class);
        registerPlugin(NativeNotificationsPlugin.class);
        super.onCreate(savedInstanceState);
        handleNotificationIntent(getIntent(), false);

        if (bridge != null && bridge.getWebView() != null) {
            bridge.getWebView().setBackgroundColor(Color.WHITE);
        }

        startupHandler.postDelayed(failsafeHideRunnable, 15000L);

        getOnBackPressedDispatcher().addCallback(
            this,
            new OnBackPressedCallback(true) {
                @Override
                public void handleOnBackPressed() {
                    if (bridge != null) {
                        bridge.triggerWindowJSEvent("androidBackButton");
                    } else {
                        moveTaskToBack(true);
                    }
                }
            }
        );
    }

    @Override
    public void onResume() {
        super.onResume();
        ChatterSessionStore.setAppForeground(true);
        ChatterBackgroundService.stopService(this);
        CallAlertManager.clearBackgroundServiceNotification(this);
        PushTokenSync.syncCurrentTokenAsync(this);
    }

    @Override
    public void onPause() {
        ChatterSessionStore.setAppForeground(false);
        super.onPause();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleNotificationIntent(intent, true);
    }

    public void hideStartupOverlay() {
        startupHandler.removeCallbacks(failsafeHideRunnable);
        isStartupReady.set(true);
    }

    @Override
    public void onDestroy() {
        ChatterSessionStore.setAppForeground(false);
        ChatterSessionStore.setUiSocketConnected(false);
        startupHandler.removeCallbacks(failsafeHideRunnable);
        super.onDestroy();
    }
}
