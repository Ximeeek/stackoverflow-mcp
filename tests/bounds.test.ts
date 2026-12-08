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
