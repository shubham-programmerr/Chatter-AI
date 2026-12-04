const EXPLICIT_BOT_TAG_RE = /(?:^|[^A-Za-z0-9_])@(?:bot|rivo|riv)\b/i;
const NATURAL_BOT_NAME_RE = /\b(?:rivo|riv)\b/i;

/**
 * Return true when a chat message addresses the AI bot (`rivo`, `riv`, `@rivo`, `@riv`, or `@bot`),
 * ignoring email addresses and URLs.
 */
const isBotTriggerMessage = (text) => {
  if (typeof text !== 'string' || !text.trim()) return false;
  const withoutLinksOrEmails = text.replace(/https?:\/\/\S+|\S+@\S+\.\S+/g, ' ');
  return EXPLICIT_BOT_TAG_RE.test(withoutLinksOrEmails) || NATURAL_BOT_NAME_RE.test(withoutLinksOrEmails);
};

/**
 * Extract the prompt sent to the LLM, stripping explicit `@bot/@rivo/@riv` tags while preserving
 * natural sentences like "hi riv how are you".
 */
const extractBotPrompt = (messageContent) => {
  const raw = typeof messageContent === 'string' ? messageContent.trim() : '';
  if (!raw) return '';
  const stripped = raw
    .replace(/(^|[^A-Za-z0-9_])@(?:bot|rivo|riv)\b[,:]?\s*/gi, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return stripped || 'Hi!';
};

/**
 * Extract clean command text (for summarize/auto-welcome/remember rules) whether addressed via
 * `@bot summarize`, `@rivo summarize`, `rivo summarize`, or `hey riv, summarize`.
 */
const extractCommandPrompt = (botPrompt) => {
  const raw = typeof botPrompt === 'string' ? botPrompt.trim() : '';
  if (!raw) return '';
  return raw
    .replace(/^(?:(?:hey|hi|hii+|hello|yo|ok|okay|please|plz|oye|arre)\s+)*(?:@?(?:bot|rivo|riv)\b[,:!\s-]*)+/i, '')
    .trim();
};

module.exports = {
  isBotTriggerMessage,
  extractBotPrompt,
  extractCommandPrompt
};
