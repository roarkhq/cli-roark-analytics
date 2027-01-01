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
      root: 'roark',
      agents: LOBBY_FILES,
      whenUnchanged: 'KEEP',
    });
  });

  it('names no commit while the config has changes that are not committed', async () => {
    const root = repository();
    writeFiles(root, { 'roark/prompts/lobby.md': 'Be kind.\n' });
    const source = await sourceOf(root);
    expect(source).not.toHaveProperty('commitSha');
    expect(source).toMatchObject({ repository: 'acme/voice-agents', branch: 'main' });
  });

  it('names no commit while a prompt file it loads is new to git', async () => {
    const root = repository();
    git(root, 'rm', '--quiet', '--cached', 'roark/prompts/lobby.md');
    git(root, 'commit', '--quiet', '--message', 'without the prompt');
    expect(await sourceOf(root)).not.toHaveProperty('commitSha');
  });

  it('names no commit while git ignores a file the config loads, and does for one it does not load', async () => {
    const root = repository();
    writeFiles(root, { '.gitignore': 'night.md\nnight.yaml\nout/\n', 'roark/out/notes.txt': 'built\n' });
    git(root, 'add', '.');
    git(root, 'commit', '--quiet', '--message', 'ignore');
    expect(await sourceOf(root)).toMatchObject({ commitSha: head(root) });

    writeFiles(root, {
      'roark/prompts/night.md': 'Be quiet.\n',
      'roark/agents/lobby.yaml': LOBBY.replace('lobby.md', 'night.md'),
    });
    git(root, 'commit', '--quiet', '--all', '--message', 'night prompt');
    expect(await sourceOf(root)).not.toHaveProperty('commitSha');

    writeFiles(root, { 'roark/agents/lobby.yaml': LOBBY, 'roark/night.yaml': 'kind: metric\nname: calm\n' });
    git(root, 'commit', '--quiet', '--all', '--message', 'back');
    expect(await sourceOf(root)).not.toHaveProperty('commitSha');
  });

  it('names no commit while the config loads a file from outside the repository', async () => {
    const root = repository();
    const elsewhere = join(scratch(), 'shared.md');
    writeFileSync(elsewhere, 'Be warm.\n');
    symlinkSync(elsewhere, join(root, 'roark/prompts/shared.md'));
    writeFiles(root, { 'roark/agents/lobby.yaml': LOBBY.replace('lobby.md', 'shared.md') });
    git(root, 'add', '.');
    git(root, 'commit', '--quiet', '--message', 'shared prompt');
    expect(await sourceOf(root)).not.toHaveProperty('commitSha');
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
    expect(await sourceOf(root, {}, 'acme/voice-agents')).toEqual({
      repository: 'acme/voice-agents',
      whenUnchanged: 'SAVE',
    });
  });

  it('may move the branch from the default one of the clone when nothing changed, and only from there', async () => {
    const root = repository();
    const may = async (named?: string) => (await sourceOf(root, {}, named))?.whenUnchanged;
    expect(await may()).toBe('KEEP');
    git(root, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
    expect(await may()).toBe('SAVE_BRANCH');
    expect(await sourceOf(root)).not.toHaveProperty('defaultBranch');
    git(root, 'switch', '--quiet', '--create', 'feature/main');
    expect(await may()).toBe('KEEP');
    expect(await may('acme/voice-agents')).toBe('SAVE');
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

  it('takes the repository a person names over the one git has, and then not its host', async () => {
    const named = await sourceOf(repository(), {}, 'acme/agents');
    expect(named).toMatchObject({ repository: 'acme/agents', branch: 'main' });
    expect(named).not.toHaveProperty('repositoryHost');
    expect(await sourceOf(repository(), {}, 'Acme/voice-agents')).toMatchObject({
      repositoryHost: 'github.com',
    });
  });

  it('still says the rest when a file is gone by now', async () => {
    const root = repository();
    const readFrom = join(root, 'roark');
    const agents = [{ name: 'lobby', file: join(readFrom, 'gone.yaml') }];
    expect(await configSourceOf({ readFrom, agents, env: {} })).toMatchObject({
      repository: 'acme/voice-agents',
      agents: [{ name: 'lobby' }],
    });
  });
});

describe('configSourceOf, the config folder', () => {
  const placeOf = async (readFrom: string) => {
    const { agents } = await readConfigDirectory(readFrom);
    return configSourceOf({ readFrom, agents, env: {} });
  };

  it('is empty when it is the top of the repository', async () => {
    const root = scratch();
    writeFiles(root, { 'agents/lobby.yaml': LOBBY, 'prompts/lobby.md': 'Be brief.\n' });
    git(root, 'init', '--quiet', '--initial-branch=main');
    expect(await placeOf(root)).toMatchObject({
      root: '',
      agents: [
        {
          name: 'lobby',
          file: 'agents/lobby.yaml',
          valueFiles: [{ at: 'prompt', file: 'prompts/lobby.md' }],
        },
      ],
    });
  });

  it('is named with every folder above it', async () => {
    const root = scratch();
    writeFiles(root, { 'apps/voice/roark/lobby.yaml': 'kind: agent\nname: lobby\nprompt: Be brief.\n' });
    git(root, 'init', '--quiet', '--initial-branch=main');
    expect(await placeOf(join(root, 'apps/voice/roark'))).toMatchObject({
      root: 'apps/voice/roark',
      agents: [{ name: 'lobby', file: 'apps/voice/roark/lobby.yaml' }],
    });
  });

  it('is where a link leads, as its files are', async () => {
    const root = repository();
    symlinkSync('roark', join(root, 'current'));
    expect(await placeOf(join(root, 'current'))).toMatchObject({ root: 'roark', agents: LOBBY_FILES });
  });

  it('is not named when a link leads out of the repository', async () => {
    const root = repository();
    const elsewhere = scratch();
    writeFiles(elsewhere, { 'lobby.yaml': 'kind: agent\nname: lobby\nprompt: Be brief.\n' });
    symlinkSync(elsewhere, join(root, 'shared'));
    expect(await placeOf(join(root, 'shared'))).toBeUndefined();
  });
});

describe('configSourceOf, for a TypeScript config', () => {
  const FILE = 'roark.config.ts';
  const moduleSource = (root: string) =>
    configSourceOf({
      readFrom: join(root, FILE),
      agents: [{ name: 'lobby', file: join(root, FILE) }],
      runFolder: root,
      env: {},
    });

  it('names the folder it runs in, which its paths are read from, and not the folder of the file', async () => {
    const root = repository();
    writeFiles(root, { 'config/roark.config.ts': 'export default []\n' });
    const ranIn = (runFolder: string) =>
      configSourceOf({ readFrom: join(root, 'config', FILE), agents: [], runFolder, env: {} });
    expect(await ranIn(root)).toMatchObject({ root: '' });
    expect(await ranIn(join(root, 'config'))).toMatchObject({ root: 'config' });
    const outside = await ranIn(scratch());
    expect(outside).toMatchObject({ origin: 'GIT' });
    expect(outside).not.toHaveProperty('root');
  });

  it('counts a change to a file it can import from a folder above it', async () => {
    const root = repository();
    writeFiles(root, { 'config/roark.config.ts': "import '../prompt'\n", 'prompt.ts': 'export {}\n' });
    git(root, 'add', '.');
    git(root, 'commit', '--quiet', '--message', 'module');
    const readFrom = join(root, 'config/roark.config.ts');
    expect(await configSourceOf({ readFrom, agents: [], env: {} })).toMatchObject({ commitSha: head(root) });
    writeFiles(root, { 'prompt.ts': 'export const prompt = 1\n' });
    expect(await configSourceOf({ readFrom, agents: [], env: {} })).not.toHaveProperty('commitSha');
  });

  it('counts a change to any file of the repository, but not files git does not know', async () => {
    const root = repository();
    writeFiles(root, { [FILE]: 'export default []\n' });
    expect(await moduleSource(root)).not.toHaveProperty('commitSha');
    git(root, 'add', '.');
    git(root, 'commit', '--quiet', '--message', 'module');
    writeFiles(root, { 'dist/out.js': '' });
    expect(await moduleSource(root)).toMatchObject({
      commitSha: head(root),
      root: '',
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
      root: 'roark',
      agents: LOBBY_FILES,
      whenUnchanged: 'KEEP',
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

  /** The variables of a run for a pull request, with the event GitHub started it with. */
  const pullRequest = (root: string, from: string, more: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => {
    const event = join(scratch(), 'event.json');
    writeFileSync(
      event,
      JSON.stringify({ pull_request: { head: { sha: head(root), repo: { full_name: from } } } }),
    );
    return run(root, {
      GITHUB_EVENT_NAME: 'pull_request',
      GITHUB_EVENT_PATH: event,
      GITHUB_HEAD_REF: 'shorter-greeting',
      GITHUB_REF_NAME: '7/merge',
      GITHUB_SHA: 'a'.repeat(40),
      ...more,
    });
  };

  it('names the commit of a pull request when its own last commit is checked out', async () => {
    const root = repository();
    expect(await sourceOf(root, pullRequest(root, 'Acme/voice-agents'))).toMatchObject({
      branch: 'shorter-greeting',
      commitSha: head(root),
      origin: 'GITHUB_ACTIONS',
    });
  });

  it('names no branch for a pull request from a fork, as the repository has none by that name', async () => {
    const root = repository();
    const source = await sourceOf(root, pullRequest(root, 'someone/voice-agents'));
    expect(source).toMatchObject({ repository: 'acme/voice-agents', commitSha: head(root) });
    expect(source).not.toHaveProperty('branch');
  });

  it('goes by git when a run for a pull request checked out another branch', async () => {
    const root = repository();
    const env = pullRequest(root, 'acme/voice-agents');
    git(root, 'commit', '--quiet', '--allow-empty', '--message', 'on main');
    expect(await sourceOf(root, env)).toMatchObject({
      branch: 'main',
      commitSha: head(root),
      origin: 'GIT',
    });
  });

  describe('what the run may move when nothing changed', () => {
    const inRunOn = async (branch: string, event: string, more: NodeJS.ProcessEnv = {}) => {
      const root = repository();
      const path = join(scratch(), 'event.json');
      writeFileSync(path, event);
      const env = run(root, { GITHUB_EVENT_PATH: path, GITHUB_REF_NAME: branch, ...more });
      return (await sourceOf(root, env))?.whenUnchanged;
    };
    const event = JSON.stringify({ repository: { default_branch: 'trunk' } });

    it('is the branch when it is the default one that GitHub names, and nothing on any other', async () => {
      expect(await inRunOn('trunk', event)).toBe('SAVE_BRANCH');
      expect(await inRunOn('main', event)).toBe('KEEP');
      const pullRequestRun = { GITHUB_HEAD_REF: 'shorter-greeting', GITHUB_REF_NAME: '7/merge' };
      expect(await inRunOn('trunk', event, pullRequestRun)).toBe('KEEP');
    });

    it('is nothing when GitHub does not name the default branch', async () => {
      expect(await inRunOn('main', '{}')).toBe('KEEP');
      expect(await inRunOn('main', 'not JSON')).toBe('KEEP');
      expect(await inRunOn('main', 'null')).toBe('KEEP');
    });
  });

  it('names the branch a pull request goes into when the run is on that one', async () => {
    const root = repository();
    const env = run(root, { GITHUB_EVENT_NAME: 'pull_request_target', GITHUB_HEAD_REF: 'shorter-greeting' });
    expect(await sourceOf(root, env)).toMatchObject({ branch: 'release', commitSha: head(root) });
  });

  it('takes the host of a server of their own', async () => {
    const root = repository('https://git.acme.example:8443/acme/voice-agents.git');
    expect(
      await sourceOf(root, run(root, { GITHUB_SERVER_URL: 'https://git.acme.example:8443' })),
    ).toMatchObject({
      repositoryHost: 'git.acme.example:8443',
    });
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

  it('says nothing of a config that is outside the workspace of the run', async () => {
    const outside = scratch();
    writeFiles(outside, { 'roark/agents/lobby.yaml': 'kind: agent\nname: lobby\nprompt: Be brief.\n' });
    expect(await sourceOf(outside, run(repository()))).toBeUndefined();
  });

  it('finds the files from the workspace when git does not answer', async () => {
    const root = scratch();
    writeFiles(root, { 'roark/agents/lobby.yaml': LOBBY, 'roark/prompts/lobby.md': 'Be brief.\n' });
    const env = run(repository(), { GITHUB_WORKSPACE: root });
    expect(await sourceOf(root, env)).toEqual({
      repositoryHost: 'github.com',
      repository: 'acme/voice-agents',
      branch: 'release',
      commitSha: env['GITHUB_SHA'],
      origin: 'GITHUB_ACTIONS',
      root: 'roark',
      agents: LOBBY_FILES,
      whenUnchanged: 'KEEP',
    });
  });
});
