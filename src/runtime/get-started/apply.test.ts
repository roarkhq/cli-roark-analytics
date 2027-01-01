import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { applyConfig } from './apply';
import { targetFor } from './target';

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();

/** The source `get-started` sends with the config module under `<root>/config`. */
const sentSource = async (root: string, create = 1): Promise<unknown> => {
  const data = { changes: [], summary: { create, update: 0, delete: 0, noop: 0, failed: 0 } };
  const sent: { source?: unknown }[] = [];
  const config = {
    diff: () => Promise.resolve({ data }),
    apply: (body: { source?: unknown }) => {
      sent.push(body);
      return Promise.resolve({ data });
    },
  };
  await applyConfig({
    client: { config } as never,
    prompter: {} as never,
    say: () => undefined,
    binaryName: 'roark',
    color: false,
    quiet: true,
    options: { yes: true },
    target: targetFor('ts', join(root, 'config')),
  });
  return sent[0]?.source;
};

describe('applyConfig, for a TypeScript config', () => {
  it('names no commit when a file above its folder was changed since', async () => {
    const root = mkdtempSync(join(tmpdir(), 'roark-start-'));
    mkdirSync(join(root, 'config'));
    writeFileSync(join(root, 'prompt.ts'), "export const prompt = 'Be brief.'\n");
    writeFileSync(
      join(root, 'config/roark.config.ts'),
      "import { prompt } from '../prompt'\nexport default [{ kind: 'agent', name: 'lobby', prompt }]\n",
    );
    git(root, 'init', '--quiet', '--initial-branch=main');
    git(root, 'remote', 'add', 'origin', 'https://github.com/acme/voice-agents.git');
    git(root, 'add', '.');
    git(root, 'commit', '--quiet', '--message', 'config');
    expect(await sentSource(root)).toMatchObject({ commitSha: git(root, 'rev-parse', 'HEAD') });
    // A second run finds nothing to change, and the files may be committed only since the first.
    expect(await sentSource(root, 0)).toMatchObject({ commitSha: git(root, 'rev-parse', 'HEAD') });

    writeFileSync(join(root, 'prompt.ts'), "export const prompt = 'Be kind.'\n");
    const source = await sentSource(root);
    expect(source).toMatchObject({ repository: 'acme/voice-agents' });
    expect(source).not.toHaveProperty('commitSha');
  });
});
