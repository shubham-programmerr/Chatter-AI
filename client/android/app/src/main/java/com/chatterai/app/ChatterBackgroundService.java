package com.chatterai.app;

import android.app.Notification;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.ConnectivityManager;
import android.net.Network;
import android.os.Build;
import android.os.IBinder;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.core.content.ContextCompat;
import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

/**
 * Sticky native foreground service that keeps an SSE push stream open even when MainActivity is closed,
 * delivering DM notifications and triggering native ringtones + incoming call UI alerts immediately.
 */
public class ChatterBackgroundService extends Service {

    private final Object streamLock = new Object();
    private final Object reconnectLock = new Object();
    private volatile boolean serviceRunning = false;
    private Thread sseThread = null;
    private HttpURLConnection activeConn = null;
    private String activeStreamSignature = "";
    private ConnectivityManager.NetworkCallback networkCallback = null;

    public static void ensureStarted(Context ctx) {
        if (ctx == null || !ChatterSessionStore.hasValidSession(ctx)) return;
        Intent serviceIntent = new Intent(ctx.getApplicationContext(), ChatterBackgroundService.class);
        try {
            ContextCompat.startForegroundService(ctx.getApplicationContext(), serviceIntent);
        } catch (Throwable ignored) {
            // Avoid crashing if background start limit hits on strict OEM firmware
        }
    }

    public static void stopService(Context ctx) {
        if (ctx == null) return;
        Intent serviceIntent = new Intent(ctx.getApplicationContext(), ChatterBackgroundService.class);
        try {
            ctx.getApplicationContext().stopService(serviceIntent);
        } catch (Throwable ignored) {
            // Ignore stop failure
        }
    }

    private void promoteToForeground() {
        Notification notification = CallAlertManager.buildBackgroundServiceNotification(this);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(
                CallAlertManager.BG_SERVICE_NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING
            );
        } else {
            startForeground(CallAlertManager.BG_SERVICE_NOTIFICATION_ID, notification);
        }
    }

    private void closeActiveConnection() {
        synchronized (streamLock) {
            if (activeConn != null) {
                try {
                    activeConn.disconnect();
                } catch (Exception ignored) {
                    // Ignore close error
                }
                activeConn = null;
            }
        }
    }

    private void wakeReconnectWaiter() {
        synchronized (reconnectLock) {
            reconnectLock.notifyAll();
        }
    }

    private void registerConnectivityWatcher() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N || networkCallback != null) return;
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return;
            networkCallback = new ConnectivityManager.NetworkCallback() {
                private Network currentNetwork = null;

                @Override
                public void onAvailable(@NonNull Network network) {
                    boolean networkSwitched = currentNetwork != null && !currentNetwork.equals(network);
                    currentNetwork = network;
                    if (networkSwitched) {
                        closeActiveConnection();
                    }
                    wakeReconnectWaiter();
                }

                @Override
                public void onLost(@NonNull Network network) {
                    if (network.equals(currentNetwork)) {
                        currentNetwork = null;
                    }
                }
            };
            cm.registerDefaultNetworkCallback(networkCallback);
        } catch (Throwable ignored) {
            // Ignore OS restrictions on network callback registration
        }
    }

    private void unregisterConnectivityWatcher() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N || networkCallback == null) return;
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm != null) {
                cm.unregisterNetworkCallback(networkCallback);
            }
        } catch (Throwable ignored) {
            // Ignore cleanup failure
        } finally {
            networkCallback = null;
        }
    }

    private void ensureReaderThreadRunning() {
        String token = ChatterSessionStore.getAuthToken(this);
        String apiBaseUrl = ChatterSessionStore.getApiBaseUrl(this);
        String nextSignature = apiBaseUrl + "|" + token;

        Thread oldThread = null;
        synchronized (streamLock) {
            boolean alreadyRunningSameUser =
                sseThread != null && sseThread.isAlive() && nextSignature.equals(activeStreamSignature);
            if (alreadyRunningSameUser) {
                return;
            }
            if (sseThread != null && sseThread.isAlive()) {
                serviceRunning = false;
                oldThread = sseThread;
                closeActiveConnection();
                wakeReconnectWaiter();
                oldThread.interrupt();
                sseThread = null;
            }
            activeStreamSignature = nextSignature;
            serviceRunning = true;
            sseThread = new Thread(this::runStreamLoop, "ChatterBgPushSse");
            sseThread.start();
        }
    }

    private void runStreamLoop() {
        long backoffMs = 2000L;
        while (serviceRunning && !Thread.currentThread().isInterrupted()) {
            if (!ChatterSessionStore.hasValidSession(this)) {
                break;
            }
            String token = ChatterSessionStore.getAuthToken(this);
            String apiBaseUrl = ChatterSessionStore.getApiBaseUrl(this);
            String loopSignature = apiBaseUrl + "|" + token;
            synchronized (streamLock) {
                if (!loopSignature.equals(activeStreamSignature)) {
                    break;
                }
            }
            long connectAttemptAt = System.currentTimeMillis();

            HttpURLConnection conn = null;
            try {
                URL url = new URL(apiBaseUrl + "/push/stream");
                conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod("GET");
                conn.setRequestProperty("Authorization", "Bearer " + token);
                conn.setRequestProperty("Accept", "text/event-stream");
                conn.setRequestProperty("Accept-Encoding", "identity");
                conn.setRequestProperty("Cache-Control", "no-cache");
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(32000);
                conn.setDoInput(true);

                synchronized (streamLock) {
                    if (!serviceRunning || !loopSignature.equals(activeStreamSignature)) {
                        conn.disconnect();
                        break;
                    }
                    activeConn = conn;
                }

                int statusCode = conn.getResponseCode();
                if (statusCode == 401 || statusCode == 403) {
                    if (statusCode == 401) {
                        // Auth token invalid/expired; stop retrying until user signs in again
                        break;
                    }
                    throw new IllegalStateException("Push stream HTTP " + statusCode);
                }
                if (statusCode < 200 || statusCode >= 300) {
                    throw new IllegalStateException("Push stream HTTP " + statusCode);
                }

                backoffMs = 2000L;
                InputStream is = conn.getInputStream();
                BufferedReader reader = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8));
                String currentEvent = "message";
                StringBuilder dataBuf = new StringBuilder();

                String line;
                while (serviceRunning && (line = reader.readLine()) != null) {
                    if (line.isEmpty()) {
                        if (dataBuf.length() > 0) {
                            handleSseEvent(currentEvent, dataBuf.toString());
                            dataBuf.setLength(0);
                        }
                        currentEvent = "message";
                        continue;
                    }
                    if (line.startsWith(":")) {
                        continue;
                    }
                    if (line.startsWith("event:")) {
                        currentEvent = line.substring(6).trim();
                    } else if (line.startsWith("data:")) {
                        if (dataBuf.length() > 0) dataBuf.append('\n');
                        dataBuf.append(line.substring(5).trim());
                    }
                }
            } catch (Exception ignored) {
                if (System.currentTimeMillis() - connectAttemptAt > 30000L) {
                    backoffMs = 2000L;
                }
            } finally {
                synchronized (streamLock) {
                    if (activeConn == conn) {
                        activeConn = null;
                    }
                }
                if (conn != null) {
                    try {
                        conn.disconnect();
                    } catch (Exception ignored) {
                        // Ignore disconnect error
                    }
                }
            }

            if (!serviceRunning || !ChatterSessionStore.hasValidSession(this)) {
                break;
            }
            try {
                synchronized (reconnectLock) {
                    reconnectLock.wait(backoffMs);
                }
            } catch (InterruptedException interrupted) {
                break;
            }
            backoffMs = Math.min(backoffMs * 2L, 15000L);
        }

        if (!ChatterSessionStore.hasValidSession(this)) {
            stopSelf();
        }
    }

    private static String buildDmPreviewText(JSONObject obj) {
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

    private void handleSseEvent(String eventName, String rawData) {
        try {
            JSONObject obj = new JSONObject(rawData);
            if ("incoming_call".equals(eventName)) {
                String callId = obj.optString("callId", "");
                String dmRoomId = obj.optString("dmRoomId", "");
                boolean callRinging = obj.optBoolean("callRinging", true);
                boolean mutedNotifications = obj.optBoolean("mutedNotifications", false);
                long ringTimeoutMs = obj.optLong("ringTimeoutMs", CallAlertManager.DEFAULT_RING_TIMEOUT_MS);
                JSONObject caller = obj.optJSONObject("caller");
                String callerUsername = caller != null ? caller.optString("username", "Friend") : "Friend";

                CallAlertManager.showIncomingCallAlert(
                    this,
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
                CallAlertManager.stopIncomingCallAlert(this, callId);
                return;
            }

            if ("call_ended".equals(eventName)) {
                String callId = obj.optString("callId", "");
                String status = obj.optString("status", "");
                String callerUsername = obj.optString("callerUsername", "Friend");
                String dmRoomId = obj.optString("dmRoomId", "");
                boolean muted = obj.optBoolean("mutedNotifications", false);

                CallAlertManager.stopIncomingCallAlert(this, callId);

                boolean uiActiveForeground =
                    ChatterSessionStore.isAppForeground() && ChatterSessionStore.isUiSocketConnected();
                if ("missed".equals(status) && !muted && !uiActiveForeground && !dmRoomId.isEmpty()) {
                    String dedup = dmRoomId + ":missed:" + callId;
                    CallAlertManager.showDmNotification(
                        this,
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

                boolean uiActiveForeground =
                    ChatterSessionStore.isAppForeground() && ChatterSessionStore.isUiSocketConnected();
                if (uiActiveForeground) return;

                String dmRoomId = obj.optString("roomId", "");
                String senderId = obj.optString("senderId", "");
                String myUserId = ChatterSessionStore.getUserId(this);
                if (dmRoomId.isEmpty() || senderId.isEmpty() || senderId.equals(myUserId)) return;

                String senderUsername = obj.optString("senderUsername", "Friend");
                String createdAt = obj.optString("createdAt", "");
                String content = obj.optString("content", "");
                String preview = buildDmPreviewText(obj);
                String dedupKey = dmRoomId + ":" + senderId + ":" + createdAt + ":" +
                    content.substring(0, Math.min(content.length(), 32));

                CallAlertManager.showDmNotification(this, dmRoomId, senderUsername, preview, dedupKey);
            }
        } catch (Exception ignored) {
            // Ignore malformed SSE JSON chunk
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        promoteToForeground();
        registerConnectivityWatcher();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        promoteToForeground();
        if (!ChatterSessionStore.hasValidSession(this)) {
            stopSelf();
            return START_NOT_STICKY;
        }
        ensureReaderThreadRunning();
        return START_STICKY;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        super.onTaskRemoved(rootIntent);
        ChatterSessionStore.setAppForeground(false);
        ChatterSessionStore.setUiSocketConnected(false);
        ensureStarted(this);
    }

    @Override
    public void onDestroy() {
        serviceRunning = false;
        unregisterConnectivityWatcher();
        closeActiveConnection();
        wakeReconnectWaiter();
        synchronized (streamLock) {
            if (sseThread != null) {
                sseThread.interrupt();
                sseThread = null;
            }
        }
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
