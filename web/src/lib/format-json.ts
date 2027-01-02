// Keep token spelling (including 64-bit IDs, escape sequences and repeated
// object keys). Parsing into JS numbers and serializing can silently alter data.
export function formatJson(text: string, inputLimit = 262144) {
  if (text.length > inputLimit) return null;
  try {
    JSON.parse(text);
  } catch {
    return null;
  }
  const tokens = text.match(/"(?:[^"\\]|\\.)*"|[{}[\],:]|[^\s"{}[\],:]+/g);
  if (!tokens) return null;
  let formatted = '';
  let depth = 0;
  for (const [i, token] of tokens.entries()) {
    if (token === ']' || token === '}') {
      depth--;
      if (!['[', '{'].includes(tokens[i - 1])) formatted += '\n' + '  '.repeat(depth);
    }
    formatted += token;
    if (token === '[' || token === '{') {
      if (++depth > 64) return null;
      if (![']', '}'].includes(tokens[i + 1])) formatted += '\n' + '  '.repeat(depth);
    } else if (token === ',') formatted += '\n' + '  '.repeat(depth);
    else if (token === ':') formatted += ' ';
    if (formatted.length > 2097152) return null;
  }
  return formatted;
}
