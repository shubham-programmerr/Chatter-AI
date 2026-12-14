const { sendFcmEventToUser, isFcmConfigured } = require('./fcmPush');

const HEARTBEAT_MS = 18000;

const subscribersByUser = new Map();

const writeSseEvent = (res, eventName, payload) => {
  if (!res || res.writableEnded || res.destroyed) return false;
  try {
    const serialized = JSON.stringify(payload || {});
    res.write(`event: ${eventName}\ndata: ${serialized}\n\n`);
    if (typeof res.flush === 'function') {
      res.flush();
    }
    return true;
  } catch {
    return false;
  }
};

const removeSubscriber = (userId, entry) => {
  if (!entry) return;
  if (entry.heartbeatTimer) {
    clearInterval(entry.heartbeatTimer);
    entry.heartbeatTimer = null;
  }
  const set = subscribersByUser.get(userId);
  if (set) {
    set.delete(entry);
    if (set.size === 0) {
      subscribersByUser.delete(userId);
    }
  }
};

const addSubscriber = (userId, res) => {
  const uid = userId ? String(userId) : '';
  if (!uid || !res) return () => {};

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') {
    res.flushHeaders();
  }

  const entry = { res, heartbeatTimer: null };
  if (!subscribersByUser.has(uid)) {
    subscribersByUser.set(uid, new Set());
  }
  subscribersByUser.get(uid).add(entry);

  try {
    res.write(': connected\n\n');
    if (typeof res.flush === 'function') {
      res.flush();
    }
  } catch {
    removeSubscriber(uid, entry);
    return () => {};
  }

  entry.heartbeatTimer = setInterval(() => {
    if (res.writableEnded || res.destroyed) {
      removeSubscriber(uid, entry);
      return;
    }
    try {
      res.write(': ping\n\n');
      if (typeof res.flush === 'function') {
        res.flush();
      }
    } catch {
      removeSubscriber(uid, entry);
    }
  }, HEARTBEAT_MS);
  if (typeof entry.heartbeatTimer.unref === 'function') {
    entry.heartbeatTimer.unref();
  }

  return () => removeSubscriber(uid, entry);
};

const hasActiveSubscriber = (userId) => {
  const uid = userId ? String(userId) : '';
  if (!uid) return false;
  const set = subscribersByUser.get(uid);
  if (!set || set.size === 0) return false;

  for (const entry of Array.from(set)) {
    if (!entry?.res || entry.res.writableEnded || entry.res.destroyed) {
      removeSubscriber(uid, entry);
    }
  }
  return Boolean(subscribersByUser.get(uid)?.size > 0);
};

const sendToUser = (userId, eventName, payload) => {
  const uid = userId ? String(userId) : '';
  if (!uid || !eventName) return 0;

  if (isFcmConfigured()) {
    sendFcmEventToUser(uid, eventName, payload).catch(() => {});
  }

  const set = subscribersByUser.get(uid);
  if (!set || set.size === 0) return 0;

  let delivered = 0;
  for (const entry of Array.from(set)) {
    if (writeSseEvent(entry.res, eventName, payload)) {
      delivered += 1;
    } else {
      removeSubscriber(uid, entry);
    }
  }
  return delivered;
};

module.exports = {
  addSubscriber,
  hasActiveSubscriber,
  sendToUser,
  getActiveUserCount: () => subscribersByUser.size
};
