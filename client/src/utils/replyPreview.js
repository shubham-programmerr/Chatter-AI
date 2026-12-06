const MAX_CLIENT_SNIPPET_CHARS = 180;

/**
 * Normalize either a full message object or a persisted `replyTo` snapshot
 * into consistent sender, mediaType, deletion state, and preview text.
 */
export function formatReplyPreviewData(source) {
  if (!source) return null;
  const isDeleted = Boolean(source.isDeleted);
  const isBot = Boolean(source.isBot);
  const senderLabel = isBot
    ? 'Rivo'
    : (source.sender?.username || source.senderUsername || 'User');

  if (isDeleted) {
    return {
      senderLabel,
      isBot,
      isDeleted: true,
      mediaType: '',
      rawSnippet: 'This message was deleted',
      previewText: '🚫 This message was deleted'
    };
  }

  const mediaType =
    source.mediaType ||
    (source.audioUrl ? 'voice' : source.fileUrl ? 'photo' : '');

  const normalized =
    typeof source.content === 'string'
      ? source.content.replace(/\s+/g, ' ').trim()
      : '';
  const rawSnippet =
    normalized.length > MAX_CLIENT_SNIPPET_CHARS
      ? `${normalized.slice(0, MAX_CLIENT_SNIPPET_CHARS - 3).trimEnd()}...`
      : normalized;

  let previewText = rawSnippet;
  if (mediaType === 'voice') {
    previewText = rawSnippet ? `🎤 ${rawSnippet}` : '🎤 Voice message';
  } else if (mediaType === 'photo') {
    previewText = rawSnippet ? `📷 ${rawSnippet}` : '📷 Photo';
  }

  return {
    senderLabel,
    isBot,
    isDeleted: false,
    mediaType,
    rawSnippet: rawSnippet || (mediaType === 'voice' ? 'Voice message' : mediaType === 'photo' ? 'Photo' : ''),
    previewText
  };
}

export function buildOptimisticReplySnapshot(targetMessage) {
  if (!targetMessage?._id || targetMessage.isDeleted) return null;
  const formatted = formatReplyPreviewData(targetMessage);
  if (!formatted) return null;

  return {
    messageId: targetMessage._id,
    senderUsername: formatted.senderLabel,
    isBot: formatted.isBot,
    content: formatted.rawSnippet,
    mediaType: formatted.mediaType
  };
}
