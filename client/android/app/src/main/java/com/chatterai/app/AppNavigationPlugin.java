package com.chatterai.app;

import android.app.Activity;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Native Android app navigation helper so root double-back minimizes cleanly instead of killing calls/sockets.
 */
@CapacitorPlugin(name = "AppNavigation")
public class AppNavigationPlugin extends Plugin {

    @PluginMethod
    public void minimizeApp(PluginCall call) {
        Activity activity = getActivity();
        if (activity != null) {
            activity.runOnUiThread(() -> activity.moveTaskToBack(true));
        }
        JSObject res = new JSObject();
        res.put("ok", true);
        call.resolve(res);
    }
}
