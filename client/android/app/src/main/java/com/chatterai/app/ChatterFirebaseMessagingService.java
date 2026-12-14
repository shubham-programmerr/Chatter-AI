package com.chatterai.app;

import android.content.Context;
import androidx.annotation.NonNull;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.util.Map;

/**
 * Receives high-priority Firebase Cloud Messaging data pushes so incoming voice calls and DM
 * alerts wake the device and ring even when ChatterAI is closed, without any persistent service banner.
 */
public class ChatterFirebaseMessagingService extends FirebaseMessagingService {

    @Override
    public void onNewToken(@NonNull String token) {
        super.onNewToken(token);
        PushTokenSync.sendTokenAsync(getApplicationContext(), token);
    }

    @Override
    public void onMessageReceived(@NonNull RemoteMessage remoteMessage) {
        super.onMessageReceived(remoteMessage);
        Map<String, String> data = remoteMessage.getData();
        if (data == null || data.isEmpty()) return;

        Context appCtx = getApplicationContext();
        String targetUserId = data.get("targetUserId");
        String currentUserId = ChatterSessionStore.getUserId(appCtx);
        if (
            targetUserId != null &&
            !targetUserId.trim().isEmpty() &&
            !currentUserId.isEmpty() &&
            !targetUserId.trim().equals(currentUserId)
        ) {
            return;
        }

        String eventName = data.get("event");
        String payloadJson = data.get("payload");
        CallAlertManager.dispatchPushEvent(appCtx, eventName, payloadJson);
    }
}
