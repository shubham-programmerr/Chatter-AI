const GENERIC_JOIN_TARGETS = new Set([
  'anyone', 'any', 'anybody', 'everyone', 'everybody', 'someone', 'somebody',
  'all', 'people', 'user', 'users', 'member', 'members', 'guest', 'guests',
  'koi', 'sab', 'sabko', 'sabhi', 'har', 'kisi', 'new'
]);

const STOP_WORDS = new Set([
  'ap', 'aap', 'tu', 'tum', 'wo', 'woh', 'uska', 'uski', 'usko', 'unhe', 'unka',
  'ke', 'ko', 'ka', 'ki', 'se', 'mein', 'me', 'pe', 'par', 'toh', 'to', 'hi',
  'hote', 'ho', 'hota', 'hoti', 'enter', 'enters', 'join', 'joins', 'come', 'comes',
  'aaye', 'aye', 'aata', 'aati', 'wc', 'wlc', 'wlcm', 'welcome', 'greet',
  'yeh', 'ye', 'this', 'that', 'mess', 'msg', 'message', 'bhjna', 'bhejna', 'bhej',
  'send', 'bolna', 'kehna', 'krna', 'karna', 'please', 'plz'
]);

const JOIN_TRIGGER_RE = /\b(?:enter(?:s|ed|ing)?|hote\s+hi|join(?:s|ed|ing)?|come(?:s|ing)?|aaye|aye|aata|aati|entry)\b/i;
const WELCOME_OR_SEND_RE = /\b(?:wc|wlc|wlcm|welcom(?:e|ing)?|greet(?:ing)?|wish|mess|msg|message|bhjna|bhejna|bhej\s*dena|send|say|bolna|bol\s*dena|kehna)\b/i;
const REMOVE_RULE_RE = /\b(?:stop|remove|delete|clear|cancel|disable|off|mat|nahi)\b/i;
const ONE_TIME_RE = /\b(?:next\s+time|this\s+time|once|agli\s+baar|agali\s+baar|ek\s+baar)\b/i;
const PREVIOUS_MSG_REF_RE = /\b(?:yeh|ye|yah|this|that)\s+(?:mess|msg|message)\b/i;

const cleanCandidateName = (raw) => {
  if (!raw || typeof raw !== 'string') return '';
  const stripped = raw
    .trim()
    .replace(/^@+/, '')
    .replace(/^['"]|['"]$/g, '')
    .replace(/\b(?:sir|ji|bro|bhai|ko|ke|ka|ki|ne)\s*$/i, '')
    .trim();
  if (!stripped || stripped.length > 40) return '';
  const lower = stripped.toLowerCase();
  if (GENERIC_JOIN_TARGETS.has(lower) || STOP_WORDS.has(lower)) return '';
  return stripped;
};

const extractMessageOrStyle = (tail) => {
  const raw = (tail || '').trim();
  if (!raw) {
    return { message: '', styleHint: '', referencesPreviousMessage: false };
  }

  // Exact quoted message (single or double quotes)
  const quotedMatch = raw.match(/["']([^"']{2,250})["']/);
  if (quotedMatch?.[1]) {
    return { message: quotedMatch[1].trim(), styleHint: '', referencesPreviousMessage: false };
  }

  // Explicit "saying: ..." / "bolna ..." / "tell him ..." / "wish him ..."
  const explicitMsgMatch = raw.match(/(?:saying|say|tell(?:\s+(?:him|her|them))?|wish(?:\s+(?:him|her|them))?|bolna|bol\s*dena|kehna|message|msg|mess)\s*[:,-]?\s*(.+)$/i);
  if (explicitMsgMatch?.[1]) {
    const body = explicitMsgMatch[1]
      .replace(/^(?:usko|unko|use|him|her|them|to\s+him|to\s+her|bhjna|bhejna|bhej\s*dena|bhej\s*do|send)\b\s*/i, '')
      .replace(/\b(?:bhjna|bhejna|bhej\s*dena|send(?:\s+karna)?|dena)\s*(?:usko|unko|him|her|them)?\s*$/i, '')
      .trim();
    if (PREVIOUS_MSG_REF_RE.test(body) || PREVIOUS_MSG_REF_RE.test(raw)) {
      return { message: '', styleHint: '', referencesPreviousMessage: true };
    }
    if (body.length >= 2 && !/^(?:with\s+)?(?:sweet|nice|good|warm|friendly|romantic|cute)\s+words$/i.test(body)) {
      return { message: body.substring(0, 250), styleHint: '', referencesPreviousMessage: false };
    }
  }

  if (PREVIOUS_MSG_REF_RE.test(raw)) {
    return { message: '', styleHint: '', referencesPreviousMessage: true };
  }

  // Style preference like "with some sweet words", "with shayari", "pyaar se"
  const withStyleMatch = raw.match(/\bwith\s+(?:some\s+)?(.+)$/i);
  if (withStyleMatch?.[1]) {
    return { message: '', styleHint: withStyleMatch[1].trim().substring(0, 120), referencesPreviousMessage: false };
  }

  if (/\b(?:sweet|warm|cute|nice|romantic|friendly|shayari|love|dil\s*se|pyar\s*se|pyaar\s*se)\b/i.test(raw)) {
    return { message: '', styleHint: raw.substring(0, 120), referencesPreviousMessage: false };
  }

  return { message: '', styleHint: '', referencesPreviousMessage: false };
};

/**
 * Parse natural English / Hinglish targeted user join-welcome rules:
 * - "jesi jay enter ho uska wc Krna with some Sweet words"
 * - "enter hote hi Jay ke ap yeh mess bhjna usko"
 * - "when jay enters say 'Welcome back!'"
 * - "stop welcoming jay" / "clear welcome rules"
 */
const parseTargetedWelcomeCommand = (prompt) => {
  const clean = (prompt || '').trim();
  if (!clean) return null;

  // Clear all per-user welcome rules
  if (REMOVE_RULE_RE.test(clean) && /\bwelcome\s+rules?\b|\ball\s+(?:welcom|wlc|wc)/i.test(clean)) {
    return { type: 'welcome_rules_clear' };
  }

  // Remove welcome rule for a specific user (e.g. "remove welcome for jay", "stop welcoming jay")
  const removeMatch = clean.match(
    /(?:stop|remove|delete|clear|cancel|disable)\s+(?:the\s+)?(?:welcom(?:e|ing)?|wlc|wlcm|wc|greet(?:ing)?)\s+(?:for|to)?\s*@?([A-Za-z0-9_.-]{2,32})/i
  );
  if (removeMatch?.[1]) {
    const targetName = cleanCandidateName(removeMatch[1]);
    if (targetName) {
      return { type: 'welcome_user_remove', targetName };
    }
  }

  if (!JOIN_TRIGGER_RE.test(clean) || !WELCOME_OR_SEND_RE.test(clean)) {
    return null;
  }

  // Ordered candidate extraction patterns from most specific Hinglish/English forms
  const patterns = [
    // "jesi/jaise hi jay enter ho ... " / "jab jay aaye ..."
    {
      re: /(?:^|\b)(?:jesi|jaise(?:\s+hi)?|jab(?:\s+bhi)?|when(?:ever)?|once|if|next\s+time|agli\s+baar|agali\s+baar)\s+@?([A-Za-z0-9_.-]{2,32}(?:\s+[0-9]{1,3})?)\s+(?:enter(?:s|ed|ing)?(?:\s+ho)?|join(?:s|ed|ing)?(?:\s+kare)?|come(?:s|ing)?|aaye|aye|aata|aati)\b(.*)$/i,
      targetIdx: 1,
      tailIdx: 2
    },
    // "enter hote hi Jay ke/ko ap yeh mess bhjna usko"
    {
      re: /\b(?:enter\s+hote\s+hi|join\s+karte\s+hi|aate\s+hi|entry\s+(?:pe|par|hote\s+hi))\s+@?([A-Za-z0-9_.-]{2,32}(?:\s+[0-9]{1,3})?)\b(.*)$/i,
      targetIdx: 1,
      tailIdx: 2
    },
    // "welcome/wc/greet jay whenever he/she enters/joins ..."
    {
      re: /\b(?:wc|wlc|wlcm|welcom(?:e|ing)?|greet|wish)\s+@?([A-Za-z0-9_.-]{2,32}(?:\s+[0-9]{1,3})?)\s+(?:when(?:ever)?|as\s+soon\s+as|on\s+entry|jab|jesi|jaise)\b(.*)$/i,
      targetIdx: 1,
      tailIdx: 2
    },
    // "send/bolna <target> ... when <target> enters/joins" or "<target> enter ho to ..."
    {
      re: /\b@?([A-Za-z0-9_.-]{2,32}(?:\s+[0-9]{1,3})?)\s+(?:enter(?:s|ed|ing)?\s+ho|join(?:s|ed|ing)?\s+(?:ho|kare)|aaye\s+toh?|aye\s+toh?)\b(.*)$/i,
      targetIdx: 1,
      tailIdx: 2
    }
  ];

  for (const { re, targetIdx, tailIdx } of patterns) {
    const m = clean.match(re);
    if (!m) continue;
    const targetName = cleanCandidateName(m[targetIdx]);
    if (!targetName) continue;

    const tail = (m[tailIdx] || '').trim();
    const oneTime = ONE_TIME_RE.test(clean);
    const { message, styleHint, referencesPreviousMessage } = extractMessageOrStyle(tail);

    return {
      type: 'welcome_user_set',
      targetName,
      message,
      styleHint,
      oneTime,
      referencesPreviousMessage
    };
  }

  return null;
};

/**
 * Match a stored rule target (e.g. "jay", "jay..", "jay 2") cleanly against an entering username
 * using normalized alphanumeric comparison and whole-word tokens (so "aj" never matches "ajay").
 */
const matchesTargetUsername = (targetName, actualUsername) => {
  const targetRaw = (targetName || '').trim().toLowerCase();
  const actualRaw = (actualUsername || '').trim().toLowerCase();
  if (!targetRaw || !actualRaw) return false;
  if (targetRaw === actualRaw) return true;

  const normalizeAlphaNum = (s) => s.replace(/[^a-z0-9]/g, '');
  const targetNorm = normalizeAlphaNum(targetRaw);
  const actualNorm = normalizeAlphaNum(actualRaw);
  if (targetNorm && targetNorm === actualNorm) return true;

  // Match whole alphanumeric word tokens when rule omits suffix (e.g. "jay" -> "jay 2" or "jay..")
  if (!targetRaw.includes(' ') && targetNorm.length >= 2) {
    const actualTokens = actualRaw
      .replace(/[^a-z0-9\s]/g, ' ')
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (actualTokens.includes(targetNorm)) {
      return true;
    }
  }

  return false;
};

module.exports = {
  parseTargetedWelcomeCommand,
  matchesTargetUsername
};
