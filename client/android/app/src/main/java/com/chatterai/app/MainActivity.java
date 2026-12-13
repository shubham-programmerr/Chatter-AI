package com.chatterai.app;

import android.graphics.Color;
import android.graphics.Typeface;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.SpannableString;
import android.text.Spanned;
import android.text.style.ForegroundColorSpan;
import android.text.style.StyleSpan;
import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.TextView;
import androidx.activity.OnBackPressedCallback;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    private View startupOverlayView;
    private boolean startupOverlayHidden = false;
    private final Handler startupHandler = new Handler(Looper.getMainLooper());
    private final Runnable slowHintRunnable = () -> {
        if (startupOverlayView != null && !startupOverlayHidden) {
            TextView status = startupOverlayView.findViewById(R.id.native_starter_status);
            if (status != null) {
                status.setText("Waking up server & loading rooms...");
            }
        }
    };
    private final Runnable failsafeHideRunnable = this::hideStartupOverlay;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        SplashScreen splashScreen = SplashScreen.installSplashScreen(this);
        splashScreen.setOnExitAnimationListener((provider) -> provider.remove());

        registerPlugin(CallAudioPlugin.class);
        registerPlugin(NativeGoogleAuthPlugin.class);
        registerPlugin(AppNavigationPlugin.class);
        super.onCreate(savedInstanceState);

        if (bridge != null && bridge.getWebView() != null) {
            bridge.getWebView().setBackgroundColor(Color.WHITE);
        }

        attachStartupOverlay();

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

    private void attachStartupOverlay() {
        View overlay = LayoutInflater.from(this).inflate(R.layout.native_starter_overlay, null);
        TextView brand = overlay.findViewById(R.id.native_starter_brand);
        if (brand != null) {
            SpannableString styled = new SpannableString("ChatterAI");
            styled.setSpan(new ForegroundColorSpan(Color.parseColor("#0F172A")), 0, 7, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
            styled.setSpan(new ForegroundColorSpan(Color.parseColor("#4F46E5")), 7, 9, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
            styled.setSpan(new StyleSpan(Typeface.BOLD_ITALIC), 7, 9, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
            brand.setText(styled);
            brand.setLetterSpacing(-0.03f);
        }

        startupOverlayView = overlay;
        startupOverlayHidden = false;
        addContentView(
            overlay,
            new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        );
        startupHandler.postDelayed(slowHintRunnable, 3500L);
        startupHandler.postDelayed(failsafeHideRunnable, 25000L);
    }

    public void hideStartupOverlay() {
        runOnUiThread(() -> {
            startupHandler.removeCallbacks(slowHintRunnable);
            startupHandler.removeCallbacks(failsafeHideRunnable);
            if (startupOverlayHidden || startupOverlayView == null) {
                return;
            }
            startupOverlayHidden = true;
            View target = startupOverlayView;
            target
                .animate()
                .alpha(0f)
                .setDuration(200L)
                .withEndAction(() -> {
                    ViewGroup parent = (ViewGroup) target.getParent();
                    if (parent != null) {
                        parent.removeView(target);
                    }
                    if (startupOverlayView == target) {
                        startupOverlayView = null;
                    }
                })
                .start();
        });
    }

    @Override
    public void onDestroy() {
        startupHandler.removeCallbacks(slowHintRunnable);
        startupHandler.removeCallbacks(failsafeHideRunnable);
        super.onDestroy();
    }
}
