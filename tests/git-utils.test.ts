import { describe, expect, it } from 'bun:test';
import { parseSkillsShUrl } from '../src/util/git-utils.js';

describe('parseSkillsShUrl', () => {
  it('rewrites a link with a named skill to owner/repo + skill', () => {
    expect(parseSkillsShUrl('https://skills.sh/wheresryan22/anatomy/anatomy')).toEqual({
      source: 'wheresryan22/anatomy',
      skill: 'anatomy',
    });
  });

  it('rewrites a bare repo link to owner/repo with no skill', () => {
    expect(parseSkillsShUrl('https://skills.sh/vercel-labs/agent-skills')).toEqual({
      source: 'vercel-labs/agent-skills',
    });
  });

  it('ignores trailing slashes', () => {
    expect(parseSkillsShUrl('https://skills.sh/owner/repo/')).toEqual({ source: 'owner/repo' });
  });

  it('returns null for a github URL', () => {
    expect(parseSkillsShUrl('https://github.com/owner/repo')).toBeNull();
  });

  it('returns null for a bare owner/repo shorthand', () => {
    expect(parseSkillsShUrl('owner/repo')).toBeNull();
  });

  it('returns null when only the owner segment is present', () => {
    expect(parseSkillsShUrl('https://skills.sh/owner')).toBeNull();
  });

  it('returns null for a non-URL input', () => {
    expect(parseSkillsShUrl('not a url')).toBeNull();
  });
});
