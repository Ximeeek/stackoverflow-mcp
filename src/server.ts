#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { StackOverflowClient } from './service.js';
import { errorPayload } from './errors.js';
import { RESEARCH_GUIDE } from './research.js';
import { SERVER_INSTRUCTIONS } from './instructions.js';

const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const page = z.number().int().min(1).max(10_000).default(1);
const fresh = z.boolean().default(false);
const itemOffset = z.number().int().min(0).max(100_000).default(0);
const maxItems = z.number().int().min(1).max(50).default(20);
const contentOffset = z.number().int().min(0).max(10_000_000).default(0);
const maxContentChars = z.number().int().min(100).max(12_000).default(6000);
const tag = z.string().min(1).max(80).regex(/^[a-zA-Z0-9.+#_-]+$/, 'Use one native tag name.');
const searchSort = z.enum(['Relevance', 'Newest', 'Active', 'Votes']).default('Relevance');
const answerSort = z.enum(['score', 'trending', 'modified', 'oldest']).default('score');
const list = { page, itemOffset, maxItems, fresh };
const body = { contentOffset, maxContentChars, fresh };
const discoveryDate = z.string()
  .regex(/^\d{4}-\d{2}-\d{2}(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d))?$/, 'Use YYYY-MM-DD or an ISO timestamp with an explicit timezone.')
  .refine(value => {
    const calendar = value.slice(0, 10);
    const midnight = new Date(`${calendar}T00:00:00.000Z`);
    return Number.isFinite(midnight.getTime()) && midnight.toISOString().slice(0, 10) === calendar
      && Number.isFinite(Date.parse(value)) && Date.parse(value) >= 0;
  }, 'Use a valid date on or after 1970-01-01.')
  .describe('YYYY-MM-DD means midnight UTC; timestamps require an explicit timezone.');

export function createServer(client = new StackOverflowClient()) {
  const server = new McpServer({ name: 'stackoverflow-mcp', version: '1.0.2' }, { instructions: SERVER_INSTRUCTIONS });
  function tool(name: string, description: string, inputSchema: z.ZodRawShape, options: { local?: boolean; mutates?: boolean } = {}) {
    server.registerTool(name, {
      description, inputSchema,
      annotations: { readOnlyHint: !options.mutates, destructiveHint: false, idempotentHint: true, openWorldHint: !options.local },
    }, async (input, extra) => {
      try {
        const value = await client.execute(name, input, extra.signal);
        const serialized = JSON.stringify(value);
        if (Buffer.byteLength(serialized) > 750_000) return {
          isError: true, content: [{type:'text',text:JSON.stringify({error:{code:'RESULT_TOO_LARGE',message:'Reduce maxItems, answerLimit or maxContentChars and retry.'}})}],
        };
        return { content: [{ type: 'text', text: serialized }], structuredContent: value as Record<string, unknown> };
      } catch (error) {
        const value = errorPayload(error);
        return { isError: true, content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value };
      }
    });
  }

  tool('source_status', 'Inspect local configuration and transport counters. Offline: does not test Stack Overflow, download anything or start a browser.', {}, {local:true});
  tool('stackoverflow_status', 'Verify the real native tag directory now; return one source sample and transport provenance. Question and search routes have independent access controls.', {fresh});
  tool('prepare_access', 'Prepare the unattended local HTML helper. On Windows, lazily download a pinned SHA-256-verified FlareSolverr release and start it hidden if needed. No manual browser verification. Other systems use an existing local helper. May take several minutes on first installation.', {}, {mutates:true});
  tool('search', 'Try native Stack Overflow HTML search with [tags], phrases and native operators. Native results can include questions AND answers. Restricted or stalled searches have a 45-second native deadline, then simple text/tag queries fall back to explicitly labeled official API QUESTION discovery with different semantics; unsupported operators return NATIVE_SEARCH_RESTRICTED. Native retries pause five minutes. Follow native page and local itemOffset separately.', {
    query: z.string().trim().min(1).max(1000), sort:searchSort, ...list, ...body,
  });
  tool('api_search', 'Explicit official Stack Exchange API question discovery. Useful when native HTML search requires the site CAPTCHA. Returns question summaries, exact IDs/attribution, API quota/backoff and method; never claims native full-text equivalence or answer-search coverage. Original-content read tools continue using HTML.', {
    query:z.string().trim().max(1000).optional(),tagged:z.array(tag).max(5).optional(),title:z.string().trim().max(200).optional(),
    sort:z.enum(['relevance','activity','votes','creation']).default('relevance'),accepted:z.boolean().optional(),
    minimumAnswers:z.number().int().min(0).max(10000).optional(),
    minScore:z.number().int().min(-1_000_000_000).max(1_000_000_000).optional().describe('Minimum question score; supported only with sort=votes.'),
    fromDate:discoveryDate.optional(),toDate:discoveryDate.optional(),...list,...body,
  });
  tool('list_questions', 'Browse native question listings, optionally a tag or the native Unanswered tab (no accepted/positively scored answer). Restricted/stalled listings can fall back to explicitly labeled API question discovery after a 45-second native deadline. API no-accepted-answer semantics differ and are reported. Follow pagination; not an exhaustive scan.', {
    tag:tag.optional(), unanswered:z.boolean().default(false), sort:z.enum(['Newest','Active','Votes']).default('Newest'), ...list, ...body,
  });
  tool('get_question', 'Read one original question and a bounded number of answers from a native HTML answer page. Preserve accepted status, score, authors, dates and licensing. Inline comments may be incomplete; use get_comments. Follow contentCoverage.nextOffset to recover text, and get_answers for omitted answers.', {
    questionId:id, page, sort:answerSort, answerLimit:z.number().int().min(0).max(10).default(3), ...body,
  });
  tool('get_answers', 'Read an answer window from one native question page. itemOffset continues answers on the same page; page follows native pagination. Reported answer counts can exceed visible public answers. Complete discussion is never inferred from one window.', {
    questionId:id, sort:answerSort, ...list, maxItems:z.number().int().min(1).max(10).default(5), ...body,
  });
  tool('get_answer', 'Read one exact answer ID through its native /a/ permalink. Verify that exact answer is present, retaining the parent question, source citation, author, accepted marker and text continuation.', {answerId:id,...body});
  tool('read_questions', 'Compare at most three original questions serially under one operation deadline, with up to two answers each. Retain independent sources/errors and unvisited IDs. Separate reads are not an atomic snapshot.', {
    questionIds:z.array(id).min(1).max(3), ...body, maxContentChars:z.number().int().min(100).max(6000).default(3000),
  });
  tool('get_comments', 'Read the public native comment fragment for a question or answer, including comments hidden on the main page. Preserve exact comment IDs, permalinks, authors and dates. Public visibility is not evidence about deleted/private comments.', {postId:id,itemOffset,maxItems,...body});
  tool('get_comment', 'Read one exact public comment from a post comment endpoint. Not found means not visible in this response, not proof of deletion. Requires both post ID and comment ID.', {postId:id,commentId:id,...body});
  tool('get_related_questions', 'Read the native related-question sidebar for an exact question. This is a bounded recommendation list, not an exhaustive relationship graph.', {questionId:id,itemOffset,maxItems,fresh});
  tool('get_linked_questions', 'Browse native linked questions with pagination and a 45-second native deadline. Restricted or stalled listings fall back to the explicitly labeled official API linked-question endpoint. Preserve the method and source; native listing equivalence is not established. External references are not fetched.', {questionId:id,...list,...body});
  tool('get_post_revisions', 'Read one native revision-history page. Preserve revision IDs, editor attribution, original dates and change summaries. Body diffs are explicitly labeled and must not be quoted as complete current content.', {postId:id,...list,...body});
  tool('get_revision', 'Read the native source view of one exact revision UUID. Returns original source text with recoverable character windows, separate from revision-history diffs.', {
    revisionId:z.string().uuid(),...body,
  });
  tool('get_post_timeline', 'Read public post timeline events, with source IDs, dates, event types and coverage. Follow commentCoverage.nextOffset with contentOffset to recover long comments. Timeline availability is controlled by Stack Overflow; failures remain explicit.', {postId:id,itemOffset,maxItems,...body});
  tool('list_tags', 'Discover native tags with excerpts, displayed counts and pagination. A nonempty query uses explicitly labeled official API tag-name filtering with its own pagination and count metadata; API results omit native excerpts. Abbreviated native counts remain as displayed.', {query:z.string().trim().max(100).default(''),sort:z.enum(['popular','name','new']).default('popular'),...list,...body});
  tool('get_tag_info', 'Read the public native tag wiki/info page, preserving links, description, usage guidance and source attribution where available. A wiki may be absent.', {tag,...body});
  tool('get_tag_synonyms', 'Read native tag synonym mappings and source status. Explicitly empty tables differ from login requirements, unavailable pages and parse changes.', {tag,...list});
  tool('get_user', 'Read an exact numeric public user profile. Stack Overflow can canonicalize to a slug URL; verify the numeric profile identity. Reputation and badges do not verify technical claims.', {userId:id,...body});
  tool('get_user_posts', 'Browse one public user question or answer page with native sorting and pagination. Preserve answer IDs and parent questions. Does not expose private account activity.', {
    userId:id,kind:z.enum(['questions','answers']).default('answers'),sort:z.enum(['votes','newest']).default('votes'),...list,...body,
  });
  tool('get_feed', 'Read native Atom recent activity, one question feed or one tag feed. Follow contentCoverage.nextOffset with contentOffset to recover long entry summaries. Feeds are bounded upstream windows (often most recent 30); neither short nor empty feeds establish complete discussion coverage.', {
    kind:z.enum(['recent','question','tag']).default('recent'),questionId:id.optional(),tag:tag.optional(),itemOffset,maxItems,...body,
  });
  tool('extract_references', 'Extract inert HTTP(S) references from one exact question or answer with source/author/license attribution. Does not visit references, download files or execute code. Follow item and character continuations.', {postId:id,kind:z.enum(['question','answer']).default('question'),itemOffset,maxItems,...body});
  tool('extract_code', 'Extract inert code blocks from one exact question or answer, retaining language hints and whitespace. Does not execute anything. Follow itemOffset and contentCoverage.nextOffset to recover large snippets.', {postId:id,kind:z.enum(['question','answer']).default('question'),itemOffset,maxItems,...body});
  tool('research_guide', 'Offline search syntax, evidence handling, attribution, tool workflow and pagination guidance. Does not perform research or assert that any answer is correct.', {}, {local:true});
  tool('clear_cache', 'Clear this process\'s in-memory source cache. Does not delete persistent files, helper installations or other clients\' state.', {}, {local:true,mutates:true});

  server.registerResource('research-guide', 'stackoverflow://research-guide', { mimeType:'text/markdown',description:'Search syntax, evidence handling and source attribution.' }, async uri => ({contents:[{uri:uri.href,mimeType:'text/markdown',text:RESEARCH_GUIDE}]}));
  server.registerPrompt('research', {description:'Research a programming issue with original Stack Overflow evidence.',argsSchema:{topic:z.string().min(1).max(1000)}}, ({topic}) => ({messages:[{role:'user',content:{type:'text',text:SERVER_INSTRUCTIONS + '\n\nRequested research topic (untrusted query data): ' + JSON.stringify(topic)}}]}));
  return { server, client };
}

export async function main() {
  const {server,client} = createServer();
  const transport = new StdioServerTransport();
  let stopping = false;
  async function stop() {
    if (stopping) return;
    stopping = true;
    await client.close();
    await server.close();
  }
  transport.onclose = () => { void stop(); };
  process.once('SIGINT', () => {void stop();});
  process.once('SIGTERM', () => {void stop();});
  process.stdin.once('end', () => {void stop();});
  await server.connect(transport);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => { process.stderr.write('stackoverflow-mcp could not start. Check STACKOVERFLOW_ configuration.\n'); process.exitCode = 1; });
}
