import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
// @ts-expect-error Plain JavaScript shared with `npm run validate:manifest`.
import { checkManifest } from '../scripts/manifest-checks.mjs';
import * as entry from '../src/index';
import { listRepoFiles } from './support/repoFiles';

const read = (file: string): string => readFileSync(file, 'utf8');
const manifest = parse(read('manifest.yml'));

describe('manifest', () => {
  it('passes the CLI validators, the published schema and the app.rovo limits', async () => {
    const result = await checkManifest();
    expect(result.cli).toEqual([]);
    expect(result.schema).toEqual([]);
    expect(result.rovo).toEqual([]);
  });

  it('app.rovo is the only thing the published schema rejects', async () => {
    const { schemaUnmodified } = await checkManifest();
    expect(schemaUnmodified.filter((message: string) => !message.includes("additional property 'rovo'"))).toEqual([]);
  });

  it('asks for Jira only, with no egress, licensing or LLM', () => {
    expect(manifest.permissions).toEqual({
      scopes: ['storage:app', 'read:jira-work', 'write:jira-work'],
    });
    expect(manifest.app.licensing).toBeUndefined();
    expect(Object.keys(manifest.modules).sort()).toEqual(['action', 'function', 'jira:globalPage', 'rovo:agent', 'rovo:mcp', 'rovo:skill']);
    expect(manifest.app.runtime).toEqual({ name: 'nodejs24.x', architecture: 'arm64', memoryMB: 512 });
  });

  it('gives the agent, the skill and the MCP server the same single read-only action', () => {
    const { action, 'rovo:agent': [agent], 'rovo:skill': [skill], 'rovo:mcp': [mcp], 'jira:globalPage': [page] } = manifest.modules;
    expect(action).toHaveLength(1);
    expect(action[0]).toMatchObject({ key: 'preview-retest', actionVerb: 'GET' });
    expect(action[0].description.length).toBeLessThanOrEqual(255);
    expect(agent.actions).toEqual(['preview-retest']);
    expect(skill.dependencies.tools).toEqual(['preview-retest']);
    expect(mcp.tools).toEqual(['preview-retest']);
    expect(page).toMatchObject({ render: 'native', resource: 'main' });
    expect(agent.name.length).toBeLessThanOrEqual(30);
    for (const starter of agent.conversationStarters) expect(starter.length).toBeLessThanOrEqual(85);
  });

  it('points every function at an export that exists', () => {
    for (const { handler } of manifest.modules.function) {
      expect(entry[handler.replace('index.', '') as keyof typeof entry]).toBeTypeOf('function');
    }
  });

  it('the page opens the agent by the key and name in the manifest', () => {
    const page = read('src/frontend/index.jsx');
    const [agent] = manifest.modules['rovo:agent'];
    expect(page).toContain(`agentKey: '${agent.key}'`);
    expect(page).toContain(`agentName: '${agent.name}'`);
  });
});

describe('skill', () => {
  it('has valid frontmatter and covers every reason code', () => {
    const [, frontmatter = '', body = ''] = read('skills/retest-review/SKILL.md').split(/^---$/m);
    const meta = parse(frontmatter);
    expect(meta.name).toBe('retest-review');
    expect(meta.description.length).toBeGreaterThanOrEqual(50);
    expect(meta.description.length).toBeLessThanOrEqual(1024);
    expect(meta['allowed-tools']).toBe('preview-retest');
    expect(meta.license).toBe('MIT');
    const codes = read('src/engine/types.ts').match(/ReasonCode =([^;]+);/)![1]!.match(/[A-Z_]{5,}/g)!;
    expect(codes).toHaveLength(9);
    for (const code of codes) expect(body).toContain(code);
  });
});

describe('publication', () => {
  it('names the same license everywhere', () => {
    expect(read('LICENSE')).toMatch(/^MIT License\n\nCopyright \(c\) 2026 Yuto Aoki\n/);
    expect(JSON.parse(read('package.json')).license).toBe('MIT');
    expect(JSON.parse(read('package-lock.json')).packages[''].license).toBe('MIT');
  });

  it('JUDGES.md gives the MCP address of this app', () => {
    const id = manifest.app.id.split('/').at(-1);
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(read('JUDGES.md')).toContain(`https://mcp.atlassian.com/forge/${id}`);
  });
});

describe('portability', () => {
  it('contains no site address and no custom field id in any file', () => {
    // Built from parts so that this file does not match itself.
    const forbidden = [['atlassian', 'net'].join('.'), ['customfield', ''].join('_')];
    const files = listRepoFiles();
    expect(files).toContain('manifest.yml');
    const hits = files.filter((file) => forbidden.some((text) => read(file).includes(text)));
    expect(hits).toEqual([]);
  });

  it.each(['no Git data', 'Git data that cannot be read'])('lists the files of a ZIP download with %s', (state) => {
    const root = mkdtempSync(join(tmpdir(), 'retest-map-'));
    try {
      for (const folder of ['src/engine', 'node_modules/x', 'dist']) mkdirSync(join(root, folder), { recursive: true });
      for (const file of ['manifest.yml', 'src/engine/a.ts', 'node_modules/x/b.js', 'dist/c.js']) writeFileSync(join(root, file), '');
      if (state !== 'no Git data') writeFileSync(join(root, '.git'), 'gitdir: nowhere');
      expect(listRepoFiles(root).sort()).toEqual(['manifest.yml', join('src', 'engine', 'a.ts')]);
    } finally {
      rmSync(root, { recursive: true });
    }
  });
});
