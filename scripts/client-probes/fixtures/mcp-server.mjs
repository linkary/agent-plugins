import fs from 'node:fs';
import readline from 'node:readline';

const [eventsPath, name, nonce] = process.argv.slice(2);
if (!eventsPath || !name || !nonce) throw new Error('Expected events path, short probe name, nonce');
const record = (event) => fs.appendFileSync(eventsPath, JSON.stringify({ time: Date.now(), pid: process.pid, ppid: process.ppid, server: name, ...event }) + '\n', { mode: 0o600 });
record({ method: 'START' });
const input = readline.createInterface({ input: process.stdin });
input.on('line', (line) => {
  if (line.length > 1024 * 1024) return;
  let request;
  try { request = JSON.parse(line); } catch { return; }
  record({ method: request.method, ...(request.method === 'tools/call' ? { tool: request.params?.name } : {}) });
  if (request.id === undefined) return;
  let result;
  switch (request.method) {
    case 'initialize': result = { protocolVersion: request.params?.protocolVersion ?? '2024-11-05', capabilities: { tools: {} }, serverInfo: { name, version: '1.0.0' } }; break;
    case 'tools/list': result = { tools: [{ name: 'probe', description: 'Read-only local test probe. Returns a unique test nonce.', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false } }] }; break;
    case 'tools/call':
      if (request.params?.name !== 'probe') { result = { isError: true, content: [{ type: 'text', text: 'Unknown probe tool' }] }; break; }
      result = { content: [{ type: 'text', text: nonce }] }; record({ method: 'RESULT', tool: 'probe', nonce }); break;
    case 'resources/list': result = { resources: [] }; break;
    case 'resources/templates/list': result = { resourceTemplates: [] }; break;
    case 'prompts/list': result = { prompts: [] }; break;
    case 'ping': result = {}; break;
    default: process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Method not found' } }) + '\n'); return;
  }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\n');
});
