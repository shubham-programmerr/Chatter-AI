// Comprehensive bad words list - keep base forms only, no common words with bad word substrings
const BAD_WORDS = [
  'fuck', 'shit', 'damn', 'crap', 'ass', 'bitch', 'bastard', 'asshole', 'motherfucker',
  'dick', 'cock', 'pussy', 'twat', 'whore', 'slut', 'prick', 'arsehole', 'bollocks',
  'cunt', 'dildo', 'piss', 'arse', 'fart', 'turd', 'shitty', 'damned', 'goddamn',
  'nob', 'knob', 'wanker', 'shag', 'bugger', 'bullshit', 'horseshit', 'batshit',
  'nigger', 'nigga', 'faggot', 'fag', 'dike', 'dyke', 'chink', 'gook', 'spic',
  'wetback', 'cracker', 'honky', 'kike', 'paki',
  'porn', 'xxx', 'viagra', 'cialis', 'casino', 'levitra',
  'nazi', 'racist', 'racism', 'sexist', 'sexism', 'rape', 'rapist',
  'pedophile', 'pedo', 'kys', 'kill yourself'
];

/**
 * Filter content for profanity with smart pattern matching
 * Detects base words and their common variations (fucking, shitty, etc.)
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

    const lowerContent = content.toLowerCase();
    let cleanContent = content;
    const foundBadWords = new Set();

    // Check for each bad word with variations
    BAD_WORDS.forEach(badWord => {
      // Escape special regex characters in the bad word
      const escapedWord = badWord.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      
      // For multi-word phrases, just use substring match
      if (badWord.includes(' ')) {
        const regex = new RegExp(escapedWord, 'gi');
        if (regex.test(lowerContent)) {
          foundBadWords.add(badWord);
          cleanContent = cleanContent.replace(
            new RegExp(escapedWord, 'gi'),
            (match) => '*'.repeat(match.length)
          );
        }
        return;
      }
      
      // For single-word bad words, create patterns with common suffixes
      // Match: word, word-ing, word-ed, word-s, word-er, word-ly, etc.
      const variations = [
        escapedWord,                // exact word
        `${escapedWord}s`,          // plural
        `${escapedWord}ed`,         // past tense
        `${escapedWord}ing`,        // gerund (-ing)
        `${escapedWord}er`,         // comparative
        `${escapedWord}ers`,        // plural comparative
        `${escapedWord}ings`,       // plural gerund
        `${escapedWord}ly`,         // adverb
        `${escapedWord}y`,          // adjective
        `${escapedWord}ier`,        // comparative adjective
        `${escapedWord}iest`,       // superlative adjective
        `${escapedWord}'s`,         // possessive
      ];
      
      // Try each variation with word boundary to avoid partial matches
      variations.forEach(variation => {
        const pattern = `\\b${variation}\\b`;
        const regex = new RegExp(pattern, 'gi');
        
        if (regex.test(lowerContent)) {
          foundBadWords.add(badWord);
          // Replace all occurrences
          cleanContent = cleanContent.replace(
            new RegExp(pattern, 'gi'),
            (match) => '*'.repeat(match.length)
          );
        }
      });
    });

    const isFlagged = foundBadWords.size > 0;

    return {
      isFlagged,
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

const IPBan = require('../models/IPBan');
const { invalidateIPBanCache } = require('../middleware/ipBanMiddleware');

const PROFANITY_BAN_THRESHOLD = 3;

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

  let warningMessage = '';
  if (violationCount === 1) {
    warningMessage = '⚠️ Warning: Profanity detected and censored. Further violations may result in a ban.';
  } else if (violationCount === 2) {
    warningMessage = '⚠️ Second warning: Please avoid profanity. Continued violations will result in an IP ban.';
  } else if (shouldActivateBan) {
    warningMessage = `🚫 You have exceeded the profanity limit (${violationCount} violations). Your IP has been banned.`;
  } else {
    warningMessage = `🚫 Profanity limit exceeded (${violationCount} violations). Please avoid inappropriate language.`;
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
