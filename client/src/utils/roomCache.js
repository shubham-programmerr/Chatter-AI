import axios from 'axios';

const ROOM_LIST_PREFIX = 'chatterai_rooms_cache_v2_';
const FRIENDS_OVERVIEW_PREFIX = 'chatterai_friends_cache_v1_';
const CHAT_STATE_PREFIX = 'chatterai_chat_cache_v1_';
const MAX_CHAT_CACHE_JSON_CHARS = 1500000;
const MAX_PERSISTENT_CACHE_JSON_CHARS = 350000;
const API_WAKE_TIMEOUT_MS = 35000;
const PREFETCH_FRESH_MS = 15000;
const FRIENDS_PREFETCH_FRESH_MS = 12000;

const inflightBootstraps = new Map();
const inflightFriendsOverviews = new Map();

export const hydrateCompactMessages = (rawMessages = [], profiles = {}) =>
  rawMessages.map((msg) => {
    const senderId = msg.sender?._id;
    if (!senderId || !profiles[senderId]) return msg;
    return {
      ...msg,
      sender: { ...msg.sender, ...profiles[senderId] }
    };
  });

const CACHE_KEY_PREFIXES = [
  'chatterai_rooms_cache_',
  FRIENDS_OVERVIEW_PREFIX,
  CHAT_STATE_PREFIX
];

const getCacheStorages = () => {
  const storages = [];
  try {
    if (typeof localStorage !== 'undefined') storages.push(localStorage);
  } catch {
    // Ignore storage access failures
  }
  try {
    if (typeof sessionStorage !== 'undefined') storages.push(sessionStorage);
  } catch {
    // Ignore storage access failures
  }
  return storages;
};

const resolveStorage = (persistent = false) => {
  try {
    if (persistent && typeof localStorage !== 'undefined') return localStorage;
  } catch {
    // Fall back to sessionStorage
  }
  try {
    if (typeof sessionStorage !== 'undefined') return sessionStorage;
  } catch {
    // Ignore storage access failures
  }
  return null;
};

const safeReadJson = (key, { persistent = false } = {}) => {
  const storages = [];
  const primary = resolveStorage(persistent);
  if (primary) storages.push(primary);
  if (persistent) {
    try {
      if (typeof sessionStorage !== 'undefined' && sessionStorage !== primary) {
        storages.push(sessionStorage);
      }
    } catch {
      // Ignore storage access failures
    }
  }
  for (const storage of storages) {
    try {
      const raw = storage.getItem(key);
      if (raw) return JSON.parse(raw);
    } catch {
      // Ignore storage parse/access errors and check next storage
    }
  }
  return null;
};

const safeWriteJson = (
  key,
  value,
  { persistent = false, maxChars = MAX_CHAT_CACHE_JSON_CHARS } = {}
) => {
  const storage = resolveStorage(persistent);
  if (!storage) return;
  try {
    const serialized = JSON.stringify(value);
    if (serialized.length > maxChars) return;
    storage.setItem(key, serialized);
  } catch {
    // Ignore storage quota / private mode failures gracefully
  }
};

export const getCachedHomeRooms = (userId, page = 1) => {
  if (!userId) return null;
  return safeReadJson(`${ROOM_LIST_PREFIX}${userId}_p${page}`, { persistent: true });
};

export const setCachedHomeRooms = (userId, page = 1, payload) => {
  if (!userId || !payload) return;
  safeWriteJson(
    `${ROOM_LIST_PREFIX}${userId}_p${page}`,
    {
      ...payload,
      cachedAt: Date.now()
    },
    { persistent: true, maxChars: MAX_PERSISTENT_CACHE_JSON_CHARS }
  );
};

export const getCachedFriendsOverview = (userId) => {
  if (!userId) return null;
  return safeReadJson(`${FRIENDS_OVERVIEW_PREFIX}${userId}`, { persistent: true });
};

export const setCachedFriendsOverview = (userId, payload) => {
  if (!userId || !payload) return;
  safeWriteJson(
    `${FRIENDS_OVERVIEW_PREFIX}${userId}`,
    {
      ...payload,
      cachedAt: Date.now()
    },
    { persistent: true, maxChars: MAX_PERSISTENT_CACHE_JSON_CHARS }
  );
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
  inflightBootstraps.clear();
  inflightFriendsOverviews.clear();
  for (const storage of getCacheStorages()) {
    try {
      const keysToRemove = [];
      for (let i = 0; i < storage.length; i += 1) {
        const k = storage.key(i);
        if (k && CACHE_KEY_PREFIXES.some((prefix) => k.startsWith(prefix))) {
          keysToRemove.push(k);
        }
      }
      keysToRemove.forEach((k) => storage.removeItem(k));
    } catch {
      // Ignore storage errors
    }
  }
};

export const fetchRoomBootstrapDeduplicated = ({ roomId, token, userId, apiUrl, prefetch = false }) => {
  if (!roomId || !token || !apiUrl) {
    return Promise.reject(new Error('Missing bootstrap parameters'));
  }
  const key = `${userId || 'anon'}:${roomId}`;
  const existing = inflightBootstraps.get(key);
  if (existing) {
    return existing;
  }

  const query = prefetch ? '?limit=30&prefetch=1' : '?limit=30';
  const reqPromise = axios
    .get(`${apiUrl}/rooms/${roomId}/bootstrap${query}`, {
      headers: { Authorization: `Bearer ${token}` },
      timeout: API_WAKE_TIMEOUT_MS
    })
    .then((response) => {
      const {
        room: fetchedRoom,
        messages: rawMessages = [],
        profiles = {},
        hasMore = false
      } = response.data || {};
      const hydratedMessages = hydrateCompactMessages(rawMessages, profiles);
      setCachedChatState(userId, roomId, {
        room: fetchedRoom,
        messages: hydratedMessages,
        profiles,
        hasMore: Boolean(hasMore)
      });
      return {
        room: fetchedRoom,
        messages: hydratedMessages,
        profiles,
        hasMore: Boolean(hasMore)
      };
    })
    .finally(() => {
      inflightBootstraps.delete(key);
    });

  inflightBootstraps.set(key, reqPromise);
  return reqPromise;
};

export const prefetchRoomBootstrap = ({ roomId, token, userId, apiUrl, prefetch = true }) => {
  if (!roomId || !token || !apiUrl) return;
  const key = `${userId || 'anon'}:${roomId}`;
  if (inflightBootstraps.has(key)) return;

  const cached = getCachedChatState(userId, roomId);
  if (cached?.cachedAt && Date.now() - cached.cachedAt < PREFETCH_FRESH_MS && Array.isArray(cached.messages)) {
    return;
  }

  fetchRoomBootstrapDeduplicated({ roomId, token, userId, apiUrl, prefetch }).catch(() => {});
};

export const fetchFriendsOverviewDeduplicated = ({ token, userId, apiUrl }) => {
  if (!token || !apiUrl) {
    return Promise.reject(new Error('Missing friends overview parameters'));
  }
  const key = String(userId || 'anon');
  const existing = inflightFriendsOverviews.get(key);
  if (existing) {
    return existing;
  }

  const reqPromise = axios
    .get(`${apiUrl}/friends/overview`, {
      headers: { Authorization: `Bearer ${token}` },
      timeout: API_WAKE_TIMEOUT_MS
    })
    .then((res) => {
      const payload = {
        friends: res.data?.friends || [],
        incomingRequests: res.data?.incomingRequests || [],
        outgoingRequests: res.data?.outgoingRequests || [],
        dmThreads: res.data?.dmThreads || []
      };
      setCachedFriendsOverview(userId, payload);
      return payload;
    })
    .finally(() => {
      inflightFriendsOverviews.delete(key);
    });

  inflightFriendsOverviews.set(key, reqPromise);
  return reqPromise;
};

export const prefetchFriendsOverview = ({ token, userId, apiUrl }) => {
  if (!token || !apiUrl) return;
  const key = String(userId || 'anon');
  if (inflightFriendsOverviews.has(key)) return;

  const cached = getCachedFriendsOverview(userId);
  if (cached?.cachedAt && Date.now() - cached.cachedAt < FRIENDS_PREFETCH_FRESH_MS) {
    return;
  }

  fetchFriendsOverviewDeduplicated({ token, userId, apiUrl }).catch(() => {});
};
