const BotLearning = require('../models/BotLearning');

const STOP_WORDS = new Set([
  'the', 'is', 'am', 'are', 'was', 'were', 'be', 'been', 'have', 'has', 'had',
  'do', 'does', 'did', 'will', 'would', 'could', 'should', 'can', 'may', 'might',
  'and', 'or', 'but', 'for', 'with', 'from', 'into', 'about', 'that', 'this',
  'these', 'those', 'what', 'when', 'where', 'which', 'who', 'why', 'how',
  'you', 'your', 'yours', 'mine', 'ours', 'their', 'they', 'them', 'she', 'her',
  'him', 'his', 'not', 'yes', 'bot', 'hey', 'hello', 'please', 'pls',
  'hai', 'hain', 'tha', 'thi', 'the', 'kya', 'kab', 'kaha', 'kaise', 'kaun',
  'aur', 'par', 'bhi', 'nahi', 'nhi', 'mat', 'kar', 'karo', 'kiya', 'hota',
  'hoti', 'mere', 'mera', 'meri', 'tum', 'tumhe', 'aap', 'aapko', 'hum', 'humne',
  'vo', 'voh', 'woh', 'yeh', 'ye', 'ise', 'use', 'uske', 'mein', 'me', 'ko',
  'ka', 'ki', 'ke', 'se', 'ne', 'pe', 'toh', 'to', 'yaad', 'bata', 'batao'
]);

const extractKeywords = (text) => {
  if (!text || typeof text !== 'string') return [];
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
  return [...new Set(tokens)];
};

const normalizeFact = (text) =>
  (text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const CATEGORY_RULES = [
  {
    category: 'user_info',
    pattern: /\b(my\s+name|mera\s+naam|i\s+am|i'm|main\s+.*(?:hoon|hu)|live\s+in|rehta|rehti|birthday|bday|pasand|psnd|hate|like|love|friend|crush|exam|college|job|work)\b/i
  },
  {
    category: 'room_info',
    pattern: /\b(room|group|channel|rule|rules|everyone|yahan|welcome|persona|topic)\b/i
  },
  {
    category: 'technical',
    pattern: /\b(code|api|react|node|mongo|database|server|bug|deploy|git|javascript|python|css|html)\b/i
  }
];

const inferCategory = (fact) => {
  const matched = CATEGORY_RULES.find((rule) => rule.pattern.test(fact || ''));
  return matched ? matched.category : 'custom';
};

const EXPLICIT_TEACH_PREFIX = /^(?:remember\s+(?:that|this|:|,)?|note\s+(?:that|this|kar|karo|kr|karke|:)?|keep\s+in\s+mind(?:\s+that)?|important:|fyi:|fun\s+fact:|learn\s+(?:that|this)|i\s+want\s+you\s+to\s+remember(?:\s+that)?|this\s+is\s+important:?|never\s+forget(?:\s+that)?|always\s+remember(?:\s+that)?|you\s+should\s+know(?:\s+that)?|also\s+remember(?:\s+that)?|don'?t\s+forget(?:\s+that)?|save\s+(?:that|this|kar|karo|kr)|yaad\s+rakh(?:na|o)?(?:\s+ki)?|yaad\s+rkh(?:na)?(?:\s+ki)?|bh(?:u|oo)lna\s+mat(?:\s+ki)?)\s*/i;

const EXPLICIT_TEACH_PHRASES = [
  'remember that', 'remember,', 'remember:', 'remember this',
  'note that', 'note:', 'note kar', 'note kr', 'keep in mind',
  'important:', 'fyi:', 'fun fact:', 'learn that',
  'i want you to remember', 'this is important', 'never forget',
  'always remember', 'you should know', 'also remember',
  'don\'t forget', 'dont forget', 'save kar', 'save kr',
  'yaad rakhna', 'yaad rakh', 'yaad rkh', 'bhulna mat', 'bhoolna mat'
];

const SELF_FACT_PATTERN = /^(?:my\s+name\s+is|i(?:'m|\s+am)\s+(?:from|called)|i\s+live\s+in|i\s+(?:like|love|hate|prefer)|my\s+(?:birthday|bday|favourite|favorite|best\s+friend|hobby|goal|job|crush)\s+is|mera\s+naam|main\s+.*(?:rehta|rehti|karta|karti)\s+(?:hoon|hu)|mujhe\s+.*(?:pasand|psnd|nafrat)|meri\s+(?:birthday|hobby|best\s+friend))\b/i;

const NON_TEACH_QUESTION_PATTERN = /\?\s*$|^(?:do|did|can|could|will|would|kya|what|who|when|where|why|how|kaun|kab|kaha|kaise)\b|\byaad\s+hai\b|\bremember\s+(?:when|what|who|where|why|how|kya|kab)\b/i;

// Detect if user is teaching the bot (ignoring recall questions like "do you remember...?")
const isTeachingBot = (message) => {
  const clean = (message || '').trim();
  if (clean.length < 6 || NON_TEACH_QUESTION_PATTERN.test(clean)) {
    return false;
  }

  const lowerMessage = clean.toLowerCase();
  return (
    EXPLICIT_TEACH_PHRASES.some((phrase) => lowerMessage.includes(phrase)) ||
    SELF_FACT_PATTERN.test(clean)
  );
};

// Extract fact from message
const extractFact = (message) => {
  let fact = (message || '')
    .replace(EXPLICIT_TEACH_PREFIX, '')
    .replace(/\s*[.!?]+$/, '')
    .trim();

  if (fact.length < 4) return '';
  if (fact.length > 500) {
    fact = fact.substring(0, 500) + '...';
  }

  return fact;
};

const areFactsSimilar = (factA, factB) => {
  const normalizedA = normalizeFact(factA);
  const normalizedB = normalizeFact(factB);
  if (!normalizedA || !normalizedB) return false;
  if (normalizedA === normalizedB) return true;
  if (
    Math.min(normalizedA.length, normalizedB.length) >= 12 &&
    (normalizedA.includes(normalizedB) || normalizedB.includes(normalizedA))
  ) {
    return true;
  }

  const kwA = extractKeywords(factA);
  const kwB = extractKeywords(factB);
  if (kwA.length < 2 || kwB.length < 2) return false;

  const setB = new Set(kwB);
  const sharedCount = kwA.filter((kw) => setB.has(kw)).length;
  const overlapRatio = sharedCount / Math.min(kwA.length, kwB.length);
  return sharedCount >= 2 && overlapRatio >= 0.65;
};

// Save a learned fact with duplicate detection
const saveLearningFact = async (roomId, fact, userId = null, category = null, importance = 2) => {
  try {
    const cleanFact = (fact || '').trim().substring(0, 505);
    const normalizedNew = normalizeFact(cleanFact);
    if (!cleanFact || normalizedNew.length < 4) return null;

    const resolvedCategory = !category || category === 'custom' ? inferCategory(cleanFact) : category;

    const existingFacts = await BotLearning.find({ room: roomId })
      .select('_id fact importance')
      .limit(100)
      .lean();

    const duplicate = existingFacts.find((item) => areFactsSimilar(item.fact, cleanFact));

    if (duplicate) {
      return await BotLearning.findByIdAndUpdate(
        duplicate._id,
        {
          importance: Math.max(duplicate.importance || 1, importance),
          lastUsed: new Date()
        },
        { new: true }
      );
    }

    console.log('📚 Saving learned fact:', { roomId, fact: cleanFact.substring(0, 60), category: resolvedCategory, importance });

    const learning = await BotLearning.create({
      room: roomId,
      fact: cleanFact,
      category: resolvedCategory,
      ...(userId ? { learnedFrom: userId } : {}),
      importance
    });

    console.log('✅ Fact saved to bot learning');
    return learning;
  } catch (error) {
    console.error('❌ Error saving learning fact:', error.message);
    return null;
  }
};

// Get relevant learned facts for context, prioritizing importance, keyword overlap, and recency
const getLearnedFacts = async (roomId, limit = 20, query = '') => {
  try {
    console.log('📚 Fetching learned facts for room:', roomId);

    const candidates = await BotLearning.find({ room: roomId })
      .populate('learnedFrom', 'username')
      .sort({ importance: -1, usageCount: -1, createdAt: -1 })
      .limit(Math.max(limit * 3, 60))
      .select('fact category importance usageCount learnedFrom createdAt')
      .lean();

    const queryKeywords = extractKeywords(query);
    const now = Date.now();

    const scored = candidates.map((item) => {
      const lowerFact = (item.fact || '').toLowerCase();
      const keywordHits = queryKeywords.reduce(
        (acc, kw) => (lowerFact.includes(kw) ? acc + 1 : acc),
        0
      );
      const ageDays = item.createdAt ? (now - new Date(item.createdAt).getTime()) / (1000 * 60 * 60 * 24) : 30;
      const recencyBonus = Math.max(0, 3 - ageDays / 10);
      const score =
        (item.importance || 1) * 3 +
        Math.min(item.usageCount || 0, 6) +
        keywordHits * 5 +
        recencyBonus;
      return { item, score };
    });

    scored.sort((a, b) => b.score - a.score);
    const facts = scored.slice(0, limit).map((entry) => entry.item);

    console.log(`✅ Retrieved ${facts.length} learned facts`);
    return facts;
  } catch (error) {
    console.error('❌ Error fetching learned facts:', error.message);
    return [];
  }
};

// Format learned facts for system prompt
const formatLearnedFacts = (facts) => {
  if (!facts || facts.length === 0) {
    return '';
  }

  let formatted = '\n**LONG-TERM LEARNED FACTS ABOUT THIS ROOM & USERS:**\n';
  facts.forEach((fact, index) => {
    const importance = '⭐'.repeat(fact.importance || 1);
    const author = fact.learnedFrom?.username ? `[From ${fact.learnedFrom.username}] ` : '';
    formatted += `${index + 1}. ${importance} ${author}${fact.fact}\n`;
  });

  return formatted;
};

// Update usage stats for multiple retrieved facts in one query
const touchFactsUsage = async (factIds) => {
  try {
    if (!Array.isArray(factIds) || factIds.length === 0) return;
    await BotLearning.updateMany(
      { _id: { $in: factIds } },
      {
        $inc: { usageCount: 1 },
        $set: { lastUsed: new Date() }
      }
    );
  } catch (error) {
    console.error('❌ Error updating fact usage:', error.message);
  }
};

// Update single fact usage
const updateFactUsage = async (factId) => {
  if (!factId) return;
  await touchFactsUsage([factId]);
};

// Get all learned facts in a room (for admin view)
const getAllLearningFacts = async (roomId) => {
  try {
    const facts = await BotLearning.find({ room: roomId })
      .populate('learnedFrom', 'username')
      .sort({ createdAt: -1 })
      .lean();

    return facts;
  } catch (error) {
    console.error('❌ Error fetching all facts:', error.message);
    return [];
  }
};

// Delete a learned fact
const deleteLearnedFact = async (factId) => {
  try {
    await BotLearning.findByIdAndDelete(factId);
    console.log('✅ Learned fact deleted');
    return true;
  } catch (error) {
    console.error('❌ Error deleting fact:', error.message);
    return false;
  }
};

module.exports = {
  extractKeywords,
  isTeachingBot,
  extractFact,
  saveLearningFact,
  getLearnedFacts,
  formatLearnedFacts,
  touchFactsUsage,
  updateFactUsage,
  getAllLearningFacts,
  deleteLearnedFact
};
