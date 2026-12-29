import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { readConfigDirectory } from './config-bundle';
import { configSourceOf, readRepositoryOption, remoteOf } from './config-source';
import { UsageError } from './errors';

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();

const scratch = (): string => mkdtempSync(join(tmpdir(), 'roark-source-'));

const writeFiles = (root: string, files: Record<string, string>): void => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
};

const LOBBY = 'kind: agent\nname: lobby\nprompt: file://prompts/lobby.md\n';

/** A repository on `main` with a committed config under `roark/`. */
const repository = (remote = 'https://github.com/acme/voice-agents.git'): string => {
  const root = scratch();
  writeFiles(root, { 'roark/agents/lobby.yaml': LOBBY, 'roark/prompts/lobby.md': 'Be brief.\n' });
  git(root, 'init', '--quiet', '--initial-branch=main');
  git(root, 'remote', 'add', 'origin', remote);
  git(root, 'add', '.');
  git(root, 'commit', '--quiet', '--message', 'config');
  return root;
};

const head = (root: string): string => git(root, 'rev-parse', 'HEAD');

/** The source of an apply of `<root>/roark`, outside GitHub Actions unless `env` says otherwise. */
const sourceOf = async (root: string, env: NodeJS.ProcessEnv = {}, named?: string) => {
  const readFrom = join(root, 'roark');
  const { agents } = await readConfigDirectory(readFrom);
  return configSourceOf({ readFrom, agents, repository: named, env });
};

const LOBBY_FILES = [
  {
    name: 'lobby',
    file: 'roark/agents/lobby.yaml',
    valueFiles: [{ at: 'prompt', file: 'roark/prompts/lobby.md' }],
  },
];

describe('remoteOf', () => {
  const ACME = { repositoryHost: 'github.com', repository: 'acme/voice-agents' };

  it.each([
    ['https://github.com/acme/voice-agents.git', ACME],
    ['https://github.com/acme/voice-agents', ACME],
    ['git@github.com:acme/voice-agents.git', ACME],
    ['ssh://git@github.com:22/acme/voice-agents.git', ACME],
    [
      'https://gitlab.example.com:8443/team/voice/agents.git',
      { repositoryHost: 'gitlab.example.com:8443', repository: 'team/voice/agents' },
    ],
  ])('reads %s', (address, expected) => expect(remoteOf(address)).toEqual(expected));

  it.each([
    'https://someone:s3cret@github.com/acme/voice-agents.git',
    'https://s3cret@github.com/acme/voice-agents.git',
    'https://x-access-token:s3cret@github.com/acme/voice-agents.git?token=s3cret#s3cret',
    'someone:s3cret@github.com:acme/voice-agents.git',
  ])('keeps nothing of a sign-in', (address) => {
    expect(JSON.stringify(remoteOf(address))).not.toContain('s3cret');
    expect(JSON.stringify(remoteOf(address))).not.toContain('someone');
  });

  it('leaves out a host that is an alias from an ssh config', () => {
    expect(remoteOf('git@github.com-work:acme/voice-agents.git')).toEqual({
      repository: 'acme/voice-agents',
    });
    expect(remoteOf('work:acme/voice-agents')).toEqual({ repository: 'acme/voice-agents' });
  });

  it.each([
    '/Users/someone/code/agents',
    '../agents.git',
    'file:///srv/git/agents.git',
    'C:/code/agents',
    '',
  ])('says nothing for a remote that is a folder: %s', (address) => expect(remoteOf(address)).toEqual({}));
});

describe('readRepositoryOption', () => {
  it('takes owner/name', () => {
    expect(readRepositoryOption('acme/voice-agents')).toBe('acme/voice-agents');
    expect(readRepositoryOption(undefined)).toBeUndefined();
  });

  it.each(['agents', 'https://someone:s3cret@github.com/acme/agents', 'acme/voice agents', ''])(
    'refuses anything else without repeating it',
    (value) => {
      expect(() => readRepositoryOption(value)).toThrow(UsageError);
      expect(() => readRepositoryOption(value)).not.toThrow(/s3cret/);
    },
  );
});

describe('configSourceOf, by hand', () => {
  it('says the repository, branch and commit from git, and the files of each agent', async () => {
    const root = repository();
    expect(await sourceOf(root)).toEqual({
      repositoryHost: 'github.com',
      repository: 'acme/voice-agents',
      branch: 'main',
      commitSha: head(root),
      origin: 'GIT',
      agents: LOBBY_FILES,
    });
  });

  it('names no commit while the config has changes that are not committed', async () => {
    const root = repository();
    writeFiles(root, { 'roark/prompts/lobby.md': 'Be kind.\n' });
    const source = await sourceOf(root);
    expect(source).not.toHaveProperty('commitSha');
    expect(source).toMatchObject({ repository: 'acme/voice-agents', branch: 'main' });
  });

  it('names the commit while only something else in the repository changed', async () => {
    const root = repository();
    writeFiles(root, { 'README.md': 'Agents.\n' });
    expect(await sourceOf(root)).toMatchObject({ commitSha: head(root) });
  });

  it('leaves out the branch when none is checked out', async () => {
    const root = repository();
    git(root, 'checkout', '--quiet', '--detach');
    const source = await sourceOf(root);
    expect(source).not.toHaveProperty('branch');
    expect(source).toMatchObject({ commitSha: head(root) });
  });

  it('still says the branch and the files without a remote', async () => {
    const root = repository();
    git(root, 'remote', 'remove', 'origin');
    const source = await sourceOf(root);
    expect(source).not.toHaveProperty('repository');
    expect(source).toMatchObject({ branch: 'main', agents: LOBBY_FILES });
  });

  it('takes the only remote there is, and none of two that are both not origin', async () => {
    const root = repository();
    git(root, 'remote', 'rename', 'origin', 'upstream');
    expect(await sourceOf(root)).toMatchObject({ repository: 'acme/voice-agents' });
    git(root, 'remote', 'add', 'fork', 'https://github.com/someone/voice-agents.git');
    expect(await sourceOf(root)).not.toHaveProperty('repository');
  });

  it('sends no sign-in and no path of this computer', async () => {
    const root = repository('https://someone:s3cret@github.com/acme/voice-agents.git');
    const elsewhere = join(scratch(), 'shared.md');
    writeFileSync(elsewhere, 'Be warm.\n');
    symlinkSync(elsewhere, join(root, 'roark/prompts/shared.md'));
    writeFiles(root, {
      'roark/agents/night.yaml': 'kind: agent\nname: night\nprompt: file://prompts/shared.md\n',
    });
    const source = await sourceOf(root);
    expect(source?.agents).toEqual([...LOBBY_FILES, { name: 'night', file: 'roark/agents/night.yaml' }]);
    const sent = JSON.stringify(source);
    for (const secret of ['s3cret', 'someone', root, tmpdir()]) expect(sent).not.toContain(secret);
  });

  it('lists the agents of an organization config under their project', async () => {
    const root = repository();
    writeFiles(root, {
      'roark/agents/lobby.yaml': [
        'kind: project',
        'name: Front desk',
        'resources:',
        '  - kind: metric',
        '    name: politeness',
        '  - kind: agent',
        '    name: lobby',
        '    settings:',
        '      subAgents:',
        '        - key: main',
        '          systemPrompt: file://prompts/lobby.md',
        '',
      ].join('\n'),
    });
    expect((await sourceOf(root))?.agents).toEqual([
      {
        name: 'lobby',
        project: 'Front desk',
        file: 'roark/agents/lobby.yaml',
        valueFiles: [{ at: 'settings.subAgents.0.systemPrompt', file: 'roark/prompts/lobby.md' }],
      },
    ]);
  });

  it('says nothing outside a repository', async () => {
    const root = scratch();
    writeFiles(root, { 'roark/agents/lobby.yaml': 'kind: agent\nname: lobby\nprompt: Be brief.\n' });
    expect(await sourceOf(root)).toBeUndefined();
    expect(await sourceOf(root, {}, 'acme/voice-agents')).toEqual({ repository: 'acme/voice-agents' });
  });

  it('says nothing when git cannot be run, or the config is gone', async () => {
    const root = repository();
    const path = process.env['PATH'];
    process.env['PATH'] = '/nonexistent';
    try {
      expect(await sourceOf(root)).toBeUndefined();
    } finally {
      process.env['PATH'] = path;
    }
    expect(await configSourceOf({ readFrom: join(root, 'gone'), agents: [], env: {} })).toBeUndefined();
  });

  it('takes the repository a person names over the one git has', async () => {
    expect(await sourceOf(repository(), {}, 'acme/agents')).toMatchObject({
      repositoryHost: 'github.com',
      repository: 'acme/agents',
      branch: 'main',
    });
  });
});

describe('configSourceOf, for a TypeScript config', () => {
  const FILE = 'roark.config.ts';
  const moduleSource = (root: string) =>
    configSourceOf({
      readFrom: join(root, FILE),
      agents: [{ name: 'lobby', file: join(root, FILE) }],
      env: {},
    });

  it('counts a change to any file beside it, but not files git does not know', async () => {
    const root = repository();
    writeFiles(root, { [FILE]: 'export default []\n' });
    expect(await moduleSource(root)).not.toHaveProperty('commitSha');
    git(root, 'add', '.');
    git(root, 'commit', '--quiet', '--message', 'module');
    writeFiles(root, { 'dist/out.js': '' });
    expect(await moduleSource(root)).toMatchObject({
      commitSha: head(root),
      agents: [{ name: 'lobby', file: FILE }],
    });
    writeFiles(root, { 'roark/prompts/lobby.md': 'Be kind.\n' });
    expect(await moduleSource(root)).not.toHaveProperty('commitSha');
  });
});

describe('configSourceOf, in GitHub Actions', () => {
  const run = (root: string, more: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
    GITHUB_ACTIONS: 'true',
    GITHUB_SERVER_URL: 'https://github.com',
    GITHUB_REPOSITORY: 'acme/voice-agents',
    GITHUB_REF_TYPE: 'branch',
    GITHUB_REF_NAME: 'release',
    GITHUB_SHA: head(root),
    GITHUB_WORKSPACE: root,
    ...more,
  });

  it('takes the branch from the run, as the checkout is on none', async () => {
    const root = repository();
    git(root, 'checkout', '--quiet', '--detach');
    expect(await sourceOf(root, run(root))).toEqual({
      repositoryHost: 'github.com',
      repository: 'acme/voice-agents',
      branch: 'release',
      commitSha: head(root),
      origin: 'GITHUB_ACTIONS',
      agents: LOBBY_FILES,
    });
  });

  it('names the branch of a pull request, and not the merge commit GitHub made for the run', async () => {
    const root = repository();
    const source = await sourceOf(
      root,
      run(root, { GITHUB_HEAD_REF: 'shorter-greeting', GITHUB_REF_NAME: '7/merge' }),
    );
    expect(source).toMatchObject({ branch: 'shorter-greeting' });
    expect(source).not.toHaveProperty('commitSha');
  });

  it('names no branch for a tag', async () => {
    const root = repository();
    const source = await sourceOf(root, run(root, { GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: 'v1' }));
    expect(source).not.toHaveProperty('branch');
    expect(source).toMatchObject({ commitSha: head(root) });
  });

  it('goes by git when the run checked out another repository or another commit', async () => {
    const root = repository('https://github.com/acme/config.git');
    expect(await sourceOf(root, run(root))).toMatchObject({
      repository: 'acme/config',
      branch: 'main',
      origin: 'GIT',
    });
    const other = repository();
    expect(await sourceOf(other, run(other, { GITHUB_SHA: 'a'.repeat(40) }))).toMatchObject({
      branch: 'main',
      commitSha: head(other),
      origin: 'GIT',
    });
  });

  it('finds the files from the workspace when git does not answer', async () => {
    const root = scratch();
    writeFiles(root, { 'roark/agents/lobby.yaml': LOBBY, 'roark/prompts/lobby.md': 'Be brief.\n' });
    const env = { ...run(repository()), GITHUB_WORKSPACE: root };
    expect(await sourceOf(root, env)).toEqual({
      repositoryHost: 'github.com',
      repository: 'acme/voice-agents',
      branch: 'release',
      commitSha: env.GITHUB_SHA,
      origin: 'GITHUB_ACTIONS',
      agents: LOBBY_FILES,
    });
  });
});
