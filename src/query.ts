/** A deliberately small translation. Native and API full-text semantics still differ. */
export function translateDiscoveryQuery(input: string): {query?: string; tagged: string[]} | null {
  const tokens = input.match(/(?:"(?:[^"\\]|\\.)*"|[^\s"])+/g) ?? [];
  if (tokens.join('').replace(/\s/g,'').length !== input.replace(/\s/g,'').length) return null;
  const tagged: string[] = [], text: string[] = [];
  for (const token of tokens) {
    if (token.startsWith('"') && token.endsWith('"')) { text.push(token); continue; }
    if (/^is:question$/i.test(token)) continue;
    const tags = token.match(/\[[a-zA-Z0-9.+#_-]+\]/g);
    if (tags && tags.join('') === token) {
      tagged.push(...tags.map(tag => tag.slice(1,-1)));
      continue;
    }
    if (/[\[\]]/.test(token) || /\b[\w-]+:/.test(token) || /^(?:OR|NOT|AND)$/i.test(token) || token.startsWith('-') || token.includes('"')) return null;
    text.push(token);
  }
  if (tagged.length > 5) return null;
  return { query:text.join(' ') || undefined, tagged };
}
