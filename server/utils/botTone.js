const EMOTIONAL_OR_PERSONAL_RE = /\b(feel(?:ing)?|sad|upset|hurt|cry|lonely|anxious|stress(?:ed)?|depress(?:ed)?|mood|udaas|dukhi|khush|bura lag|mann|dil|akela|akeli|pyaar|pyar|love|miss|breakup|ignore|dost|friend|log(?:on)? ko|achi ni|achha ni|achhi ni|chn?ge|change hona|badalna|galat hoon|should i change|bharosa|trust|sorry|naraz|gussa|tension|darr|ro rahi|ro raha|comfort|samjho|yaar)\b/i;

const LOGICAL_OR_FACTUAL_RE = /\b(explain|define|meaning|difference|compare|versus|vs\.?|code|bug|error|debug|fix|function|api|sql|react|node|python|java(?:script)?|html|css|algorithm|math|calculate|equation|formula|percent|step by step|steps|tutorial|guide|how to|kaise banate|kaise kare|kya hota hai|kyu hota hai|history|science|capital|population|weather|temperature|forecast|price|news|latest|logic|logically|pros and cons)\b/i;

/**
 * Decide whether the user wants a warm friend-first conversational reply or a clear logical/factual answer.
 */
const classifyBotConversationMode = (prompt, { hasWeather = false, hasSearch = false } = {}) => {
  if (hasWeather || hasSearch) {
    return 'logical';
  }

  const text = typeof prompt === 'string' ? prompt.trim() : '';
  if (!text) return 'friendly';

  const isEmotional = EMOTIONAL_OR_PERSONAL_RE.test(text);
  const isLogical = LOGICAL_OR_FACTUAL_RE.test(text);

  if (isLogical && !isEmotional) {
    return 'logical';
  }

  // If both appear, lean logical only for explicit technical/factual asks, else comfort first
  if (isLogical && /\b(code|bug|error|formula|math|calculate|explain|difference|how to|api|step by step)\b/i.test(text)) {
    return 'logical';
  }

  return 'friendly';
};

/**
 * Return a concise prompt instruction tailored to the detected conversation mode.
 */
const getConversationToneInstruction = (mode) => {
  if (mode === 'logical') {
    return 'CONVERSATION MODE: Practical / Logical Question — give a clear, accurate, logical answer first, while keeping your tone warm, friendly, and easy to talk to (never dry or robotic).';
  }

  return 'CONVERSATION MODE: Friend-First Chat — the user is chatting casually or sharing personal feelings/self-doubt. Respond like a warm, caring, chill friend first: comfort, reassure, and validate their feelings naturally in 2-3 short lines (NEVER give unsolicited counselor/self-help lectures about habits, values, or changing themselves unless they explicitly ask for advice).';
};

module.exports = {
  classifyBotConversationMode,
  getConversationToneInstruction
};
