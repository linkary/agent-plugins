import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ProbeContext } from '../types.js';
import type { QoderToolObservation } from './qoder-fake.js';
import { sameQoderFile } from './qoder-launch.js';

type Row = Record<string, any>;
export interface OwnedQoderTranscript { file: string; sessionId: string; beforeEntries: number }

/** The caller supplies only a newly created directory registered by artifactCleanupTracker. */
export async function prepareQoderTranscript(ctx: ProbeContext, ownedRoot?: string): Promise<OwnedQoderTranscript | undefined> {
  if (!ownedRoot || path.dirname(ownedRoot) !== path.join(ctx.home, '.qoder', 'projects')
    || !path.basename(ownedRoot).includes(ctx.runId)) return;
  const stat = await fs.lstat(ownedRoot);
  if (!stat.isDirectory() || stat.isSymbolicLink() || await fs.realpath(ownedRoot) !== ownedRoot) return;
  if (await fs.readFile(path.join(ownedRoot, `.ap-probe-${ctx.runId}`), 'utf8') !== 'Owned client-probe workspace artifacts.\n') return;
  const before = await fs.readdir(ownedRoot);
  const sessionId = randomUUID(), file = path.join(ownedRoot, `${sessionId}.jsonl`);
  if (await fs.lstat(file).then(() => true, (error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return false; throw error;
  })) return;
  await ctx.files.trackGenerated(file);
  return { file, sessionId, beforeEntries: before.length };
}

function rows(text: string): Row[] {
  return text.split('\n').flatMap(line => { try { const value = JSON.parse(line); return value && typeof value === 'object' && !Array.isArray(value) ? [value] : []; } catch { return []; } });
}
function textContent(value: unknown): string {
  if (typeof value === 'string') return value;
  return Array.isArray(value) ? value.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n') : '';
}

/** Read only the pre-registered UUID file, never enumerate or retain unrelated sessions. */
export async function readQoderTranscript(transcript: OwnedQoderTranscript): Promise<{ entries: Row[];
  summary: { exists: boolean; stable: boolean; sessionRows: number; supplementaryUsers: number; parentLinks: number } }> {
  const empty = { entries: [], summary: { exists: false, stable: false, sessionRows: 0, supplementaryUsers: 0, parentLinks: 0 } };
  try {
    const before = await fs.lstat(transcript.file);
    empty.summary.exists = true;
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > 32 * 1024 * 1024
      || await fs.realpath(transcript.file) !== transcript.file) return empty;
    const content = await fs.readFile(transcript.file, 'utf8');
    const after = await fs.lstat(transcript.file);
    if (after.isSymbolicLink() || !after.isFile() || before.dev !== after.dev || before.ino !== after.ino
      || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.mode !== after.mode
      || content !== await fs.readFile(transcript.file, 'utf8')) return empty;
    const entries = rows(content).filter(entry => entry.sessionId === transcript.sessionId);
    return { entries, summary: { exists: true, stable: true, sessionRows: entries.length,
      supplementaryUsers: entries.filter(entry => entry.type === 'user' && entry.isMeta === true).length,
      parentLinks: entries.filter(entry => typeof entry.parentUuid === 'string').length } };
  } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return empty; throw error; }
}

/** Only owned-session user supplementary messages linked to the successful Skill result count. */
export function qoderSkillBodyEvidence(stdout: string, tools: QoderToolObservation[], skill: string, marker: string,
  transcript?: OwnedQoderTranscript, storedEntries: Row[] = []): { observed: boolean; pairedToolResult: boolean; transcriptSupplementary: boolean } {
  if (!marker) return { observed: false, pairedToolResult: false, transcriptSupplementary: false };
  const calls = tools.filter(call => call.name === 'Skill' && call.input.skill === skill && call.successful);
  const pairedToolResult = calls.some(call => call.content.includes(marker));
  let transcriptSupplementary = false;
  if (transcript && calls.length) {
    const mirrored = rows(stdout).filter(row => row.type === 'transcript_mirror' && row.session_id === transcript.sessionId
      && typeof row.filePath === 'string' && sameQoderFile(row.filePath, transcript.file) && Array.isArray(row.entries))
      .flatMap(row => row.entries);
    const entries = [...mirrored, ...storedEntries].filter(entry => entry?.sessionId === transcript.sessionId && typeof entry.uuid === 'string');
    const indexed = new Map<string, Row>(); let inconsistent = false;
    for (const entry of entries) {
      const prior = indexed.get(entry.uuid);
      if (prior && JSON.stringify(prior) !== JSON.stringify(entry)) inconsistent = true;
      indexed.set(entry.uuid, entry);
    }
    if (!inconsistent) for (const entry of entries) {
      if (entry.type !== 'user' || entry.message?.role !== 'user' || entry.isMeta !== true
        || !textContent(entry.message.content).includes(marker)) continue;
      const seen = new Set<string>(); let parent = entry.parentUuid;
      while (typeof parent === 'string' && !seen.has(parent) && seen.size < 100) {
        seen.add(parent); const ancestor = indexed.get(parent); if (!ancestor) break;
        if (ancestor.type === 'user' && ancestor.message?.role === 'user' && Array.isArray(ancestor.message.content)
          && ancestor.message.content.some((block: Row) => block.type === 'tool_result' && block.is_error !== true
            && calls.some(call => call.id === block.tool_use_id))) { transcriptSupplementary = true; break; }
        parent = ancestor.parentUuid;
      }
    }
  }
  return { observed: pairedToolResult || transcriptSupplementary, pairedToolResult, transcriptSupplementary };
}
