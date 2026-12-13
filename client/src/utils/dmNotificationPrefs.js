const PREFS_STORAGE_PREFIX = 'chatterai_dm_notif_prefs_v1_';
const DM_PREFS_EVENT = 'chatterai:dm-prefs-changed';

export const DEFAULT_DM_PREFS = Object.freeze({
  messageNotifications: true,
  mutedNotifications: false,
  callRinging: true
});

const memoryPrefsByUser = new Map();

export const normalizeDmPrefs = (raw = null) => {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_DM_PREFS };
  }
  const hasMuted = typeof raw.mutedNotifications === 'boolean';
  const hasMsg = typeof raw.messageNotifications === 'boolean';
  const mutedNotifications = hasMuted
    ? Boolean(raw.mutedNotifications)
    : hasMsg
      ? !raw.messageNotifications
      : false;
  const callRinging = raw.callRinging !== undefined ? Boolean(raw.callRinging) : true;
  return {
    messageNotifications: !mutedNotifications,
    mutedNotifications,
    callRinging
  };
};

const readStoredMap = (userId) => {
  const uid = userId ? String(userId) : '';
  if (!uid) return {};
  if (memoryPrefsByUser.has(uid)) {
    return memoryPrefsByUser.get(uid);
  }
  let parsed = {};
  if (typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(`${PREFS_STORAGE_PREFIX}${uid}`);
      const candidate = raw ? JSON.parse(raw) : null;
      if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
        parsed = candidate;
      }
    } catch {
      parsed = {};
    }
  }
  memoryPrefsByUser.set(uid, parsed);
  return parsed;
};

const writeStoredMap = (userId, map) => {
  const uid = userId ? String(userId) : '';
  if (!uid) return;
  memoryPrefsByUser.set(uid, map);
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(`${PREFS_STORAGE_PREFIX}${uid}`, JSON.stringify(map));
    } catch {
      // Ignore storage quota errors
    }
  }
};

export const getDmPrefsForRoom = (userId, roomId) => {
  const rid = roomId ? String(roomId) : '';
  if (!userId || !rid) return { ...DEFAULT_DM_PREFS };
  const map = readStoredMap(userId);
  return normalizeDmPrefs(map[rid]);
};

export const setDmPrefsForRoom = (userId, roomId, nextRawPrefs, { emitEvent = true } = {}) => {
  const uid = userId ? String(userId) : '';
  const rid = roomId ? String(roomId) : '';
  const normalized = normalizeDmPrefs(nextRawPrefs);
  if (!uid || !rid) return normalized;

  const existingMap = readStoredMap(uid);
  const current = normalizeDmPrefs(existingMap[rid]);
  const changed =
    current.mutedNotifications !== normalized.mutedNotifications ||
    current.callRinging !== normalized.callRinging;

  const updatedMap = {
    ...existingMap,
    [rid]: normalized
  };
  writeStoredMap(uid, updatedMap);

  if (emitEvent && changed && typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(
      new CustomEvent(DM_PREFS_EVENT, {
        detail: { userId: uid, roomId: rid, prefs: normalized }
      })
    );
  }
  return normalized;
};

export const bulkSyncDmPrefsFromThreads = (userId, dmThreads = []) => {
  const uid = userId ? String(userId) : '';
  if (!uid || !Array.isArray(dmThreads) || dmThreads.length === 0) return;

  const existingMap = readStoredMap(uid);
  let nextMap = existingMap;
  let dirty = false;

  dmThreads.forEach((thread) => {
    const rid = thread?.roomId ? String(thread.roomId) : '';
    if (!rid || !thread.notificationPrefs) return;
    const normalized = normalizeDmPrefs(thread.notificationPrefs);
    const prev = normalizeDmPrefs(nextMap[rid]);
    if (
      !nextMap[rid] ||
      prev.mutedNotifications !== normalized.mutedNotifications ||
      prev.callRinging !== normalized.callRinging
    ) {
      if (!dirty) {
        nextMap = { ...existingMap };
        dirty = true;
      }
      nextMap[rid] = normalized;
    }
  });

  if (dirty) {
    writeStoredMap(uid, nextMap);
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent(DM_PREFS_EVENT, { detail: { userId: uid } }));
    }
  }
};

export const subscribeDmPrefsChanged = (listener) => {
  if (typeof window === 'undefined' || typeof listener !== 'function') return () => {};
  const handler = (event) => listener(event?.detail || {});
  window.addEventListener(DM_PREFS_EVENT, handler);
  return () => window.removeEventListener(DM_PREFS_EVENT, handler);
};
