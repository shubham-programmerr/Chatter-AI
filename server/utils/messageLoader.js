const Message = require('../models/Message');
const User = require('../models/User');
const { sanitizeProfilePicture } = require('./avatarFilter');
const { formatSeenByFromMap } = require('./seenReceipts');
const { redactDeletedMessage } = require('./messageRedaction');
const { redactDeletedReplyQuotes } = require('./replyHelper');

const DEFAULT_COMPACT_LIMIT = 30;
const MAX_COMPACT_LIMIT = 60;

/**
 * Load compact room messages (with optional cursor pagination via `before`) and hydrate
 * sender, seen-by, and admin deletedBy user profiles in a minimal set of queries.
 */
const fetchCompactRoomMessages = async ({
  roomId,
  page = 1,
  limit = DEFAULT_COMPACT_LIMIT,
  before = null,
  isAdmin = false
}) => {
  const parsedLimit = Math.min(Math.max(parseInt(limit, 10) || DEFAULT_COMPACT_LIMIT, 1), MAX_COMPACT_LIMIT);
  const parsedPage = Math.max(parseInt(page, 10) || 1, 1);

  const queryFilter = { room: roomId };
  let skip = (parsedPage - 1) * parsedLimit;

  if (before) {
    const beforeDate = new Date(before);
    if (!Number.isNaN(beforeDate.getTime())) {
      queryFilter.createdAt = { $lt: beforeDate };
      skip = 0;
    }
  }

  const rawMessages = await Message.find(queryFilter)
    .populate('sender', 'username')
    .sort({ createdAt: -1 })
    .skip(skip)
    .limit(parsedLimit + 1)
    .lean();

  const hasMore = rawMessages.length > parsedLimit;
  const sliced = hasMore ? rawMessages.slice(0, parsedLimit) : rawMessages;

  const senderIds = sliced.map((m) => m.sender?._id?.toString()).filter(Boolean);
  const seenUserIds = sliced.flatMap((m) =>
    (m.seenBy || []).map((s) => s?.user?.toString()).filter(Boolean)
  );
  const deletedByIds = isAdmin
    ? sliced.map((m) => (m.isDeleted && m.deletedBy ? m.deletedBy.toString() : null)).filter(Boolean)
    : [];
  const allProfileIds = [...new Set([...senderIds, ...seenUserIds, ...deletedByIds])];

  const profiles = {};
  const allUsersMap = {};
  if (allProfileIds.length > 0) {
    const userDocs = await User.find({ _id: { $in: allProfileIds } })
      .select('username avatar profilePicture isAdmin')
      .lean();
    const senderIdSet = new Set(senderIds);
    userDocs.forEach((u) => {
      const idStr = u._id.toString();
      allUsersMap[idStr] = u;
      if (senderIdSet.has(idStr)) {
        profiles[idStr] = {
          username: u.username,
          avatar: '',
          profilePicture: sanitizeProfilePicture(u.profilePicture)
        };
      }
    });
  }

  const hydratedMessages = sliced.reverse().map((m) => {
    const deletedById = isAdmin && m.isDeleted && m.deletedBy ? m.deletedBy.toString() : '';
    const deletedByUser =
      deletedById && allUsersMap[deletedById]
        ? { _id: deletedById, username: allUsersMap[deletedById].username || 'User' }
        : null;

    return redactDeletedMessage(
      {
        ...m,
        seenBy: formatSeenByFromMap(m.seenBy, allUsersMap, m.sender?._id),
        ...(deletedByUser ? { deletedBy: deletedByUser } : {})
      },
      { isAdmin }
    );
  });

  const finalMessages = await redactDeletedReplyQuotes(hydratedMessages, { isAdmin });

  return {
    messages: finalMessages,
    profiles,
    hasMore
  };
};

module.exports = {
  DEFAULT_COMPACT_LIMIT,
  MAX_COMPACT_LIMIT,
  fetchCompactRoomMessages
};
