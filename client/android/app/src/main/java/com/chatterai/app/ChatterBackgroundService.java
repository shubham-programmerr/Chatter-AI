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
        stopService(ctx);
    }

    public static void stopService(Context ctx) {
        if (ctx == null) return;
        Intent serviceIntent = new Intent(ctx.getApplicationContext(), ChatterBackgroundService.class);
        try {
            ctx.getApplicationContext().stopService(serviceIntent);
        } catch (Throwable ignored) {
            // Ignore stop failure
        }
        CallAlertManager.clearBackgroundServiceNotification(ctx);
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

    private void handleSseEvent(String eventName, String rawData) {
        CallAlertManager.dispatchPushEvent(this, eventName, rawData);
    }

    @Override
    public void onCreate() {
        super.onCreate();
        promoteToForeground();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        // Satisfy any stale START_STICKY/upgrade launch without keeping a persistent
        // foreground notification ("ChatterAI · Ready for calls & messages").
        promoteToForeground();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE);
        } else {
            stopForeground(true);
        }
        CallAlertManager.clearBackgroundServiceNotification(this);
        stopSelf();
        return START_NOT_STICKY;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        super.onTaskRemoved(rootIntent);
        ChatterSessionStore.setAppForeground(false);
        ChatterSessionStore.setUiSocketConnected(false);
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
        CallAlertManager.clearBackgroundServiceNotification(this);
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
