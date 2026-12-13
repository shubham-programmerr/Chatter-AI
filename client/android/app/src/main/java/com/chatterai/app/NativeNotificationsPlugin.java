package com.chatterai.app;

import android.Manifest;
import android.app.Activity;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.media.RingtoneManager;
import android.media.ToneGenerator;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;
import android.provider.Settings;
import androidx.core.app.ActivityCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.HashSet;
import java.util.Set;

/**
 * Native Android notification and ringtone bridge for DM messages and incoming/outgoing voice calls.
 */
@CapacitorPlugin(
    name = "NativeNotifications",
    permissions = {
        @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
    }
)
public class NativeNotificationsPlugin extends Plugin {

    private static final String DM_CHANNEL_ID = "chatterai_dm_messages";
    private static final String CALL_CHANNEL_ID = "chatterai_dm_calls";
    private static final int CALL_NOTIFICATION_ID = 99001;
    private static final int DM_NOTIFICATION_BASE = 20000;

    private final Object ringLock = new Object();
    private final Set<Integer> activeDmNotificationIds = new HashSet<>();
    private final Handler ringHandler = new Handler(Looper.getMainLooper());

    private MediaPlayer incomingRingPlayer = null;
    private boolean incomingFallbackToneActive = false;
    private ToneGenerator incomingFallbackToneGen = null;
    private ToneGenerator outgoingRingbackToneGen = null;
    private boolean outgoingRingbackActive = false;

    private final Runnable incomingFallbackCycleRunnable = new Runnable() {
        @Override
        public void run() {
            synchronized (ringLock) {
                if (!incomingFallbackToneActive) return;
                if (incomingFallbackToneGen != null) {
                    try {
                        incomingFallbackToneGen.startTone(ToneGenerator.TONE_CDMA_ALERT_CALL_GUARD, 900);
                    } catch (Exception ignored) {
                        // Ignore tone error
                    }
                }
                ringHandler.postDelayed(this, 2000L);
            }
        }
    };

    private final Runnable outgoingRingbackCycleRunnable = new Runnable() {
        @Override
        public void run() {
            synchronized (ringLock) {
                if (!outgoingRingbackActive) return;
                if (outgoingRingbackToneGen != null) {
                    try {
                        outgoingRingbackToneGen.startTone(ToneGenerator.TONE_SUP_RINGTONE, 1100);
                    } catch (Exception ignored) {
                        // Ignore ringback tone error
                    }
                }
                ringHandler.postDelayed(this, 3000L);
            }
        }
    };

    private boolean isPostNotificationsGranted(Context ctx) {
        if (ctx == null) return false;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return true;
        return (
            ActivityCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) ==
            PackageManager.PERMISSION_GRANTED
        );
    }

    private void ensureChannels(Context ctx) {
        if (ctx == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        if (nm.getNotificationChannel(DM_CHANNEL_ID) == null) {
            NotificationChannel dmChannel = new NotificationChannel(
                DM_CHANNEL_ID,
                "Direct Messages",
                NotificationManager.IMPORTANCE_HIGH
            );
            dmChannel.setDescription("Alerts when friends message you in Direct Messages");
            dmChannel.enableLights(true);
            dmChannel.setLightColor(Color.parseColor("#4F46E5"));
            dmChannel.enableVibration(true);
            dmChannel.setVibrationPattern(new long[] { 0L, 180L, 90L, 180L });
            dmChannel.setShowBadge(true);
            Uri soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            if (soundUri != null) {
                dmChannel.setSound(
                    soundUri,
                    new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build()
                );
            }
            nm.createNotificationChannel(dmChannel);
        }

        if (nm.getNotificationChannel(CALL_CHANNEL_ID) == null) {
            NotificationChannel callChannel = new NotificationChannel(
                CALL_CHANNEL_ID,
                "Incoming Voice Calls",
                NotificationManager.IMPORTANCE_HIGH
            );
            callChannel.setDescription("Incoming DM voice call alerts");
            callChannel.enableLights(true);
            callChannel.setLightColor(Color.parseColor("#10B981"));
            callChannel.setSound(null, null);
            callChannel.enableVibration(false);
            callChannel.setShowBadge(false);
            nm.createNotificationChannel(callChannel);
        }
    }

    private PendingIntent createOpenDmPendingIntent(Context ctx, String dmRoomId, String actionName, int requestCode) {
        Intent launchIntent = new Intent(ctx, MainActivity.class);
        launchIntent.setAction(actionName);
        launchIntent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        if (dmRoomId != null && !dmRoomId.trim().isEmpty()) {
            launchIntent.putExtra(MainActivity.EXTRA_DM_ROOM_ID, dmRoomId.trim());
        }
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        return PendingIntent.getActivity(ctx, requestCode, launchIntent, flags);
    }

    private int getDmNotificationId(String dmRoomId) {
        if (dmRoomId == null || dmRoomId.isEmpty()) return DM_NOTIFICATION_BASE;
        return DM_NOTIFICATION_BASE + Math.abs(dmRoomId.hashCode() % 10000);
    }

    private Vibrator getVibrator(Context ctx) {
        if (ctx == null) return null;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            VibratorManager vm = (VibratorManager) ctx.getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
            return vm != null ? vm.getDefaultVibrator() : null;
        }
        return (Vibrator) ctx.getSystemService(Context.VIBRATOR_SERVICE);
    }

    private void startRingVibration(Context ctx) {
        Vibrator vibrator = getVibrator(ctx);
        if (vibrator == null || !vibrator.hasVibrator()) return;
        long[] pattern = new long[] { 0L, 600L, 450L, 600L, 1100L };
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                vibrator.vibrate(VibrationEffect.createWaveform(pattern, 0));
            } else {
                vibrator.vibrate(pattern, 0);
            }
        } catch (Exception ignored) {
            // Ignore restricted vibration error
        }
    }

    private void stopRingVibration(Context ctx) {
        Vibrator vibrator = getVibrator(ctx);
        if (vibrator == null) return;
        try {
            vibrator.cancel();
        } catch (Exception ignored) {
            // Ignore vibrator cancel failure
        }
    }

    private void stopIncomingCallInternal() {
        Context ctx = getContext();
        synchronized (ringLock) {
            incomingFallbackToneActive = false;
            ringHandler.removeCallbacks(incomingFallbackCycleRunnable);

            if (incomingRingPlayer != null) {
                try {
                    if (incomingRingPlayer.isPlaying()) {
                        incomingRingPlayer.stop();
                    }
                } catch (Exception ignored) {
                    // Ignore stop state failure
                }
                try {
                    incomingRingPlayer.release();
                } catch (Exception ignored) {
                    // Ignore release failure
                }
                incomingRingPlayer = null;
            }

            if (incomingFallbackToneGen != null) {
                try {
                    incomingFallbackToneGen.stopTone();
                } catch (Exception ignored) {
                    // Ignore stop error
                }
                try {
                    incomingFallbackToneGen.release();
                } catch (Exception ignored) {
                    // Ignore release error
                }
                incomingFallbackToneGen = null;
            }
        }

        stopRingVibration(ctx);
        if (ctx != null) {
            try {
                NotificationManagerCompat.from(ctx).cancel(CALL_NOTIFICATION_ID);
            } catch (Exception ignored) {
                // Ignore cancel failure
            }
        }
    }

    private void stopOutgoingRingbackInternal() {
        synchronized (ringLock) {
            outgoingRingbackActive = false;
            ringHandler.removeCallbacks(outgoingRingbackCycleRunnable);
            if (outgoingRingbackToneGen != null) {
                try {
                    outgoingRingbackToneGen.stopTone();
                } catch (Exception ignored) {
                    // Ignore stop error
                }
                try {
                    outgoingRingbackToneGen.release();
                } catch (Exception ignored) {
                    // Ignore release error
                }
                outgoingRingbackToneGen = null;
            }
        }
    }

    @PluginMethod
    public void getPermissionStatus(PluginCall call) {
        Context ctx = getContext();
        ensureChannels(ctx);
        boolean granted = isPostNotificationsGranted(ctx);
        JSObject res = new JSObject();
        res.put("granted", granted);
        res.put("state", granted ? "granted" : getPermissionState("notifications").toString());
        call.resolve(res);
    }

    @PluginMethod
    public void requestPermission(PluginCall call) {
        Context ctx = getContext();
        ensureChannels(ctx);
        if (isPostNotificationsGranted(ctx)) {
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
            isPostNotificationsGranted(getContext()) ||
            getPermissionState("notifications") == PermissionState.GRANTED;
        JSObject res = new JSObject();
        res.put("granted", granted);
        res.put("state", granted ? "granted" : getPermissionState("notifications").toString());
        call.resolve(res);
    }

    @PluginMethod
    public void showDmNotification(PluginCall call) {
        Context ctx = getContext();
        if (ctx == null) {
            call.resolve(new JSObject().put("ok", false).put("shown", false));
            return;
        }
        ensureChannels(ctx);
        if (!isPostNotificationsGranted(ctx)) {
            JSObject res = new JSObject();
            res.put("ok", false);
            res.put("shown", false);
            res.put("reason", "permission_denied");
            call.resolve(res);
            return;
        }

        String dmRoomId = call.getString("dmRoomId", "");
        String senderUsername = call.getString("senderUsername", "Direct Message");
        String previewText = call.getString("previewText", "Sent a message");
        String cleanTitle = senderUsername.startsWith("@") ? senderUsername : "@" + senderUsername;

        int notifId = getDmNotificationId(dmRoomId);
        synchronized (activeDmNotificationIds) {
            activeDmNotificationIds.add(notifId);
        }

        PendingIntent tapIntent = createOpenDmPendingIntent(
            ctx,
            dmRoomId,
            "com.chatterai.app.OPEN_DM_" + notifId,
            notifId
        );

        NotificationCompat.Builder builder = new NotificationCompat.Builder(ctx, DM_CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_chatterai)
            .setColor(Color.parseColor("#4F46E5"))
            .setContentTitle(cleanTitle)
            .setContentText(previewText)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(previewText))
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setDefaults(NotificationCompat.DEFAULT_ALL)
            .setAutoCancel(true)
            .setOnlyAlertOnce(false)
            .setContentIntent(tapIntent);

        try {
            NotificationManagerCompat.from(ctx).notify(notifId, builder.build());
            JSObject res = new JSObject();
            res.put("ok", true);
            res.put("shown", true);
            res.put("notificationId", notifId);
            call.resolve(res);
        } catch (SecurityException secErr) {
            JSObject res = new JSObject();
            res.put("ok", false);
            res.put("shown", false);
            res.put("reason", "security_exception");
            call.resolve(res);
        }
    }

    @PluginMethod
    public void clearDmNotifications(PluginCall call) {
        Context ctx = getContext();
        if (ctx != null) {
            NotificationManagerCompat nm = NotificationManagerCompat.from(ctx);
            String dmRoomId = call.getString("dmRoomId", "");
            if (dmRoomId != null && !dmRoomId.trim().isEmpty()) {
                int notifId = getDmNotificationId(dmRoomId.trim());
                nm.cancel(notifId);
                synchronized (activeDmNotificationIds) {
                    activeDmNotificationIds.remove(notifId);
                }
            } else {
                synchronized (activeDmNotificationIds) {
                    for (Integer id : activeDmNotificationIds) {
                        if (id != null) nm.cancel(id);
                    }
                    activeDmNotificationIds.clear();
                }
            }
        }
        call.resolve(new JSObject().put("ok", true));
    }

    @PluginMethod
    public void startIncomingCallRingtone(PluginCall call) {
        Context ctx = getContext();
        if (ctx == null) {
            call.resolve(new JSObject().put("ok", false));
            return;
        }
        ensureChannels(ctx);
        stopIncomingCallInternal();

        boolean soundEnabled = !Boolean.FALSE.equals(call.getBoolean("soundEnabled", true));
        boolean vibrateEnabled = !Boolean.FALSE.equals(call.getBoolean("vibrateEnabled", true));
        boolean showCallNotification = !Boolean.FALSE.equals(call.getBoolean("showCallNotification", true));
        String callerUsername = call.getString("callerUsername", "Friend");
        String dmRoomId = call.getString("dmRoomId", "");
        String cleanCaller = callerUsername.startsWith("@") ? callerUsername : "@" + callerUsername;

        AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
        int ringerMode = am != null ? am.getRingerMode() : AudioManager.RINGER_MODE_NORMAL;

        if (soundEnabled && ringerMode == AudioManager.RINGER_MODE_NORMAL) {
            boolean mediaStarted = false;
            try {
                Uri ringUri = RingtoneManager.getActualDefaultRingtoneUri(ctx, RingtoneManager.TYPE_RINGTONE);
                if (ringUri == null) {
                    ringUri = Settings.System.DEFAULT_RINGTONE_URI;
                }
                if (ringUri == null) {
                    ringUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
                }
                if (ringUri != null) {
                    MediaPlayer mp = new MediaPlayer();
                    mp.setAudioAttributes(
                        new AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                            .build()
                    );
                    mp.setDataSource(ctx, ringUri);
                    mp.setLooping(true);
                    mp.prepare();
                    mp.start();
                    synchronized (ringLock) {
                        incomingRingPlayer = mp;
                    }
                    mediaStarted = true;
                }
            } catch (Exception ignored) {
                mediaStarted = false;
            }

            if (!mediaStarted) {
                try {
                    synchronized (ringLock) {
                        incomingFallbackToneGen = new ToneGenerator(AudioManager.STREAM_RING, 80);
                        incomingFallbackToneActive = true;
                    }
                    ringHandler.post(incomingFallbackCycleRunnable);
                } catch (Exception ignored) {
                    // Ignore fallback ring tone failure
                }
            }
        }

        if (vibrateEnabled && ringerMode != AudioManager.RINGER_MODE_SILENT) {
            startRingVibration(ctx);
        }

        if (showCallNotification && isPostNotificationsGranted(ctx)) {
            PendingIntent tapIntent = createOpenDmPendingIntent(
                ctx,
                dmRoomId,
                "com.chatterai.app.OPEN_CALL",
                CALL_NOTIFICATION_ID
            );
            NotificationCompat.Builder callNotif = new NotificationCompat.Builder(ctx, CALL_CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_chatterai)
                .setColor(Color.parseColor("#10B981"))
                .setContentTitle("Incoming voice call")
                .setContentText(cleanCaller + " is calling...")
                .setCategory(NotificationCompat.CATEGORY_CALL)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setOngoing(true)
                .setAutoCancel(true)
                .setSound(null)
                .setContentIntent(tapIntent);
            try {
                NotificationManagerCompat.from(ctx).notify(CALL_NOTIFICATION_ID, callNotif.build());
            } catch (SecurityException ignored) {
                // Ignore if notification permission revoked mid-session
            }
        }

        call.resolve(new JSObject().put("ok", true));
    }

    @PluginMethod
    public void stopIncomingCallRingtone(PluginCall call) {
        stopIncomingCallInternal();
        call.resolve(new JSObject().put("ok", true));
    }

    @PluginMethod
    public void startOutgoingRingback(PluginCall call) {
        stopOutgoingRingbackInternal();
        boolean soundEnabled = !Boolean.FALSE.equals(call.getBoolean("soundEnabled", true));
        if (!soundEnabled) {
            call.resolve(new JSObject().put("ok", true).put("muted", true));
            return;
        }
        try {
            synchronized (ringLock) {
                outgoingRingbackToneGen = new ToneGenerator(AudioManager.STREAM_VOICE_CALL, 65);
                outgoingRingbackActive = true;
            }
            ringHandler.post(outgoingRingbackCycleRunnable);
            call.resolve(new JSObject().put("ok", true));
        } catch (Exception err) {
            call.resolve(new JSObject().put("ok", false));
        }
    }

    @PluginMethod
    public void stopOutgoingRingback(PluginCall call) {
        stopOutgoingRingbackInternal();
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

    @Override
    protected void handleOnDestroy() {
        stopIncomingCallInternal();
        stopOutgoingRingbackInternal();
        super.handleOnDestroy();
    }
}
