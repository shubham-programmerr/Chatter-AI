const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/authMiddleware');
const User = require('../models/User');
const { isIPBannedFast } = require('../middleware/ipBanMiddleware');
const { addSubscriber, sendToUser } = require('../utils/backgroundPushHub');
const { isFcmConfigured, getFcmProjectId } = require('../utils/fcmPush');

const removePushTokenForUser = async (userId, token) => {
  if (!userId || !token || typeof User.updateOne !== 'function') return;
  await User.updateOne(
    { _id: userId },
    { $pull: { fcmTokens: { token } } }
  );
};

router.get('/status', authMiddleware, async (req, res) => {
  return res.json({
    ok: true,
    fcmConfigured: isFcmConfigured(),
    projectId: getFcmProjectId()
  });
});

router.post('/token', authMiddleware, async (req, res) => {
  try {
    const uid = req.userId?.toString?.() || '';
    const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
    const platform = typeof req.body?.platform === 'string' && req.body.platform.trim()
      ? req.body.platform.trim().slice(0, 24)
      : 'android';

    if (!uid || !token || token.length > 4096) {
      return res.status(400).json({ error: 'Valid push device token is required' });
    }

    if (typeof User.updateMany === 'function') {
      await User.updateMany(
        { _id: { $ne: uid }, 'fcmTokens.token': token },
        { $pull: { fcmTokens: { token } } }
      );
    }
    await removePushTokenForUser(uid, token);
    if (typeof User.updateOne === 'function') {
      await User.updateOne(
        { _id: uid },
        {
          $push: {
            fcmTokens: {
              $each: [{ token, platform, updatedAt: new Date() }],
              $slice: -5
            }
          }
        }
      );
    }

    return res.json({
      ok: true,
      fcmConfigured: isFcmConfigured()
    });
  } catch (error) {
    console.error('❌ Failed to register FCM push token:', error);
    return res.status(500).json({ error: 'Failed to register push token' });
  }
});

router.post('/token/remove', authMiddleware, async (req, res) => {
  try {
    const uid = req.userId?.toString?.() || '';
    const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
    if (uid && token) {
      await removePushTokenForUser(uid, token);
    }
    return res.json({ ok: true });
  } catch (error) {
    console.error('❌ Failed to remove FCM push token:', error);
    return res.status(500).json({ error: 'Failed to remove push token' });
  }
});

router.delete('/token', authMiddleware, async (req, res) => {
  try {
    const uid = req.userId?.toString?.() || '';
    const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
    if (uid && token) {
      await removePushTokenForUser(uid, token);
    }
    return res.json({ ok: true });
  } catch (error) {
    console.error('❌ Failed to delete FCM push token:', error);
    return res.status(500).json({ error: 'Failed to remove push token' });
  }
});

// Persistent SSE push channel for native background call ringing & DM notifications when app UI is closed
router.get('/stream', authMiddleware, async (req, res) => {
  try {
    const uid = req.userId?.toString?.() || '';
    if (!uid) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const clientIP = (
      req.clientIP ||
      req.headers['x-forwarded-for']?.split(',')[0] ||
      req.ip ||
      'unknown'
    ).trim();

    const [bannedIP, userDoc] = await Promise.all([
      isIPBannedFast(clientIP),
      User.findById(uid).select('_id isAdmin').lean()
    ]);

    if (!userDoc) {
      return res.status(401).json({ error: 'User not found' });
    }
    if (bannedIP && !userDoc.isAdmin) {
      return res.status(403).json({ error: 'IP restricted' });
    }

    const detach = addSubscriber(uid, res);
    req.on('close', detach);
    req.on('aborted', detach);

    const io = req.app.get('io');
    const pendingCall =
      typeof io?.getPendingIncomingCallForUser === 'function'
        ? io.getPendingIncomingCallForUser(uid)
        : null;
    if (pendingCall && !pendingCall.mutedNotifications) {
      sendToUser(uid, 'incoming_call', pendingCall);
    }
  } catch (error) {
    console.error('❌ Background push stream error:', error);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Failed to open push stream' });
    }
  }
});

module.exports = router;
