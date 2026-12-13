package com.chatterai.app;

import android.content.Intent;
import android.graphics.Color;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import androidx.activity.OnBackPressedCallback;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;
import java.util.concurrent.atomic.AtomicBoolean;

public class MainActivity extends BridgeActivity {

    public static final String EXTRA_DM_ROOM_ID = "chatterai_dm_room_id";

    private final AtomicBoolean isStartupReady = new AtomicBoolean(false);
    private final Handler startupHandler = new Handler(Looper.getMainLooper());
    private final Runnable failsafeHideRunnable = this::hideStartupOverlay;
    private volatile String pendingDmRoomId = "";

    private static String sanitizeRouteToken(String raw) {
        if (raw == null) return "";
        return raw.replaceAll("[^A-Za-z0-9_-]", "");
    }

    private void handleNotificationIntent(Intent intent, boolean dispatchToBridge) {
        if (intent == null) return;
        String cleanDmRoomId = sanitizeRouteToken(intent.getStringExtra(EXTRA_DM_ROOM_ID));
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
        startupHandler.removeCallbacks(failsafeHideRunnable);
        super.onDestroy();
    }
}
