package com.chatterai.app;

import android.app.Activity;
import android.os.CancellationSignal;
import androidx.annotation.NonNull;
import androidx.core.content.ContextCompat;
import androidx.credentials.Credential;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.CustomCredential;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.exceptions.GetCredentialCancellationException;
import androidx.credentials.exceptions.GetCredentialException;
import androidx.credentials.exceptions.NoCredentialException;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption;
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential;

/**
 * Native Android Google Sign-In powered by Jetpack Credential Manager so Google auth runs
 * in the native OS sheet instead of an external Chrome OAuth redirect.
 */
@CapacitorPlugin(name = "NativeGoogleAuth")
public class NativeGoogleAuthPlugin extends Plugin {

    private CancellationSignal activeCancellationSignal;

    private synchronized void cancelPendingSignIn() {
        if (activeCancellationSignal != null && !activeCancellationSignal.isCanceled()) {
            activeCancellationSignal.cancel();
        }
        activeCancellationSignal = null;
    }

    @PluginMethod
    public void signIn(PluginCall call) {
        String serverClientId = call.getString("serverClientId");
        if (serverClientId == null || serverClientId.trim().isEmpty()) {
            call.reject("Google serverClientId is missing", "INVALID_CONFIG");
            return;
        }

        Activity activity = getActivity();
        if (activity == null) {
            call.reject("Activity unavailable", "UNAVAILABLE");
            return;
        }

        cancelPendingSignIn();
        CancellationSignal cancellationSignal = new CancellationSignal();
        synchronized (this) {
            activeCancellationSignal = cancellationSignal;
        }

        activity.runOnUiThread(() -> {
            try {
                CredentialManager credentialManager = CredentialManager.create(activity);
                GetSignInWithGoogleOption signInOption =
                    new GetSignInWithGoogleOption.Builder(serverClientId.trim()).build();

                GetCredentialRequest request = new GetCredentialRequest.Builder()
                    .addCredentialOption(signInOption)
                    .build();

                credentialManager.getCredentialAsync(
                    activity,
                    request,
                    cancellationSignal,
                    ContextCompat.getMainExecutor(activity),
                    new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                        @Override
                        public void onResult(GetCredentialResponse response) {
                            clearCancellationIfSame(cancellationSignal);
                            Credential credential = response.getCredential();
                            if (
                                credential instanceof CustomCredential &&
                                GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL.equals(credential.getType())
                            ) {
                                try {
                                    GoogleIdTokenCredential googleCred =
                                        GoogleIdTokenCredential.createFrom(credential.getData());
                                    JSObject res = new JSObject();
                                    res.put("idToken", googleCred.getIdToken());
                                    res.put("email", googleCred.getId());
                                    res.put("displayName", googleCred.getDisplayName());
                                    call.resolve(res);
                                } catch (Exception parseErr) {
                                    call.reject("Invalid Google credential response", "PARSE_ERROR", parseErr);
                                }
                            } else {
                                call.reject("Unexpected credential type received", "UNSUPPORTED_CREDENTIAL");
                            }
                        }

                        @Override
                        public void onError(@NonNull GetCredentialException err) {
                            clearCancellationIfSame(cancellationSignal);
                            if (err instanceof GetCredentialCancellationException) {
                                call.reject("Google sign-in was cancelled", "CANCELLED");
                            } else if (err instanceof NoCredentialException) {
                                call.reject(
                                    "No Google account credential available on this device (or Android OAuth client SHA-1 is not registered yet).",
                                    "NO_CREDENTIAL",
                                    err
                                );
                            } else {
                                String msg = err.getMessage() != null ? err.getMessage() : "Google sign-in failed";
                                call.reject(msg, err.getType(), err);
                            }
                        }
                    }
                );
            } catch (Exception err) {
                clearCancellationIfSame(cancellationSignal);
                call.reject("Unable to launch Google Sign-In", "LAUNCH_FAILED", err);
            }
        });
    }

    private synchronized void clearCancellationIfSame(CancellationSignal target) {
        if (activeCancellationSignal == target) {
            activeCancellationSignal = null;
        }
    }

    @Override
    protected void handleOnDestroy() {
        cancelPendingSignIn();
        super.handleOnDestroy();
    }
}
