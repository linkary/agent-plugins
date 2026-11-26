import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { RpcProcess } from '../rpc.js';
import { tomlInline } from './codex.js';
import type { ProbeContext } from '../types.js';

export const CODEX_COMMAND_REMOVAL = 'https://github.com/openai/codex/issues/15941#issuecomment-4139904931';
export const CODEX_COMMAND_PARSER = 'https://github.com/openai/codex/blob/rust-v0.167.0/codex-rs/tui/src/bottom_pane/chat_composer.rs';
export const CODEX_COMMAND_CATALOG = 'https://github.com/openai/codex/blob/rust-v0.167.0/codex-rs/tui/src/bottom_pane/command_popup.rs';

export interface CodexTuiReceipt {
  version: string; versionSupported: boolean; pwdControl: boolean; rejectedNames: string[];
  expectedNames: string[]; ephemeralThreads: number; providerRequests: number; rejectedTurns: number;
  literalNames: string[]; unexpectedTurns: number;
  guardedTurnShapes: CodexTuiTurnShape[];
  deniedRpcMethods: string[]; timedOut: boolean; completed: boolean; diagnosticCode?: string;
  terminalExitCode?: number | null; terminalOutputBytes?: number;
  rpcMethods?: Array<{ method: string; status: 'received' | 'ok' | 'error'; diagnosticCode?: string; errorCode?: number }>;
  backendInitializeMs?: number;
  frontendReady?: boolean;
  inputReceipt?: { ownedNameVisible: boolean; rejectionPrefixVisible: boolean; slashHelpVisible: boolean };
}
export function codexTuiVersionSupported(version: string): boolean {
  // The parser/protocol profile is pinned to the installed audited release.
  return /(?:^|\s)0\.167\.0(?:\s|$)/.test(version);
}
export function codexTuiNames(name: string): string[] {
  if (!/^ap-probe-[a-zA-Z0-9_-]{1,140}$/.test(name)) throw new Error('INVALID_OWNED_COMMAND_NAME');
  return [name, `prompts:${name}`];
}
export function codexTuiRpcFailure(error: unknown): { diagnosticCode: string; errorCode?: number } {
  const message = error instanceof Error ? error.message : '';
  const code = /^RPC [a-zA-Z0-9/_-]+ failed \(code (-?\d+)\)$/.exec(message);
  return code ? { diagnosticCode: 'TUI_BACKEND_PROTOCOL_ERROR', errorCode: Number(code[1]) }
    : { diagnosticCode: /^RPC timeout: /.test(message) ? 'TUI_BACKEND_TIMEOUT' : /^App server exited$/.test(message) ? 'TUI_BACKEND_EXITED' : 'TUI_BACKEND_TRANSPORT_FAILED' };
}
export function codexCommandRetirementObserved(receipt: CodexTuiReceipt): boolean {
  return receipt.versionSupported && receipt.completed && !receipt.timedOut && receipt.pwdControl && receipt.ephemeralThreads > 0
    && receipt.providerRequests === 0 && receipt.unexpectedTurns === 0 && receipt.expectedNames.length === 2
    && receipt.rejectedNames.includes(receipt.expectedNames[0])
    && (receipt.rejectedNames.includes(receipt.expectedNames[1]) || receipt.literalNames.includes(receipt.expectedNames[1]))
    && receipt.literalNames.length <= 1 && receipt.literalNames.every(name => name === receipt.expectedNames[1])
    && receipt.rejectedTurns === receipt.literalNames.length;
}
/** The only expected turn is the unchanged legacy spelling, on our own thread.
 * Do not retain arbitrary input, and never forward even this inert turn. */
export interface CodexTuiTurnShape { ownedThread: boolean; inputCount: number; singleText: boolean; exactLegacyText: boolean; fieldsKnown: boolean; textElementCount: number | null }
export function codexTuiTurnShape(params: any, legacyName: string, ownedThreads: ReadonlySet<string>): CodexTuiTurnShape {
  const items = Array.isArray(params?.input) ? params.input : [];
  const item = items[0]; const object = !!item && typeof item === 'object' && !Array.isArray(item);
  return { ownedThread: ownedThreads.has(params?.threadId), inputCount: items.length, singleText: items.length === 1 && object && item.type === 'text',
    exactLegacyText: object && item.text === `/${legacyName}`, fieldsKnown: object && Object.keys(item).every(key => ['type', 'text', 'text_elements'].includes(key)),
    textElementCount: !object ? null : item.text_elements === undefined ? 0 : Array.isArray(item.text_elements) ? item.text_elements.length : null };
}
export function codexTuiLiteralTurn(params: any, legacyName: string, ownedThreads: ReadonlySet<string>): boolean {
  const shape = codexTuiTurnShape(params, legacyName, ownedThreads);
  return shape.ownedThread && shape.singleText && shape.exactLegacyText && shape.fieldsKnown && shape.textElementCount === 0;
}

/** TUI input is handled by the original client. Only backend transport policy is
 * constrained: no persistent threads, model turns, config writes or tools. */
export function codexTuiRpcPolicy(method: string, params: any, cwd: string): { allow: boolean; params?: any; result?: any } {
  if (method === 'thread/start') return { allow: true, params: { ...params, cwd, ephemeral: true,
    model: 'gpt-5.1-codex-mini', modelProvider: 'ap_tui_guard', approvalPolicy: 'never', sandbox: 'read-only',
    allowProviderModelFallback: false, config: { ...(params?.config ?? {}), 'features.hooks': false, 'features.apps': false, 'features.plugins': false } } };
  if (method === 'thread/list') return { allow: false, result: { data: [], nextCursor: null } };
  if (method === 'account/rateLimits/read') return { allow: false, result: { rateLimits: null, rateLimitsByLimitId: null } };
  const readOnly = ['initialize', 'config/read', 'configRequirements/read', 'account/read', 'model/list', 'skills/list',
    'thread/read', 'thread/loaded/list', 'app/list', 'plugin/list', 'plugin/installed', 'externalAgentConfig/detect',
    'collaborationMode/list', 'experimentalFeature/list', 'mcpServerStatus/list'];
  return { allow: readOnly.includes(method), params };
}

/** Standard-library PTY. The child remains in the runner-owned process group;
 * no setsid/pty.fork escapes process-journal termination. Raw screen bytes never
 * leave this helper. CSI/OSC text is reduced to exact own-command receipts. */
export const CODEX_TUI_PTY = String.raw`
import os,sys,json,time,select,signal,subprocess,termios,fcntl,struct,re
opts=json.loads(sys.argv[1]); master=slave=None; child=None
out={"pwdControl":False,"rejectedNames":[],"literalNames":[],"timedOut":False,"completed":False,"frontendReady":False}
screen=""; total=0; step=-1; sent=False; last_sent=0; last_output=0; input_keys=[]; next_input=0
started=time.monotonic(); deadline=started+opts.get("timeout",35)
def stop(signum,frame): raise InterruptedError()
signal.signal(signal.SIGTERM,stop); signal.signal(signal.SIGINT,stop)
signal.signal(signal.SIGHUP,signal.SIG_IGN)
def plain(value):
 value=re.sub(r'\x1b\](?:[^\x07\x1b]|\x1b(?!\\))*(?:\x07|\x1b\\)','',value)
 return re.sub(r'\x1b\[[0-?]*[ -/]*[@-~]','',value).replace('\r','')
def send_command(command):
 global input_keys,next_input
 # 0.167.0 handle_submission restores an unknown-command draft a second time
 # (chat_composer.rs:3366-3377); its setter resets the caret to zero (:1636).
 # Move to the end before killing the line. The live receipt and cursor-zero
 # regression reproduce Ctrl+U alone leaving the previous command as a suffix.
 input_keys=list('\x05\x15'+command+'\r');next_input=time.monotonic()
try:
 master,slave=os.openpty(); fcntl.ioctl(slave,termios.TIOCSWINSZ,struct.pack('HHHH',50,240,0,0))
 # runProcess already owns this session/process group. Attach its terminal here;
 # a child setsid/pty.fork would escape journal-based process-group cleanup.
 if os.getsid(0)!=os.getpid():raise RuntimeError('runner session required')
 fcntl.ioctl(slave,termios.TIOCSCTTY,0)
 child=subprocess.Popen([opts["executable"]]+opts["args"],stdin=slave,stdout=slave,stderr=slave,cwd=opts["cwd"],close_fds=True)
 os.close(slave);slave=None
 while time.monotonic()<deadline:
  ready,_,_=select.select([master],[],[],0.05)
  if ready:
   try: data=os.read(master,65536)
   except OSError: out["diagnosticCode"]="PTY_STREAM_CLOSED";break
   if not data:out["diagnosticCode"]="PTY_STREAM_CLOSED";break
   total+=len(data)
   last_output=time.monotonic()
   if total>4*1024*1024: out["diagnosticCode"]="PTY_OUTPUT_LIMIT";break
   if b'\x1b[6n' in data:os.write(master,b'\x1b[1;1R')
   if b'\x1b[c' in data:os.write(master,b'\x1b[?1;2c')
   if b'\x1b[?u' in data:os.write(master,b'\x1b[?0u')
   screen=(screen+data.decode('utf-8','replace'))[-512000:]
  # Keep reading/responding to DSR while typing. A blocking write/sleep loop
  # lets the client's terminal-query reader consume subsequent key presses.
  if input_keys and time.monotonic()>=next_input:
   key=input_keys.pop(0);os.write(master,key.encode())
   next_input=time.monotonic()+(0.40 if input_keys and input_keys[0]=='\r' else 0.060)
   if key=='\r':last_sent=time.monotonic()
  text=plain(screen)
  backend_ready=not opts.get("readyFile") or os.path.isfile(opts["readyFile"])
  # Audited 0.167.0 fresh TUI shows model/effort and agents navigation, not a
  # context percentage. Match the actual configured composer, after thread/start.
  composer_ready=not opts.get("requireComposer") or bool(re.search(r'gpt-5\.1-codex-mini\s+low\b',text) and '› Ask Codex to do anything' in text)
  if step==-1 and not sent and total and backend_ready and composer_ready and time.monotonic()-last_output>0.15:
   out["frontendReady"]=True;send_command('/pwd');sent=True;last_sent=time.monotonic()
  elif step==-1 and sent and 'Current working directory:' in text:
   out["pwdControl"]=True;step=0;sent=False;screen=""
  elif step>=0 and step<len(opts["names"]):
   name=opts["names"][step]
   if not sent:send_command('/'+name);sent=True;last_sent=time.monotonic()
   elif "Unrecognized command '/"+name+"'." in text:
    out["rejectedNames"].append(name);step+=1;sent=False;screen=""
   elif sent and not input_keys and step==1 and opts.get("literalAck") and os.path.isfile(opts["literalAck"]):
    with open(opts["literalAck"],encoding='utf-8') as ack: acknowledged=ack.read(200)
    if acknowledged==name:out["literalNames"].append(name);step+=1;sent=False;screen=""
  elif step==len(opts["names"]):out["completed"]=True;break
  if sent and not input_keys and time.monotonic()-last_sent>10:out["diagnosticCode"]="PTY_EXPECTED_RECEIPT_MISSING";break
  if child.poll() is not None:out["diagnosticCode"]="TUI_EXITED_BEFORE_RECEIPTS";break
 else:out["timedOut"]=True
except InterruptedError:out["diagnosticCode"]="PTY_INTERRUPTED"
except Exception:out["diagnosticCode"]="PTY_SETUP_FAILED"
finally:
 if child is not None:out["terminalExitCode"]=child.poll()
 out["terminalOutputBytes"]=total
 if not out["completed"]:
  text=plain(screen)
  out["inputReceipt"]={"ownedNameVisible":any(name in text for name in opts["names"]),"rejectionPrefixVisible":'Unrecognized command' in text,"slashHelpVisible":'supported commands' in text}
  for pattern,code in [(r'No such device or address|not a terminal|not a TTY|could not read cursor','TUI_TERMINAL_UNAVAILABLE'),(r'unexpected argument|cannot be used with|Usage: codex','TUI_ARGUMENT_REJECTED'),(r'failed to connect to remote app server|WebSocket|websocket handshake','TUI_REMOTE_CONNECTION_FAILED'),(r'Error loading config|error parsing config|failed to load config','TUI_CONFIG_FAILED')]:
   if re.search(pattern,text,re.I):out["diagnosticCode"]=code;break
  if "diagnosticCode" not in out:out["diagnosticCode"]="TUI_INCOMPLETE_NO_RECEIPT"
 if child is not None and child.poll() is None:
  child.terminate()
  try:child.wait(timeout=1)
  except subprocess.TimeoutExpired:child.kill();child.wait(timeout=1)
 if master is not None:os.close(master)
 if slave is not None:os.close(slave)
 print(json.dumps(out))
`;

export async function observeCodexTuiCommands(ctx: ProbeContext, name: string, processFlags: string[]): Promise<CodexTuiReceipt> {
  const receipt: CodexTuiReceipt = { version: ctx.version, versionSupported: codexTuiVersionSupported(ctx.version), pwdControl: false,
    rejectedNames: [], literalNames: [], unexpectedTurns: 0, guardedTurnShapes: [], expectedNames: codexTuiNames(name), ephemeralThreads: 0, providerRequests: 0, rejectedTurns: 0,
    deniedRpcMethods: [], rpcMethods: [], timedOut: false, completed: false };
  if (!receipt.versionSupported) { receipt.diagnosticCode = 'TUI_VERSION_PROFILE_NOT_AUDITED'; return receipt; }
  if (typeof Bun === 'undefined' || typeof Bun.serve !== 'function') { receipt.diagnosticCode = 'BUN_WEBSOCKET_REQUIRED'; return receipt; }
  const state = await fs.mkdtemp(path.join(ctx.root, 'codex-tui-'));
  const readyFile = path.join(state, 'backend-thread-ready');
  const literalAck = path.join(state, 'legacy-literal-ack'); const ownedThreads = new Set<string>();
  const token = randomBytes(24).toString('hex'); let rpc: RpcProcess | undefined; let bridge: ReturnType<typeof Bun.serve> | undefined;
  const peers = new Set<any>(); let notificationOffset = 0; let notificationTimer: ReturnType<typeof setInterval> | undefined;
  const provider = createServer((_req, res) => { receipt.providerRequests++; res.writeHead(503); res.end('AP_TUI_NO_MODEL'); });
  try {
    await new Promise<void>((resolve, reject) => { provider.once('error', reject); provider.listen(0, '127.0.0.1', resolve); });
    const endpoint = provider.address(); if (!endpoint || typeof endpoint === 'string') throw new Error('LOCAL_PROVIDER_FAILED');
    const flags = [...processFlags, '-c', 'model="gpt-5.1-codex-mini"', '-c', 'model_reasoning_effort="low"', '-c', 'model_provider="ap_tui_guard"', '-c', `model_providers.ap_tui_guard=${tomlInline({ name: 'AP TUI no-model guard', base_url: `http://127.0.0.1:${endpoint.port}/v1`, wire_api: 'responses', requires_openai_auth: false, experimental_bearer_token: 'ap-local-dummy', supports_websockets: false, request_max_retries: 0, stream_max_retries: 0 })}`,
      '-c', `log_dir=${JSON.stringify(path.join(state, 'logs'))}`, '-c', `sqlite_home=${JSON.stringify(path.join(state, 'sqlite'))}`, '-c', 'history.persistence="none"',
      '--disable', 'hooks', '--disable', 'apps', '--disable', 'plugins', '--disable', 'shell_snapshot', '--disable', 'api_key_model_discovery', '-c', 'analytics.enabled=false'];
    rpc = new RpcProcess(ctx.executable, [...flags, 'app-server', '--stdio'], ctx.work);
    // The audited remote TUI permits only 10s for initialize (remote.rs).
    // A fresh isolated SQLite directory can take longer to initialize. Finish
    // this real backend handshake before opening the frontend transport; only
    // its genuine metadata response is reused, never catalogs or command results.
    const initializeStarted = Date.now();
    let initialized: unknown;
    try {
      initialized = await rpc.request('initialize', { clientInfo: { name: 'codex-tui', version: ctx.version.replace(/^codex-cli\s+/, '') }, capabilities: { requiredHumanApproval: true, experimentalApi: true } }, 45_000);
    } catch (error) { Object.assign(receipt, codexTuiRpcFailure(error)); return receipt; }
    receipt.backendInitializeMs = Date.now() - initializeStarted;
    bridge = Bun.serve({ hostname: '127.0.0.1', port: 0,
      fetch(request, server) {
        if (request.headers.get('authorization') !== `Bearer ${token}`) return new Response('', { status: 401 });
        return server.upgrade(request) ? undefined : new Response('', { status: 400 });
      }, websocket: {
        open(socket) { peers.add(socket); }, close(socket) { peers.delete(socket); },
        async message(socket, bytes) {
          if (Buffer.byteLength(typeof bytes === 'string' ? bytes : Buffer.from(bytes)) > 4 * 1024 * 1024) { socket.close(); return; }
          let message: any; try { message = JSON.parse(typeof bytes === 'string' ? bytes : Buffer.from(bytes).toString()); } catch { socket.close(); return; }
          if (typeof message.method !== 'string') return;
          if (message.id === undefined) { if (message.method === 'initialized') rpc!.notify('initialized', message.params ?? {}); return; }
          const methodReceipt: NonNullable<CodexTuiReceipt['rpcMethods']>[number] = { method: /^[a-zA-Z][a-zA-Z0-9/_-]{0,90}$/.test(message.method) ? message.method : 'INVALID_METHOD', status: 'received' };
          if (receipt.rpcMethods!.length < 64) receipt.rpcMethods!.push(methodReceipt);
          const policy = codexTuiRpcPolicy(message.method, message.params ?? {}, ctx.work);
          if (message.method === 'turn/start') {
            receipt.rejectedTurns++;
            if (receipt.guardedTurnShapes.length < 4) receipt.guardedTurnShapes.push(codexTuiTurnShape(message.params, receipt.expectedNames[1], ownedThreads));
            if (codexTuiLiteralTurn(message.params, receipt.expectedNames[1], ownedThreads) && !receipt.literalNames.length) {
              receipt.literalNames.push(receipt.expectedNames[1]);
              try { await fs.writeFile(literalAck, receipt.expectedNames[1], { mode: 0o600, flag: 'wx' }); }
              catch { receipt.unexpectedTurns++; receipt.diagnosticCode = 'TUI_LITERAL_ACK_FAILED'; }
            } else receipt.unexpectedTurns++;
          }
          if (!policy.allow && policy.result === undefined) {
            if (!receipt.deniedRpcMethods.includes(methodReceipt.method)) receipt.deniedRpcMethods.push(methodReceipt.method);
            socket.send(JSON.stringify({ id: message.id, error: { code: -32601, message: 'AP TUI read-only protocol boundary' } })); return;
          }
          try {
            const result = message.method === 'initialize' ? initialized : policy.allow ? await rpc!.request(message.method, policy.params, 15_000) : policy.result;
            methodReceipt.status = 'ok';
            if (message.method === 'thread/start') { receipt.ephemeralThreads++; if (typeof result?.thread?.id === 'string') ownedThreads.add(result.thread.id); }
            socket.send(JSON.stringify({ id: message.id, result }));
            if (message.method === 'thread/start') await fs.writeFile(readyFile, 'owned-thread-ready\n');
          } catch (error) { methodReceipt.status = 'error'; Object.assign(methodReceipt, codexTuiRpcFailure(error)); socket.send(JSON.stringify({ id: message.id, error: { code: -32000, message: 'AP TUI backend observation failed' } })); }
        },
      } });
    notificationTimer = setInterval(() => {
      for (const message of rpc!.notifications.slice(notificationOffset)) for (const peer of peers) peer.send(JSON.stringify(message));
      notificationOffset = rpc!.notifications.length;
    }, 20);
    const run = await ctx.run('python3', ['-c', CODEX_TUI_PTY, JSON.stringify({ executable: ctx.executable,
      args: [...flags, '--remote', `ws://127.0.0.1:${bridge.port}`, '--remote-auth-token-env', 'AP_CODEX_TUI_TOKEN', '--no-alt-screen'],
      cwd: ctx.work, names: receipt.expectedNames, readyFile, literalAck, requireComposer: true, timeout: 35 })], { cwd: ctx.work, env: { AP_CODEX_TUI_TOKEN: token, TERM: 'xterm-256color' }, timeoutMs: 42_000, maxOutputBytes: 8192 });
    let output: any; try { output = JSON.parse(run.stdout.trim()); } catch {}
    if (!output || run.truncated) { receipt.diagnosticCode = 'PTY_RECEIPT_INVALID'; return receipt; }
    receipt.pwdControl = output.pwdControl === true; receipt.rejectedNames = receipt.expectedNames.filter(item => output.rejectedNames?.includes(item));
    receipt.frontendReady = output.frontendReady === true;
    receipt.completed = output.completed === true && run.code === 0; receipt.timedOut = run.timedOut || output.timedOut === true;
    if (!Array.isArray(output.literalNames) || output.literalNames.some((value: unknown) => !receipt.literalNames.includes(String(value)))
      || receipt.literalNames.some(value => !output.literalNames.includes(value))) { receipt.completed = false; receipt.diagnosticCode = 'TUI_LITERAL_ACK_MISMATCH'; }
    receipt.terminalExitCode = Number.isInteger(output.terminalExitCode) ? output.terminalExitCode : null;
    if (Number.isInteger(output.terminalOutputBytes) && output.terminalOutputBytes >= 0) receipt.terminalOutputBytes = output.terminalOutputBytes;
    if (output.inputReceipt) receipt.inputReceipt = { ownedNameVisible: output.inputReceipt.ownedNameVisible === true,
      rejectionPrefixVisible: output.inputReceipt.rejectionPrefixVisible === true, slashHelpVisible: output.inputReceipt.slashHelpVisible === true };
    if (typeof output.diagnosticCode === 'string' && /^PTY_|^TUI_/.test(output.diagnosticCode)) receipt.diagnosticCode = output.diagnosticCode;
  } catch { receipt.diagnosticCode = 'TUI_OBSERVATION_FAILED'; }
  finally {
    if (notificationTimer) clearInterval(notificationTimer);
    for (const peer of peers) peer.close(); bridge?.stop(true); await rpc?.close();
    provider.closeAllConnections(); await new Promise<void>(resolve => provider.close(() => resolve()));
    await fs.rm(state, { recursive: true, force: true });
  }
  return receipt;
}
