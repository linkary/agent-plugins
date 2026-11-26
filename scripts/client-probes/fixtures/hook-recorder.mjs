import fs from 'node:fs';

const output = process.argv[2];
if (!output) throw new Error('Expected hook event log path');
let input = '';
for await (const chunk of process.stdin) { input += chunk; if (input.length > 2 * 1024 * 1024) process.exit(1); }
try {
  const data = JSON.parse(input);
  const event = { time: Date.now(), pid: process.pid };
  for (const key of ['hook_event_name', 'session_id', 'cwd', 'file_path', 'memory_type', 'load_reason', 'globs', 'trigger_file_path', 'parent_file_path', 'tool_name', 'tool_use_id']) {
    if (data[key] !== undefined) event[key] = data[key];
  }
  fs.appendFileSync(output, JSON.stringify(event) + '\n', { mode: 0o600 });
} catch { process.exitCode = 1; }
