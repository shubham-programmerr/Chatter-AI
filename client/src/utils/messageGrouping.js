export const CONSECUTIVE_GROUP_WINDOW_MS = 30 * 1000;

export const getMessageSenderKey = (msg) => {
  if (!msg) return '';
  if (msg.messageType === 'call' || msg.messageType === 'system' || msg.senderUsername === 'System' || msg.callInfo?.status) {
    return '';
  }
  if (msg.isBot) return `bot:${msg.senderUsername || 'Rivo'}`;
  if (msg.sender?._id) return `user:${String(msg.sender._id)}`;
  const name = msg.sender?.username || msg.senderUsername || '';
  return name ? `name:${name}` : '';
};

export const isSameCalendarDay = (a, b) => {
  if (!a || !b) return true;
  const da = new Date(a);
  const db = new Date(b);
  if (Number.isNaN(da.getTime()) || Number.isNaN(db.getTime())) return true;
  return (
    da.getFullYear() === db.getFullYear() &&
    da.getMonth() === db.getMonth() &&
    da.getDate() === db.getDate()
  );
};

export const isSameConsecutiveSender = (prevMsg, currMsg) => {
  if (!prevMsg || !currMsg) return false;
  const prevKey = getMessageSenderKey(prevMsg);
  const currKey = getMessageSenderKey(currMsg);
  if (!prevKey || prevKey !== currKey) return false;
  return isSameCalendarDay(prevMsg.createdAt, currMsg.createdAt);
};

/**
 * Group consecutive messages by the same sender on the same day, breaking after 30 seconds
 * (either since the previous message or since the group's DP header) so sender DP/name reappear.
 */
export const computeConsecutiveGrouping = (
  messages = [],
  windowMs = CONSECUTIVE_GROUP_WINDOW_MS
) => {
  const result = new Array(messages.length);
  let anchorTimeMs = null;

  for (let i = 0; i < messages.length; i += 1) {
    const curr = messages[i];
    const prev = i > 0 ? messages[i - 1] : null;
    const currMs = curr?.createdAt ? new Date(curr.createdAt).getTime() : NaN;
    const prevMs = prev?.createdAt ? new Date(prev.createdAt).getTime() : NaN;

    let groupedWithPrev = false;
    if (prev && isSameConsecutiveSender(prev, curr)) {
      if (Number.isFinite(currMs) && Number.isFinite(prevMs) && Number.isFinite(anchorTimeMs)) {
        const gapSincePrev = currMs - prevMs;
        const gapSinceAnchor = currMs - anchorTimeMs;
        groupedWithPrev =
          gapSincePrev >= 0 &&
          gapSincePrev < windowMs &&
          gapSinceAnchor >= 0 &&
          gapSinceAnchor < windowMs;
      } else {
        groupedWithPrev = true;
      }
    }

    if (!groupedWithPrev) {
      anchorTimeMs = Number.isFinite(currMs) ? currMs : null;
    }

    result[i] = { groupedWithPrev, groupedWithNext: false };
    if (groupedWithPrev && i > 0) {
      result[i - 1].groupedWithNext = true;
    }
  }

  return result;
};
