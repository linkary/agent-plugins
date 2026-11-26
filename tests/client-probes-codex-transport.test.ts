import { describe, expect, it } from 'bun:test';
import { codexHooksAreOwned, codexResponseEvents, summarizeCodexRequest } from '../scripts/client-probes/drivers/codex-transport.js';

describe('Codex local Responses fixture', () => {
  it('emits finite function-call SSE with an independently linkable ID', () => {
    const events = codexResponseEvents(4, { name: 'exec_command', arguments: { cmd: 'owned inert command' } });
    expect(events[0]![0]).toBe('response.created'); expect(events.at(-1)![0]).toBe('response.completed');
    const item = events.find(([name]) => name === 'response.output_item.done')![1].item;
    expect(item.call_id).toBe('ap_codex_call_4'); expect(JSON.parse(item.arguments).cmd).toBe('owned inert command');
    expect(events.at(-1)![1].response.output[0]).toEqual(item);
  });
  it('emits a terminating assistant response without calling a model', () => {
    const final = codexResponseEvents(0).at(-1)![1].response;
    expect(final.status).toBe('completed'); expect(final.output[0].content[0].text).toBe('AP_LOCAL_FIXED_DONE');
  });
  it('keeps only own markers and links tool outputs without retaining request secrets', () => {
    const snapshot = summarizeCodexRequest({ authorization: 'SECRET_TOKEN', instructions: 'private instruction CHILD_BODY', input: [
      { role: 'user', content: 'PRIVATE_USER_TEXT SKILL_BODY' },
      { type: 'function_call_output', call_id: 'ap_codex_call_4', output: '{"agent_id":"owned-child","message":"DENIED RESULT_NONCE"}' },
      { type: 'function_call_output', call_id: 'not-owned', output: 'RESULT_NONCE' },
    ], tools: [{ type: 'namespace', name: 'functions', tools: [{ type: 'function', name: 'spawn_agent', description: 'PRIVATE_TOOL_DESCRIPTION' }] }] },
    ['SKILL_BODY', 'CHILD_BODY', 'RESULT_NONCE'], new Set(['ap_codex_call_4']), 0, 'CHILD_BODY');
    expect(snapshot.route).toBe('child'); expect(snapshot.instructionMarkers).toEqual(['CHILD_BODY']);
    expect(snapshot.agentIds).toEqual(['owned-child']); expect(snapshot.results).toHaveLength(1); expect(snapshot.results[0]?.denied).toBe(true);
    expect(snapshot.toolNamespaces.spawn_agent).toBe('functions');
    const recorded = JSON.stringify(snapshot); expect(recorded).not.toContain('PRIVATE'); expect(recorded).not.toContain('SECRET_TOKEN');
  });
  it('does not mistake a tool catalog description for child instructions', () => {
    const snapshot = summarizeCodexRequest({ input: [{ role: 'user', content: 'start' }], tools: [{ type: 'function', name: 'spawn_agent', description: 'CHILD_BODY' }] }, ['CHILD_BODY'], new Set(), 0, 'CHILD_BODY');
    expect(snapshot.route).toBe('root'); expect(snapshot.instructionMarkers).toEqual([]);
  });
  it('allows hook execution only after foreign hooks are disabled in the effective catalog', () => {
    const catalog = { data: [{ errors: [], hooks: [{ command: 'owned', enabled: true, isManaged: false }, { command: 'foreign', enabled: false, isManaged: false }] }] };
    expect(codexHooksAreOwned(catalog, ['owned'])).toBe(true);
    expect(codexHooksAreOwned(catalog, [])).toBe(false);
    catalog.data[0]!.hooks[1]!.enabled = true;
    expect(codexHooksAreOwned(catalog, ['owned'])).toBe(false);
    expect(codexHooksAreOwned({ data: [{ hooks: [{ command: 'owned', enabled: true, isManaged: true }] }] }, ['owned'])).toBe(false);
    expect(codexHooksAreOwned({}, ['owned'])).toBe(false);
  });
  it('records argv equality only for an owned nonce and exact owned argument array', () => {
    const input = [{ type: 'function_call_output', call_id: 'call', output: 'Output:\n{"nonce":"OWN","argv":["/owned/script.cjs"]}\n{"nonce":"FOREIGN","argv":["private"]}' }];
    const match = summarizeCodexRequest({ input }, ['OWN'], new Set(['call']), 0, undefined, { OWN: ['/owned/script.cjs'] });
    expect(match.results[0]?.argvMarkers).toEqual(['OWN']); expect(JSON.stringify(match)).not.toContain('private');
    const mismatch = summarizeCodexRequest({ input }, ['OWN'], new Set(['call']), 0, undefined, { OWN: ['/different/script.cjs'] });
    expect(mismatch.results[0]?.argvMarkers).toEqual([]);
  });
});
