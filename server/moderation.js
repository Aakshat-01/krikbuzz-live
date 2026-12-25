// Layer-1 fast local moderation filter (< 1ms).
// Phase D extends moderateChatMessage() with an optional 1.5s fail-open Groq Layer-2 check.

const ABUSIVE_PATTERNS = [
  /\bf+u+c+k+(?:ing|er|ers|ed|s)?\b/i,
  /\bs+h+i+t+(?:ty|head|s)?\b/i,
  /\bb+i+t+c+h+(?:es|ing)?\b/i,
  /\ba+s+s+h+o+l+e+s?\b/i,
  /\bb+a+s+t+a+r+d+s?\b/i,
  /\bc+u+n+t+s?\b/i,
  /\bd+i+c+k+(?:head|s)?\b/i,
  /\bm+o+t+h+e+r+f+u+c+k+(?:er|ers|ing)?\b/i,
  /\b(?:kill|murder|rape)\s+(?:you|yourself|urself|him|her|them)\b/i,
  /\bgo\s+die\b/i,
  /\bkys\b/i,
  /\b(?:n+i+g+g+[ae]+r+s?|f+a+g+g+o+t+s?|r+e+t+a+r+d+(?:ed|s)?)\b/i,
  /\b(?:mc|bc|madarchod|bhenchod|chutiya|gaandu|harami)\b/i
];

const SPAM_PATTERNS = [
  /(.)\1{9,}/,
  /(https?:\/\/|www\.|bit\.ly\/|t\.me\/)/i
];

function normalizeForCheck(text) {
  return text
    .toLowerCase()
    .replace(/[0@]/g, 'o')
    .replace(/[1!]/g, 'i')
    .replace(/[3]/g, 'e')
    .replace(/[$5]/g, 's')
    .replace(/[4]/g, 'a')
    .replace(/[\s._\-*]+/g, ' ')
    .trim();
}

export function checkLocalModeration(rawText) {
  const normalized = normalizeForCheck(rawText);

  for (const pattern of ABUSIVE_PATTERNS) {
    if (pattern.test(rawText) || pattern.test(normalized)) {
      return { allowed: false, reason: 'Abusive or harassing language is not allowed.' };
    }
  }

  for (const pattern of SPAM_PATTERNS) {
    if (pattern.test(rawText)) {
      return { allowed: false, reason: 'Spam or unsolicited links are not allowed.' };
    }
  }

  return { allowed: true, reason: null };
}

export async function moderateChatMessage(rawText) {
  const local = checkLocalModeration(rawText);
  if (!local.allowed) {
    return { allowed: false, reason: local.reason, note: 'local-block' };
  }
  return { allowed: true, reason: null, note: 'local-only' };
}
