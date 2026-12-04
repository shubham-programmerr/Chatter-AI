const escapeRegExp = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const EXPLICIT_BOT_TAG_RE = /(?:^|[^A-Za-z0-9_])@(?:bot|rivo|riv)\b/i;
const NATURAL_BOT_NAME_RE = /\b(?:rivo|riv)\b/i;

/**
 * Return true when a chat message addresses the AI bot Rivo (`rivo`, `riv`, `@rivo`, `@riv`, or `@bot`).
 */
export const isBotTriggerMessage = (text) => {
  if (typeof text !== 'string' || !text.trim()) return false;
  const withoutLinksOrEmails = text.replace(/https?:\/\/\S+|\S+@\S+\.\S+/g, ' ');
  return EXPLICIT_BOT_TAG_RE.test(withoutLinksOrEmails) || NATURAL_BOT_NAME_RE.test(withoutLinksOrEmails);
};

/**
 * Return other members currently online in the room (deduplicated by _id).
 */
export const getOnlineMentionTargets = (users, currentUserId) => {
  if (!Array.isArray(users)) return [];
  const seen = new Set();
  const selfId = currentUserId ? String(currentUserId) : '';

  return users.filter((u) => {
    if (!u || !u.isOnline || !u.username) return false;
    const id = u._id ? String(u._id) : u.username;
    if (selfId && id === selfId) return false;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
};

/**
 * Detect an active `@query` immediately before the cursor (not inside an email address).
 */
export const findActiveMentionQuery = (text, cursorPos = null) => {
  if (typeof text !== 'string') return null;
  const end = typeof cursorPos === 'number' ? Math.max(0, Math.min(cursorPos, text.length)) : text.length;
  const beforeCursor = text.slice(0, end);
  const match = beforeCursor.match(/(?:^|\s)(@([^\s@]*))$/);
  if (!match) return null;

  const atToken = match[1];
  const start = beforeCursor.length - atToken.length;
  return {
    start,
    end,
    query: match[2]
  };
};

/**
 * Rank online member suggestions matching a query (startsWith first, then contains).
 */
export const filterMentionSuggestions = (onlineTargets, query = '') => {
  if (!Array.isArray(onlineTargets)) return [];
  const q = query.trim().toLowerCase();
  if (!q) {
    return [...onlineTargets].sort((a, b) => a.username.localeCompare(b.username));
  }

  return onlineTargets
    .filter((u) => u.username?.toLowerCase().includes(q))
    .sort((a, b) => {
      const aStarts = a.username.toLowerCase().startsWith(q) ? 0 : 1;
      const bStarts = b.username.toLowerCase().startsWith(q) ? 0 : 1;
      if (aStarts !== bStarts) return aStarts - bStarts;
      return a.username.localeCompare(b.username);
    });
};

/**
 * Replace an active @query (or insert at cursor) with `@username `, returning updated text and cursor index.
 */
export const applyMentionSelection = (text, mentionMatch, username, cursorPos = null) => {
  const value = typeof text === 'string' ? text : '';
  if (!username) return { nextText: value, nextCursor: value.length };

  if (mentionMatch) {
    const before = value.slice(0, mentionMatch.start);
    const after = value.slice(mentionMatch.end);
    const hasTrailingSpace = after.startsWith(' ');
    const inserted = `@${username}${hasTrailingSpace ? '' : ' '}`;
    const nextCursor = before.length + inserted.length + (hasTrailingSpace ? 1 : 0);
    return {
      nextText: `${before}${inserted}${after}`,
      nextCursor
    };
  }

  const pos = typeof cursorPos === 'number' ? Math.max(0, Math.min(cursorPos, value.length)) : value.length;
  const before = value.slice(0, pos);
  const after = value.slice(pos);
  const needsLeadingSpace = before.length > 0 && !/\s$/.test(before);
  const hasTrailingSpace = after.startsWith(' ');
  const prefix = needsLeadingSpace ? ' ' : '';
  const inserted = `${prefix}@${username}${hasTrailingSpace ? '' : ' '}`;
  return {
    nextText: `${before}${inserted}${after}`,
    nextCursor: before.length + inserted.length + (hasTrailingSpace ? 1 : 0)
  };
};

/**
 * Split message text into plain and `@mention` segments without relying on regex lookbehind.
 */
export const splitMessageWithMentions = (content, knownUsernames = [], currentUsername = '') => {
  if (typeof content !== 'string' || !content) return [{ text: content || '', isMention: false, isSelf: false }];

  const normalizedNames = Array.from(
    new Set(
      ['rivo', 'riv', 'bot', currentUsername, ...(knownUsernames || [])]
        .filter((n) => typeof n === 'string' && n.trim().length > 0)
        .map((n) => n.trim())
    )
  ).sort((a, b) => b.length - a.length);

  const knownBranch = normalizedNames.length > 0 ? `${normalizedNames.map(escapeRegExp).join('|')}|` : '';
  const pattern = new RegExp(`(^|[^A-Za-z0-9_])(@(?:${knownBranch}[A-Za-z0-9_]+))`, 'gi');

  const segments = [];
  let lastIndex = 0;
  let match;
  const selfLower = (currentUsername || '').trim().toLowerCase();

  while ((match = pattern.exec(content)) !== null) {
    const fullIdx = match.index;
    const leading = match[1];
    const token = match[2];
    const tokenStart = fullIdx + leading.length;

    if (tokenStart > lastIndex) {
      segments.push({
        text: content.slice(lastIndex, tokenStart),
        isMention: false,
        isSelf: false
      });
    }

    const mentionedName = token.slice(1).toLowerCase();
    segments.push({
      text: token,
      isMention: true,
      isBot: mentionedName === 'bot' || mentionedName === 'rivo' || mentionedName === 'riv',
      isSelf: Boolean(selfLower && mentionedName === selfLower)
    });

    lastIndex = tokenStart + token.length;
  }

  if (lastIndex < content.length) {
    segments.push({
      text: content.slice(lastIndex),
      isMention: false,
      isSelf: false
    });
  }

  return segments.length > 0 ? segments : [{ text: content, isMention: false, isSelf: false }];
};
