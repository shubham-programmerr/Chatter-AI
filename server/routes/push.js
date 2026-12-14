const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/authMiddleware');
const User = require('../models/User');
const { isIPBannedFast } = require('../middleware/ipBanMiddleware');
const { addSubscriber, sendToUser } = require('../utils/backgroundPushHub');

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
