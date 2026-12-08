import test from 'node:test';
import assert from 'node:assert/strict';
import { contentWindow, boundedEvidence } from '../src/bounds.js';

test('recoverable windows never split Unicode surrogate pairs', () => {
  const content = 'a😀b😀c';
  let offset = 0, recovered = '';
  for (;;) {
    const result = contentWindow(content, offset, 2);
    recovered += result.content;
    assert.doesNotMatch(result.content, /(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])/u);
    if (result.contentCoverage.nextOffset === null) break;
    offset = result.contentCoverage.nextOffset;
  }
  assert.equal(recovered, content);
});

test('body bounds do not duplicate unbounded snippets or strip attribution', () => {
  assert.deepEqual(boundedEvidence({ id: 1, author: {name: 'A',url:'https://stackoverflow.com/users/1'}, content: 'abcdef', codeBlocks: ['abcdef'], references: ['x'] }, 3), {
    id: 1, author: {name:'A',url:'https://stackoverflow.com/users/1'}, content: 'abc',
    contentCoverage: {offset:0,returnedChars:3,totalChars:6,truncated:true,nextOffset:3,offsetUnit:'UTF-16'},
  });
});

test('secondary text fields expose recoverable offsets and preserve UTF-16 boundaries', () => {
  const source = 'A😀B😀C';
  for (const field of ['text', 'excerpt', 'description', 'about', 'comment']) {
    let offset = 0, recovered = '';
    for (;;) {
      const result = boundedEvidence({ [field]: source, id: 42 }, 3, offset) as Record<string, any>;
      const coverage = result[`${field}Coverage`];
      assert.equal(result.id, 42);
      assert.equal(result[field].length, coverage.returnedChars);
      assert.equal(coverage.offset, offset);
      assert.equal(coverage.offsetUnit, 'UTF-16');
      assert.equal(coverage.totalChars, source.length);
      assert.ok(result[field].length <= 3);
      recovered += result[field];
      if (coverage.nextOffset === null) break;
      assert.ok(coverage.nextOffset > offset);
      assert.equal(result[`${field}Truncated`], true);
      offset = coverage.nextOffset;
    }
    assert.equal(recovered, source, field);
  }
});

test('secondary text offsets apply even when the full field fits its budget', () => {
  const result = boundedEvidence({ description: 'abcdef', comment: 'xyz' }, 100, 3) as Record<string, any>;
  assert.equal(result.description, 'def');
  assert.equal(result.descriptionCoverage.offset, 3);
  assert.equal(result.descriptionCoverage.nextOffset, null);
  assert.equal(result.comment, '');
  assert.equal(result.commentCoverage.offset, 3);
  assert.equal(result.commentCoverage.returnedChars, 0);
});
