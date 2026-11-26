import { parse, stringify } from 'smol-toml';
import type { McpServerDef } from '../core/mcp-types.js';

type Section = { start: number; end: number; tablePath: string[] };

function headerPath(header: string): string[] {
  let value: unknown = parse(header);
  const tablePath: string[] = [];
  while (value && typeof value === 'object') {
    if (Array.isArray(value)) value = value[0];
    if (!value || typeof value !== 'object') break;
    const entries = Object.entries(value);
    if (entries.length !== 1) break;
    tablePath.push(entries[0]![0]);
    value = entries[0]![1];
  }
  return tablePath;
}

/** Detect real table headers without treating table-looking text inside multiline strings as TOML. */
function sections(raw: string): Section[] {
  const result: Section[] = [];
  let multiline: string | null = null;
  let offset = 0;
  let commentStart: number | null = null;
  for (const line of raw.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    const wasMultiline = multiline !== null;
    if (!wasMultiline && /^\s*\[/.test(line)) {
      const start = result.length > 0 ? commentStart ?? offset : offset;
      result.push({ start, end: raw.length, tablePath: headerPath(line) });
    }
    if (!wasMultiline && /^\s*(?:#.*)?$/.test(line.trimEnd())) commentStart ??= offset;
    else commentStart = null;
    for (let i = 0; i < line.length; i++) {
      if (multiline) {
        if (multiline === '"""' && line[i] === '\\') { i++; continue; }
        if (line.startsWith(multiline, i)) { i += 2; multiline = null; }
        continue;
      }
      if (line[i] === '#') break;
      if (line.startsWith('"""', i) || line.startsWith("'''", i)) { multiline = line.slice(i, i + 3); i += 2; continue; }
      if (line[i] === '"' || line[i] === "'") {
        const quote = line[i];
        for (i++; i < line.length; i++) {
          if (quote === '"' && line[i] === '\\') { i++; continue; }
          if (line[i] === quote) break;
        }
      }
    }
    offset += line.length;
  }
  for (let i = 0; i < result.length - 1; i++) result[i]!.end = result[i + 1]!.start;
  return result;
}

/**
 * Rewrite the selected server's tables only. Unrelated sections and comments are byte-preserved.
 * Comments within the rewritten server may be reformatted. Inline MCP maps are rejected rather
 * than rewriting the entire user configuration and discarding comments.
 */
export function editTomlMcpServer(raw: string, serversKey: string, name: string, next?: McpServerDef): string {
  const blocks = sections(raw);
  const preamble = raw.slice(0, blocks[0]?.start ?? raw.length);
  const prefixConfig = parse(preamble);
  if (Object.hasOwn(prefixConfig, serversKey)) {
    throw new Error('Cannot safely edit inline MCP TOML configuration; use [' + serversKey + '.<server>] tables');
  }
  for (const block of blocks) {
    if (block.tablePath.length === 1 && block.tablePath[0] === serversKey) {
      const entries = parse(raw.slice(block.start, block.end))[serversKey];
      if (entries && typeof entries === 'object' && Object.keys(entries).length) {
        throw new Error('Cannot safely edit inline MCP TOML configuration; use [' + serversKey + '.<server>] tables');
      }
    }
  }
  const generated = next ? stringify({ [serversKey]: { [name]: next } }).trimEnd() + '\n\n' : '';
  let output = preamble;
  let inserted = false;
  for (const block of blocks) {
    if (block.tablePath[0] === serversKey && block.tablePath[1] === name) {
      if (!inserted) {
        if (output && !output.endsWith('\n')) output += '\n';
        output += generated;
        inserted = true;
      }
    } else output += raw.slice(block.start, block.end);
  }
  if (!inserted && generated) output = output.trimEnd() + (output.trimEnd() ? '\n\n' : '') + generated;
  // A defensive parse prevents partial edits of unusual but valid TOML layouts.
  parse(output);
  return output;
}
