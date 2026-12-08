const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const adminMiddleware = require('../middleware/adminMiddleware');
const authMiddleware = require('../middleware/authMiddleware');
const User = require('../models/User');
const Room = require('../models/Room');
const Message = require('../models/Message');
const FriendRequest = require('../models/FriendRequest');
const RoomInvite = require('../models/RoomInvite');
const { invalidateIPBanCache } = require('../middleware/ipBanMiddleware');
const { sanitizeUserAvatarFields } = require('../utils/avatarFilter');
const { hasWarningWindowExpired } = require('../utils/contentFilter');
const { ensureUserUniqueId } = require('../utils/userUniqueId');
const CallRecording = require('../models/CallRecording');
const { openRecordingDownloadStream, deleteRecordingFile } = require('../utils/callRecordingStorage');
const { getOnlineUserIdSet } = require('../utils/roomPresence');

const escapeRegex = (str) => String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Get all users (with optional search by username, email, uniqueId, or _id)
router.get('/users', adminMiddleware, async (req, res) => {
  try {
    console.log('📋 Admin fetching all users');
    const rawQuery = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    let filter = {};
    if (rawQuery) {
      const regex = new RegExp(escapeRegex(rawQuery), 'i');
      const normalizedCompact = rawQuery.toUpperCase().replace(/[\s-]+/g, '');
      const branches = [{ username: regex }, { email: regex }, { uniqueId: regex }];
      if (normalizedCompact.length >= 4 && !rawQuery.includes('-')) {
        const body = normalizedCompact.startsWith('CH') ? normalizedCompact.slice(2) : normalizedCompact;
        if (body) {
          branches.push({ uniqueId: new RegExp(escapeRegex(body), 'i') });
        }
      }
      filter = { $or: branches };
    }

    const io = req.app.get('io');
    const [users, onlineUserIds] = await Promise.all([
      User.find(filter).select('-password').sort({ createdAt: -1 }),
      io && typeof io.fetchSockets === 'function' ? getOnlineUserIdSet(io) : Promise.resolve(null)
    ]);

    for (const u of users) {
      if (!u.uniqueId) {
        await ensureUserUniqueId(User, u);
      }
    }

    const missingLastSeenIds = users
      .filter((u) => !u.lastSeen && u._id)
      .map((u) => u._id);

    const lastActiveByUserId = new Map();
    if (missingLastSeenIds.length > 0 && typeof Message.aggregate === 'function') {
      const activityRows = await Message.aggregate([
        { $match: { sender: { $in: missingLastSeenIds }, isBot: { $ne: true } } },
        { $group: { _id: '$sender', lastActiveAt: { $max: '$createdAt' } } }
      ]);
      for (const row of activityRows || []) {
        if (row?._id && row?.lastActiveAt) {
          lastActiveByUserId.set(row._id.toString(), row.lastActiveAt);
        }
      }
    }

    console.log('✅ Total users:', users.length);
    res.json(
      users.map((u) => {
        const sanitized = sanitizeUserAvatarFields(u);
        const uid = sanitized?._id?.toString?.() || '';
        const liveOnline =
          onlineUserIds instanceof Set && !sanitized.isAdmin
            ? onlineUserIds.has(uid)
            : Boolean(sanitized.isOnline);
        const fallbackLastActive = uid ? lastActiveByUserId.get(uid) || null : null;
        return {
          ...sanitized,
          isOnline: liveOnline,
          lastSeen: sanitized.lastSeen || fallbackLastActive || null
        };
      })
    );
  } catch (error) {
    console.error('❌ Error fetching users:', error);
    res.status(500).json({ error: 'Failed to fetch users' });
  }
});

// Get all rooms
router.get('/rooms', adminMiddleware, async (req, res) => {
  try {
    console.log('📋 Admin fetching all rooms');
    const rooms = await Room.find()
      .populate('owner', 'username email uniqueId')
      .populate('users', 'username uniqueId')
      .populate('dmParticipants', 'username email uniqueId')
      .sort({ createdAt: -1 });
    console.log('✅ Total rooms:', rooms.length);
    res.json(rooms);
  } catch (error) {
    console.error('❌ Error fetching rooms:', error);
    res.status(500).json({ error: 'Failed to fetch rooms' });
  }
});

// Delete user by ID
router.delete('/users/:id', adminMiddleware, async (req, res) => {
  try {
    const userId = req.params.id;
    console.log('🗑️ Admin deleting user:', userId);

    // Don't allow deleting yourself
    if (userId === req.userId) {
      return res.status(400).json({ error: 'Cannot delete yourself' });
    }

    const user = await User.findByIdAndDelete(userId);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    // Delete all messages from this user
    await Message.deleteMany({ sender: userId });

    // Remove user from all rooms and friend relationships
    await Room.updateMany({ users: userId }, { $pull: { users: userId } });
    await FriendRequest.deleteMany({ $or: [{ requester: userId }, { recipient: userId }] });

    console.log('✅ User deleted:', user.username);
    res.json({ message: 'User deleted successfully', user });
  } catch (error) {
    console.error('❌ Error deleting user:', error);
    res.status(500).json({ error: 'Failed to delete user' });
  }
});

// Delete room by ID
router.delete('/rooms/:id', adminMiddleware, async (req, res) => {
  try {
    const roomId = req.params.id;
    console.log('🗑️ Admin deleting room:', roomId);

    const room = await Room.findByIdAndDelete(roomId);
    if (!room) {
      return res.status(404).json({ error: 'Room not found' });
    }

    // Delete all messages and invites in this room
    await Promise.all([
      Message.deleteMany({ room: roomId }),
      typeof RoomInvite.deleteMany === 'function' ? RoomInvite.deleteMany({ room: roomId }) : Promise.resolve()
    ]);

    console.log('✅ Room deleted:', room.name);
    res.json({ message: 'Room deleted successfully', room });
  } catch (error) {
    console.error('❌ Error deleting room:', error);
    res.status(500).json({ error: 'Failed to delete room' });
  }
});

// Make user admin
router.put('/users/:id/make-admin', adminMiddleware, async (req, res) => {
  try {
    const userId = req.params.id;
    console.log('👑 Admin promoting user to admin:', userId);

    const user = await User.findByIdAndUpdate(
      userId,
      { isAdmin: true },
      { returnDocument: 'after' }
    ).select('-password');

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    console.log('✅ User promoted to admin:', user.username);
    res.json(sanitizeUserAvatarFields(user));
  } catch (error) {
    console.error('❌ Error promoting user:', error);
    res.status(500).json({ error: 'Failed to promote user' });
  }
});

// Remove admin from user
router.put('/users/:id/remove-admin', adminMiddleware, async (req, res) => {
  try {
    const userId = req.params.id;
    console.log('👤 Admin removing user from admin:', userId);

    // Don't allow removing yourself
    if (userId === req.userId) {
      return res.status(400).json({ error: 'Cannot remove yourself as admin' });
    }

    const user = await User.findByIdAndUpdate(
      userId,
      { isAdmin: false },
      { returnDocument: 'after' }
    ).select('-password');

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    console.log('✅ Admin removed from user:', user.username);
    res.json(sanitizeUserAvatarFields(user));
  } catch (error) {
    console.error('❌ Error removing admin:', error);
    res.status(500).json({ error: 'Failed to remove admin' });
  }
});

// ==========================================
// MODERATION ROUTES
// ==========================================

// Get all flagged messages with pagination
router.get('/moderation/flagged-messages', adminMiddleware, async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 20;
    const skip = (page - 1) * limit;

    const flaggedMessages = await Message.find({ isFlagged: true })
      .select('content senderUsername ipAddress flaggedWords isFlagged createdAt room')
      .populate('sender', 'username email _id')
      .populate('room', 'name _id')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();

    const total = await Message.countDocuments({ isFlagged: true });

    console.log(`📊 Admin fetching flagged messages (page ${page}): ${flaggedMessages.length} of ${total}`);

    res.json({
      flaggedMessages,
      pagination: {
        total,
        pages: Math.ceil(total / limit),
        currentPage: page
      }
    });
  } catch (error) {
    console.error('❌ Error fetching flagged messages:', error);
    res.status(500).json({ error: 'Failed to fetch flagged messages' });
  }
});

// Get all banned IPs
router.get('/moderation/banned-ips', adminMiddleware, async (req, res) => {
  try {
    const IPBan = require('../models/IPBan');
    
    const bannedIPs = await IPBan.find({ isActive: true })
      .sort({ bannedAt: -1 })
      .lean();

    console.log(`🚫 Admin fetching banned IPs: ${bannedIPs.length} active bans`);

    res.json(bannedIPs);
  } catch (error) {
    console.error('❌ Error fetching banned IPs:', error);
    res.status(500).json({ error: 'Failed to fetch banned IPs' });
  }
});

// Ban an IP address
router.post('/moderation/ban-ip', adminMiddleware, async (req, res) => {
  try {
    const { ipAddress, reason, notes, username, userId } = req.body;

    if (!ipAddress) {
      return res.status(400).json({ error: 'IP address is required' });
    }

    const IPBan = require('../models/IPBan');

    // Check if IP already has an active ban
    let banRecord = await IPBan.findOne({ ipAddress });
    
    if (banRecord && banRecord.isActive) {
      return res.status(400).json({ error: 'This IP is already banned' });
    }

    // If record exists but not active, update it. Otherwise create new
    if (banRecord) {
      banRecord.isActive = true;
      banRecord.reason = reason || 'manual';
      banRecord.username = username || banRecord.username;
      banRecord.userId = userId || banRecord.userId;
      banRecord.notes = notes;
      banRecord.bannedAt = new Date();
      banRecord.unbannedAt = null;
      await banRecord.save();
      console.log(`🚫 RE-BANNED IP: ${ipAddress} (Reason: ${reason || 'manual'}) by admin`);
    } else {
      banRecord = await IPBan.create({
        ipAddress,
        userId,
        username,
        reason: reason || 'manual',
        notes,
        isActive: true,
        bannedAt: new Date()
      });
      console.log(`🚫 NEW BAN: IP ${ipAddress} (Reason: ${reason || 'manual'}) by admin`);
    }

    invalidateIPBanCache();
    res.status(201).json(banRecord);
  } catch (error) {
    console.error('❌ Error banning IP:', error);
    res.status(500).json({ error: 'Failed to ban IP' });
  }
});

// Unban an IP address
router.post('/moderation/unban-ip', adminMiddleware, async (req, res) => {
  try {
    const { ipAddress } = req.body;

    if (!ipAddress) {
      return res.status(400).json({ error: 'IP address is required' });
    }

    const IPBan = require('../models/IPBan');

    const banRecord = await IPBan.findOneAndUpdate(
      { ipAddress },
      { 
        isActive: false,
        violationCount: 0,
        unbannedAt: new Date()
      },
      { returnDocument: 'after' }
    );

    if (!banRecord) {
      return res.status(404).json({ error: 'IP ban record not found' });
    }

    invalidateIPBanCache();
    console.log(`✅ UNBANNED IP: ${ipAddress} by admin`);

    res.json(banRecord);
  } catch (error) {
    console.error('❌ Error unbanning IP:', error);
    res.status(500).json({ error: 'Failed to unban IP' });
  }
});

// Get user activity by IP address
router.get('/moderation/ip-activity/:ip', adminMiddleware, async (req, res) => {
  try {
    const { ip } = req.params;

    // Get messages from this IP
    const messages = await Message.find({ ipAddress: ip })
      .populate('sender', 'username email _id')
      .populate('room', 'name _id')
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();

    // Get IP ban record if exists (reset stale unbanned warning count after 24h)
    const IPBan = require('../models/IPBan');
    const rawBanRecord = await IPBan.findOne({ ipAddress: ip }).lean();
    const banRecord = rawBanRecord && hasWarningWindowExpired(rawBanRecord)
      ? { ...rawBanRecord, violationCount: 0 }
      : rawBanRecord;

    // Get unique users from this IP
    const uniqueUsers = [...new Set(messages.map(m => m.sender?._id?.toString()).filter(Boolean))];

    console.log(`📍 Admin viewing IP activity: ${ip} (${messages.length} messages, ${uniqueUsers.length} users)`);

    res.json({
      ipAddress: ip,
      messageCount: messages.length,
      uniqueUsers: uniqueUsers.length,
      flaggedMessageCount: messages.filter(m => m.isFlagged).length,
      messages,
      banRecord
    });
  } catch (error) {
    console.error('❌ Error fetching IP activity:', error);
    res.status(500).json({ error: 'Failed to fetch IP activity' });
  }
});

// Get stats for moderation dashboard
router.get('/moderation/stats', adminMiddleware, async (req, res) => {
  try {
    const IPBan = require('../models/IPBan');

    const totalFlaggedMessages = await Message.countDocuments({ isFlagged: true });
    const totalActiveBans = await IPBan.countDocuments({ isActive: true });
    const flaggedToday = await Message.countDocuments({
      isFlagged: true,
      createdAt: { $gte: new Date(Date.now() - 24 * 60 * 60 * 1000) }
    });
    const recentFlaggedMessages = await Message.find({ isFlagged: true })
      .populate('sender', 'username _id')
      .sort({ createdAt: -1 })
      .limit(10)
      .lean();

    console.log(`📊 Moderation stats: ${totalFlaggedMessages} flagged, ${totalActiveBans} banned IPs`);

    res.json({
      totalFlaggedMessages,
      flaggedToday,
      totalActiveBans,
      recentFlaggedMessages
    });
  } catch (error) {
    console.error('❌ Error fetching moderation stats:', error);
    res.status(500).json({ error: 'Failed to fetch moderation stats' });
  }
});

// Check if current IP is banned (accessible to all authenticated users)
router.get('/check-ip-ban', authMiddleware, async (req, res) => {
  try {
    const clientIP = (req.clientIP || 
                     req.headers['x-forwarded-for']?.split(',')[0] || 
                     req.socket.remoteAddress || 
                     'unknown').trim();

    const IPBan = require('../models/IPBan');
    const bannedIP = await IPBan.findOne({
      ipAddress: clientIP,
      isActive: true
    });

    if (bannedIP) {
      console.warn(`⚠️ IP BAN CHECK: User ${req.userId} on banned IP ${clientIP}`);
      return res.status(403).json({
        isBanned: true,
        ipAddress: clientIP,
        reason: bannedIP.reason,
        message: 'Your IP has been banned. Please contact support.'
      });
    }

    res.json({
      isBanned: false,
      ipAddress: clientIP
    });
  } catch (error) {
    console.error('❌ Error checking IP ban:', error);
    res.status(500).json({ error: 'Failed to check IP ban status' });
  }
});

// ==========================================
// ADMIN-ONLY CALL RECORDINGS ARCHIVE
// ==========================================

router.get('/call-recordings', adminMiddleware, async (req, res) => {
  try {
    const rawSearch = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const rawLimit = parseInt(req.query.limit, 10);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 200) : 100;

    const docs = await CallRecording.find()
      .populate('caller', 'username email uniqueId profilePicture')
      .populate('recipient', 'username email uniqueId profilePicture')
      .populate('uploadedBy', 'username')
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean();

    const sanitized = docs.map((rec) => ({
      ...rec,
      caller: rec.caller ? sanitizeUserAvatarFields(rec.caller) : null,
      recipient: rec.recipient ? sanitizeUserAvatarFields(rec.recipient) : null
    }));

    const recordings = rawSearch
      ? sanitized.filter((rec) => {
          const haystacks = [
            rec.callId,
            rec.caller?.username,
            rec.caller?.uniqueId,
            rec.caller?.email,
            rec.recipient?.username,
            rec.recipient?.uniqueId,
            rec.recipient?.email
          ]
            .filter(Boolean)
            .map((v) => String(v).toLowerCase());
          return haystacks.some((h) => h.includes(rawSearch));
        })
      : sanitized;

    res.json({ recordings });
  } catch (error) {
    console.error('❌ Error fetching admin call recordings:', error);
    res.status(500).json({ error: 'Failed to fetch call recordings' });
  }
});

router.get('/call-recordings/:id/audio', adminMiddleware, async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ error: 'Invalid recording ID' });
    }

    const recording = await CallRecording.findById(id).lean();
    if (!recording || !recording.gridFsFileId) {
      return res.status(404).json({ error: 'Call recording not found' });
    }

    res.setHeader('Content-Type', recording.mimeType || 'audio/webm');
    if (recording.sizeBytes > 0) {
      res.setHeader('Content-Length', String(recording.sizeBytes));
    }
    res.setHeader('Cache-Control', 'private, no-store');

    const stream = openRecordingDownloadStream(recording.gridFsFileId);
    stream.on('error', (err) => {
      console.error('❌ Error streaming call recording audio:', err.message);
      if (!res.headersSent) {
        res.status(404).json({ error: 'Audio stream unavailable' });
      } else {
        res.end();
      }
    });
    stream.pipe(res);
  } catch (error) {
    console.error('❌ Error serving call recording audio:', error);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Failed to stream recording' });
    }
  }
});

router.delete('/call-recordings/:id', adminMiddleware, async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ error: 'Invalid recording ID' });
    }

    const deleted = await CallRecording.findByIdAndDelete(id).lean();
    if (!deleted) {
      return res.status(404).json({ error: 'Call recording not found' });
    }

    await deleteRecordingFile(deleted.gridFsFileId);
    res.json({ message: 'Call recording deleted', _id: id });
  } catch (error) {
    console.error('❌ Error deleting call recording:', error);
    res.status(500).json({ error: 'Failed to delete call recording' });
  }
});

module.exports = router;
