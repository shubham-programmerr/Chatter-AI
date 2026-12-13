package com.chatterai.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * Restarts ChatterAI's background push listener after device reboot when a valid user session exists.
 */
public class BootCompletedReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) return;
        String action = intent.getAction();
        if (
            Intent.ACTION_BOOT_COMPLETED.equals(action) ||
            Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)
        ) {
            if (ChatterSessionStore.hasValidSession(context)) {
                ChatterBackgroundService.ensureStarted(context);
            }
        }
    }
}
