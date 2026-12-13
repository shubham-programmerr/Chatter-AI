const express = require('express');
const mongoose = require('mongoose');
const authMiddleware = require('../middleware/authMiddleware');
const CallRecording = require('../models/CallRecording');
const Room = require('../models/Room');
const Message = require('../models/Message');
const { uploadRecordingBuffer, deleteRecordingFile } = require('../utils/callRecordingStorage');

const router = express.Router();

const MAX_RECORDING_BYTES = 25 * 1024 * 1024;
const ALLOWED_RECORDING_MIME_RE = /^audio\/(webm|mp4|m4a|mpeg|mp3|ogg|wav|aac)$/i;

const normalizeRecordingMime = (rawHeader) => {
  const base = String(rawHeader || 'audio/webm').split(';')[0].trim().toLowerCase();
  const audioBase = base.replace(/^video\//, 'audio/');
  if (ALLOWED_RECORDING_MIME_RE.test(audioBase)) {
    return audioBase;
  }
  return '';
};

const getExtFromMime = (mime) => {
  if (mime.includes('mp4') || mime.includes('m4a')) return 'm4a';
  if (mime.includes('ogg')) return 'ogg';
  if (mime.includes('mpeg') || mime.includes('mp3')) return 'mp3';
  if (mime.includes('wav')) return 'wav';
  if (mime.includes('aac')) return 'aac';
  return 'webm';
};

// Upload mixed audio recording for a disclosed DM voice call (upload-only for participants; never readable by users)
router.post(
  '/recordings',
  authMiddleware,
  express.raw({
    type: ['audio/*', 'video/webm', 'application/octet-stream'],
    limit: MAX_RECORDING_BYTES
  }),
  async (req, res) => {
    try {
      const uid = req.userId?.toString?.() || '';
      const callId = String(req.headers['x-call-id'] || req.query.callId || '').trim();
      const dmRoomId = String(req.headers['x-dm-room-id'] || req.query.dmRoomId || '').trim();
      const rawDuration = Number(req.headers['x-call-duration'] || req.query.durationSec || 0);
      const clientDurationSec =
        Number.isFinite(rawDuration) && rawDuration > 0 ? Math.min(Math.round(rawDuration), 86400) : 0;

      if (!callId || callId.length > 128 || !mongoose.Types.ObjectId.isValid(dmRoomId)) {
        return res.status(400).json({ error: 'Valid callId and dmRoomId are required.' });
      }

      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        return res.status(400).json({ error: 'Recording audio payload is empty.' });
      }

      if (req.body.length > MAX_RECORDING_BYTES) {
        return res.status(413).json({ error: 'Recording exceeds 25MB limit.' });
      }

      const rawMimeHeader =
        req.headers['x-recording-mime'] || req.headers['content-type'] || 'audio/webm';
      const mimeType =
        normalizeRecordingMime(rawMimeHeader) ||
        (String(rawMimeHeader).toLowerCase().includes('octet-stream') ? 'audio/webm' : '');
      if (!mimeType) {
        return res.status(400).json({ error: 'Unsupported recording audio format.' });
      }

      const roomQuery = Room.findById(dmRoomId).select('isDM dmParticipants');
      const roomDoc = typeof roomQuery?.lean === 'function' ? await roomQuery.lean() : await roomQuery;
      if (!roomDoc || !roomDoc.isDM) {
        return res.status(404).json({ error: 'DM room not found.' });
      }

      const participantIds = (roomDoc.dmParticipants || []).map((p) => (p?._id || p)?.toString?.()).filter(Boolean);
      if (!participantIds.includes(uid) || participantIds.length !== 2) {
        return res.status(403).json({ error: 'Only call participants may submit a call recording.' });
      }

      const io = req.app.get('io');
      const liveOrRecent =
        typeof io?.verifyCallParticipant === 'function' ? io.verifyCallParticipant(callId, uid) : null;

      let callMeta = liveOrRecent;
      if (!callMeta || String(callMeta.dmRoomId) !== dmRoomId) {
        const msgQuery = Message.findOne({
          room: dmRoomId,
          messageType: 'call',
          'callInfo.callId': callId
        }).select('callInfo');
        const loggedCall = typeof msgQuery?.lean === 'function' ? await msgQuery.lean() : await msgQuery;
        if (!loggedCall?.callInfo) {
          return res.status(403).json({ error: 'Call session could not be verified.' });
        }
        callMeta = {
          callId,
          dmRoomId,
          callerId: loggedCall.callInfo.callerId?.toString?.() || participantIds[0],
          recipientId: loggedCall.callInfo.recipientId?.toString?.() || participantIds[1],
          durationSec: loggedCall.callInfo.durationSec || 0
        };
      }

      const callerId = String(callMeta.callerId);
      const recipientId = String(callMeta.recipientId);
      if (uid !== callerId && uid !== recipientId) {
        return res.status(403).json({ error: 'Unauthorized recording uploader.' });
      }

      const effectiveDuration = Math.max(clientDurationSec, Number(callMeta.durationSec) || 0);
      const existing = await CallRecording.findOne({ callId }).lean();
      if (existing) {
        const existingIsFromCaller = String(existing.uploadedBy) === callerId;
        const incomingIsFromCaller = uid === callerId;
        const keepExisting =
          existing.sizeBytes >= req.body.length * 0.9 && (existingIsFromCaller || !incomingIsFromCaller);
        if (keepExisting) {
          return res.json({ ok: true, deduplicated: true, recordingId: existing._id });
        }
      }

      const ext = getExtFromMime(mimeType);
      const gridFsFileId = await uploadRecordingBuffer({
        buffer: req.body,
        filename: `call-${callId}-${Date.now()}.${ext}`,
        contentType: mimeType,
        metadata: {
          callId,
          dmRoomId,
          callerId,
          recipientId,
          uploadedBy: uid
        }
      });

      if (existing) {
        const updated = await CallRecording.findOneAndUpdate(
          { _id: existing._id },
          {
            durationSec: Math.max(existing.durationSec || 0, effectiveDuration),
            mimeType,
            sizeBytes: req.body.length,
            gridFsFileId,
            uploadedBy: uid
          },
          { returnDocument: 'after' }
        ).lean();
        await deleteRecordingFile(existing.gridFsFileId);
        return res.status(200).json({ ok: true, recordingId: updated?._id || existing._id });
      }

      try {
        const created = await CallRecording.create({
          callId,
          dmRoom: dmRoomId,
          caller: callerId,
          recipient: recipientId,
          participants: [callerId, recipientId],
          durationSec: effectiveDuration,
          mimeType,
          sizeBytes: req.body.length,
          gridFsFileId,
          uploadedBy: uid
        });
        return res.status(201).json({ ok: true, recordingId: created._id });
      } catch (createErr) {
        if (createErr?.code === 11000) {
          await deleteRecordingFile(gridFsFileId);
          return res.json({ ok: true, deduplicated: true });
        }
        await deleteRecordingFile(gridFsFileId);
        throw createErr;
      }
    } catch (error) {
      console.error('❌ Error saving call recording:', error);
      return res.status(500).json({ error: 'Failed to store call recording.' });
    }
  }
);

// Retrieve active incoming call for user when waking up from closed-app notification
router.get('/pending', authMiddleware, (req, res) => {
  const io = req.app.get('io');
  const pending =
    typeof io?.getPendingIncomingCallForUser === 'function'
      ? io.getPendingIncomingCallForUser(req.userId)
      : null;
  res.json({ call: pending || null });
});

// Allow native Android incoming call notification Decline button to decline directly via HTTPS
router.post('/:callId/decline', authMiddleware, async (req, res) => {
  try {
    const io = req.app.get('io');
    if (typeof io?.declineCallByUser !== 'function') {
      return res.status(503).json({ ok: false, error: 'Call service unavailable' });
    }
    const result = await io.declineCallByUser(req.params.callId, req.userId);
    if (!result?.ok) {
      return res.status(404).json({ ok: false, error: 'Incoming call is no longer ringing' });
    }
    return res.json({ ok: true, callId: result.callId });
  } catch (error) {
    console.error('❌ HTTP call decline error:', error);
    return res.status(500).json({ ok: false, error: 'Failed to decline call' });
  }
});

module.exports = router;
