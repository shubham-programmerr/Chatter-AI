const DELETED_MESSAGE_PLACEHOLDER = 'This message was deleted';

/**
 * Strip original text, media, reactions, and deleter metadata from soft-deleted messages
 * for non-admin users while preserving full deleted details for admins.
 */
const redactDeletedMessage = (msg, { isAdmin = false } = {}) => {
  if (!msg) return msg;
  const plain = typeof msg.toObject === 'function' ? msg.toObject() : { ...msg };
  if (!plain.isDeleted || isAdmin) {
    return plain;
  }

  return {
    ...plain,
    content: '',
    fileUrl: '',
    audioUrl: '',
    audioDuration: 0,
    reactions: [],
    flaggedWords: [],
    roomInvite: null,
    deletedBy: null
  };
};

module.exports = {
  DELETED_MESSAGE_PLACEHOLDER,
  redactDeletedMessage
};
