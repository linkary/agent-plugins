import { describe, expect, it } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { CODEX_TUI_PTY, codexCommandRetirementObserved, codexTuiLiteralTurn, codexTuiTurnShape, codexTuiNames, codexTuiRpcFailure, codexTuiRpcPolicy, codexTuiVersionSupported, observeCodexTuiCommands, type CodexTuiReceipt } from '../scripts/client-probes/drivers/codex-tui.js';
import { runProcess } from '../scripts/client-probes/process.js';

describe('Codex original TUI command observer', () => {
  it('pins the audited installed parser and accepts only owned inert candidate names', () => {
    expect(codexTuiVersionSupported('codex-cli 0.167.0')).toBe(true);
    expect(codexTuiVersionSupported('0.166.0')).toBe(false); expect(codexTuiVersionSupported('0.168.0')).toBe(false);
    expect(codexTuiNames('ap-probe-test-command')).toEqual(['ap-probe-test-command', 'prompts:ap-probe-test-command']);
    expect(() => codexTuiNames('quit')).toThrow('INVALID_OWNED_COMMAND_NAME');
    expect(() => codexTuiNames('ap-probe-x\n/quit')).toThrow('INVALID_OWNED_COMMAND_NAME');
  });
  it('requires exact rejection, a working slash dispatcher and no model turn before retirement is resolved', () => {
    const receipt: CodexTuiReceipt = { version: '0.167.0', versionSupported: true, pwdControl: true,
      expectedNames: ['ap-probe-test', 'prompts:ap-probe-test'], rejectedNames: ['ap-probe-test', 'prompts:ap-probe-test'],
      ephemeralThreads: 1, providerRequests: 0, rejectedTurns: 0, literalNames: [], unexpectedTurns: 0, guardedTurnShapes: [], deniedRpcMethods: [], timedOut: false, completed: true };
    expect(codexCommandRetirementObserved(receipt)).toBe(true);
    for (const change of [{ pwdControl: false }, { ephemeralThreads: 0 }, { providerRequests: 1 }, { rejectedTurns: 1 }, { timedOut: true }, { versionSupported: false }, { rejectedNames: ['ap-probe-test'] }]) {
      expect(codexCommandRetirementObserved({ ...receipt, ...change })).toBe(false);
    }
    const literal = { ...receipt, rejectedNames: ['ap-probe-test'], literalNames: ['prompts:ap-probe-test'], rejectedTurns: 1 };
    expect(codexCommandRetirementObserved(literal)).toBe(true);
    for (const change of [{ unexpectedTurns: 1 }, { rejectedTurns: 2 }, { providerRequests: 1 }, { rejectedNames: [] }, { literalNames: ['another-name'] }]) expect(codexCommandRetirementObserved({ ...literal, ...change })).toBe(false);
  });
  it('recognizes only one exact unexpanded legacy text item on the owned ephemeral thread', () => {
    const name = 'prompts:ap-probe-test'; const threads = new Set(['owned']);
    const params = { threadId: 'owned', input: [{ type: 'text', text: '/' + name, text_elements: [] }] };
    expect(codexTuiLiteralTurn(params, name, threads)).toBe(true);
    for (const input of [[{ type: 'text', text: '/' + name + ' EXPANDED_BODY' }], [{ type: 'text', text: '/' + name + '/ap-probe-test' }], [...params.input, { type: 'text', text: 'PRIVATE_BODY' }], [{ type: 'skill', name }], [{ ...params.input[0], text_elements: [{}] }], [{ ...params.input[0], extra: 'PRIVATE' }]]) expect(codexTuiLiteralTurn({ ...params, input }, name, threads)).toBe(false);
    expect(codexTuiLiteralTurn({ ...params, threadId: 'foreign' }, name, threads)).toBe(false);
    expect(codexTuiTurnShape(params, name, threads)).toEqual({ ownedThread: true, inputCount: 1, singleText: true, exactLegacyText: true, fieldsKnown: true, textElementCount: 0 });
    expect(JSON.stringify(codexTuiTurnShape({ ...params, input: [{ type: 'text', text: 'PRIVATE_CONTENT' }] }, name, threads))).not.toContain('PRIVATE_CONTENT');
  });
  it('forces ephemeral read-only backend threads and denies execution or configuration mutations', () => {
    const result = codexTuiRpcPolicy('thread/start', { ephemeral: false, cwd: '/foreign', sandbox: 'danger-full-access', approvalPolicy: 'on-request', modelProvider: 'openai' }, '/owned');
    expect(result.allow).toBe(true); expect(result.params.ephemeral).toBe(true); expect(result.params.cwd).toBe('/owned');
    expect(result.params.sandbox).toBe('read-only'); expect(result.params.approvalPolicy).toBe('never'); expect(result.params.modelProvider).toBe('ap_tui_guard');
    for (const method of ['turn/start', 'thread/resume', 'config/value/write', 'config/batchWrite', 'command/exec', 'mcpServer/tool/call']) expect(codexTuiRpcPolicy(method, {}, '/owned').allow).toBe(false);
    expect(codexTuiRpcPolicy('thread/list', {}, '/owned').result).toEqual({ data: [], nextCursor: null });
  });
  it('retains only a structured backend error code and fixed classification', () => {
    expect(codexTuiRpcFailure(new Error('RPC initialize failed (code -32602)'))).toEqual({ diagnosticCode: 'TUI_BACKEND_PROTOCOL_ERROR', errorCode: -32602 });
    expect(codexTuiRpcFailure(new Error('RPC timeout: initialize')).diagnosticCode).toBe('TUI_BACKEND_TIMEOUT');
    expect(JSON.stringify(codexTuiRpcFailure(new Error('PRIVATE_USER_PROMPT')))).not.toContain('PRIVATE_USER_PROMPT');
  });
  it('clears rejected drafts at cursor zero while pumping terminal queries and emitting sanitized receipts', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ap-codex-tui-unit-'));
    const fake = String.raw`import os,sys,tty
terminal=os.open('/dev/tty',os.O_RDWR);assert os.isatty(terminal);os.close(terminal)
tty.setraw(0);os.write(1,b'USER_SECRET\r\n> ');text='';cursor=0;query=False;query_input=b''
while True:
 ch=os.read(0,1)
 if not ch:break
 if query:
  query_input+=ch
  if query_input.endswith(b'\x1b[1;1R'):query=False;query_input=b''
  continue
 if ch==b'\x05':cursor=len(text);continue
 if ch==b'\x15':text=text[cursor:];cursor=0;continue
 if ch==b'/':text=text[:cursor]+'/'+text[cursor:];cursor+=1;query=True;os.write(1,b'\x1b[6n');continue
 if ch==b'\r':
  response='Current working directory: /owned' if text=='/pwd' else "Unrecognized command '"+text+"'. Type \"/\" for a list of supported commands."
  os.write(1,('\r\n\x1b]0;PRIVATE_TITLE\x1b\\\x1b[32m'+response+'\x1b[0m\x1b]0;PRIVATE_TITLE\x1b\\\r\n> ').encode())
  if text=='/pwd':text=''
  cursor=0
 else:
  value=ch.decode('utf-8','ignore');text=text[:cursor]+value+text[cursor:];cursor+=len(value)
`;
    try {
      const result = await runProcess('python3', ['-c', CODEX_TUI_PTY, JSON.stringify({ executable: 'python3', args: ['-c', fake], cwd: root,
        names: ['ap-probe-test', 'prompts:ap-probe-test'], timeout: 10 })], { cwd: root, timeoutMs: 12_000, maxOutputBytes: 8192 });
      expect(result.code).toBe(0); expect(result.stdout).not.toContain('USER_SECRET'); expect(result.stderr).toBe('');
      const receipt = JSON.parse(result.stdout);
      expect(receipt).toMatchObject({ pwdControl: true, rejectedNames: ['ap-probe-test', 'prompts:ap-probe-test'], timedOut: false, completed: true, terminalExitCode: null });
      expect(receipt.terminalOutputBytes).toBeGreaterThan(0);
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  }, 15_000);
  it('reports early terminal failure without persisting terminal contents', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ap-codex-tui-exit-unit-'));
    try {
      const result = await runProcess('python3', ['-c', CODEX_TUI_PTY, JSON.stringify({ executable: 'python3', args: ['-c', "import sys;print('PRIVATE_SCREEN No such device or address');sys.exit(2)"], cwd: root, names: ['ap-probe-test', 'prompts:ap-probe-test'], timeout: 5 })], { cwd: root, timeoutMs: 7000, maxOutputBytes: 8192 });
      const receipt = JSON.parse(result.stdout);
      expect(receipt.completed).toBe(false); expect(receipt.pwdControl).toBe(false);
      expect(receipt.diagnosticCode).toBe('TUI_TERMINAL_UNAVAILABLE');
      expect(receipt.terminalOutputBytes).toBeGreaterThan(0); expect(result.stdout).not.toContain('PRIVATE_SCREEN');
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  });
  for (const mode of ['rejected', 'literal'] as const) it(`runs the real bridge and PTY for legacy ${mode} without starting an installed AI client`, async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ap-codex-tui-bridge-unit-'));
    const fake = path.join(root, 'owned-fake-client');
    await fs.writeFile(fake, String.raw`#!/usr/bin/env bun
const mode=${JSON.stringify(mode)};
const args=process.argv.slice(2);
if(args.includes('app-server')) {
 let input='';process.stdin.on('data',part=>{input+=part;let end;while((end=input.indexOf('\n'))>=0){const line=input.slice(0,end);input=input.slice(end+1);const value=JSON.parse(line);if(value.id===undefined)continue;
 const result=value.method==='thread/start'?{thread:{id:value.params.ephemeral&&value.params.modelProvider==='ap_tui_guard'?'owned-ephemeral':'BAD'}}:{};
 process.stdout.write(JSON.stringify({id:value.id,result})+'\n');}});
}else{
 const remote=args[args.indexOf('--remote')+1];const token=process.env[args[args.indexOf('--remote-auth-token-env')+1]];
 const ws=new WebSocket(remote,{headers:{Authorization:'Bearer '+token}});
 ws.onopen=()=>ws.send(JSON.stringify({id:1,method:'initialize',params:{clientInfo:{name:'fake-tui',version:'1'}}}));
 ws.onmessage=event=>{const value=JSON.parse(event.data);if(value.id===1)ws.send(JSON.stringify({id:2,method:'thread/start',params:{ephemeral:false,modelProvider:'openai'}}));
 if(value.id===2&&value.result.thread.id==='owned-ephemeral'){process.stdin.setRawMode(true);process.stdin.resume();process.stdout.write('PRIVATE_SCREEN\r\n› Ask Codex to do anything\r\ngpt-5.1-codex-mini low · /owned · ← for agents ');let text='',cursor=0;process.stdin.on('data',bytes=>{for(const char of bytes.toString()){if(char==='\x05'){cursor=text.length;continue;}if(char==='\x15'){text=text.slice(cursor);cursor=0;continue;}if(char==='\r'){if(mode==='literal'&&text.startsWith('/prompts:'))ws.send(JSON.stringify({id:3,method:'turn/start',params:{threadId:'owned-ephemeral',input:[{type:'text',text,text_elements:[]}]}}));else process.stdout.write('\r\n'+(text==='/pwd'?'Current working directory: /owned':"Unrecognized command '"+text+"'. Type / for commands.")+'\r\n> ');if(text==='/pwd')text='';cursor=0;}else{text=text.slice(0,cursor)+char+text.slice(cursor);cursor++;}}});}};
}
`, { mode: 0o700 });
    try {
      const result = await observeCodexTuiCommands({ root, work: root, executable: fake, version: 'codex-cli 0.167.0', run: runProcess } as any, 'ap-probe-bridge', []);
      expect(codexCommandRetirementObserved(result)).toBe(true); expect(result.ephemeralThreads).toBe(1);
      expect(result.frontendReady).toBe(true);
      expect(result.providerRequests).toBe(0); expect(result.rejectedTurns).toBe(mode === 'literal' ? 1 : 0); expect(result.unexpectedTurns).toBe(0);
      expect(result.literalNames).toEqual(mode === 'literal' ? ['prompts:ap-probe-bridge'] : []);
      expect(result.rejectedNames).toEqual(mode === 'literal' ? ['ap-probe-bridge'] : ['ap-probe-bridge', 'prompts:ap-probe-bridge']);
      expect(JSON.stringify(result)).not.toContain('PRIVATE_SCREEN');
      expect(await fs.readdir(root)).toEqual(['owned-fake-client']);
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  }, 20_000);
});
