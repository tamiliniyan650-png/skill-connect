const stopWords = new Set([
  "a", "an", "and", "are", "can", "do", "for", "how", "i", "in", "is", "it",
  "me", "my", "of", "on", "or", "the", "to", "what", "where", "which", "with",
  "எப்படி", "என்ன", "எனக்கு", "ஒரு", "என்", "இது", "இல்", "மற்றும்", "செய்ய"
]);

export function normalizeChatbotText(value) {
  return String(value || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function tokens(value) {
  return normalizeChatbotText(value).split(" ").filter(token => token && !stopWords.has(token));
}

function editDistance(left, right) {
  if (left === right) return 0;
  if (Math.abs(left.length - right.length) > 2) return 3;
  let previous = Array.from({ length: right.length + 1 }, (_item, index) => index);
  for (let row = 1; row <= left.length; row += 1) {
    const current = [row];
    for (let column = 1; column <= right.length; column += 1) {
      current[column] = Math.min(
        current[column - 1] + 1,
        previous[column] + 1,
        previous[column - 1] + (left[row - 1] === right[column - 1] ? 0 : 1)
      );
    }
    previous = current;
  }
  return previous[right.length];
}

function tokenMatch(left, right) {
  if (left === right) return 1;
  if (left.length > 3 && (left.startsWith(right) || right.startsWith(left))) return 0.88;
  const distance = editDistance(left, right);
  const limit = Math.max(left.length, right.length) > 7 ? 2 : 1;
  return distance <= limit ? 1 - distance / Math.max(left.length, right.length) : 0;
}

function scoreAlias(question, alias) {
  const normalizedAlias = normalizeChatbotText(alias);
  if (!normalizedAlias) return 0;
  if (question === normalizedAlias) return 1;
  if (` ${question} `.includes(` ${normalizedAlias} `)) return 0.96;

  const questionTokens = tokens(question);
  const aliasTokens = tokens(normalizedAlias);
  if (!questionTokens.length || !aliasTokens.length) return 0;
  const matches = aliasTokens.map(aliasToken =>
    Math.max(0, ...questionTokens.map(questionToken => tokenMatch(aliasToken, questionToken)))
  );
  const aliasCoverage = matches.filter(score => score >= 0.72).length / aliasTokens.length;
  const matchedQuestionTokens = questionTokens.filter(questionToken =>
    aliasTokens.some(aliasToken => tokenMatch(aliasToken, questionToken) >= 0.72)
  ).length;
  if (questionTokens.length > 1 && matchedQuestionTokens < 2) return 0.25;
  const queryCoverage = matchedQuestionTokens / questionTokens.length;
  return aliasCoverage * 0.68 + queryCoverage * 0.32;
}

export function searchIntents(question, intents, minimumScore = 0.38) {
  const normalizedQuestion = normalizeChatbotText(question);
  if (!normalizedQuestion) return null;
  const scored = intents.map(intent => ({
    intent,
    score: Math.max(...intent.aliases.map(alias => scoreAlias(normalizedQuestion, alias)))
  })).sort((left, right) => right.score - left.score);
  return scored[0]?.score >= minimumScore ? scored[0] : null;
}

export function isTamilQuestion(question) {
  if (/[\u0B80-\u0BFF]/u.test(question)) return true;
  const words = new Set(normalizeChatbotText(question).split(" "));
  return ["eppadi", "epdi", "epd", "seiya", "panna", "panrathu", "panradhu", "venum", "iruku", "irukka", "enga", "enna", "mudiyum", "pannalam"]
    .some(word => words.has(word));
}

export function isContextualQuestion(question) {
  return /^(where|how|what next|then|and then|how about that|can i do that|where do i find it|what about it|இதற்கு|அடுத்து|எங்கே|அது எப்படி|அப்புறம்)(?:\s|$)/iu
    .test(normalizeChatbotText(question));
}
