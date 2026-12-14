const fs = require('fs');
const path = require('path');
const axios = require('axios');
const { GoogleAuth } = require('google-auth-library');
const User = require('../models/User');

const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';

let cachedCredFingerprint = '';
let cachedAuthClientPromise = null;

const parseJsonCredentials = (raw) => {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const attempts = [trimmed];
  if (!trimmed.startsWith('{')) {
    try {
      attempts.push(Buffer.from(trimmed, 'base64').toString('utf8'));
    } catch {
      // Ignore base64 decode errors
    }
  }

  for (const candidate of attempts) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && parsed.project_id && parsed.client_email && parsed.private_key) {
        return {
          ...parsed,
          private_key: String(parsed.private_key).replace(/\\n/g, '\n')
        };
      }
    } catch {
      // Try next format
    }
  }
  return null;
};

const loadFirebaseCredentials = () => {
  const fromJsonEnv = parseJsonCredentials(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
  if (fromJsonEnv) return fromJsonEnv;

  const projectId = (process.env.FIREBASE_PROJECT_ID || '').trim();
  const clientEmail = (process.env.FIREBASE_CLIENT_EMAIL || '').trim();
  const privateKey = (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n').trim();
  if (projectId && clientEmail && privateKey) {
    return {
      type: 'service_account',
      project_id: projectId,
      client_email: clientEmail,
      private_key: privateKey
    };
  }

  const fileCandidates = [
    process.env.GOOGLE_APPLICATION_CREDENTIALS,
    path.join(__dirname, '../firebase-service-account.json')
  ].filter(Boolean);

  for (const filePath of fileCandidates) {
    try {
      if (fs.existsSync(filePath)) {
        const parsed = parseJsonCredentials(fs.readFileSync(filePath, 'utf8'));
        if (parsed) return parsed;
      }
    } catch {
      // Ignore unreadable credential file
    }
  }

  return null;
};

const getAccessTokenAndProject = async () => {
  const credentials = loadFirebaseCredentials();
  if (!credentials) return null;

  const fingerprint = `${credentials.project_id}:${credentials.client_email}:${credentials.private_key.slice(0, 48)}`;
  if (!cachedAuthClientPromise || cachedCredFingerprint !== fingerprint) {
    cachedCredFingerprint = fingerprint;
    const auth = new GoogleAuth({
      credentials,
      scopes: [FCM_SCOPE]
    });
    cachedAuthClientPromise = auth.getClient().catch((err) => {
      cachedAuthClientPromise = null;
      throw err;
    });
  }

  const client = await cachedAuthClientPromise;
  const tokenResp = await client.getAccessToken();
  const accessToken = typeof tokenResp === 'string' ? tokenResp : tokenResp?.token || '';
  if (!accessToken) return null;

  return {
    projectId: credentials.project_id,
    accessToken
  };
};

const isFcmConfigured = () => Boolean(loadFirebaseCredentials());

const getFcmProjectId = () => loadFirebaseCredentials()?.project_id || '';

/**
 * Strip oversized avatar data URLs and clamp message length so FCM 4 KB data limit is never exceeded.
 */
const sanitizePayloadForFcm = (eventName, payload = {}) => {
  const safe = { ...(payload || {}) };
  if (typeof safe.content === 'string' && safe.content.length > 400) {
    safe.content = `${safe.content.slice(0, 397)}...`;
  }
  if (typeof safe.senderProfilePicture === 'string' && safe.senderProfilePicture.length > 256) {
    safe.senderProfilePicture = '';
  }
  if (safe.caller && typeof safe.caller === 'object') {
    safe.caller = {
      ...safe.caller,
      profilePicture:
        typeof safe.caller.profilePicture === 'string' && safe.caller.profilePicture.length <= 256
          ? safe.caller.profilePicture
          : ''
    };
  }
  if (eventName === 'incoming_call' && !Number.isFinite(Number(safe.expiresAtMs)) && safe.expiresAt) {
    const parsed = Date.parse(safe.expiresAt);
    if (Number.isFinite(parsed)) {
      safe.expiresAtMs = parsed;
    }
  }
  return safe;
};

const isInvalidTokenError = (err) => {
  const status = err?.response?.status;
  const errData = err?.response?.data?.error;
  const fcmCode = errData?.details?.find?.((d) => typeof d?.errorCode === 'string')?.errorCode || '';
  const msg = String(errData?.message || err?.message || '');
  if (status === 404 || fcmCode === 'UNREGISTERED' || fcmCode === 'SENDER_ID_MISMATCH') {
    return true;
  }
  return status === 400 && /not a valid FCM registration token/i.test(msg);
};

const removeStaleToken = async (uid, token) => {
  if (!uid || !token || typeof User?.updateOne !== 'function') return;
  try {
    await User.updateOne(
      { _id: uid },
      { $pull: { fcmTokens: { token } } }
    );
  } catch {
    // Ignore DB cleanup errors for unregistered token
  }
};

const sendFcmEventToUser = async (userId, eventName, payload) => {
  const uid = userId ? String(userId) : '';
  if (!uid || !eventName || !isFcmConfigured()) {
    return { configured: isFcmConfigured(), sent: 0 };
  }

  let userDoc = null;
  try {
    const query = User.findById(uid);
    const selected = typeof query?.select === 'function' ? query.select('fcmTokens') : query;
    userDoc = typeof selected?.lean === 'function' ? await selected.lean() : await selected;
  } catch {
    return { configured: true, sent: 0 };
  }

  const tokens = Array.isArray(userDoc?.fcmTokens)
    ? [...new Set(userDoc.fcmTokens.map((t) => String(t?.token || '').trim()).filter(Boolean))]
    : [];

  if (tokens.length === 0) {
    return { configured: true, sent: 0 };
  }

  let authInfo = null;
  try {
    authInfo = await getAccessTokenAndProject();
  } catch (err) {
    console.warn('⚠️ Unable to obtain FCM access token:', err?.message || err);
    return { configured: true, sent: 0 };
  }
  if (!authInfo) {
    return { configured: false, sent: 0 };
  }

  const sanitized = sanitizePayloadForFcm(eventName, payload);
  const serializedPayload = JSON.stringify(sanitized);
  const endpoint = `https://fcm.googleapis.com/v1/projects/${authInfo.projectId}/messages:send`;

  let sent = 0;
  await Promise.all(
    tokens.map(async (deviceToken) => {
      try {
        await axios.post(
          endpoint,
          {
            message: {
              token: deviceToken,
              data: {
                event: String(eventName),
                targetUserId: uid,
                payload: serializedPayload
              },
              android: {
                priority: 'high',
                ...(eventName === 'incoming_call' ? { ttl: '35s' } : {})
              }
            }
          },
          {
            headers: {
              Authorization: `Bearer ${authInfo.accessToken}`,
              'Content-Type': 'application/json'
            },
            timeout: 7000
          }
        );
        sent += 1;
      } catch (err) {
        if (isInvalidTokenError(err)) {
          await removeStaleToken(uid, deviceToken);
        } else {
          console.warn(
            `⚠️ FCM push failed (${eventName} -> user ${uid}):`,
            err?.response?.data?.error?.message || err?.message || 'unknown error'
          );
        }
      }
    })
  );

  return { configured: true, sent };
};

module.exports = {
  isFcmConfigured,
  getFcmProjectId,
  sanitizePayloadForFcm,
  sendFcmEventToUser
};
