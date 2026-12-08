const crypto = require('crypto');

const UNIQUE_ID_PREFIX = 'CH-';
const UNIQUE_ID_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const UNIQUE_ID_LENGTH = 6;
const UNIQUE_ID_REGEX = /^CH-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/;
const BARE_CODE_REGEX = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/;

/**
 * Normalize user-entered Unique IDs (e.g. "ch-7k9p2m", "ch 7k9p2m", "7k9p2m") into "CH-7K9P2M".
 * Returns null if the input does not match the strict 6-character code shape.
 */
const normalizeUniqueId = (raw) => {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().toUpperCase().replace(/[\s_]+/g, '');
  if (!cleaned) return null;

  if (UNIQUE_ID_REGEX.test(cleaned)) {
    return cleaned;
  }
  if (cleaned.startsWith('CH') && !cleaned.startsWith(UNIQUE_ID_PREFIX)) {
    const body = cleaned.slice(2).replace(/^-+/, '');
    if (BARE_CODE_REGEX.test(body)) {
      return `${UNIQUE_ID_PREFIX}${body}`;
    }
  }
  if (cleaned.startsWith(UNIQUE_ID_PREFIX)) {
    const body = cleaned.slice(UNIQUE_ID_PREFIX.length);
    if (BARE_CODE_REGEX.test(body)) {
      return `${UNIQUE_ID_PREFIX}${body}`;
    }
    return null;
  }
  if (BARE_CODE_REGEX.test(cleaned)) {
    return `${UNIQUE_ID_PREFIX}${cleaned}`;
  }
  return null;
};

const generateUniqueIdCandidate = () => {
  let code = '';
  for (let i = 0; i < UNIQUE_ID_LENGTH; i += 1) {
    code += UNIQUE_ID_ALPHABET[crypto.randomInt(0, UNIQUE_ID_ALPHABET.length)];
  }
  return `${UNIQUE_ID_PREFIX}${code}`;
};

const allocateUniqueUserId = async (UserModel, maxAttempts = 12) => {
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const candidate = generateUniqueIdCandidate();
    if (typeof UserModel?.exists === 'function') {
      const taken = await UserModel.exists({ uniqueId: candidate });
      if (taken) continue;
    } else if (typeof UserModel?.findOne === 'function') {
      const taken = await UserModel.findOne({ uniqueId: candidate }).select('_id').lean();
      if (taken) continue;
    }
    return candidate;
  }
  throw new Error('Failed to allocate unique user ID');
};

/**
 * Lazily assigns a permanent Unique ID to legacy users created before uniqueId existed.
 * Uses conditional atomic update so concurrent requests never overwrite an assigned ID.
 */
const ensureUserUniqueId = async (UserModel, userDocOrPlain) => {
  if (!userDocOrPlain?._id) return null;
  const existing = normalizeUniqueId(userDocOrPlain.uniqueId);
  if (existing) {
    userDocOrPlain.uniqueId = existing;
    return existing;
  }

  if (typeof UserModel?.findOneAndUpdate !== 'function') {
    return null;
  }

  for (let attempt = 0; attempt < 12; attempt += 1) {
    const candidate = generateUniqueIdCandidate();
    try {
      const updated = await UserModel.findOneAndUpdate(
        {
          _id: userDocOrPlain._id,
          $or: [
            { uniqueId: { $exists: false } },
            { uniqueId: null },
            { uniqueId: '' }
          ]
        },
        { $set: { uniqueId: candidate } },
        { returnDocument: 'after', timestamps: false }
      ).select('uniqueId').lean();

      if (updated?.uniqueId) {
        userDocOrPlain.uniqueId = updated.uniqueId;
        return updated.uniqueId;
      }

      // Another concurrent request assigned it first; re-read it cleanly
      const fresh = await UserModel.findById(userDocOrPlain._id).select('uniqueId').lean();
      if (fresh?.uniqueId) {
        userDocOrPlain.uniqueId = fresh.uniqueId;
        return fresh.uniqueId;
      }
    } catch (err) {
      if (err?.code === 11000) continue;
      throw err;
    }
  }
  return null;
};

const backfillMissingUniqueIds = async (UserModel) => {
  if (typeof UserModel?.find !== 'function') return 0;
  const missingUsers = await UserModel.find({
    $or: [
      { uniqueId: { $exists: false } },
      { uniqueId: null },
      { uniqueId: '' }
    ]
  })
    .select('_id uniqueId')
    .lean();

  let assignedCount = 0;
  for (const u of missingUsers) {
    const assigned = await ensureUserUniqueId(UserModel, u);
    if (assigned) assignedCount += 1;
  }
  return assignedCount;
};

module.exports = {
  UNIQUE_ID_REGEX,
  normalizeUniqueId,
  generateUniqueIdCandidate,
  allocateUniqueUserId,
  ensureUserUniqueId,
  backfillMissingUniqueIds
};
