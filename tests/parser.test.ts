import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { load } from 'cheerio';
import { extractContent } from '../src/content.js';
import { parseQuestion, parseSearch, parseComments, parseTags, parseTagInfo, parseUser, parseFeed, parseRevisions, parseRevision, parseTimeline, parseSynonyms, SourceParseError } from '../src/parser.js';

const fixture = (name: string) => readFileSync(new URL(`fixtures/${name}`, import.meta.url), 'utf8');
const questionUrl = 'https://stackoverflow.com/questions/11227809';

test('real rendered question preserves ownership, answer acceptance, licenses and source dates', () => {
  const parsed = parseQuestion(fixture('question.html'), questionUrl);
  assert.equal(parsed.question.id, 11227809);
  assert.equal(parsed.question.author?.name, 'GManNickG');
  assert.equal(parsed.question.author?.id, 87234);
  assert.equal(parsed.question.createdAt, '2012-06-27T13:51:36.000Z');
  assert.equal(parsed.question.license.name, 'CC BY-SA 4.0');
  assert.equal(parsed.answers.length, 1);
  assert.equal(parsed.answers[0]?.id, 11227902);
  assert.equal(parsed.answers[0]?.author?.name, 'Mysticial');
  assert.equal(parsed.answers[0]?.accepted, true);
  assert.equal(parsed.reportedAnswerCount, 25);
  assert.equal(parsed.question.commentsComplete, false);
  assert.equal(parsed.answers[0]?.commentsComplete, false);
  assert.match(parsed.question.codeBlocks[0]!.code, /#include <algorithm>/);
  assert.equal(parsed.question.codeBlocks[0]?.language, 'cpp');
  assert.doesNotMatch(parsed.question.content, /Copy|data-use-with-ai/);
});

test('legacy and modern comments retain source IDs, scores and UTC dates', () => {
  const parsed = parseQuestion(fixture('question.html'), questionUrl);
  const comment = parsed.question.comments[0]!;
  assert.equal(comment.id, 87601479);
  assert.equal(comment.postId, 11227809);
  assert.equal(comment.author?.name, 'Šimon Hrabec');
  assert.equal(comment.score, 170);
  assert.equal(comment.createdAt, '2018-05-11T12:45:08.000Z');
  assert.equal(comment.license.name, 'CC BY-SA 4.0');
  const modern = parsed.answers[0]!.comments[0]!;
  assert.equal(modern.id, 111173010);
  assert.equal(modern.postId, 11227902);
  assert.equal(modern.author?.name, 'Matias Chara');
  assert.equal(modern.score, 69);
  assert.equal(modern.createdAt, '2020-07-12T23:52:48.260Z');
  const endpoint = parseComments(fixture('comments.html'), 'https://stackoverflow.com/posts/11227809/comments');
  assert.equal(endpoint.items.length, 2);
  assert.equal(endpoint.complete, false);
  assert.equal(parseComments('', 'https://stackoverflow.com/posts/1/comments').items.length, 0);
  assert.throws(() => parseComments('<h1>Sign in</h1>', 'https://stackoverflow.com/posts/1/comments'), SourceParseError);
});

test('code extraction keeps whitespace and entities; markdown fences cannot end inside source code', () => {
  const code = '  first\n\t<x>\n\n``` inside\n';
  const parsed = extractContent('<pre class="lang-ts"><code>  first\n\t&lt;x&gt;\n\n``` inside\n</code></pre>', questionUrl);
  assert.equal(parsed.codeBlocks[0]?.code, code);
  assert.equal(parsed.codeBlocks[0]?.language, 'ts');
  assert.ok(parsed.content.startsWith('````ts\n'));
  assert.ok(parsed.content.endsWith('\n````'));
  const links = extractContent('<a href="javascript:alert(1)">bad</a><script>run()</script><a href="/q/1">good</a>', questionUrl);
  assert.equal(links.references.length, 1);
  assert.equal(links.references[0]?.url, 'https://stackoverflow.com/q/1');
  assert.doesNotMatch(links.content, /javascript:|run\(\)/);
});

test('search retains answer IDs and activity date meaning instead of inventing question creation dates', () => {
  const html = `<main id="mainbar"><div>2 results</div>
  <div class="s-post-summary" data-post-id="231855" data-post-type-id="2">
   <h3 class="s-post-summary--content-title"><a class="answer-hyperlink" href="/questions/231767/yield/231855#231855">What does yield do?</a></h3>
   <div class="s-post-summary--stats-item" title="Score of 18321"><span class="s-post-summary--stats-item-number">18321</span> votes</div>
   <div class="s-post-summary--stats-item has-accepted-answer">Accepted</div>
   <div class="s-post-summary--content-excerpt">An answer excerpt</div>
   <time class="s-user-card--time">answered <span class="relativetime" title="2008-10-23 22:48:44Z">old date</span></time>
  </div>
  <div class="s-post-summary" data-post-id="9" data-post-type-id="1">
   <h3 class="s-post-summary--content-title"><a href="/questions/9/example">Example?</a></h3>
   <time class="s-user-card--time">modified <span class="relativetime" title="2026-11-30 10:00:00Z">recently</span></time>
  </div>
  <div class="s-pagination"><a rel="next" href="/search?q=yield&page=2">Next</a></div></main>`;
  const parsed = parseSearch(html, 'https://stackoverflow.com/search?q=yield');
  assert.equal(parsed.items[0]?.answerId, 231855);
  assert.equal(parsed.items[0]?.questionId, 231767);
  assert.equal(parsed.items[0]?.accepted, true);
  assert.equal(parsed.items[0]?.score, 18321);
  assert.equal(parsed.items[0]?.createdAt, '2008-10-23T22:48:44.000Z');
  assert.equal(parsed.items[1]?.createdAt, null);
  assert.equal(parsed.items[1]?.activityKind, 'modified');
  assert.equal(parsed.items[1]?.activityAt, '2026-11-30T10:00:00.000Z');
  assert.equal(parsed.pagination.nextPage, 2);
  assert.equal(parsed.total, 2);
});

test('native empty results differ from arbitrary shells and verification pages', () => {
  const parsed = parseSearch('<div id="mainbar"><h2>We couldn’t find anything</h2><div>0 results</div></div>', 'https://stackoverflow.com/search?q=xyz');
  assert.equal(parsed.emptyConfirmed, true);
  for (const html of ['<html><body>Loading...</body></html>', '<title>Just a moment...</title>', '<title>Access Denied</title>']) {
    assert.throws(() => parseSearch(html, 'https://stackoverflow.com/search?q=xyz'), SourceParseError);
    assert.throws(() => parseQuestion(html, questionUrl), SourceParseError);
  }
});

test('tags and wiki retain distinct tag names, counts, excerpt, links and native pagination', () => {
  const tags = parseTags(fixture('tags.html'), 'https://stackoverflow.com/tags');
  assert.equal(tags.items[0]?.name, 'javascript');
  assert.ok(tags.items[0]!.questionCount! > 2000000);
  assert.equal(tags.pagination.nextPage, 2);
  const wiki = parseTagInfo(fixture('tag-info.html'), 'https://stackoverflow.com/tags/python/info');
  assert.equal(wiki.name, 'python');
  assert.match(wiki.excerpt, /Python 2 reached end-of-life/);
  assert.ok(wiki.references.some(r => r.url === 'https://www.python.org/'));
  assert.equal(wiki.license.name, null);
  assert.equal(parseSynonyms(fixture('synonyms.html'), 'https://stackoverflow.com/tags/python/synonyms').emptyConfirmed, true);
});

test('slug-only user canonical URL preserves numeric public identity and omits unrelated activity', () => {
  const parsed = parseUser(fixture('user.html'), 'https://stackoverflow.com/users/22656/jon-skeet');
  assert.equal(parsed.id, 22656);
  assert.equal(parsed.name, 'Jon Skeet');
  assert.equal(parsed.url, 'https://stackoverflow.com/users/jon-skeet');
  assert.ok(parsed.stats.reputation! > 1000000);
  assert.match(parsed.content, /C# in Depth/);
  assert.equal(parsed.activityPreview.length, 0);
});

test('revision lists preserve additions/removals and never present diffs as full current content', () => {
  const parsed = parseRevisions(fixture('revisions.html'), 'https://stackoverflow.com/posts/11227902/revisions');
  assert.equal(parsed.revisions[0]?.revision, 56);
  assert.equal(parsed.revisions[0]?.guid, 'c05edb0d-195a-4c66-9bb2-b60372f07489');
  assert.equal(parsed.revisions[0]?.bodyKind, 'diff');
  assert.equal(parsed.revisions[0]?.bodyComplete, false);
  assert.match(parsed.revisions[0]!.content, /\[ADDED:/);
  assert.match(parsed.revisions[0]!.content, /\[REMOVED:/);
  assert.match(parsed.revisions[0]!.content, /UNCHANGED CONTENT OMITTED BY SOURCE/);
  assert.equal(parsed.complete, false);
  const revision = parseRevision(fixture('revision-source.html'), 'https://stackoverflow.com/revisions/c05edb0d-195a-4c66-9bb2-b60372f07489/view-source');
  assert.equal(revision.bodyKind, 'historical_source');
  assert.match(revision.content, /^\*\*You are a victim/);
  assert.equal(revision.author, null);
});

test('public timeline rows keep event IDs, dates, authors and native event links', () => {
  const parsed = parseTimeline(fixture('timeline.html'), 'https://stackoverflow.com/posts/11227902/timeline');
  assert.equal(parsed.postId, 11227902);
  assert.equal(parsed.items.length, 2);
  assert.equal(parsed.items[0]?.eventType, 'comment');
  assert.equal(parsed.items[0]?.eventId, '140944612');
  assert.equal(parsed.items[0]?.author?.name, 'Peter Cordes');
  assert.equal(parsed.items[0]?.url, 'https://stackoverflow.com/posts/comments/140944612');
  assert.equal(parsed.complete, false);
});

test('Atom parsing decodes nested HTML exactly once and records bounded summary coverage', () => {
  const parsed = parseFeed(fixture('feed.xml'), 'https://stackoverflow.com/feeds/question/11227809');
  assert.equal(parsed.items.length, 2);
  assert.equal(parsed.items[0]?.id, 11227809);
  assert.equal(parsed.items[0]?.author.name, 'GManNickG');
  assert.equal(parsed.items[0]?.codeBlocks[0]?.code.includes('#include <algorithm>'), true);
  assert.equal(parsed.items[1]?.id, 11227877);
  assert.equal(parsed.items[1]?.kind, 'answer');
  assert.equal(parsed.items[1]?.questionId, 11227809);
  assert.equal(parsed.items[1]?.author.name, 'Daniel Fischer');
  assert.equal(parsed.items[1]?.bodyComplete, false);
  assert.equal(parsed.complete, false);
  assert.match(parsed.subtitle, /most recent 30/);
  const $ = load('<pre></pre>');
  $('pre').text(fixture('feed.xml'));
  assert.equal(parseFeed($.html(), 'https://stackoverflow.com/feeds/question/11227809').items.length, 2);
  assert.throws(() => parseFeed('<feed><id>https://example.com/feed</id></feed>', 'https://stackoverflow.com/feeds'), SourceParseError);
});
