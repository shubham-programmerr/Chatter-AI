const mongoose = require('mongoose');
const Message = require('../models/Message');

const MAX_REPLY_SNIPPET_CHARS = 180;
const DELETED_REPLY_PLACEHOLDER = 'This message was deleted';

function inferReplyMediaType(msg) {
  if (!msg) return '';
  if (msg.audioUrl) return 'voice';
  if (msg.fileUrl) return 'photo';
  return '';
}

function buildReplySnippet(msg) {
  const raw = typeof msg?.content === 'string' ? msg.content.replace(/\s+/g, ' ').trim() : '';
  if (raw) {
    return raw.length > MAX_REPLY_SNIPPET_CHARS
      ? `${raw.slice(0, MAX_REPLY_SNIPPET_CHARS - 3).trimEnd()}...`
      : raw;
  }
  if (msg?.roomInvite?.roomName) {
    return `📩 Invite to #${msg.roomInvite.roomName}`;
  }
  const mediaType = inferReplyMediaType(msg);
  if (mediaType === 'voice') return 'Voice message';
  if (mediaType === 'photo') return 'Photo';
  return '';
}

/**
 * Resolve a quoted target message from the database and validate that it
 * belongs to the same room, has not been deleted, and is a real user/bot message.
 * Prevents clients from spoofing quote snapshots across rooms or deleted messages.
 */
async function resolveValidatedReplySnapshot(roomId, replyToId) {
  if (!roomId || !replyToId) return null;
  const targetId = String(replyToId).trim();
  if (!mongoose.isValidObjectId(targetId)) return null;
  if (typeof Message.findOne !== 'function') return null;

  const query = Message.findOne({
    _id: targetId,
    room: roomId,
    isDeleted: { $ne: true },
    senderUsername: { $ne: 'System' }
  });
  const target = typeof query?.select === 'function'
    ? await query.select('_id senderUsername isBot content fileUrl audioUrl').lean()
    : await query;

  if (!target) return null;

  return {
    messageId: target._id,
    senderUsername: target.isBot ? 'Rivo' : (target.senderUsername || 'User'),
    isBot: Boolean(target.isBot),
    content: buildReplySnippet(target),
    mediaType: inferReplyMediaType(target)
  };
}

async function resolveValidatedPinSnapshot(roomId, messageId, pinnedByUsername = '') {
  const base = await resolveValidatedReplySnapshot(roomId, messageId);
  if (!base) return null;
  return {
    ...base,
    pinnedBy: typeof pinnedByUsername === 'string' ? pinnedByUsername.trim() : '',
    pinnedAt: new Date()
  };
}

/**
 * Redact quoted message previews for non-admin viewers whenever the referenced
 * original message has since been soft-deleted.
 */
async function redactDeletedReplyQuotes(messages, { isAdmin = false } = {}) {
  if (isAdmin || !Array.isArray(messages) || messages.length === 0) {
    return messages;
  }
  if (typeof Message.find !== 'function') {
    return messages;
  }

  const targetIdSet = new Set();
  for (const msg of messages) {
    const refId = msg?.replyTo?.messageId;
    if (refId && mongoose.isValidObjectId(String(refId))) {
      targetIdSet.add(String(refId));
    }
  }

  if (targetIdSet.size === 0) {
    return messages;
  }

  const query = Message.find({
    _id: { $in: Array.from(targetIdSet) },
    isDeleted: true
  });
  const deletedRows = typeof query?.select === 'function'
    ? await query.select('_id').lean()
    : await query;

  if (!Array.isArray(deletedRows) || deletedRows.length === 0) {
    return messages;
  }

  const deletedIds = new Set(deletedRows.map((row) => String(row._id)));
  return messages.map((msg) => {
    const refId = msg?.replyTo?.messageId ? String(msg.replyTo.messageId) : '';
    if (!refId || !deletedIds.has(refId)) {
      return msg;
    }
    return {
      ...msg,
      replyTo: {
        ...msg.replyTo,
        content: DELETED_REPLY_PLACEHOLDER,
        mediaType: '',
        isDeleted: true
      }
    };
  });
}

module.exports = {
  MAX_REPLY_SNIPPET_CHARS,
  DELETED_REPLY_PLACEHOLDER,
  inferReplyMediaType,
  buildReplySnippet,
  resolveValidatedReplySnapshot,
  resolveValidatedPinSnapshot,
  redactDeletedReplyQuotes
};
