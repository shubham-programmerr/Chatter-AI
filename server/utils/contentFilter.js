const IPBan = require('../models/IPBan');
const { invalidateIPBanCache } = require('../middleware/ipBanMiddleware');

const PROFANITY_BAN_THRESHOLD = 3;

// Explicit base bad words (English + Hinglish slurs; avoid ambiguous everyday substrings)
const BAD_WORDS = [
  'fuck', 'shit', 'damn', 'crap', 'ass', 'bitch', 'bastard', 'asshole', 'motherfucker',
  'dick', 'cock', 'pussy', 'twat', 'whore', 'slut', 'prick', 'arsehole', 'bollocks',
  'cunt', 'dildo', 'piss', 'arse', 'fart', 'turd', 'shitty', 'damned', 'goddamn',
  'nob', 'knob', 'wanker', 'shag', 'bugger', 'bullshit', 'horseshit', 'batshit',
  'nigger', 'nigga', 'faggot', 'fag', 'dike', 'dyke', 'chink', 'gook', 'spic',
  'wetback', 'cracker', 'honky', 'kike', 'paki',
  'porn', 'xxx', 'viagra', 'cialis', 'casino', 'levitra',
  'nazi', 'racist', 'racism', 'sexist', 'sexism', 'rape', 'rapist',
  'pedophile', 'pedo', 'kys', 'kill yourself',
  'bc', 'mc', 'bsdk', 'bhosdike', 'bhosadike', 'madarchod', 'maderchod',
  'bhenchod', 'behenchod', 'chutiya', 'chutiye', 'chutia', 'gandu', 'gaandu',
  'lauda', 'laude', 'loda', 'lund', 'randi', 'harami', 'haramkhor',
  'kamina', 'kamine', 'bhadwa', 'bhadwe', 'vaffanculo'
];

const STRETCHABLE_SLURS = new Set([
  'fuck', 'shit', 'bitch', 'dick', 'whore', 'slut', 'cunt',
  'chutiya', 'chutiye', 'madarchod', 'bhenchod', 'behenchod',
  'bhosdike', 'bhosadike', 'gandu', 'gaandu', 'harami', 'randi', 'vaffanculo'
]);

const SUFFIX_GROUP = "(?:u+|s|es|ed|ing|er|ers|ings|ly|y|ier|iest|'s)?";

const compileBadWordPattern = (badWord) => {
  const escaped = badWord.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (badWord.includes(' ')) {
    return { badWord, regex: new RegExp(escaped, 'gi') };
  }
  if (STRETCHABLE_SLURS.has(badWord)) {
    const stretched = escaped.split('').map((ch) => `${ch}+`).join('');
    return { badWord, regex: new RegExp(`\\b${stretched}${SUFFIX_GROUP}\\b`, 'gi') };
  }
  return { badWord, regex: new RegExp(`\\b${escaped}${SUFFIX_GROUP}\\b`, 'gi') };
};

const COMPILED_PATTERNS = BAD_WORDS.map(compileBadWordPattern);

/**
 * Filter content for profanity with pre-compiled English & Hinglish patterns.
 * @param {string} content - Message content to filter
 * @returns {Object} - { isFlagged: boolean, flaggedWords: string[], cleanContent: string }
 */
const filterContent = (content) => {
  try {
    if (!content || typeof content !== 'string') {
      return {
        isFlagged: false,
        flaggedWords: [],
        cleanContent: content
      };
    }

    let cleanContent = content;
    const foundBadWords = new Set();

    for (const { badWord, regex } of COMPILED_PATTERNS) {
      regex.lastIndex = 0;
      if (regex.test(cleanContent)) {
        foundBadWords.add(badWord);
        regex.lastIndex = 0;
        cleanContent = cleanContent.replace(regex, (match) => '*'.repeat(match.length));
      }
    }

    return {
      isFlagged: foundBadWords.size > 0,
      flaggedWords: Array.from(foundBadWords),
      cleanContent
    };
  } catch (error) {
    console.error('Content filter error:', error);
    return {
      isFlagged: false,
      flaggedWords: [],
      cleanContent: content
    };
  }
};

/**
 * Record a profanity violation and activate an IP ban once threshold is reached
 * (never banning 'unknown' IPs or platform admins).
 */
const handleProfanityViolation = async ({ ipAddress, userId, username, isAdmin = false }) => {
  const clientIP = (ipAddress || 'unknown').trim() || 'unknown';
  let ipBanRecord = await IPBan.findOne({ ipAddress: clientIP });

  if (!ipBanRecord) {
    ipBanRecord = new IPBan({
      ipAddress: clientIP,
      userId,
      username,
      reason: 'profanity',
      violationCount: 1,
      isActive: false
    });
  } else {
    ipBanRecord.violationCount += 1;
    ipBanRecord.userId = userId || ipBanRecord.userId;
    ipBanRecord.username = username || ipBanRecord.username;
    ipBanRecord.reason = 'profanity';
  }

  const violationCount = ipBanRecord.violationCount;
  const shouldActivateBan = !isAdmin && clientIP !== 'unknown' && violationCount >= PROFANITY_BAN_THRESHOLD;

  if (shouldActivateBan) {
    ipBanRecord.isActive = true;
    ipBanRecord.bannedAt = new Date();
  }

  await ipBanRecord.save();

  if (shouldActivateBan) {
    invalidateIPBanCache();
  }

  const targetTag = username ? `@${username}: ` : '';
  let warningMessage = '';
  if (violationCount === 1) {
    warningMessage = `⚠️ ${targetTag}Warning (1/${PROFANITY_BAN_THRESHOLD}): Profanity detected and censored. Further violations will result in an IP ban.`;
  } else if (violationCount === 2) {
    warningMessage = `⚠️ ${targetTag}Second warning (2/${PROFANITY_BAN_THRESHOLD}): Please avoid profanity. One more violation will ban your IP.`;
  } else if (shouldActivateBan) {
    warningMessage = `🚫 ${targetTag}You have exceeded the profanity limit (${violationCount} violations). Your IP has been banned.`;
  } else {
    warningMessage = `🚫 ${targetTag}Profanity limit exceeded (${violationCount} violations). Please keep the chat respectful.`;
  }

  return {
    ipBanRecord,
    violationCount,
    isBanned: Boolean(shouldActivateBan || ipBanRecord.isActive),
    warningMessage
  };
};

module.exports = {
  filterContent,
  handleProfanityViolation,
  PROFANITY_BAN_THRESHOLD
};
