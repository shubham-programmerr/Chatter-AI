package com.chatterai.app;

import android.Manifest;
import android.app.KeyguardManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.AssetFileDescriptor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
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
import android.os.PowerManager;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;
import android.provider.Settings;
import android.widget.RemoteViews;
import androidx.annotation.LayoutRes;
import androidx.annotation.RawRes;
import androidx.core.app.ActivityCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.Map;
import java.util.Set;
import org.json.JSONObject;

/**
 * Shared native Android alert coordinator for notifications, incoming ringtones, and outgoing ringback
 * across both the live Capacitor WebView and the closed-app background service.
 */
public final class CallAlertManager {

    public static final String BG_SERVICE_CHANNEL_ID = "chatterai_bg_service";
    public static final String DM_CHANNEL_ID = "chatterai_dm_messages";
    public static final String CALL_CHANNEL_ID = "chatterai_dm_calls";
    public static final int BG_SERVICE_NOTIFICATION_ID = 99000;
    public static final int CALL_NOTIFICATION_ID = 99001;
    public static final long DEFAULT_RING_TIMEOUT_MS = 30000L;
    private static final int DM_NOTIFICATION_BASE = 20000;
    private static final long DM_DEDUP_WINDOW_MS = 10000L;
    private static final long ENDED_CALL_TTL_MS = 90000L;

    private static final Object RING_LOCK = new Object();
    private static final Object DEDUP_LOCK = new Object();
    private static final Set<Integer> ACTIVE_DM_NOTIFICATION_IDS = new HashSet<>();
    private static final Map<String, Long> RECENT_DM_KEYS = new HashMap<>();
    private static final Map<String, Long> ENDED_CALL_IDS = new HashMap<>();
    private static final Handler HANDLER = new Handler(Looper.getMainLooper());

    private static MediaPlayer incomingRingPlayer = null;
    private static final Set<MediaPlayer> ACTIVE_RING_PLAYERS = new HashSet<>();
    private static MediaPlayer outgoingRingbackPlayer = null;
    private static final Set<MediaPlayer> ACTIVE_RINGBACK_PLAYERS = new HashSet<>();
    private static boolean incomingFallbackToneActive = false;
    private static ToneGenerator incomingFallbackToneGen = null;
    private static ToneGenerator outgoingRingbackToneGen = null;
    private static boolean outgoingRingbackActive = false;
    private static long outgoingRingbackSessionId = 0L;
    private static String activeRingingCallId = "";
    private static boolean incomingRingingNow = false;
    private static long currentRingSessionId = 0L;
    private static Runnable autoStopRingRunnable = null;
    private static Bitmap cachedAppLogoBitmap = null;

    private static Bitmap getAppLogoBitmap(Context ctx) {
        if (cachedAppLogoBitmap != null) return cachedAppLogoBitmap;
        if (ctx == null) return null;
        try {
            Bitmap decoded = BitmapFactory.decodeResource(ctx.getResources(), R.drawable.chatterai_badge);
            if (decoded != null) {
                cachedAppLogoBitmap = Bitmap.createScaledBitmap(decoded, 128, 128, true);
                if (cachedAppLogoBitmap != decoded) {
                    decoded.recycle();
                }
            }
        } catch (Throwable ignored) {
            // Fall back cleanly if large icon cannot be decoded
        }
        return cachedAppLogoBitmap;
    }

    private static final Runnable INCOMING_FALLBACK_RUNNABLE = new Runnable() {
        @Override
        public void run() {
            synchronized (RING_LOCK) {
                if (!incomingFallbackToneActive) return;
                if (incomingFallbackToneGen != null) {
                    try {
                        incomingFallbackToneGen.startTone(ToneGenerator.TONE_CDMA_ALERT_CALL_GUARD, 900);
                    } catch (Exception ignored) {
                        // Ignore tone error
                    }
                }
                HANDLER.postDelayed(this, 2000L);
            }
        }
    };

    private static final Runnable OUTGOING_RINGBACK_RUNNABLE = new Runnable() {
        @Override
        public void run() {
            synchronized (RING_LOCK) {
                if (!outgoingRingbackActive) return;
                if (outgoingRingbackToneGen != null) {
                    try {
                        outgoingRingbackToneGen.startTone(ToneGenerator.TONE_SUP_RINGTONE, 1100);
                    } catch (Exception ignored) {
                        // Ignore ringback tone error
                    }
                }
                HANDLER.postDelayed(this, 3000L);
            }
        }
    };

    private CallAlertManager() {}

    public static boolean isPostNotificationsGranted(Context ctx) {
        if (ctx == null) return false;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return true;
        return (
            ActivityCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) ==
            PackageManager.PERMISSION_GRANTED
        );
    }

    public static boolean areNotificationsEnabledForChannel(Context ctx, String channelId) {
        if (!isPostNotificationsGranted(ctx)) return false;
        try {
            NotificationManagerCompat nmc = NotificationManagerCompat.from(ctx);
            if (!nmc.areNotificationsEnabled()) {
                return false;
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && channelId != null && !channelId.isEmpty()) {
                NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null) {
                    NotificationChannel ch = nm.getNotificationChannel(channelId);
                    if (ch != null && ch.getImportance() == NotificationManager.IMPORTANCE_NONE) {
                        return false;
                    }
                }
            }
        } catch (Throwable ignored) {
            // Ignore inspection edge failures if basic permission is granted
        }
        return true;
    }

    public static boolean areCallNotificationsAllowed(Context ctx) {
        return areNotificationsEnabledForChannel(ctx, CALL_CHANNEL_ID);
    }

    public static boolean isDeviceLockedOrAsleep(Context ctx) {
        if (ctx == null) return false;
        try {
            PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
            if (pm != null && !pm.isInteractive()) {
                return true;
            }
            KeyguardManager km = (KeyguardManager) ctx.getSystemService(Context.KEYGUARD_SERVICE);
            if (km != null && km.isKeyguardLocked()) {
                return true;
            }
        } catch (Throwable ignored) {
            // Fall back to unlocked notification banner behavior
        }
        return false;
    }

    public static void clearBackgroundServiceNotification(Context ctx) {
        if (ctx == null) return;
        Context appCtx = ctx.getApplicationContext();
        try {
            NotificationManagerCompat.from(appCtx).cancel(BG_SERVICE_NOTIFICATION_ID);
        } catch (Throwable ignored) {
            // Ignore notification cancel failure
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                NotificationManager nm = (NotificationManager) appCtx.getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null && nm.getNotificationChannel(BG_SERVICE_CHANNEL_ID) != null) {
                    nm.deleteNotificationChannel(BG_SERVICE_CHANNEL_ID);
                }
            } catch (Throwable ignored) {
                // Ignore channel delete failure
            }
        }
    }

    public static void ensureChannels(Context ctx) {
        if (ctx == null) return;
        clearBackgroundServiceNotification(ctx);
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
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

    public static Notification buildBackgroundServiceNotification(Context ctx) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null && nm.getNotificationChannel(BG_SERVICE_CHANNEL_ID) == null) {
                NotificationChannel bgChannel = new NotificationChannel(
                    BG_SERVICE_CHANNEL_ID,
                    "Background Call & DM Connection",
                    NotificationManager.IMPORTANCE_MIN
                );
                bgChannel.setDescription("Transient channel used only while stopping legacy background service");
                bgChannel.setSound(null, null);
                bgChannel.enableVibration(false);
                bgChannel.setShowBadge(false);
                nm.createNotificationChannel(bgChannel);
            }
        }
        Intent launchIntent = new Intent(ctx, MainActivity.class);
        launchIntent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent tapIntent = PendingIntent.getActivity(ctx, BG_SERVICE_NOTIFICATION_ID, launchIntent, flags);

        return new NotificationCompat.Builder(ctx, BG_SERVICE_CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_chatterai)
            .setLargeIcon(getAppLogoBitmap(ctx))
            .setColor(Color.parseColor("#4F46E5"))
            .setContentTitle("ChatterAI")
            .setContentText("Ready for calls & messages")
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .setOngoing(true)
            .setSilent(true)
            .setShowWhen(false)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setContentIntent(tapIntent)
            .build();
    }

    private static int getDmNotificationId(String dmRoomId) {
        if (dmRoomId == null || dmRoomId.isEmpty()) return DM_NOTIFICATION_BASE;
        return DM_NOTIFICATION_BASE + Math.abs(dmRoomId.hashCode() % 10000);
    }

    private static PendingIntent createOpenDmPendingIntent(Context ctx, String dmRoomId, String actionName, int requestCode) {
        Intent launchIntent = new Intent(ctx, MainActivity.class);
        launchIntent.setAction(actionName);
        launchIntent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        if (dmRoomId != null && !dmRoomId.trim().isEmpty()) {
            String cleanRoomId = dmRoomId.trim();
            launchIntent.setData(Uri.parse("chatterai://dm/" + Uri.encode(cleanRoomId)));
            launchIntent.putExtra(MainActivity.EXTRA_DM_ROOM_ID, cleanRoomId);
        }
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        return PendingIntent.getActivity(ctx, requestCode, launchIntent, flags);
    }

    private static boolean shouldDispatchDmDedup(String dedupKey) {
        if (dedupKey == null || dedupKey.trim().isEmpty()) return true;
        long now = System.currentTimeMillis();
        synchronized (DEDUP_LOCK) {
            Iterator<Map.Entry<String, Long>> it = RECENT_DM_KEYS.entrySet().iterator();
            while (it.hasNext()) {
                Map.Entry<String, Long> entry = it.next();
                if (now - entry.getValue() > DM_DEDUP_WINDOW_MS) {
                    it.remove();
                }
            }
            Long prevTs = RECENT_DM_KEYS.get(dedupKey);
            if (prevTs != null && now - prevTs <= DM_DEDUP_WINDOW_MS) {
                return false;
            }
            RECENT_DM_KEYS.put(dedupKey, now);
            return true;
        }
    }

    public static boolean showDmNotification(
        Context ctx,
        String dmRoomId,
        String senderUsername,
        String previewText,
        String dedupKey
    ) {
        if (ctx == null) return false;
        ensureChannels(ctx);
        if (!areNotificationsEnabledForChannel(ctx, DM_CHANNEL_ID)) return false;
        if (!shouldDispatchDmDedup(dedupKey)) return false;

        String safeRoom = dmRoomId != null ? dmRoomId.trim() : "";
        String safeSender = senderUsername != null && !senderUsername.trim().isEmpty()
            ? senderUsername.trim()
            : "Direct Message";
        String cleanTitle = safeSender.startsWith("@") ? safeSender : "@" + safeSender;
        String safePreview = previewText != null && !previewText.trim().isEmpty() ? previewText : "Sent a message";

        int notifId = getDmNotificationId(safeRoom);
        synchronized (ACTIVE_DM_NOTIFICATION_IDS) {
            ACTIVE_DM_NOTIFICATION_IDS.add(notifId);
        }

        PendingIntent tapIntent = createOpenDmPendingIntent(
            ctx,
            safeRoom,
            "com.chatterai.app.OPEN_DM_" + notifId,
            notifId
        );

        NotificationCompat.Builder builder = new NotificationCompat.Builder(ctx, DM_CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_chatterai)
            .setLargeIcon(getAppLogoBitmap(ctx))
            .setColor(Color.parseColor("#4F46E5"))
            .setContentTitle(cleanTitle)
            .setContentText(safePreview)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(safePreview))
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setDefaults(NotificationCompat.DEFAULT_ALL)
            .setAutoCancel(true)
            .setOnlyAlertOnce(false)
            .setContentIntent(tapIntent);

        try {
            NotificationManagerCompat.from(ctx).notify(notifId, builder.build());
            return true;
        } catch (SecurityException ignored) {
            return false;
        }
    }

    public static void clearDmNotifications(Context ctx, String dmRoomId) {
        if (ctx == null) return;
        NotificationManagerCompat nm = NotificationManagerCompat.from(ctx);
        if (dmRoomId != null && !dmRoomId.trim().isEmpty()) {
            int notifId = getDmNotificationId(dmRoomId.trim());
            nm.cancel(notifId);
            synchronized (ACTIVE_DM_NOTIFICATION_IDS) {
                ACTIVE_DM_NOTIFICATION_IDS.remove(notifId);
            }
        } else {
            synchronized (ACTIVE_DM_NOTIFICATION_IDS) {
                for (Integer id : ACTIVE_DM_NOTIFICATION_IDS) {
                    if (id != null) nm.cancel(id);
                }
                ACTIVE_DM_NOTIFICATION_IDS.clear();
            }
        }
    }

    private static Vibrator getVibrator(Context ctx) {
        if (ctx == null) return null;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            VibratorManager vm = (VibratorManager) ctx.getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
            return vm != null ? vm.getDefaultVibrator() : null;
        }
        return (Vibrator) ctx.getSystemService(Context.VIBRATOR_SERVICE);
    }

    private static void startRingVibration(Context ctx) {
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

    private static void stopRingVibration(Context ctx) {
        Vibrator vibrator = getVibrator(ctx);
        if (vibrator == null) return;
        try {
            vibrator.cancel();
        } catch (Exception ignored) {
            // Ignore vibrator cancel failure
        }
    }

    private static void pruneEndedCallsLocked(long now) {
        Iterator<Map.Entry<String, Long>> it = ENDED_CALL_IDS.entrySet().iterator();
        while (it.hasNext()) {
            Map.Entry<String, Long> entry = it.next();
            if (now - entry.getValue() > ENDED_CALL_TTL_MS) {
                it.remove();
            }
        }
    }

    private static void stopRingAudioLocked(Context ctx) {
        currentRingSessionId += 1L;
        incomingFallbackToneActive = false;
        incomingRingingNow = false;
        activeRingingCallId = "";
        HANDLER.removeCallbacks(INCOMING_FALLBACK_RUNNABLE);
        if (autoStopRingRunnable != null) {
            HANDLER.removeCallbacks(autoStopRingRunnable);
            autoStopRingRunnable = null;
        }

        if (incomingRingPlayer != null) {
            ACTIVE_RING_PLAYERS.add(incomingRingPlayer);
            incomingRingPlayer = null;
        }
        stopAndReleasePlayersLocked(ACTIVE_RING_PLAYERS);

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

        stopRingVibration(ctx);
    }

    private static void stopAndReleasePlayersLocked(Set<MediaPlayer> pool) {
        if (pool == null || pool.isEmpty()) return;
        for (MediaPlayer player : new HashSet<>(pool)) {
            if (player == null) continue;
            try {
                if (player.isPlaying()) {
                    player.stop();
                }
            } catch (Exception ignored) {
                // Ignore stop failure
            }
            try {
                player.release();
            } catch (Exception ignored) {
                // Ignore release failure
            }
        }
        pool.clear();
    }

    private static MediaPlayer prepareLoopingRawPlayer(
        Context ctx,
        @RawRes int rawResId,
        int usage,
        int contentType
    ) {
        if (ctx == null) return null;
        AssetFileDescriptor afd = null;
        MediaPlayer mp = new MediaPlayer();
        try {
            afd = ctx.getResources().openRawResourceFd(rawResId);
            if (afd == null) {
                mp.release();
                return null;
            }
            mp.setAudioAttributes(
                new AudioAttributes.Builder()
                    .setUsage(usage)
                    .setContentType(contentType)
                    .build()
            );
            mp.setDataSource(afd.getFileDescriptor(), afd.getStartOffset(), afd.getLength());
            mp.setLooping(true);
            mp.prepare();
            return mp;
        } catch (Exception ignored) {
            try {
                mp.release();
            } catch (Exception ignoredRelease) {
                // Ignore release failure
            }
            return null;
        } finally {
            if (afd != null) {
                try {
                    afd.close();
                } catch (Exception ignoredClose) {
                    // Ignore descriptor close failure
                }
            }
        }
    }

    public static void showIncomingCallAlert(
        Context ctx,
        String callId,
        String callerUsername,
        String dmRoomId,
        boolean soundEnabled,
        boolean vibrateEnabled,
        boolean showCallNotification
    ) {
        showIncomingCallAlert(
            ctx,
            callId,
            callerUsername,
            dmRoomId,
            soundEnabled,
            vibrateEnabled,
            showCallNotification,
            DEFAULT_RING_TIMEOUT_MS,
            false
        );
    }

    public static void showIncomingCallAlert(
        Context ctx,
        String callId,
        String callerUsername,
        String dmRoomId,
        boolean soundEnabled,
        boolean vibrateEnabled,
        boolean showCallNotification,
        long ringTimeoutMs,
        boolean mutedNotifications
    ) {
        if (ctx == null) return;
        ensureChannels(ctx);

        final Context appCtx = ctx.getApplicationContext();
        String safeCallId = callId != null ? callId.trim() : "";
        String safeRoomId = dmRoomId != null ? dmRoomId.trim() : "";
        String safeCaller = callerUsername != null && !callerUsername.trim().isEmpty()
            ? callerUsername.trim()
            : "Friend";
        String cleanCaller = safeCaller.startsWith("@") ? safeCaller : "@" + safeCaller;
        long boundedRingMs = (ringTimeoutMs >= 500L && ringTimeoutMs <= 65000L)
            ? ringTimeoutMs
            : DEFAULT_RING_TIMEOUT_MS;
        long clampedTimeoutMs = boundedRingMs + 1000L;

        final boolean lockedOrAsleep = isDeviceLockedOrAsleep(ctx);
        final boolean uiShowingUnlocked =
            ChatterSessionStore.isAppForeground() &&
            ChatterSessionStore.isUiSocketConnected() &&
            !lockedOrAsleep;
        final boolean notificationsAllowed = !mutedNotifications && areCallNotificationsAllowed(appCtx);
        final boolean shouldShowBanner = showCallNotification && !uiShowingUnlocked && notificationsAllowed;
        final boolean shouldAlertAudioOrVibe = uiShowingUnlocked || notificationsAllowed;

        if (!uiShowingUnlocked && !notificationsAllowed) {
            return;
        }

        final long sessionId;
        synchronized (RING_LOCK) {
            long now = System.currentTimeMillis();
            pruneEndedCallsLocked(now);
            if (!safeCallId.isEmpty() && ENDED_CALL_IDS.containsKey(safeCallId)) {
                return;
            }
            if (!safeCallId.isEmpty() && safeCallId.equals(activeRingingCallId) && incomingRingingNow) {
                return;
            }
            stopRingAudioLocked(ctx);
            sessionId = ++currentRingSessionId;
            activeRingingCallId = safeCallId;
            incomingRingingNow = true;
            autoStopRingRunnable = () -> {
                synchronized (RING_LOCK) {
                    if (
                        !incomingRingingNow ||
                        currentRingSessionId != sessionId ||
                        (!safeCallId.isEmpty() && !safeCallId.equals(activeRingingCallId))
                    ) {
                        return;
                    }
                }
                stopIncomingCallAlert(appCtx, safeCallId);
                boolean uiActiveForeground =
                    ChatterSessionStore.isAppForeground() && ChatterSessionStore.isUiSocketConnected();
                if (!mutedNotifications && areNotificationsEnabledForChannel(appCtx, DM_CHANNEL_ID) && !uiActiveForeground && !safeRoomId.isEmpty()) {
                    showDmNotification(
                        appCtx,
                        safeRoomId,
                        safeCaller,
                        "📵 Missed voice call",
                        safeRoomId + ":missed:" + safeCallId
                    );
                }
            };
            HANDLER.postDelayed(autoStopRingRunnable, clampedTimeoutMs);
        }

        if (lockedOrAsleep && notificationsAllowed) {
            try {
                PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    @SuppressWarnings("deprecation")
                    PowerManager.WakeLock wakeLock = pm.newWakeLock(
                        PowerManager.FULL_WAKE_LOCK | PowerManager.ACQUIRE_CAUSES_WAKEUP | PowerManager.ON_AFTER_RELEASE,
                        "chatterai:IncomingCallWake"
                    );
                    wakeLock.acquire(5000L);
                }
            } catch (Throwable ignored) {
                // Best-effort screen/CPU wake on restricted OEM devices
            }
        }

        AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
        int ringerMode = am != null ? am.getRingerMode() : AudioManager.RINGER_MODE_NORMAL;

        if (shouldAlertAudioOrVibe && soundEnabled && ringerMode == AudioManager.RINGER_MODE_NORMAL) {
            boolean mediaStarted = false;
            boolean sessionCancelled = false;

            // Play custom ChatterAI signature ringtone first; fall back to device/tone defaults only on error
            MediaPlayer customRingMp = prepareLoopingRawPlayer(
                appCtx,
                R.raw.chatterai_ringtone,
                AudioAttributes.USAGE_NOTIFICATION_RINGTONE,
                AudioAttributes.CONTENT_TYPE_SONIFICATION
            );
            if (customRingMp != null) {
                synchronized (RING_LOCK) {
                    if (
                        incomingRingingNow &&
                        currentRingSessionId == sessionId &&
                        safeCallId.equals(activeRingingCallId)
                    ) {
                        ACTIVE_RING_PLAYERS.add(customRingMp);
                        incomingRingPlayer = customRingMp;
                        customRingMp.start();
                        mediaStarted = true;
                    } else {
                        sessionCancelled = true;
                        try {
                            customRingMp.release();
                        } catch (Exception ignoredRelease) {
                            // Ignore release failure
                        }
                    }
                }
            }

            if (!mediaStarted && !sessionCancelled) {
                try {
                    java.util.List<Uri> candidateUris = new java.util.ArrayList<>();
                    Uri actualRing = RingtoneManager.getActualDefaultRingtoneUri(ctx, RingtoneManager.TYPE_RINGTONE);
                    if (actualRing != null) candidateUris.add(actualRing);
                    if (Settings.System.DEFAULT_RINGTONE_URI != null && !candidateUris.contains(Settings.System.DEFAULT_RINGTONE_URI)) {
                        candidateUris.add(Settings.System.DEFAULT_RINGTONE_URI);
                    }
                    Uri fallbackNotif = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
                    if (fallbackNotif != null && !candidateUris.contains(fallbackNotif)) {
                        candidateUris.add(fallbackNotif);
                    }

                    for (Uri ringUri : candidateUris) {
                        if (ringUri == null) continue;
                        MediaPlayer mp = new MediaPlayer();
                        try {
                            mp.setAudioAttributes(
                                new AudioAttributes.Builder()
                                    .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                                    .build()
                            );
                            mp.setDataSource(ctx, ringUri);
                            mp.setLooping(true);
                            mp.prepare();
                            synchronized (RING_LOCK) {
                                if (
                                    incomingRingingNow &&
                                    currentRingSessionId == sessionId &&
                                    safeCallId.equals(activeRingingCallId)
                                ) {
                                    ACTIVE_RING_PLAYERS.add(mp);
                                    incomingRingPlayer = mp;
                                    mp.start();
                                    mediaStarted = true;
                                } else {
                                    sessionCancelled = true;
                                    try {
                                        mp.release();
                                    } catch (Exception ignoredRelease) {
                                        // Ignore release failure
                                    }
                                }
                            }
                            if (mediaStarted || sessionCancelled) {
                                break;
                            }
                        } catch (Exception playerErr) {
                            synchronized (RING_LOCK) {
                                ACTIVE_RING_PLAYERS.remove(mp);
                                if (incomingRingPlayer == mp) {
                                    incomingRingPlayer = null;
                                }
                            }
                            try {
                                mp.release();
                            } catch (Exception ignoredRelease) {
                                // Ignore release failure
                            }
                            mediaStarted = false;
                        }
                    }
                } catch (Exception ignored) {
                    mediaStarted = false;
                }
            }

            if (!mediaStarted && !sessionCancelled) {
                try {
                    synchronized (RING_LOCK) {
                        if (
                            incomingRingingNow &&
                            currentRingSessionId == sessionId &&
                            safeCallId.equals(activeRingingCallId)
                        ) {
                            incomingFallbackToneGen = new ToneGenerator(AudioManager.STREAM_RING, 80);
                            incomingFallbackToneActive = true;
                            HANDLER.post(INCOMING_FALLBACK_RUNNABLE);
                        }
                    }
                } catch (Exception ignored) {
                    // Ignore fallback ring tone failure
                }
            }
        }

        if (shouldAlertAudioOrVibe && vibrateEnabled && ringerMode != AudioManager.RINGER_MODE_SILENT) {
            synchronized (RING_LOCK) {
                if (
                    incomingRingingNow &&
                    currentRingSessionId == sessionId &&
                    safeCallId.equals(activeRingingCallId)
                ) {
                    startRingVibration(ctx);
                }
            }
        }

        boolean stillActiveForNotification;
        synchronized (RING_LOCK) {
            stillActiveForNotification =
                incomingRingingNow &&
                currentRingSessionId == sessionId &&
                safeCallId.equals(activeRingingCallId);
        }

        if (stillActiveForNotification && shouldShowBanner) {
            int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                piFlags |= PendingIntent.FLAG_IMMUTABLE;
            }

            String encodedCallToken = Uri.encode(safeCallId);
            Intent openIntent = new Intent(ctx, MainActivity.class);
            openIntent.setAction("com.chatterai.app.OPEN_CALL");
            openIntent.setData(Uri.parse("chatterai://call/open/" + encodedCallToken));
            openIntent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_NEW_TASK);
            openIntent.putExtra(MainActivity.EXTRA_DM_ROOM_ID, safeRoomId);
            openIntent.putExtra(MainActivity.EXTRA_CALL_ID, safeCallId);
            openIntent.putExtra(MainActivity.EXTRA_CALL_ACTION, "open");
            openIntent.putExtra(MainActivity.EXTRA_CALLER_USERNAME, safeCaller);
            PendingIntent openPending = PendingIntent.getActivity(ctx, CALL_NOTIFICATION_ID, openIntent, piFlags);

            Intent lockScreenIntent = new Intent(ctx, IncomingCallActivity.class);
            lockScreenIntent.setAction("com.chatterai.app.LOCKSCREEN_CALL");
            lockScreenIntent.setData(Uri.parse("chatterai://call/screen/" + encodedCallToken));
            lockScreenIntent.addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK |
                Intent.FLAG_ACTIVITY_NO_USER_ACTION |
                Intent.FLAG_ACTIVITY_SINGLE_TOP |
                Intent.FLAG_ACTIVITY_CLEAR_TOP
            );
            lockScreenIntent.putExtra(MainActivity.EXTRA_DM_ROOM_ID, safeRoomId);
            lockScreenIntent.putExtra(MainActivity.EXTRA_CALL_ID, safeCallId);
            lockScreenIntent.putExtra(MainActivity.EXTRA_CALLER_USERNAME, safeCaller);
            PendingIntent lockScreenPending = PendingIntent.getActivity(ctx, CALL_NOTIFICATION_ID + 3, lockScreenIntent, piFlags);

            Intent acceptIntent = new Intent(ctx, MainActivity.class);
            acceptIntent.setAction("com.chatterai.app.ACCEPT_CALL");
            acceptIntent.setData(Uri.parse("chatterai://call/accept/" + encodedCallToken));
            acceptIntent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_NEW_TASK);
            acceptIntent.putExtra(MainActivity.EXTRA_DM_ROOM_ID, safeRoomId);
            acceptIntent.putExtra(MainActivity.EXTRA_CALL_ID, safeCallId);
            acceptIntent.putExtra(MainActivity.EXTRA_CALL_ACTION, "accept");
            acceptIntent.putExtra(MainActivity.EXTRA_CALLER_USERNAME, safeCaller);
            PendingIntent acceptPending = PendingIntent.getActivity(ctx, CALL_NOTIFICATION_ID + 1, acceptIntent, piFlags);

            Intent declineIntent = new Intent(ctx, CallActionReceiver.class);
            declineIntent.setAction(CallActionReceiver.ACTION_DECLINE_CALL);
            declineIntent.setData(Uri.parse("chatterai://call/decline/" + encodedCallToken));
            declineIntent.putExtra(MainActivity.EXTRA_CALL_ID, safeCallId);
            PendingIntent declinePending = PendingIntent.getBroadcast(ctx, CALL_NOTIFICATION_ID + 2, declineIntent, piFlags);

            NotificationCompat.Builder callNotif = buildIncomingCallNotification(
                ctx,
                cleanCaller,
                lockedOrAsleep,
                openPending,
                lockScreenPending,
                acceptPending,
                declinePending
            );

            try {
                NotificationManagerCompat.from(ctx).notify(CALL_NOTIFICATION_ID, callNotif.build());
            } catch (SecurityException ignored) {
                // Ignore if notification permission revoked mid-session
            }
        }
    }

    private static RemoteViews buildCallNotificationRemoteViews(
        Context ctx,
        @LayoutRes int layoutResId,
        String callerSubtitle,
        PendingIntent declinePending,
        PendingIntent acceptPending
    ) {
        RemoteViews views = new RemoteViews(ctx.getPackageName(), layoutResId);
        views.setTextViewText(R.id.tvNotifCallTitle, "Incoming voice call");
        views.setTextViewText(R.id.tvNotifCallCaller, callerSubtitle);
        views.setOnClickPendingIntent(R.id.btnNotifDecline, declinePending);
        views.setOnClickPendingIntent(R.id.btnNotifAccept, acceptPending);
        return views;
    }

    private static NotificationCompat.Builder buildIncomingCallNotification(
        Context ctx,
        String cleanCaller,
        boolean lockedOrAsleep,
        PendingIntent openPending,
        PendingIntent lockScreenPending,
        PendingIntent acceptPending,
        PendingIntent declinePending
    ) {
        String callerSubtitle = cleanCaller + " is calling...";
        RemoteViews compactView = buildCallNotificationRemoteViews(
            ctx,
            R.layout.notification_call_compact,
            callerSubtitle,
            declinePending,
            acceptPending
        );
        RemoteViews expandedView = buildCallNotificationRemoteViews(
            ctx,
            R.layout.notification_call_expanded,
            callerSubtitle,
            declinePending,
            acceptPending
        );

        NotificationCompat.Builder callNotif = new NotificationCompat.Builder(ctx, CALL_CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_chatterai)
            .setColor(Color.parseColor("#10B981"))
            .setContentTitle("Incoming voice call")
            .setContentText(callerSubtitle)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setAutoCancel(true)
            .setSound(null)
            .setStyle(new NotificationCompat.DecoratedCustomViewStyle())
            .setCustomContentView(compactView)
            .setCustomBigContentView(expandedView)
            .setCustomHeadsUpContentView(expandedView)
            .setContentIntent(lockedOrAsleep ? lockScreenPending : openPending);

        if (lockedOrAsleep) {
            callNotif.setFullScreenIntent(lockScreenPending, true);
        }
        return callNotif;
    }

    public static String getActiveRingingCallId() {
        synchronized (RING_LOCK) {
            return incomingRingingNow ? activeRingingCallId : "";
        }
    }

    public static boolean isCallEnded(String callId) {
        String safeCallId = callId != null ? callId.trim() : "";
        if (safeCallId.isEmpty()) return false;
        synchronized (RING_LOCK) {
            pruneEndedCallsLocked(System.currentTimeMillis());
            return ENDED_CALL_IDS.containsKey(safeCallId);
        }
    }

    public static void stopIncomingCallAlert(Context ctx, String callIdOrEmpty) {
        stopIncomingCallAlert(ctx, callIdOrEmpty, false);
    }

    public static void stopIncomingCallAlert(Context ctx, String callIdOrEmpty, boolean forceStopActive) {
        String safeCallId = callIdOrEmpty != null ? callIdOrEmpty.trim() : "";
        boolean shouldStopCurrent;
        synchronized (RING_LOCK) {
            long now = System.currentTimeMillis();
            pruneEndedCallsLocked(now);
            if (!safeCallId.isEmpty()) {
                ENDED_CALL_IDS.put(safeCallId, now);
            }
            shouldStopCurrent =
                forceStopActive ||
                safeCallId.isEmpty() ||
                activeRingingCallId.isEmpty() ||
                safeCallId.equals(activeRingingCallId);
            if (shouldStopCurrent) {
                if (!activeRingingCallId.isEmpty()) {
                    ENDED_CALL_IDS.put(activeRingingCallId, now);
                }
                stopRingAudioLocked(ctx);
            }
        }

        if (shouldStopCurrent) {
            IncomingCallActivity.dismissIfActive(forceStopActive ? "" : safeCallId);
            if (ctx != null) {
                try {
                    NotificationManagerCompat.from(ctx).cancel(CALL_NOTIFICATION_ID);
                } catch (Exception ignored) {
                    // Ignore cancel failure
                }
            }
        }
    }

    public static boolean startOutgoingRingback(boolean soundEnabled) {
        return startOutgoingRingback(null, soundEnabled);
    }

    public static boolean startOutgoingRingback(Context ctx, boolean soundEnabled) {
        stopOutgoingRingback();
        if (!soundEnabled) return true;

        final long sessionId;
        synchronized (RING_LOCK) {
            outgoingRingbackActive = true;
            sessionId = ++outgoingRingbackSessionId;
        }

        if (ctx != null) {
            MediaPlayer customCallMp = prepareLoopingRawPlayer(
                ctx.getApplicationContext(),
                R.raw.chatterai_calling,
                AudioAttributes.USAGE_VOICE_COMMUNICATION,
                AudioAttributes.CONTENT_TYPE_SONIFICATION
            );
            if (customCallMp != null) {
                synchronized (RING_LOCK) {
                    if (outgoingRingbackActive && outgoingRingbackSessionId == sessionId) {
                        ACTIVE_RINGBACK_PLAYERS.add(customCallMp);
                        outgoingRingbackPlayer = customCallMp;
                        customCallMp.start();
                        return true;
                    }
                }
                try {
                    customCallMp.release();
                } catch (Exception ignoredRelease) {
                    // Ignore release failure
                }
                return false;
            }
        }

        try {
            synchronized (RING_LOCK) {
                if (!outgoingRingbackActive || outgoingRingbackSessionId != sessionId) {
                    return false;
                }
                outgoingRingbackToneGen = new ToneGenerator(AudioManager.STREAM_VOICE_CALL, 65);
            }
            HANDLER.post(OUTGOING_RINGBACK_RUNNABLE);
            return true;
        } catch (Exception ignored) {
            return false;
        }
    }

    public static void stopOutgoingRingback() {
        synchronized (RING_LOCK) {
            outgoingRingbackActive = false;
            outgoingRingbackSessionId++;
            HANDLER.removeCallbacks(OUTGOING_RINGBACK_RUNNABLE);
            if (outgoingRingbackPlayer != null) {
                ACTIVE_RINGBACK_PLAYERS.add(outgoingRingbackPlayer);
                outgoingRingbackPlayer = null;
            }
            stopAndReleasePlayersLocked(ACTIVE_RINGBACK_PLAYERS);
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

    public static String buildDmPreviewText(JSONObject obj) {
        if (obj == null) return "Sent you a message";
        String msgType = obj.optString("messageType", "");
        JSONObject callInfo = obj.optJSONObject("callInfo");
        if ("call".equals(msgType) && callInfo != null && "missed".equals(callInfo.optString("status", ""))) {
            return "📵 Missed voice call";
        }
        String fileUrl = obj.optString("fileUrl", "");
        String audioUrl = obj.optString("audioUrl", "");
        String content = obj.optString("content", "").trim();
        boolean hasPhoto = !fileUrl.isEmpty();
        boolean hasAudio = !audioUrl.isEmpty();
        if (hasPhoto && content.isEmpty()) return "📷 Sent a photo";
        if (hasAudio && content.isEmpty()) return "🎤 Sent a voice message";
        if (hasPhoto) return "📷 " + content;
        if (hasAudio) return "🎤 " + content;
        return !content.isEmpty() ? content : "Sent you a message";
    }

    private static boolean isUiActivelyViewing(Context ctx) {
        return (
            ChatterSessionStore.isAppForeground() &&
            ChatterSessionStore.isUiSocketConnected() &&
            !isDeviceLockedOrAsleep(ctx)
        );
    }

    public static void dispatchPushEvent(Context ctx, String eventName, String rawData) {
        if (ctx == null || eventName == null || eventName.trim().isEmpty() || rawData == null || rawData.trim().isEmpty()) {
            return;
        }
        Context appCtx = ctx.getApplicationContext();
        if (!ChatterSessionStore.hasValidSession(appCtx)) {
            return;
        }

        try {
            JSONObject obj = new JSONObject(rawData);
            if ("incoming_call".equals(eventName)) {
                String callId = obj.optString("callId", "");
                String dmRoomId = obj.optString("dmRoomId", "");
                boolean callRinging = obj.optBoolean("callRinging", true);
                boolean mutedNotifications = obj.optBoolean("mutedNotifications", false);
                long ringTimeoutMs = obj.optLong("ringTimeoutMs", DEFAULT_RING_TIMEOUT_MS);
                long expiresAtMs = obj.optLong("expiresAtMs", 0L);
                if (expiresAtMs > 0L) {
                    long remainingMs = expiresAtMs - System.currentTimeMillis();
                    if (remainingMs < 1500L) {
                        return;
                    }
                    ringTimeoutMs = Math.min(ringTimeoutMs, remainingMs);
                }
                JSONObject caller = obj.optJSONObject("caller");
                String callerUsername = caller != null ? caller.optString("username", "Friend") : "Friend";

                showIncomingCallAlert(
                    appCtx,
                    callId,
                    callerUsername,
                    dmRoomId,
                    callRinging,
                    callRinging,
                    true,
                    ringTimeoutMs,
                    mutedNotifications
                );
                return;
            }

            if ("call_handled".equals(eventName)) {
                String callId = obj.optString("callId", "");
                stopIncomingCallAlert(appCtx, callId);
                return;
            }

            if ("call_ended".equals(eventName)) {
                String callId = obj.optString("callId", "");
                String status = obj.optString("status", "");
                String callerUsername = obj.optString("callerUsername", "Friend");
                String dmRoomId = obj.optString("dmRoomId", "");
                boolean muted = obj.optBoolean("mutedNotifications", false);

                stopIncomingCallAlert(appCtx, callId);

                boolean uiActiveForeground = isUiActivelyViewing(appCtx);
                if ("missed".equals(status) && !muted && !uiActiveForeground && !dmRoomId.isEmpty()) {
                    String dedup = dmRoomId + ":missed:" + callId;
                    showDmNotification(
                        appCtx,
                        dmRoomId,
                        callerUsername,
                        "📵 Missed voice call",
                        dedup
                    );
                }
                return;
            }

            if ("dm_message".equals(eventName)) {
                boolean muted = obj.optBoolean("recipientMutedNotifications", false);
                if (muted) return;

                boolean uiActiveForeground = isUiActivelyViewing(appCtx);
                if (uiActiveForeground) return;

                String dmRoomId = obj.optString("roomId", "");
                String senderId = obj.optString("senderId", "");
                String myUserId = ChatterSessionStore.getUserId(appCtx);
                if (dmRoomId.isEmpty() || senderId.isEmpty() || senderId.equals(myUserId)) return;

                String senderUsername = obj.optString("senderUsername", "Friend");
                String createdAt = obj.optString("createdAt", "");
                String content = obj.optString("content", "");
                String preview = buildDmPreviewText(obj);
                String dedupKey = dmRoomId + ":" + senderId + ":" + createdAt + ":" +
                    content.substring(0, Math.min(content.length(), 32));

                showDmNotification(appCtx, dmRoomId, senderUsername, preview, dedupKey);
            }
        } catch (Exception ignored) {
            // Ignore malformed push JSON payload
        }
    }
}
