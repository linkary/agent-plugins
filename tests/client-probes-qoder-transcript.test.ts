import { afterEach, describe, expect, it } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FixtureTransaction } from '../scripts/client-probes/files.js';
import { artifactCleanupTracker, qoderDriver, qoderOwnedArtifactCandidates } from '../scripts/client-probes/drivers/qoder.js';
import { QODER_FAKE_FINGERPRINTS } from '../scripts/client-probes/drivers/qoder-fake.js';
import { prepareQoderTranscript, qoderSkillBodyEvidence, readQoderTranscript } from '../scripts/client-probes/drivers/qoder-transcript.js';
import type { ProbeContext, ProcessResult } from '../scripts/client-probes/types.js';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true }); });
const success = (rows: unknown[]): ProcessResult => ({ code: 0, stdout: rows.map(r => JSON.stringify(r)).join('\n'), stderr: '', timedOut: false, truncated: false });
async function context() {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ap-qoder-transcript-'))); roots.push(root);
  const home = path.join(root, 'home'), work = path.join(root, 'work'), runId = path.basename(root);
  await fs.mkdir(home); await fs.mkdir(work);
  const executable = path.join(root, 'client'); await fs.writeFile(executable, QODER_FAKE_FINGERPRINTS.join('\n'));
  const tx = new FixtureTransaction(root, runId);
  const ctx: ProbeContext = { root, home, work, runId, executable, files: tx, target: 'qodercli', version: '1.1.81',
    scopes: ['project'], families: ['skills'], node: process.execPath, hookRecorder: '/never-executed', note() {},
    marker: label => `NONCE_${label}`, skillName: label => `ap-probe-${runId}-${label}`,
    mcp: label => ({ name: label, nonce: label, eventsPath: path.join(root, `${label}.jsonl`), config: { command: '/never-executed', args: [] } }),
    async run() { return success([]); } };
  return { ctx, tx };
}

describe('Qoder owned skill transcript evidence', () => {
  const transcript = { file: '/owned/session.jsonl', sessionId: 'owned-session', beforeEntries: 1 };
  const tool = { id: 'skill-call', name: 'Skill', input: { skill: 'owned-skill' }, successful: true, content: 'Launching skill: owned-skill' };
  const entries = [
    { type: 'user', uuid: 'result', sessionId: transcript.sessionId, parentUuid: 'call', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tool.id, content: tool.content }] } },
    { type: 'user', uuid: 'body', sessionId: transcript.sessionId, parentUuid: 'result', isMeta: true, message: { role: 'user', content: [{ type: 'text', text: 'PRIVATE_BODY_NONCE' }] } },
  ];
  const stream = (changes: Record<string, unknown> = {}, rows = entries) => JSON.stringify({ type: 'transcript_mirror', session_id: transcript.sessionId, filePath: transcript.file, entries: rows, ...changes });

  it('requires exact owned session, supplementary role, and a parent chain to the Skill result', () => {
    const observed = (text: string, tools = [tool]) => qoderSkillBodyEvidence(text, tools, 'owned-skill', 'PRIVATE_BODY_NONCE', transcript);
    expect(observed(stream())).toEqual({ observed: true, pairedToolResult: false, transcriptSupplementary: true });
    expect(observed(stream({ session_id: 'foreign' })).observed).toBe(false);
    expect(observed(stream({ filePath: '/foreign/session.jsonl' })).observed).toBe(false);
    expect(observed(stream({}, entries.map(row => ({ ...row, sessionId: 'foreign' })))).observed).toBe(false);
    expect(observed(stream({}, [entries[0], { ...entries[1], isMeta: false }])).observed).toBe(false);
    expect(observed(stream({}, [entries[0], { ...entries[1], type: 'assistant' }])).observed).toBe(false);
    expect(observed(stream({}, [entries[0], { ...entries[1], parentUuid: 'missing' }])).observed).toBe(false);
    expect(observed(stream(), [{ ...tool, successful: false }]).observed).toBe(false);
    expect(observed(stream({}, [...entries, { ...entries[1], parentUuid: 'other' }])).observed).toBe(false);
    expect(observed(JSON.stringify({ type: 'user', message: { content: 'PRIVATE_BODY_NONCE' } })).observed).toBe(false);
    expect(observed('', [{ ...tool, content: 'PRIVATE_BODY_NONCE' }]).pairedToolResult).toBe(true);
  });

  it('registers the absent transcript before launch and removes its entire newly owned workspace artifacts', async () => {
    const { ctx, tx } = await context(); const tracker = await artifactCleanupTracker(ctx);
    const directory = tracker.ownedPaths.find(file => path.dirname(file) === path.join(ctx.home, '.qoder/projects'))!;
    const session = await prepareQoderTranscript(ctx, directory);
    expect(session?.beforeEntries).toBe(1);
    expect((await Bun.file(tx.journalPath).json()).generated).toContain(session!.file);
    await fs.writeFile(session!.file, 'PRIVATE_TRANSCRIPT');
    await fs.mkdir(path.join(directory, session!.sessionId));
    await fs.writeFile(path.join(directory, session!.sessionId, 'state.json'), '{}');
    await tracker(); expect((await tx.cleanup()).conflicts).toEqual([]);
    expect(await fs.access(directory).then(() => true, () => false)).toBe(false);
  });

  it('never opts a pre-existing workspace directory into transcript persistence or deletion', async () => {
    const { ctx, tx } = await context();
    const directory = qoderOwnedArtifactCandidates(ctx.home, ctx.work, ctx.runId).find(file => path.dirname(file) === path.join(ctx.home, '.qoder/projects'))!;
    await fs.mkdir(directory, { recursive: true }); await fs.writeFile(path.join(directory, 'keep.jsonl'), 'KEEP');
    const tracker = await artifactCleanupTracker(ctx);
    expect(tracker.ownedPaths).not.toContain(directory);
    expect(await prepareQoderTranscript(ctx, undefined)).toBeUndefined();
    await tracker(); expect((await tx.cleanup()).conflicts).toEqual([]);
    expect(await fs.readFile(path.join(directory, 'keep.jsonl'), 'utf8')).toBe('KEEP');
  });

  it('reads only stable regular owned-session transcript entries and rejects a symlink', async () => {
    const { ctx, tx } = await context(); const tracker = await artifactCleanupTracker(ctx);
    const directory = tracker.ownedPaths.find(file => path.dirname(file) === path.join(ctx.home, '.qoder/projects'))!;
    const session = (await prepareQoderTranscript(ctx, directory))!;
    const own = entries.map(entry => ({ ...entry, sessionId: session.sessionId }));
    await fs.writeFile(session.file, [...own, { sessionId: 'foreign', privateValue: 'FOREIGN' }].map(entry => JSON.stringify(entry)).join('\n'));
    const read = await readQoderTranscript(session);
    expect(read.summary).toEqual({ exists: true, stable: true, sessionRows: 2, supplementaryUsers: 1, parentLinks: 2 });
    expect(read.entries).toEqual(own);
    expect(qoderSkillBodyEvidence('', [tool], 'owned-skill', 'PRIVATE_BODY_NONCE', session, read.entries).observed).toBe(true);
    await fs.unlink(session.file);
    const foreign = path.join(ctx.root, 'foreign.jsonl'); await fs.writeFile(foreign, 'PRIVATE');
    await fs.symlink(foreign, session.file);
    expect((await readQoderTranscript(session)).summary.stable).toBe(false);
    await fs.unlink(session.file); expect((await tx.cleanup()).conflicts).toEqual([]);
    expect(await fs.readFile(foreign, 'utf8')).toBe('PRIVATE');
  });

  it('uses persisted mirror evidence in the base driver without retaining body text in checks', async () => {
    const { ctx, tx } = await context(); let transcriptFile = '', persistedSessions = 0;
    const native = ctx.skillName('qoder-skills-project-native');
    ctx.run = async (_exe, args) => {
      if (args.includes('skills') && args.includes('list')) return { ...success([]), stdout: native };
      expect(args).toContain('--session-id'); expect(args).not.toContain('--no-session-persistence');
      expect(args).toContain('--session-mirror'); expect(args).toContain('--replay-user-messages');
      persistedSessions++;
      const sessionId = args[args.indexOf('--session-id') + 1];
      const directory = qoderOwnedArtifactCandidates(ctx.home, ctx.work, ctx.runId).find(file => path.dirname(file) === path.join(ctx.home, '.qoder/projects'))!;
      transcriptFile = path.join(directory, `${sessionId}.jsonl`);
      const body = await fs.readFile(path.join(ctx.work, '.qoder/skills', native, 'SKILL.md'), 'utf8');
      const fixtures = (await fs.readFile(args[args.indexOf('--fake-responses') + 1], 'utf8')).trim().split('\n').map(line => JSON.parse(line));
      const steps = fixtures.filter(row => row.method === 'generateContentStream').map(row => row.response[0].candidates[0].content.parts[0].functionCall).filter(Boolean);
      const output: unknown[] = [], transcriptEntries: unknown[] = [];
      for (const [index, step] of steps.entries()) {
        const id = `call-${index}`, found = step.args.skill === native;
        const call = { type: 'assistant', uuid: id, sessionId, message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Skill', input: step.args }] } };
        const result = { type: 'user', uuid: `result-${index}`, parentUuid: id, sessionId, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: found ? `Launching skill: ${native}` : 'Unknown skill', is_error: !found }] } };
        output.push(call, result); transcriptEntries.push(call, result);
        if (found) transcriptEntries.push({ type: 'user', uuid: `body-${index}`, parentUuid: result.uuid, sessionId, isMeta: true, message: { role: 'user', content: body } });
      }
      await fs.writeFile(transcriptFile, transcriptEntries.map(entry => JSON.stringify(entry)).join('\n'));
      // This installed headless build may persist without emitting a mirror frame.
      output.push({ type: 'assistant', message: { content: 'AP_QODER_FAKE_DONE' } });
      return success(output);
    };
    const checks = await qoderDriver.run(ctx);
    expect(persistedSessions).toBe(1);
    expect(checks.find(c => c.family === 'skills' && c.source === 'native' && c.stage === 'context')).toMatchObject({ outcome: 'observed' });
    expect(checks.find(c => c.family === 'skills' && c.source === 'shared' && c.stage === 'context')).toMatchObject({ outcome: 'not-observed' });
    expect(JSON.stringify(checks)).not.toContain(ctx.marker('qoder-skills-project-native'));
    expect((await tx.cleanup()).conflicts).toEqual([]);
    expect(await fs.access(transcriptFile).then(() => true, () => false)).toBe(false);
  });
});
