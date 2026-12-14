package com.chatterai.app;

import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.WindowManager;
import android.widget.ImageButton;
import android.widget.TextView;
import androidx.activity.OnBackPressedCallback;
import androidx.appcompat.app.AppCompatActivity;
import java.lang.ref.WeakReference;

/**
 * Lightweight native lock-screen incoming call screen shown ONLY when a call arrives while the
 * device screen is locked or off. Declining closes cleanly without opening MainActivity; accepting
 * stops the ringtone and launches MainActivity directly into the call connection flow.
 */
public class IncomingCallActivity extends AppCompatActivity {

    private static final Object INSTANCE_LOCK = new Object();
    private static final Handler MAIN_HANDLER = new Handler(Looper.getMainLooper());
    private static WeakReference<IncomingCallActivity> activeInstance = new WeakReference<>(null);

    private String currentCallId = "";
    private String currentDmRoomId = "";
    private String currentCallerUsername = "Friend";

    public static void dismissIfActive(String callIdOrEmpty) {
        final String targetCallId = callIdOrEmpty != null ? callIdOrEmpty.trim() : "";
        MAIN_HANDLER.post(() -> {
            IncomingCallActivity inst;
            synchronized (INSTANCE_LOCK) {
                inst = activeInstance.get();
            }
            if (inst == null || inst.isFinishing() || inst.isDestroyed()) return;
            if (targetCallId.isEmpty() || inst.currentCallId.isEmpty() || targetCallId.equals(inst.currentCallId)) {
                inst.finishCallScreenSilently();
            }
        });
    }

    private void enableLockScreenVisibility() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        } else {
            @SuppressWarnings("deprecation")
            int flags =
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED |
                WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON;
            getWindow().addFlags(flags);
        }
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }

    private boolean bindIntentData(Intent intent) {
        if (intent == null) return false;
        String callId = intent.getStringExtra(MainActivity.EXTRA_CALL_ID);
        String cleanCallId = callId != null ? callId.trim() : "";
        if (cleanCallId.isEmpty() || CallAlertManager.isCallEnded(cleanCallId)) {
            return false;
        }
        String dmRoomId = intent.getStringExtra(MainActivity.EXTRA_DM_ROOM_ID);
        String caller = intent.getStringExtra(MainActivity.EXTRA_CALLER_USERNAME);

        currentCallId = cleanCallId;
        currentDmRoomId = dmRoomId != null ? dmRoomId.trim() : "";
        currentCallerUsername = caller != null && !caller.trim().isEmpty() ? caller.trim() : "Friend";

        String cleanDisplay = currentCallerUsername.startsWith("@")
            ? currentCallerUsername
            : "@" + currentCallerUsername;
        TextView tvCallerName = findViewById(R.id.tvCallerName);
        if (tvCallerName != null) {
            tvCallerName.setText(cleanDisplay);
        }
        return true;
    }

    private void finishCallScreenSilently() {
        if (isFinishing() || isDestroyed()) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            finishAndRemoveTask();
        } else {
            finish();
        }
        overridePendingTransition(0, 0);
    }

    private void handleDecline() {
        String callIdSnapshot = currentCallId;
        CallActionReceiver.performDecline(this, callIdSnapshot);
        finishCallScreenSilently();
    }

    private void handleAccept() {
        String callIdSnapshot = currentCallId;
        String dmRoomSnapshot = currentDmRoomId;
        String callerSnapshot = currentCallerUsername;

        CallAlertManager.stopIncomingCallAlert(this, callIdSnapshot, true);

        Intent acceptIntent = new Intent(this, MainActivity.class);
        acceptIntent.setAction("com.chatterai.app.ACCEPT_CALL");
        acceptIntent.setData(Uri.parse("chatterai://call/accept/" + Uri.encode(callIdSnapshot)));
        acceptIntent.addFlags(
            Intent.FLAG_ACTIVITY_NEW_TASK |
            Intent.FLAG_ACTIVITY_SINGLE_TOP |
            Intent.FLAG_ACTIVITY_CLEAR_TOP
        );
        acceptIntent.putExtra(MainActivity.EXTRA_CALL_ID, callIdSnapshot);
        acceptIntent.putExtra(MainActivity.EXTRA_DM_ROOM_ID, dmRoomSnapshot);
        acceptIntent.putExtra(MainActivity.EXTRA_CALL_ACTION, "accept");
        acceptIntent.putExtra(MainActivity.EXTRA_CALLER_USERNAME, callerSnapshot);
        startActivity(acceptIntent);

        finishCallScreenSilently();
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        enableLockScreenVisibility();
        setContentView(R.layout.activity_incoming_call);

        synchronized (INSTANCE_LOCK) {
            activeInstance = new WeakReference<>(this);
        }

        if (!bindIntentData(getIntent())) {
            finishCallScreenSilently();
            return;
        }

        ImageButton btnDecline = findViewById(R.id.btnDeclineCall);
        ImageButton btnAccept = findViewById(R.id.btnAcceptCall);
        if (btnDecline != null) {
            btnDecline.setOnClickListener(v -> handleDecline());
        }
        if (btnAccept != null) {
            btnAccept.setOnClickListener(v -> handleAccept());
        }

        getOnBackPressedDispatcher().addCallback(
            this,
            new OnBackPressedCallback(true) {
                @Override
                public void handleOnBackPressed() {
                    moveTaskToBack(true);
                }
            }
        );
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (!bindIntentData(intent)) {
            finishCallScreenSilently();
        }
    }

    @Override
    protected void onDestroy() {
        synchronized (INSTANCE_LOCK) {
            if (activeInstance.get() == this) {
                activeInstance = new WeakReference<>(null);
            }
        }
        super.onDestroy();
    }
}
