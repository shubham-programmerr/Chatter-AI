package com.chatterai.app;

import android.graphics.Color;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import androidx.activity.OnBackPressedCallback;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;
import java.util.concurrent.atomic.AtomicBoolean;

public class MainActivity extends BridgeActivity {

    private final AtomicBoolean isStartupReady = new AtomicBoolean(false);
    private final Handler startupHandler = new Handler(Looper.getMainLooper());
    private final Runnable failsafeHideRunnable = this::hideStartupOverlay;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        SplashScreen splashScreen = SplashScreen.installSplashScreen(this);
        splashScreen.setKeepOnScreenCondition(() -> !isStartupReady.get());

        registerPlugin(CallAudioPlugin.class);
        registerPlugin(NativeGoogleAuthPlugin.class);
        registerPlugin(AppNavigationPlugin.class);
        super.onCreate(savedInstanceState);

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
