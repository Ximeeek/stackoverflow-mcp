import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { load } from 'cheerio';
import { parseQuestion, parseSearch, parseTags, parseSynonyms, parseFeed, parseComments, parseRevisions, parseTimeline, SourceParseError } from '../src/parser.js';
import { itemWindow } from '../src/bounds.js';

const fixture = (name: string) => readFileSync(new URL(`fixtures/${name}`, import.meta.url), 'utf8');
const questionUrl = 'https://stackoverflow.com/questions/11227809';
const minimalPost = '<div class="question" data-questionid="42"><div class="js-post-body">Body</div></div>';

test('revision-comment references cannot replace chrome identity or revision permalinks', () => {
  const html = fixture('revisions.html').replace('<span class="js-revision-comment">', '<span class="js-revision-comment">See <a href="/revisions/999/1">related change</a> ');
  const parsed = parseRevisions(html, 'https://stackoverflow.com/posts/11227902/revisions');
  assert.deepEqual(parsed.sourcePostIds, [11227902]);
  assert.equal(parsed.revisions[0]?.url, 'https://stackoverflow.com/revisions/11227902/56');
});

test('SO-01 sidebars return one title and score per question across item windows', () => {
  const html = `${minimalPost}<div class="sidebar-related">
    <div class="spacer"><a href="/questions/73/first"><div class="answer-votes">63</div></a><a class="question-hyperlink" href="/questions/73/first">Thread.Sleep vs Task.Delay?</a></div>
    <div class="spacer"><a href="/questions/74/second">21</a><a class="question-hyperlink" href="/questions/74/second">Second title</a></div>
    <div class="spacer"><a class="question-hyperlink" href="/questions/73/first">Thread.Sleep vs Task.Delay?</a></div>
    </div><div class="sidebar-linked"><div class="spacer"><a href="/questions/80/linked"><div class="answer-votes">-2</div></a><a class="question-hyperlink" href="/questions/80/linked">Linked title</a></div></div>`;
  const parsed = parseQuestion(html, 'https://stackoverflow.com/questions/42');
  assert.deepEqual(parsed.related.map(item => [item.id, item.title]), [[73, 'Thread.Sleep vs Task.Delay?'], [74, 'Second title']]);
  assert.equal(parsed.related[0]?.score, 63);
  assert.deepEqual(parsed.linked.map(item => [item.id, item.title, item.score]), [[80, 'Linked title', -2]]);
  assert.equal(itemWindow(parsed.related, 0, 1).coverage.availableInDocument, 2);
  assert.deepEqual(itemWindow(parsed.related, 1, 1).items.map(item => item.id), [74]);
});

test('SO-03 native approved aliases survive an empty proposal table', () => {
  const parsed = parseSynonyms(fixture('synonyms-approved.html'), 'https://stackoverflow.com/tags/c%23/synonyms');
  assert.deepEqual(parsed.items.map(item => item.from), ['c-sharp', 'c#.net', 'c#-language', 'visual-c#', 'csharp', '.cs-file']);
  assert.ok(parsed.items.every(item => item.to === 'c#' && item.status === 'approved' && item.score === null));
  assert.equal(parsed.emptyConfirmed, false);
  assert.deepEqual(parsed.sections, { approvedMappingsRecognized: true, proposalTableRecognized: true });
});

test('SO-03 approved and proposed aliases stay distinct and duplicates cannot overwrite approval', () => {
  const $ = load(fixture('synonyms-approved.html'));
  $('#syn-vote-table').append('<tr><td><a class="post-tag">candidate</a></td><td class="synonym-score">2</td></tr><tr><td><a class="post-tag">csharp</a></td><td class="synonym-score">1</td></tr>');
  const parsed = parseSynonyms($.html(), 'https://stackoverflow.com/tags/c%23/synonyms');
  assert.equal(parsed.items.length, 7);
  assert.deepEqual(parsed.items.at(-1), { from: 'candidate', to: 'c#', score: 2, status: 'proposed' });
  assert.equal(parsed.items.find(item => item.from === 'csharp')?.status, 'approved');
});

test('SO-03 unknown approved sections cannot confirm that all synonyms are absent', () => {
  const unknown = parseSynonyms('<table id="syn-vote-table"></table>', 'https://stackoverflow.com/tags/c%23/synonyms');
  assert.equal(unknown.emptyConfirmed, false);
  assert.equal(unknown.sourceStatus, 'approved_mappings_unknown');
  const empty = parseSynonyms(fixture('synonyms.html'), 'https://stackoverflow.com/tags/python/synonyms');
  assert.equal(empty.emptyConfirmed, true);
  assert.throws(() => parseSynonyms('<h2>Sign in to view tag synonyms</h2>', 'https://stackoverflow.com/tags/c%23/synonyms'), SourceParseError);
  assert.throws(() => parseSynonyms('<p>The following tags will be remapped to c#:</p><table id="syn-vote-table"></table>', 'https://stackoverflow.com/tags/c%23/synonyms'), SourceParseError);
  assert.throws(() => parseSynonyms(fixture('synonyms.html').replace('</table>', '<tr><td>Sign in to view mappings</td></tr></table>'), 'https://stackoverflow.com/tags/python/synonyms'), SourceParseError);
});

test('SO-10 absent post ownership and licensing never inherit comments or quoted cards', () => {
  const html = minimalPost.replace('Body', `<blockquote><div class="post-signature owner"><div class="user-action-time">asked</div><div class="user-details"><a href="/users/888/quoted">Quoted author</a></div><span data-license="CC BY-SA 2.5"></span></div></blockquote>Body`)
    .replace('</div></div>', '</div><ul class="comments-list"><li class="comment" data-comment-id="7"><span class="comment-copy">Comment</span><a class="comment-user" href="/users/999/commenter">Commenter</a><span class="comment-date"><span title="2026-01-01 00:00:00Z, License: CC BY-SA 4.0">then</span></span></li></ul></div>');
  const parsed = parseQuestion(html, 'https://stackoverflow.com/questions/42');
  assert.equal(parsed.question.author, null);
  assert.equal(parsed.question.license.name, null);
  assert.equal(parsed.question.license.source, 'unknown');
  assert.equal(parsed.question.comments[0]?.author?.id, 999);
  assert.equal(parsed.question.comments[0]?.license.name, 'CC BY-SA 4.0');
  const explicit = parseQuestion(html.replace('data-questionid="42"', 'data-questionid="42" data-se-share-sheet-license-name="CC BY-SA 3.0"'), 'https://stackoverflow.com/questions/42');
  assert.equal(explicit.question.license.name, 'CC BY-SA 3.0');
});

test('SO-10 deleted ownership stays attributable while an edit-only signature is not an owner', () => {
  const deleted = minimalPost.replace('</div></div>', '</div><div class="post-signature owner"><div class="user-action-time">asked <span class="relativetime" title="2020-01-01 00:00:00Z"></span></div><div class="user-details">Deleted Author</div></div></div>');
  const parsed = parseQuestion(deleted, 'https://stackoverflow.com/questions/42');
  assert.deepEqual(parsed.question.author, { id: null, name: 'Deleted Author', url: null });
  assert.equal(parsed.question.createdAt, '2020-01-01T00:00:00.000Z');
  const edited = deleted.replace('post-signature owner', 'post-signature').replace('asked ', 'edited ');
  assert.equal(parseQuestion(edited, 'https://stackoverflow.com/questions/42').question.author, null);
});

test('SO-11 singular/plural counts remain exact and abbreviations remain unknown', () => {
  const tag = (count: string) => `<div class="js-tag-cell"><a class="post-tag">rare</a><div class="fs-caption">${count}</div></div>`;
  for (const [raw, expected] of [['1 question Created 5 hours ago', 1], ['1,234 questions', 1234], ['0 questions', 0], ['1.2m questions', null]] as const) {
    const parsed = parseTags(tag(raw), 'https://stackoverflow.com/tags');
    assert.equal(parsed.items[0]?.questionCount, expected, raw);
    assert.equal(parsed.items[0]?.activity, raw);
  }
});

test('PA-024 conflicting same-host canonical claims are explicit without replacing question identity', () => {
  const $ = load(fixture('question.html'));
  $('head').append('<link rel="canonical" href="https://stackoverflow.com/questions/999/wrong">');
  const parsed = parseQuestion($.html(), questionUrl);
  assert.equal(parsed.canonicalConflict, 'https://stackoverflow.com/questions/999/wrong');
  assert.equal(parsed.canonicalUrl, 'https://stackoverflow.com/q/11227809');
  assert.equal(parsed.question.id, 11227809);
});

test('PA-025 Atom identity validates the exact origin and route, with self identity preserved', () => {
  const original = fixture('feed.xml');
  const parsed = parseFeed(original, 'https://stackoverflow.com/feeds/question/11227809');
  assert.equal(parsed.feedId, 'https://stackoverflow.com/feeds/question/11227809');
  assert.equal(parsed.feedSelfUrl, parsed.feedId);
  for (const counterfeit of ['https://evil.example/stackoverflow.com/feeds', 'https://stackoverflow.com.evil.example/feeds', 'https://stackoverflow.com/feeds-unrelated', 'https://stackoverflow.com:444/feeds', 'https://name@stackoverflow.com/feeds']) {
    const xml = `<feed><id>${counterfeit}</id></feed>`;
    assert.throws(() => parseFeed(xml, 'https://stackoverflow.com/feeds'), SourceParseError, counterfeit);
  }
});

test('PA-026 short and long Atom answer IDs preserve exact question and answer identities', () => {
  const feed = (entry: string) => `<feed><id>https://stackoverflow.com/feeds/question/42</id><entry>${entry}<summary type="text">Text</summary></entry></feed>`;
  for (const entry of ['<id>https://stackoverflow.com/q/42#73</id><link rel="alternate" href="https://stackoverflow.com/questions/42/title#73"/>', '<id>https://stackoverflow.com/questions/42/-/73#73</id><link rel="alternate" href="https://stackoverflow.com/questions/42/title/73#73"/>']) {
    const parsed = parseFeed(feed(entry), 'https://stackoverflow.com/feeds/question/42');
    assert.deepEqual([parsed.items[0]?.id, parsed.items[0]?.kind, parsed.items[0]?.questionId], [73, 'answer', 42]);
  }
  assert.throws(() => parseFeed(feed('<id>https://stackoverflow.com/q/42#73</id><link rel="alternate" href="https://stackoverflow.com/questions/99/title#73"/>'), 'https://stackoverflow.com/feeds/question/42'), SourceParseError);
});

test('PA-031 plaintext Atom markup stays literal while XHTML remains readable', () => {
  const feed = (summary: string) => `<feed><id>https://stackoverflow.com/feeds</id><entry><id>https://stackoverflow.com/q/42</id>${summary}</entry></feed>`;
  const text = parseFeed(feed('<summary type="text">Use &lt;b&gt;literal&lt;/b&gt;</summary>'), 'https://stackoverflow.com/feeds');
  assert.equal(text.items[0]?.content, 'Use <b>literal</b>');
  assert.deepEqual(text.items[0]?.references, []);
  const xhtml = parseFeed(feed('<summary type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>Text &amp; more</p></div></summary>'), 'https://stackoverflow.com/feeds');
  assert.equal(xhtml.items[0]?.content, 'Text & more');
});

test('PA-037 looping next-page links are omitted with an explicit anomaly', () => {
  const html = '<div id="mainbar">0 results</div><div class="s-pagination"><a rel="next" href="?page=1">Next</a></div>';
  const parsed = parseSearch(html, 'https://stackoverflow.com/search?q=x&page=2');
  assert.equal(parsed.pagination.nextPage, null);
  assert.equal(parsed.pagination.nextUrl, null);
  assert.match(parsed.pagination.anomalies?.[0] ?? '', /does not advance/);
});

test('identity hints retain profile headers and comment parent citations separately from request routes', () => {
  const listing = '<div class="user-show-new" id="mainbar-full"><h1 class="fs-headline2" data-user-id="99">Other user</h1><div id="user-tab-answers"><div class="fs-body3">0 answers</div></div></div>';
  assert.equal(parseSearch(listing, 'https://stackoverflow.com/users/42?tab=answers').userId, 99);
  const comments = parseComments('<li class="comment" data-comment-id="7"><span class="comment-copy">Text</span><a class="comment-link" href="#comment7_99">then</a></li>', 'https://stackoverflow.com/posts/42/comments');
  assert.deepEqual(comments.sourcePostIds, [99]);
});

test('revision identity hints use own links and diff endpoints while ignoring quoted source links', () => {
  const $ = load(fixture('revisions.html'));
  $('.js-post-body').append('<a href="/revisions/999/1">A quoted historical reference</a><div data-post-id="888">Example metadata</div>');
  const parsed = parseRevisions($.html(), 'https://stackoverflow.com/posts/42/revisions');
  assert.equal(parsed.postId, 42);
  assert.deepEqual(parsed.sourcePostIds, [11227902]);
});

test('timeline identity hints distinguish the main answer link from its parent-question link and comments', () => {
  const html = fixture('timeline.html').replace('<body>', '<body><h1>Timeline for <a href="/questions/99/title/73#73">answer</a> to <a href="/q/99">Question title</a></h1>')
    .replace('<table class=', '<table data-post-id="73" class=')
    .replace('<tbody class=', '<tbody class=');
  const $ = load(html);
  $('.event-comment').first().append('<div data-post-id="999">Quoted metadata</div>');
  const parsed = parseTimeline($.html(), 'https://stackoverflow.com/posts/42/timeline');
  assert.equal(parsed.postId, 42);
  assert.deepEqual(parsed.sourcePostIds, [73]);
});
