/** Offsets are UTF-16 positions, adjusted to avoid cutting a surrogate pair. */
export function contentWindow(text: string, offset = 0, maximum = 6000) {
  const boundary = (i: number) => i > 0 && i < text.length && /[\uDC00-\uDFFF]/.test(text[i]!) && /[\uD800-\uDBFF]/.test(text[i - 1]!) ? i - 1 : i;
  const start = boundary(Math.min(Math.max(0, offset), text.length));
  const end = boundary(Math.min(text.length, start + maximum));
  return {
    content: text.slice(start, end),
    contentCoverage: { offset: start, returnedChars: end - start, totalChars: text.length,
      truncated: start > 0 || end < text.length, nextOffset: end < text.length ? end : null,
      offsetUnit: 'UTF-16' },
  };
}

/** Keep complete metadata; bound the source text and avoid duplicate full bodies. */
export function boundedEvidence(value: unknown, maximum = 6000, offset = 0): unknown {
  if (Array.isArray(value)) return value.map(item => boundedEvidence(item, maximum, offset));
  if (!value || typeof value !== 'object') return value;
  const input = value as Record<string, unknown>;
  const output: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(input)) {
    if (key === 'codeBlocks' || key === 'references' || key === 'html') continue;
    if (key === 'content' && typeof item === 'string') Object.assign(output, contentWindow(item, offset, maximum));
    else if (['text', 'excerpt', 'description', 'about', 'comment'].includes(key) && typeof item === 'string') {
      const window = contentWindow(item, offset, maximum);
      output[key] = window.content;
      output[`${key}Coverage`] = window.contentCoverage;
      if (window.contentCoverage.truncated) output[`${key}Truncated`] = true;
    } else output[key] = boundedEvidence(item, maximum, offset);
  }
  return output;
}

export function itemWindow<T>(items: T[], offset: number, limit: number) {
  const end = Math.min(items.length, offset + limit);
  return { items: items.slice(offset, end), coverage: {
    offset, returned: Math.max(0, end - offset), availableInDocument: items.length,
    nextOffset: end < items.length ? end : null, exhaustive: false,
  } };
}
