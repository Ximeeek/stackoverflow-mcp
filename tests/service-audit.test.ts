import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createConfig } from '../src/config.js';
import { HtmlTransport } from '../src/transport.js';
import { StackOverflowClient } from '../src/service.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const guid = 'c05edb0d-195a-4c66-9bb2-b60372f07489';
const otherGuid = '11111111-1111-4111-8111-111111111111';
const listing = (user = 42) => `<main id="mainbar-full" class="user-show-new"><h1 class="fs-headline2" data-user-id="${user}">Researcher</h1><div class="s-post-summary" data-post-id="7"><h3 class="s-post-summary--content-title"><a href="/questions/7/title">Title</a></h3></div></main>`;
const feed = (route: string, question = 42) => `<feed xmlns="http://www.w3.org/2005/Atom"><id>https://stackoverflow.com${route}</id><entry><id>https://stackoverflow.com/q/${question}</id><title>Evidence</title><summary type="text">Source content</summary></entry></feed>`;

function harness(html: string | (() => string), redirect?: string) {
  const config = createConfig({ STACKOVERFLOW_TRANSPORT: 'http', STACKOVERFLOW_SOLVER_AUTO_START: 'false', STACKOVERFLOW_REQUEST_INTERVAL_MS: '0' });
  const calls: string[] = [];
  const transport = new HtmlTransport(config, { fetch: (async (input: unknown) => {
    const requested = String(input);
    calls.push(requested);
    if (redirect && new URL(requested).pathname !== new URL(redirect).pathname) {
      return new Response(null, { status: 302, headers: { location: redirect } });
    }
    return new Response(typeof html === 'function' ? html() : html, { headers: { 'content-type': 'text/html' } });
  }) as typeof fetch });
  let invalidations = 0;
  const clear = transport.clearCache.bind(transport);
  transport.clearCache = () => { invalidations++; return clear(); };
  return { client: new StackOverflowClient(config, transport), calls, transport, invalidations: () => invalidations };
}

test('SO-09 every affected exact read rejects a permitted same-host identity redirect', async t => {
  const cases: [string, Record<string, unknown>, string, string][] = [
    ['get_user_posts', { userId: 42 }, listing(99), 'https://stackoverflow.com/users/99/other?tab=answers'],
    ['get_post_revisions', { postId: 42 }, fixture('revisions.html'), 'https://stackoverflow.com/posts/11227902/revisions'],
    ['get_post_timeline', { postId: 42 }, fixture('timeline.html'), 'https://stackoverflow.com/posts/11227902/timeline'],
    ['get_revision', { revisionId: otherGuid }, fixture('revision-source.html'), `https://stackoverflow.com/revisions/${guid}/view-source`],
    ['get_feed', { kind: 'question', questionId: 99 }, feed('/feeds/question/42'), 'https://stackoverflow.com/feeds/question/42'],
    ['get_comments', { postId: 42 }, fixture('comments.html'), 'https://stackoverflow.com/posts/11227809/comments'],
    ['get_linked_questions', { questionId: 42 }, listing(), 'https://stackoverflow.com/questions/linked/99'],
  ];
  for (const [tool, input, html, redirect] of cases) await t.test(tool, async () => {
    const h = harness(html, redirect);
    try {
      await assert.rejects(h.client.execute(tool, input), (error: any) => {
        assert.equal(error.code, 'SOURCE_MISMATCH');
        assert.equal(error.details.sourceUrl, redirect);
        assert.equal(error.details.httpStatus, 200);
        assert.notEqual(error.details.requestedUrl, redirect);
        return true;
      });
      assert.equal(h.invalidations(), 1);
      assert.equal(h.transport.status().cacheEntries, 0);
    } finally { await h.client.close(); }
  });
});

test('SO-09 native body identities are checked even when the final route has the requested ID', async t => {
  const cases: [string, Record<string, unknown>, string][] = [
    ['get_user_posts', { userId: 42 }, listing(99)],
    ['get_post_revisions', { postId: 42 }, fixture('revisions.html')],
    ['get_comments', { postId: 42 }, '<li class="comment" data-comment-id="7"><span class="comment-copy">Comment</span><a class="comment-link" href="/questions/99/title#comment7_99">source</a></li>'],
    ['get_feed', { kind: 'question', questionId: 42 }, feed('/feeds/question/99', 99)],
  ];
  for (const [tool, input, html] of cases) await t.test(tool, async () => {
    const h = harness(html);
    try { await assert.rejects(h.client.execute(tool, input), { code: 'SOURCE_MISMATCH' }); }
    finally { await h.client.close(); }
  });
});

test('SO-09 valid numeric and vanity user listings retain their requested numeric identity', async t => {
  for (const redirect of [undefined, 'https://stackoverflow.com/users/researcher?tab=answers']) {
    const h = harness(listing(), redirect);
    try {
      const data: any = await h.client.execute('get_user_posts', { userId: 42 });
      assert.equal(data.userId, 42);
      assert.equal(data.items[0].id, 7);
    } finally { await h.client.close(); }
  }
});

test('encoded tag feeds compare decoded exact paths without rejecting valid C# feeds', async t => {
  const h = harness(feed('/feeds/tag/c%23'));
  try {
    const data: any = await h.client.execute('get_feed', { kind: 'tag', tag: 'c#' });
    assert.equal(data.feedId, 'https://stackoverflow.com/feeds/tag/c%23');
    assert.equal(data.items[0].id, 42);
  } finally { await h.client.close(); }
});

test('PA-024 conflicting canonical question identity returns a diagnostic and evicts cache', async t => {
  const html = fixture('question.html').replace('<head>', '<head><link rel="canonical" href="https://stackoverflow.com/questions/999/conflict">');
  const h = harness(html);
  try {
    await assert.rejects(h.client.execute('get_question', { questionId: 11227809 }), { code: 'SOURCE_MISMATCH' });
    assert.equal(h.invalidations(), 1);
  } finally { await h.client.close(); }
});

test('parse diagnostics retain safe fetched route/status metadata without source bodies', async t => {
  const h = harness('<html><title>Stack Overflow</title><body>private fixture text</body></html>');
  try {
    await assert.rejects(h.client.execute('get_post_timeline', { postId: 42 }), (error: any) => {
      assert.equal(error.code, 'PARSE_ERROR');
      assert.equal(error.details.sourceUrl, 'https://stackoverflow.com/posts/42/timeline');
      assert.equal(error.details.httpStatus, 200);
      assert.equal(error.details.httpStatusSource, 'observed');
      assert.ok(Number.isFinite(Date.parse(error.details.fetchedAt)));
      assert.ok(!JSON.stringify(error).includes('private fixture text'));
      return true;
    });
    assert.equal(h.invalidations(), 1);
  } finally { await h.client.close(); }
});

test('source snapshot tokens identify cached documents and detect cross-fetch offset drift', async t => {
  let generation = 1;
  const h = harness(() => feed('/feeds', generation));
  try {
    const first: any = await h.client.execute('get_feed');
    const cached: any = await h.client.execute('get_feed');
    generation = 2;
    const fresh: any = await h.client.execute('get_feed', { fresh: true });
    assert.match(first.source.snapshotId, /^[a-f0-9]{64}$/);
    assert.equal(first.source.snapshotId, cached.source.snapshotId);
    assert.notEqual(first.source.snapshotId, fresh.source.snapshotId);
    assert.equal(h.calls.length, 2);
  } finally { await h.client.close(); }
});

test('SO-09 question and answer extraction reject conflicting canonical identities', async t => {
  const question = fixture('question.html');
  const html = question.replace('<head>', '<head><link rel="canonical" href="https://stackoverflow.com/questions/999/conflict">');
  const answerId = Number(question.match(/data-answerid="(\d+)"/)![1]);
  const cases: [string, Record<string, unknown>][] = [
    ['get_answer', { answerId }],
    ['extract_code', { postId: answerId, kind: 'answer' }],
    ['extract_references', { postId: answerId, kind: 'answer' }],
    ['extract_code', { postId: 11227809, kind: 'question' }],
  ];
  for (const [tool, input] of cases) await t.test(`${tool}/${input.kind ?? 'answer'}`, async () => {
    const h = harness(html);
    try { await assert.rejects(h.client.execute(tool, input), { code: 'SOURCE_MISMATCH' }); }
    finally { await h.client.close(); }
  });
});

test('SO-09 question extraction rejects mismatched final routes while valid answer parent redirects work', async t => {
  const html = fixture('question.html');
  const answerId = Number(html.match(/data-answerid="(\d+)"/)![1]);
  const wrong = harness(html, 'https://stackoverflow.com/questions/99/other');
  try { await assert.rejects(wrong.client.execute('extract_code', { postId: 11227809 }), { code: 'SOURCE_MISMATCH' }); }
  finally { await wrong.client.close(); }
  const good = harness(html, `https://stackoverflow.com/questions/11227809/title/${answerId}`);
  try {
    const data: any = await good.client.execute('get_answer', { answerId });
    assert.equal(data.answer.id, answerId);
    assert.equal(data.question.id, 11227809);
  } finally { await good.client.close(); }
});

test('answer timelines recognize short question links with answer fragments', async t => {
  const html = '<h1><a href="/q/99#73">Answer timeline</a></h1><table class="post-timeline"><tbody></tbody></table>';
  const h = harness(html);
  try {
    const data: any = await h.client.execute('get_post_timeline', { postId: 73 });
    assert.deepEqual(data.sourcePostIds, [73]);
  } finally { await h.client.close(); }
});
