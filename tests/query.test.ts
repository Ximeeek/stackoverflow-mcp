import test from 'node:test';
import assert from 'node:assert/strict';
import { translateDiscoveryQuery } from '../src/query.js';

test('simple discovery translation preserves quoted text and tag intersection',()=>{
  assert.deepEqual(translateDiscoveryQuery('[python][pandas] is:question "Index [0]" list'),{query:'"Index [0]" list',tagged:['python','pandas']});
  assert.deepEqual(translateDiscoveryQuery('[c#] [c++]'),{query:undefined,tagged:['c#','c++']});
});
test('unsupported native operators never silently broaden into API queries',()=>{
  for(const query of ['is:answer list','score:10','-[python] list','[python] OR [javascript]','user:22656','[broken','-removed','"unterminated']) assert.equal(translateDiscoveryQuery(query),null,query);
});
