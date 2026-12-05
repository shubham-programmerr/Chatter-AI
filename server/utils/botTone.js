const EMOTIONAL_OR_PERSONAL_RE = /\b(feel(?:ing)?|sad|upset|hurt|cry|lonely|anxious|stress(?:ed)?|depress(?:ed)?|mood|udaas|dukhi|khush|bura lag|mann|dil|akela|akeli|pyaar|pyar|love|miss|breakup|ignore|dost|friend|log(?:on)? ko|achi ni|achha ni|achhi ni|chn?ge|change hona|badalna|galat hoon|should i change|bharosa|trust|sorry|naraz|gussa|tension|darr|ro rahi|ro raha|comfort|samjho|yaar)\b/i;

const SAD_OR_HEARTBREAK_RE = /\b(sad|upset|hurt|cry|lonely|depress(?:ed)?|udaas|dukhi|bura lag|akela|akeli|breakup|dhokha|achi ni|achha ni|achhi ni|chn?ge|change hona|ro rahi|ro raha|tension|anxious)\b/i;

const PLAYFUL_ROMANTIC_RE = /(?:😘|💋|🥰|😍|❤️‍🔥|\b(?:kiss(?:es|ing)?|muah+|mwah+|chummi|puchhi|hug(?:s|ging)?|cuddle|romantic|romance|flirt(?:ing)?|shayari|pickup line|love\s+(?:you|u)|i\s+l(?:uv|ove)\s+(?:you|u)|miss\s+(?:you|u)|pyaar\s+kar|pyar\s+kar|date\s+me|sweetheart|janu|jaan|cutie)\b)/i;

const LOGICAL_OR_FACTUAL_RE = /\b(explain|define|meaning|difference|compare|versus|vs\.?|code|bug|error|debug|fix|function|api|sql|react|node|python|java(?:script)?|html|css|algorithm|math|calculate|equation|formula|percent|step by step|steps|tutorial|guide|how to|kaise banate|kaise kare|kya hota hai|kyu hota hai|history|science|capital|population|weather|temperature|forecast|price|news|latest|logic|logically|pros and cons)\b/i;

/**
 * Decide whether the user wants a playful romantic response, a warm friend-first reply, or a logical/factual answer.
 */
const classifyBotConversationMode = (prompt, { hasWeather = false, hasSearch = false } = {}) => {
  if (hasWeather || hasSearch) {
    return 'logical';
  }

  const text = typeof prompt === 'string' ? prompt.trim() : '';
  if (!text) return 'friendly';

  const isHeartbreakOrSad = SAD_OR_HEARTBREAK_RE.test(text);
  const isRomantic = PLAYFUL_ROMANTIC_RE.test(text);

  if (isRomantic && !isHeartbreakOrSad) {
    return 'romantic';
  }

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
  if (mode === 'romantic') {
    return 'CONVERSATION MODE: Playful Romantic / Affectionate — the user is being sweet, flirty, or asking for affectionate banter (like a kiss, flying kiss, hug, romantic line, or shayari). Play along warmly, charmingly, and teasingly (sweet lines, 😘 / 💋 flying kisses, cute shayari, or gentle flirting) WITHOUT robotic disclaimers like "I am just an AI" or "I do not experience love". Keep it tasteful, wholesome, PG, and natural in 1-3 short lines.';
  }

  if (mode === 'logical') {
    return 'CONVERSATION MODE: Practical / Logical Question — give a clear, accurate, logical answer first, while keeping your tone warm, friendly, and easy to talk to (never dry or robotic).';
  }

  return 'CONVERSATION MODE: Friend-First Chat — the user is chatting casually or sharing personal feelings/self-doubt. Respond like a warm, caring, chill friend first: comfort, reassure, and validate their feelings naturally in 2-3 short lines (NEVER give unsolicited counselor/self-help lectures about habits, values, or changing themselves unless they explicitly ask for advice).';
};

module.exports = {
  classifyBotConversationMode,
  getConversationToneInstruction
};
