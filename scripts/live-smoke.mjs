import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const full = process.argv.includes('--full');
const outputArg = process.argv.find(arg => arg.startsWith('--output='));
const output = outputArg?.slice('--output='.length) ?? 'docs/live-validation.json';
const repeat = Number(process.argv.find(arg => arg.startsWith('--repeat='))?.split('=')[1] ?? 1);
const selected=process.argv.find(arg=>arg.startsWith('--tools='))?.slice('--tools='.length).split(',');
assert(Number.isInteger(repeat) && repeat > 0 && repeat <= 5);
const operationTimeout=Number(process.env.STACKOVERFLOW_OPERATION_TIMEOUT_MS ?? '120000');
const transport = new StdioClientTransport({command:process.execPath,args:[fileURLToPath(new URL('../dist/server.js', import.meta.url))],stderr:'pipe',env:{...process.env}});
const client = new Client({name:'stackoverflow-live-acceptance',version:'1.0.0'});
const report = { startedAt:new Date().toISOString(), node:process.version, platform:process.platform,
  mode:process.env.STACKOVERFLOW_TRANSPORT ?? 'auto', full, repeat, protocol:'stdio',
  requestIntervalMs:Number(process.env.STACKOVERFLOW_REQUEST_INTERVAL_MS ?? '1000'), results:[] };
let failures = 0;
async function call(tool,args={},verify=()=>{}) {
  if(selected && !selected.includes(tool)) return null;
  const started=Date.now();
  try {
    const result = await client.callTool({name:tool,arguments:args},undefined,{timeout:operationTimeout+15000});
    const data = result.structuredContent ?? JSON.parse(result.content.find(item=>item.type==='text').text);
    if(result.isError) throw Object.assign(new Error(data.message ?? data.error?.message ?? 'Tool returned error.'),{code:data.code ?? data.error?.code,details:data.details ?? data.error?.details});
    verify(data);
    const entry={tool,args,ok:true,durationMs:Date.now()-started,source:data.source ?? null,
      observed:{method:data.method,autoUsingSolver:data.transport?.autoUsingSolver,questionId:data.question?.id ?? data.questionId,answerId:data.answer?.id,
        userId:data.id ?? data.userId,returnedItems:(data.items ?? data.comments ?? data.tags ?? data.revisions ?? data.entries ?? data.events)?.length,
        title:data.question?.title ?? data.title, pagination:data.pagination,coverage:data.coverage}};
    report.results.push(entry);await writeFile(output,JSON.stringify(report,null,2)+'\n');console.log(`PASS ${tool} ${entry.durationMs}ms`);
    return data;
  } catch(error) {
    failures++;report.results.push({tool,args,ok:false,durationMs:Date.now()-started,error:{code:error.code ?? 'ASSERTION_FAILED',message:error.code ? error.message : 'Live acceptance assertion failed.',...(error.details?{details:error.details}:{})}});
    await writeFile(output,JSON.stringify(report,null,2)+'\n');console.log(`FAIL ${tool}: ${error.code ?? error.message}`);return null;
  }
}
try {
  await client.connect(transport);
  const tools=await client.listTools();report.toolCount=tools.tools.length;
  assert.equal(tools.tools.length,27);
  await call('source_status',{},d=>assert.equal(d.networkTested,false));
  await call('research_guide',{},d=>assert(d.guide.includes('Stack Overflow')));
  for(let i=0;i<repeat;i++) {
    await call('stackoverflow_status',{fresh:true},d=>assert.equal(d.ready,true));
    await call('search',{query:'[python] list',maxItems:3,fresh:true},d=>assert(d.items.length>0));
    await call('get_question',{questionId:11227809,answerLimit:2,maxContentChars:2000,fresh:true},d=>{
      assert.equal(d.question.id,11227809);assert.match(d.question.title,/sorted array/i);assert(d.question.content.length>0);
      assert(d.question.author?.name);assert(d.answers.length>0);assert.equal(d.source.transport==='solver_html'?d.source.httpStatus:null,null);
    });
  }
  const comments=await call('get_comments',{postId:11227809,maxItems:3},d=>assert((d.comments ?? d.items).length>0));
  const comment=(comments?.comments ?? comments?.items)?.[0];
  if(full) {
    await call('api_search',{query:'list',tagged:['python'],maxItems:3},d=>{assert(d.items.length>0);assert.equal(d.source.sourceType,'stackexchange_api');});
    await call('prepare_access',{},d=>assert(d.access.ready));
    await call('list_questions',{tag:'typescript',maxItems:3},d=>assert(d.items.length>0));
    const answers=await call('get_answers',{questionId:11227809,maxItems:2},d=>assert(d.items.length>0));
    const answerId=answers?.items?.[0]?.id ?? 11227902;
    await call('get_answer',{answerId,maxContentChars:1500},d=>assert.equal(d.answer.id,answerId));
    await call('read_questions',{questionIds:[11227809,952914],maxContentChars:1000},d=>{assert.equal(d.results.length,2);assert(d.results.every(item=>item.question?.id));});
    await call('get_comment',{postId:11227809,commentId:comment?.id ?? 87601479},d=>assert.equal(d.comment.id,comment?.id ?? 87601479));
    await call('get_related_questions',{questionId:11227809,maxItems:3},d=>{assert(Array.isArray(d.items));assert.equal(d.coverage.exhaustive,false);assert.equal(typeof d.sidebarPresent,'boolean');});
    const revisions=await call('get_post_revisions',{postId:11227809,maxItems:3,maxContentChars:1000},d=>assert((d.revisions ?? d.items).length>0));
    const rev=(revisions?.revisions ?? revisions?.items)?.find(item=>item.sourceAvailable);
    const uuid=rev?.guid;
    if(uuid) await call('get_revision',{revisionId:uuid,maxContentChars:1000},d=>assert(d.content?.length>0));
    else if(!selected || selected.includes('get_revision')) {failures++;report.results.push({tool:'get_revision',ok:false,error:{code:'NO_REVISION_ID',message:'History did not expose a revision UUID.'}});}
    await call('get_post_timeline',{postId:11227809,maxItems:3},d=>assert((d.events ?? d.items).length>0));
    await call('list_tags',{query:'python',maxItems:3},d=>assert((d.tags ?? d.items).length>0));
    await call('get_tag_info',{tag:'python',maxContentChars:2000},d=>assert(JSON.stringify(d).includes('Python')));
    await call('get_tag_synonyms',{tag:'python',maxItems:3},d=>assert((d.synonyms ?? d.items).length>0 || d.emptyConfirmed===true));
    await call('get_user',{userId:22656,maxContentChars:1000},d=>{assert.equal(d.id ?? d.userId,22656);assert(JSON.stringify(d).includes('Jon Skeet'));});
    await call('get_user_posts',{userId:22656,kind:'answers',maxItems:3},d=>assert(d.items.length>0));
    await call('get_feed',{kind:'question',questionId:11227809,maxItems:3,maxContentChars:1000},d=>assert((d.entries ?? d.items).length>0));
    await call('get_feed',{kind:'tag',tag:'python',maxItems:3,maxContentChars:1000},d=>assert((d.entries ?? d.items).length>0));
    await call('extract_references',{postId:11227809,maxItems:3},d=>assert(d.items.length>0));
    await call('extract_code',{postId:11227809,maxItems:3,maxContentChars:1000},d=>assert(d.items.length>0));
    await call('get_linked_questions',{questionId:11227809,maxItems:3},d=>assert(d.items.length>0));
  }
  await call('clear_cache');
  await call('source_status',{},d=>assert.equal(d.transport.cacheEntries,0));
} finally {
  await client.close();
  report.finishedAt=new Date().toISOString();report.failures=failures;
  await writeFile(output,JSON.stringify(report,null,2)+'\n');
}
if(failures)process.exitCode=1;
