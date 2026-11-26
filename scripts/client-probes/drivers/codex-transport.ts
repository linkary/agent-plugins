import { createServer } from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { gunzipSync, inflateSync } from 'node:zlib';
import { RpcProcess } from '../rpc.js';
import { tomlInline } from './codex.js';
import type { ProbeContext } from '../types.js';

type Json = Record<string, any>;
export interface CodexAction { name: string; arguments: Json; namespace?: string }
export interface CodexRequestSnapshot {
  index: number; route: string; markers: string[]; instructionMarkers: string[];
  toolNames: string[]; toolNamespaces: Record<string, string>; agentIds: string[];
  results: Array<{ id: string; markers: string[]; denied: boolean; argvMarkers: string[] }>;
}
export interface CodexSessionOptions {
  flags: string[]; markers: string[]; label: string; input?: Json[];
  actions?: (snapshot: CodexRequestSnapshot, routeRequestIndex: number) => CodexAction | undefined;
  childMarker?: string; waitForChild?: boolean; timeoutMs?: number; hooks?: boolean; allowedHookCommands?: string[];
  expectedArgv?: Record<string, string[]>;
}
export interface CodexSessionResult {
  requests: CodexRequestSnapshot[]; issued: Array<{ id: string; route: string; name: string }>;
  completed: boolean; diagnosticCode?: string;
  setupPhase?: string; setupElapsedMs?: number;
  events: Array<{ method: string; itemType?: string; status?: string; threadId?: string; turnId?: string }>;
}
export function codexHooksAreOwned(catalog: Json, allowedCommands: readonly string[]): boolean {
  return Array.isArray(catalog.data) && catalog.data.length > 0 && catalog.data.every((entry: Json) =>
    Array.isArray(entry.hooks) && !(entry.errors?.length) && entry.hooks.every((hook: Json) => hook.enabled === false ||
      hook.enabled === true && hook.isManaged === false && typeof hook.command === 'string' && allowedCommands.includes(hook.command)));
}

/** Receipts retain only fixture markers and linked tool IDs, never raw prompts,
 * response bodies, authorization headers, or the user's configuration. */
export function summarizeCodexRequest(body: Json, markers: string[], ownedIds: Set<string>, index: number, childMarker?: string, expectedArgv: Record<string, string[]> = {}): CodexRequestSnapshot {
  const input = Array.isArray(body.input) ? body.input : [];
  const instruction = JSON.stringify({ instructions: body.instructions, input: input.filter((item: Json) => ['system', 'developer'].includes(item.role)) });
  const encoded = JSON.stringify(input); const names: string[] = []; const namespaces: Record<string, string> = {};
  function tools(items: Json[], namespace = '') {
    for (const tool of items) {
      if (tool.type === 'namespace' && Array.isArray(tool.tools)) tools(tool.tools, tool.name);
      else if (typeof tool.name === 'string' && ['exec_command', 'write_stdin', 'spawn_agent', 'wait_agent', 'close_agent'].includes(tool.name)) { names.push(tool.name); if (namespace) namespaces[tool.name] = namespace; }
    }
  }
  tools(Array.isArray(body.tools) ? body.tools : []);
  const agentIds: string[] = [];
  const results = input.filter((item: Json) => item.type === 'function_call_output' && ownedIds.has(item.call_id)).map((item: Json) => {
    const text = typeof item.output === 'string' ? item.output : JSON.stringify(item.output);
    try { const result = JSON.parse(text); if (typeof result.agent_id === 'string') agentIds.push(result.agent_id); } catch {}
    const argvMarkers: string[] = [];
    for (const line of text.split('\n')) { try { const value = JSON.parse(line); if (typeof value.nonce === 'string' && expectedArgv[value.nonce] && JSON.stringify(value.argv) === JSON.stringify(expectedArgv[value.nonce])) argvMarkers.push(value.nonce); } catch {} }
    return { id: item.call_id, markers: markers.filter(marker => text.includes(marker)), argvMarkers, denied: /forbidden|not allowed|rejected|denied|prohibited|blocked by policy/i.test(text) };
  });
  return { index, route: childMarker && instruction.includes(childMarker) ? 'child' : 'root', markers: markers.filter(marker => encoded.includes(marker)),
    instructionMarkers: markers.filter(marker => instruction.includes(marker)), toolNames: names, toolNamespaces: namespaces, agentIds, results };
}

/** A finite Responses SSE fixture, including real tool call IDs. */
export function codexResponseEvents(index: number, action?: CodexAction): Array<[string, Json]> {
  const id = `resp_ap_probe_${index}`; const callId = `ap_codex_call_${index}`;
  const item: Json = action
    ? { id: `fc_ap_probe_${index}`, type: 'function_call', call_id: callId, name: action.name, arguments: JSON.stringify(action.arguments), status: 'completed', ...(action.namespace ? { namespace: action.namespace } : {}) }
    : { id: `msg_ap_probe_${index}`, type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'AP_LOCAL_FIXED_DONE', annotations: [] }] };
  const response = { id, object: 'response', created_at: 1, model: 'gpt-5.1-codex-mini', status: 'completed', output: [item], usage: { input_tokens: 100, output_tokens: 1, total_tokens: 101, output_tokens_details: { reasoning_tokens: 0 } } };
  return [
    ['response.created', { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } }],
    ['response.output_item.added', { type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', ...(action ? { arguments: '' } : { content: [] }) } }],
    ...(action ? [
      ['response.function_call_arguments.delta', { type: 'response.function_call_arguments.delta', item_id: item.id, output_index: 0, delta: item.arguments }],
      ['response.function_call_arguments.done', { type: 'response.function_call_arguments.done', item_id: item.id, output_index: 0, arguments: item.arguments }],
    ] as Array<[string, Json]> : [
      ['response.content_part.added', { type: 'response.content_part.added', item_id: item.id, output_index: 0, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } }],
      ['response.output_text.delta', { type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta: 'AP_LOCAL_FIXED_DONE' }],
      ['response.output_text.done', { type: 'response.output_text.done', item_id: item.id, output_index: 0, content_index: 0, text: 'AP_LOCAL_FIXED_DONE' }],
    ] as Array<[string, Json]>),
    ['response.output_item.done', { type: 'response.output_item.done', output_index: 0, item }],
    ['response.completed', { type: 'response.completed', response }],
  ];
}

export async function runCodexSession(ctx: ProbeContext, options: CodexSessionOptions): Promise<CodexSessionResult> {
  const result: CodexSessionResult = { requests: [], issued: [], completed: false, events: [] };
  const state = await fs.mkdtemp(path.join(ctx.root, 'codex-fixed-response-'));
  let setupPhase = 'local-provider'; const setupStarted = Date.now();
  const ownedIds = new Set<string>(); const routeCounts = new Map<string, number>(); let rpc: RpcProcess | undefined;
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || !req.url?.split('?')[0]?.endsWith('/responses')) { res.writeHead(404); res.end(); return; }
    try {
      const chunks: Buffer[] = []; let length = 0;
      for await (const part of req) { const buffer = Buffer.from(part); length += buffer.length; if (length > 8 * 1024 * 1024) throw new Error('limit'); chunks.push(buffer); }
      let bytes = Buffer.concat(chunks);
      if (req.headers['content-encoding'] === 'gzip') bytes = gunzipSync(bytes);
      else if (req.headers['content-encoding'] === 'deflate') bytes = inflateSync(bytes);
      else if (req.headers['content-encoding']) { result.diagnosticCode = 'UNSUPPORTED_REQUEST_ENCODING'; res.writeHead(415); res.end(); return; }
      const body = JSON.parse(bytes.toString()); const index = result.requests.length;
      if (index >= 16) { result.diagnosticCode = 'REQUEST_LIMIT_REACHED'; res.writeHead(429); res.end(); return; }
      const snapshot = summarizeCodexRequest(body, options.markers, ownedIds, index, options.childMarker, options.expectedArgv); result.requests.push(snapshot);
      const routeIndex = routeCounts.get(snapshot.route) ?? 0; routeCounts.set(snapshot.route, routeIndex + 1);
      const action = options.actions?.(snapshot, routeIndex);
      if (action) { const id = `ap_codex_call_${index}`; ownedIds.add(id); result.issued.push({ id, route: snapshot.route, name: action.name }); }
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'close' });
      let sequence = 0;
      for (const [event, data] of codexResponseEvents(index, action)) res.write(`event: ${event}\ndata: ${JSON.stringify({ ...data, sequence_number: sequence++ })}\n\n`);
      res.end();
    } catch { result.diagnosticCode ??= 'LOCAL_REQUEST_REJECTED'; res.writeHead(400); res.end(); }
  });
  try {
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('local port');
    const provider = { name: 'AP owned local fixed responses', base_url: `http://127.0.0.1:${address.port}/v1`, wire_api: 'responses',
      requires_openai_auth: false, experimental_bearer_token: 'ap-local-dummy', supports_websockets: false, request_max_retries: 0, stream_max_retries: 0, stream_idle_timeout_ms: 10_000 };
    const flags = [...options.flags, '-c', 'model_provider="ap_fixed_probe"', '-c', `model_providers.ap_fixed_probe=${tomlInline(provider)}`,
      '-c', 'model="gpt-5.1-codex-mini"', '-c', 'model_reasoning_effort="low"', '-c', 'web_search="disabled"',
      '-c', `log_dir=${JSON.stringify(path.join(state, 'logs'))}`, '-c', `sqlite_home=${JSON.stringify(path.join(state, 'sqlite'))}`,
      '-c', 'analytics.enabled=false', '-c', 'otel.exporter="none"', '-c', 'otel.metrics_exporter="none"',
      '--disable', 'apps', '--disable', 'plugins', '--disable', 'shell_snapshot', '--disable', 'api_key_model_discovery'];
    rpc = new RpcProcess(ctx.executable, [...flags, 'app-server', '--stdio'], ctx.work);
    setupPhase = 'initialize';
    await rpc.request('initialize', { clientInfo: { name: 'ap-codex-fixed-responses', version: '1' }, capabilities: { experimentalApi: true } }, 60_000); rpc.notify('initialized', {});
    if (options.hooks) {
      setupPhase = 'hooks/list';
      const catalog = await rpc.request('hooks/list', { cwds: [ctx.work] });
      if (!options.allowedHookCommands?.length || !codexHooksAreOwned(catalog, options.allowedHookCommands)) {
        result.diagnosticCode = 'FOREIGN_HOOK_NOT_ISOLATED'; return result;
      }
    }
    setupPhase = 'thread/start';
    const thread = await rpc.request('thread/start', { cwd: ctx.work, ephemeral: true, model: 'gpt-5.1-codex-mini', modelProvider: 'ap_fixed_probe', approvalPolicy: 'never', sandbox: 'read-only', allowProviderModelFallback: false,
      ...(options.hooks ? { config: { bypass_hook_trust: true } } : {}) });
    setupPhase = 'turn/start';
    const turn = await rpc.request('turn/start', { threadId: thread.thread.id, model: 'gpt-5.1-codex-mini', input: options.input ?? [{ type: 'text', text: 'AP_LOCAL_TRANSPORT_CHECK', text_elements: [] }] });
    setupPhase = 'observing'; result.setupElapsedMs = Date.now() - setupStarted;
    const deadline = Date.now() + (options.timeoutMs ?? 25_000);
    while (Date.now() < deadline) {
      const done = rpc.notifications.find(event => event.method === 'turn/completed' && event.params?.threadId === thread.thread.id && (!turn.turn?.id || event.params?.turn?.id === turn.turn.id));
      if (done) {
        result.completed = done.params?.turn?.status === 'completed';
        if (!options.childMarker || options.waitForChild === false || result.requests.some(request => request.route === 'child') && rpc.notifications.some(event => event.method === 'turn/completed' && event.params?.threadId !== thread.thread.id)) break;
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    result.events = rpc.notifications.filter(event => ['turn/completed', 'item/started', 'item/completed', 'error'].includes(event.method) || event.method.toLowerCase().includes('hook')).map(event => ({
      method: event.method, itemType: event.params?.item?.type, status: event.params?.turn?.status, threadId: event.params?.threadId, turnId: event.params?.turnId,
    }));
    if (!result.completed) result.diagnosticCode ??= 'LOCAL_TURN_INCOMPLETE';
  } catch (error) {
    result.setupPhase = setupPhase; result.setupElapsedMs = Date.now() - setupStarted;
    result.diagnosticCode ??= error instanceof Error && /^RPC timeout: /.test(error.message) ? 'LOCAL_RPC_TIMEOUT' : 'LOCAL_TURN_SETUP_FAILED';
  }
  finally { await rpc?.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await fs.rm(state, { recursive: true, force: true }); }
  return result;
}
