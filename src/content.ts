import { load } from 'cheerio';
import TurndownService from 'turndown';

export interface CodeBlock { language: string | null; code: string }
export interface Reference { url: string; text: string; kind: 'link' | 'image' }

/** Links are inert source data. Callers must never automatically fetch them. */
export function referenceUrl(value: string | undefined, base: string): string | null {
  if (!value) return null;
  try {
    const u = new URL(value, base);
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) return null;
    return u.href;
  } catch { return null; }
}

export function extractContent(html: string, base: string) {
  const $ = load(html, {}, false);
  $('script,style,noscript,iframe,object,embed,form,input,button,textarea,select').remove();
  $('.diff-skipped').text('[UNCHANGED CONTENT OMITTED BY SOURCE]');
  const codeBlocks: CodeBlock[] = [];
  $('pre').each((_i, el) => {
    const pre = $(el);
    const code = pre.find('code').first();
    const classes = `${pre.attr('class') ?? ''} ${code.attr('class') ?? ''}`;
    const language = classes.match(/(?:^|\s)(?:lang(?:uage)?-)([\w#+.-]+)/)?.[1] ?? null;
    codeBlocks.push({ language, code: (code.length ? code : pre).text() });
  });
  const references: Reference[] = [];
  const seen = new Set<string>();
  $('a[href],img[src]').each((_i, el) => {
    const node = $(el);
    const image = el.tagName === 'img';
    const url = referenceUrl(node.attr(image ? 'src' : 'href'), base);
    if (!url) { if (!image) node.replaceWith(node.contents()); else node.remove(); return; }
    node.attr(image ? 'src' : 'href', url);
    const text = (image ? node.attr('alt') ?? '' : node.text()).trim();
    const key = `${image}:${url}:${text}`;
    if (!seen.has(key)) { references.push({ url, text, kind: image ? 'image' : 'link' }); seen.add(key); }
  });
  const td = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-' });
  td.addRule('exactCode', {
    filter: 'pre',
    replacement(_text, node) {
      const el = node as HTMLElement;
      const code = el.querySelector('code') ?? el;
      const value = code.textContent ?? '';
      const classes = `${el.getAttribute('class') ?? ''} ${code.getAttribute('class') ?? ''}`;
      const language = classes.match(/(?:^|\s)(?:lang(?:uage)?-)([\w#+.-]+)/)?.[1] ?? '';
      const ticks = Math.max(3, ...(value.match(/`+/g) ?? []).map(s => s.length + 1));
      const fence = '`'.repeat(ticks);
      return `\n\n${fence}${language}\n${value}${value.endsWith('\n') ? '' : '\n'}${fence}\n\n`;
    },
  });
  // Preserve diff semantics. Deletions and additions must not read as current prose.
  td.addRule('diffAdd', { filter: node => node.nodeType === 1 && (node as HTMLElement).classList.contains('diff-add'), replacement: text => `[ADDED: ${text}]` });
  td.addRule('diffDelete', { filter: node => node.nodeType === 1 && (node as HTMLElement).classList.contains('diff-delete'), replacement: text => `[REMOVED: ${text}]` });
  td.addRule('diffSkipped', { filter: node => node.nodeType === 1 && (node as HTMLElement).classList.contains('diff-skipped'), replacement: () => '\n\n[UNCHANGED CONTENT OMITTED BY SOURCE]\n\n' });
  td.keep(['table']);
  return { content: td.turndown($.html()).trim(), codeBlocks, references };
}
