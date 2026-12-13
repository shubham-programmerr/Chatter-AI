package com.chatterai.app;

import android.app.Activity;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Native Android app navigation and startup overlay helper so back presses minimize cleanly and
 * the native startup loader hands off smoothly once React finishes loading initial data.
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

    @PluginMethod
    public void hideStartupOverlay(PluginCall call) {
        Activity activity = getActivity();
        if (activity instanceof MainActivity) {
            ((MainActivity) activity).hideStartupOverlay();
        }
        JSObject res = new JSObject();
        res.put("ok", true);
        call.resolve(res);
    }
}
