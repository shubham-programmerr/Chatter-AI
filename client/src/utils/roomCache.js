const ROOM_LIST_PREFIX = 'chatterai_rooms_cache_v1_';
const CHAT_STATE_PREFIX = 'chatterai_chat_cache_v1_';
const MAX_CHAT_CACHE_JSON_CHARS = 1500000;

const safeReadJson = (key) => {
  if (typeof sessionStorage === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

const safeWriteJson = (key, value) => {
  if (typeof sessionStorage === 'undefined') return;
  try {
    const serialized = JSON.stringify(value);
    if (serialized.length > MAX_CHAT_CACHE_JSON_CHARS) return;
    sessionStorage.setItem(key, serialized);
  } catch {
    // Ignore storage quota / private mode failures gracefully
  }
};

export const getCachedHomeRooms = (userId, page = 1) => {
  if (!userId) return null;
  return safeReadJson(`${ROOM_LIST_PREFIX}${userId}_p${page}`);
};

export const setCachedHomeRooms = (userId, page = 1, payload) => {
  if (!userId || !payload) return;
  safeWriteJson(`${ROOM_LIST_PREFIX}${userId}_p${page}`, {
    ...payload,
    cachedAt: Date.now()
  });
};

export const getCachedChatState = (userId, roomId) => {
  if (!userId || !roomId) return null;
  return safeReadJson(`${CHAT_STATE_PREFIX}${userId}_${roomId}`);
};

export const setCachedChatState = (userId, roomId, { room, messages, profiles, hasMore }) => {
  if (!userId || !roomId || !room) return;
  const recentMessages = Array.isArray(messages) ? messages.slice(-30) : [];
  const lightRoom = {
    ...room,
    users: Array.isArray(room.users)
      ? room.users.map((u) => ({
          _id: u._id,
          username: u.username,
          isOnline: Boolean(u.isOnline)
        }))
      : []
  };

  const fullPayload = {
    room: lightRoom,
    messages: recentMessages,
    profiles: profiles || {},
    hasMore: Boolean(hasMore),
    cachedAt: Date.now()
  };

  if (typeof sessionStorage === 'undefined') return;
  try {
    const serialized = JSON.stringify(fullPayload);
    if (serialized.length <= MAX_CHAT_CACHE_JSON_CHARS) {
      sessionStorage.setItem(`${CHAT_STATE_PREFIX}${userId}_${roomId}`, serialized);
      return;
    }
  } catch {
    // Fall back below when inline media exceeds quota
  }

  // Fallback: keep lightweight room header/members cached even if messages contain large media
  safeWriteJson(`${CHAT_STATE_PREFIX}${userId}_${roomId}`, {
    room: lightRoom,
    messages: null,
    profiles: {},
    hasMore: false,
    cachedAt: Date.now()
  });
};

export const clearCachedChatState = (userId, roomId) => {
  if (typeof sessionStorage === 'undefined' || !userId || !roomId) return;
  try {
    sessionStorage.removeItem(`${CHAT_STATE_PREFIX}${userId}_${roomId}`);
  } catch {
    // Ignore storage errors
  }
};

export const clearAllRoomSessionCache = () => {
  if (typeof sessionStorage === 'undefined') return;
  try {
    const keysToRemove = [];
    for (let i = 0; i < sessionStorage.length; i += 1) {
      const k = sessionStorage.key(i);
      if (k && (k.startsWith(ROOM_LIST_PREFIX) || k.startsWith(CHAT_STATE_PREFIX))) {
        keysToRemove.push(k);
      }
    }
    keysToRemove.forEach((k) => sessionStorage.removeItem(k));
  } catch {
    // Ignore storage errors
  }
};
