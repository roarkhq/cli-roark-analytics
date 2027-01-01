import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { EXIT } from '../errors';
import { run } from '../program';

/**
 * These run the real command tree against a server on localhost, so what they assert on is the
 * request body that went over the wire and the text a person reads back.
 */
const OPTIONS = {
  binaryName: 'roark',
  version: '0.0.0-test',
  description: 'test',
  commands: [],
  groups: {},
  completions: {},
};

const CHANGE = { configKey: 'agent/frontdesk', kind: 'agent', name: 'frontdesk', op: 'update' };
const PREVIEW = { changes: [CHANGE], summary: { create: 0, update: 1, delete: 0, noop: 0 } };

let server: Server;
let baseUrl: string;
let requests: { path: string; body: Record<string, unknown> }[];
/** The server's note on the applied agent, which is where it says what happened to a draft. */
let detail: string | undefined;
let noChanges: boolean;
/** The places Roark has that an apply does not move. Not in the answer of a server from before this. */
let keptSources: { repository: string; branch: string | null }[] | undefined;
/** The answer to an apply, when the server refuses it. */
let refusal: { status: number; message: string } | undefined;
let stdout: string;
let stderr: string;

beforeAll(async () => {
  server = createServer((request, response) => {
    let raw = '';
    request.on('data', (chunk) => (raw += String(chunk)));
    request.on('end', () => {
      const path = request.url ?? '';
      const body = JSON.parse(raw) as Record<string, unknown>;
      requests.push({ path, body });
      const isMoved = (body['source'] as { whenUnchanged?: string } | undefined)?.whenUnchanged === 'SAVE';
      const applied = {
        changes: [{ ...CHANGE, status: 'applied', id: 'agent-id', ...(detail ? { detail } : {}) }],
        summary: { ...PREVIEW.summary, failed: 0 },
        ...(keptSources && !isMoved ? { keptSources } : {}),
      };
      const previewed = noChanges ? { changes: [], summary: { ...PREVIEW.summary, update: 0 } } : PREVIEW;
      response.setHeader('content-type', 'application/json');
      if (path === '/v1/config/apply' && refusal) {
        response.statusCode = refusal.status;
        response.end(JSON.stringify({ message: refusal.message }));
        return;
      }
      response.end(JSON.stringify({ data: path === '/v1/config/apply' ? applied : previewed }));
    });
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((closed) => server.close(() => closed())));

beforeEach(() => {
  requests = [];
  detail = undefined;
  noChanges = false;
  keptSources = undefined;
  refusal = undefined;
  stdout = '';
  stderr = '';
  jest.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    stdout += String(chunk);
    return true;
  });
  jest.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    stderr += String(chunk);
    return true;
  });
});

afterEach(() => jest.restoreAllMocks());

const cli = (...args: string[]): Promise<number> =>
  run(OPTIONS, ['node', 'roark', 'config', ...args, '--base-url', baseUrl, '--token', 'test-token']);

const yamlDirectory = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'roark-config-'));
  writeFileSync(join(dir, 'frontdesk.yaml'), 'kind: agent\nname: frontdesk\nprompt: Be brief.\n');
  return dir;
};

const configModule = (saveAsDraft: boolean): string => {
  const file = join(mkdtempSync(join(tmpdir(), 'roark-config-')), 'roark.config.ts');
  writeFileSync(
    file,
    `export default { resources: [{ kind: 'agent', name: 'frontdesk' }], saveAsDraft: ${saveAsDraft} }\n`,
  );
  return file;
};

const saveAsDraftSent = () => requests.map(({ path, body }) => [path, body['saveAsDraft']]);

describe('config apply --save-as-draft', () => {
  it('reaches the body of the preview and of the apply, for a directory', async () => {
    expect(await cli('apply', yamlDirectory(), '--save-as-draft', '--yes')).toBe(EXIT.ok);
    expect(requests).toEqual(
      ['/v1/config/diff', '/v1/config/apply'].map((path) => ({
        path,
        body: {
          resources: [{ kind: 'agent', name: 'frontdesk', prompt: 'Be brief.' }],
          saveAsDraft: true,
        },
      })),
    );
  });

  it('reaches the body for a pre-built bundle, next to what the bundle says', async () => {
    await cli('apply', '--data', '{"resources":[],"prune":false}', '--save-as-draft', '--yes');
    expect(requests.at(-1)).toEqual({
      path: '/v1/config/apply',
      body: { resources: [], prune: false, saveAsDraft: true },
    });
  });

  it('reaches the body for a TypeScript config, over what the file says', async () => {
    await cli('apply', configModule(false), '--save-as-draft', '--yes');
    expect(saveAsDraftSent()).toEqual([
      ['/v1/config/diff', true],
      ['/v1/config/apply', true],
    ]);
  });

  it('keeps a TypeScript config that asks for drafts itself from going live', async () => {
    await cli('apply', configModule(true), '--yes');
    expect(requests.at(-1)?.body['saveAsDraft']).toBe(true);
  });

  it('leaves a pre-built bundle that asks for drafts itself as it is', async () => {
    await cli('apply', '--data', '{"resources":[],"saveAsDraft":true}', '--yes');
    expect(requests.at(-1)?.body).toEqual({ resources: [], saveAsDraft: true });
  });

  it('sends nothing about drafts when nobody asked', async () => {
    await cli('apply', yamlDirectory(), '--yes');
    expect(requests).toHaveLength(2);
    for (const { body } of requests) expect(body).not.toHaveProperty('saveAsDraft');
  });

  it('says in the confirmation that agents go to their drafts, and applies nothing unconfirmed', async () => {
    expect(await cli('apply', yamlDirectory(), '--save-as-draft', '--no-input')).toBe(EXIT.usage);
    expect(stderr).toContain('saved on their drafts, not made live. Apply 1 change(s)?');
    expect(requests.map(({ path }) => path)).toEqual(['/v1/config/diff']);

    stderr = '';
    await cli('apply', yamlDirectory(), '--no-input');
    expect(stderr).toContain('Apply 1 change(s)?');
    expect(stderr).not.toContain('drafts');
  });
});

describe('config diff --save-as-draft', () => {
  it('reaches the body', async () => {
    expect(await cli('diff', yamlDirectory(), '--save-as-draft')).toBe(EXIT.ok);
    expect(saveAsDraftSent()).toEqual([['/v1/config/diff', true]]);
  });
});

describe('config apply says where it ran', () => {
  const checkout = (): string => {
    const dir = yamlDirectory();
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
    git('init', '--quiet', '--initial-branch=main');
    git('remote', 'add', 'origin', 'https://someone:s3cret@github.com/acme/voice-agents.git');
    return dir;
  };
  const applyIn = async (folder: string, path: string): Promise<number> => {
    const cwd = process.cwd();
    process.chdir(folder);
    try {
      return await cli('apply', path, '--yes');
    } finally {
      process.chdir(cwd);
    }
  };
  const sourcesSent = () => requests.map(({ path, body }) => [path, body['source']]);
  const agents = [{ name: 'frontdesk', file: 'frontdesk.yaml' }];
  const variables = ['GITHUB_ACTIONS', 'GITHUB_REPOSITORY'].map((name) => [name, process.env[name]] as const);

  beforeEach(() => variables.forEach(([name]) => delete process.env[name]));
  afterEach(() =>
    variables.forEach(([name, value]) => {
      if (value !== undefined) process.env[name] = value;
    }),
  );

  it('in the apply, and not in the preview', async () => {
    expect(await cli('apply', checkout(), '--yes')).toBe(EXIT.ok);
    expect(sourcesSent()).toEqual([
      ['/v1/config/diff', undefined],
      [
        '/v1/config/apply',
        {
          repositoryHost: 'github.com',
          repository: 'acme/voice-agents',
          branch: 'main',
          origin: 'GIT',
          root: '',
          agents,
          whenUnchanged: 'KEEP',
        },
      ],
    ]);
  });

  it('with the config folder a person gives, from the folder they are in', async () => {
    const top = checkout();
    mkdirSync(join(top, 'config/roark'), { recursive: true });
    writeFileSync(join(top, 'config/roark/night.yaml'), 'kind: agent\nname: night\nprompt: Be quiet.\n');
    expect(await applyIn(join(top, 'config'), './roark')).toBe(EXIT.ok);
    expect(requests[1]?.body['source']).toMatchObject({
      root: 'config/roark',
      agents: [{ name: 'night', file: 'config/roark/night.yaml' }],
    });
  });

  it('nothing outside a repository, and the apply goes through', async () => {
    expect(await cli('apply', yamlDirectory(), '--yes')).toBe(EXIT.ok);
    expect(sourcesSent().map(([, source]) => source)).toEqual([undefined, undefined]);
  });

  it('for a TypeScript config, every agent in the one file, and one that holds no resource stays as it was', async () => {
    const file = configModule(false);
    const dir = dirname(file);
    execFileSync('git', ['init', '--quiet', '--initial-branch=main'], { cwd: dir, stdio: 'ignore' });
    mkdirSync(join(dir, 'scripts'));
    expect(await applyIn(join(dir, 'scripts'), '../roark.config.ts')).toBe(EXIT.ok);
    expect(requests[1]?.body['source']).toEqual({
      branch: 'main',
      origin: 'GIT',
      root: 'scripts',
      agents: [{ name: 'frontdesk', file: 'roark.config.ts' }],
      whenUnchanged: 'KEEP',
    });
    const odd = join(dir, 'odd.config.ts');
    writeFileSync(odd, 'export default [null]\n');
    expect(await cli('apply', odd, '--yes')).toBe(EXIT.ok);
    expect(requests[3]?.body['resources']).toEqual([null]);
  });

  it('with the repository a person names', async () => {
    expect(await cli('apply', checkout(), '--yes', '--repository', 'acme/agents')).toBe(EXIT.ok);
    expect(requests[1]?.body['source']).toMatchObject({
      repository: 'acme/agents',
      branch: 'main',
      root: '',
      agents,
    });
  });

  it('refuses a repository that is not owner/name before it sends anything', async () => {
    expect(await cli('apply', checkout(), '--yes', '--repository', 'https://a:s3cret@github.com/x/y')).toBe(
      EXIT.usage,
    );
    expect(requests).toEqual([]);
    expect(stderr).not.toContain('s3cret');
  });

  it('leaves a pre-built bundle as it is, unless a person names the repository', async () => {
    const bundle = { resources: [], source: { repository: 'acme/config', branch: 'main' } };
    expect(await cli('apply', '--data', JSON.stringify(bundle), '--yes')).toBe(EXIT.ok);
    expect(requests[1]?.body).toEqual(bundle);
    requests = [];
    expect(await cli('apply', '--data', JSON.stringify(bundle), '--yes', '--repository', 'acme/agents')).toBe(
      EXIT.ok,
    );
    expect(requests[1]?.body['source']).toEqual({
      repository: 'acme/agents',
      branch: 'main',
      whenUnchanged: 'SAVE',
    });
  });

  describe('when nothing changed', () => {
    beforeEach(() => (noChanges = true));

    // Without it Roark never learns where an unchanged agent is, or that its file was moved.
    it('too, for every agent and without pruning', async () => {
      const dir = checkout();
      mkdirSync(join(dir, 'night'));
      writeFileSync(join(dir, 'night/prompt.md'), 'Be quiet.\n');
      writeFileSync(
        join(dir, 'night/desk.yaml'),
        'kind: agent\nname: night\nprompt: file://night/prompt.md\n',
      );
      expect(await cli('apply', dir)).toBe(EXIT.ok);
      expect(sourcesSent()).toEqual([
        ['/v1/config/diff', undefined],
        [
          '/v1/config/apply',
          expect.objectContaining({
            repository: 'acme/voice-agents',
            branch: 'main',
            whenUnchanged: 'KEEP',
            agents: [
              ...agents,
              {
                name: 'night',
                file: 'night/desk.yaml',
                valueFiles: [{ at: 'prompt', file: 'night/prompt.md' }],
              },
            ],
          }),
        ],
      ]);
      expect(requests[1]?.body).toMatchObject({ prune: false, resources: requests[0]?.body['resources'] });
      expect(stderr).toBe('No changes; project already matches the config.\n');
    });

    it('and says which place Roark keeps when this is another one', async () => {
      keptSources = [{ repository: 'acme/agents', branch: 'main' }];
      const dir = checkout();
      expect(await cli('apply', dir)).toBe(EXIT.ok);
      expect(stderr).toBe(
        'No changes; project already matches the config.\n' +
          'Roark keeps acme/agents, branch main, as the place of this config. ' +
          'To change that, add --repository acme/voice-agents.\n',
      );
      stderr = '';
      keptSources = [
        { repository: 'acme/agents', branch: null },
        { repository: 'acme/night', branch: 'main' },
      ];
      await cli('apply', dir);
      expect(stderr).toContain(
        'Roark keeps acme/agents and acme/night, branch main, as the places of this config.',
      );
    });

    it('not in a diff, and nothing at all outside a repository', async () => {
      expect(await cli('diff', checkout())).toBe(EXIT.ok);
      expect(await cli('apply', yamlDirectory())).toBe(EXIT.ok);
      expect(requests.map(({ path }) => path)).toEqual(['/v1/config/diff', '/v1/config/diff']);
    });

    // A key that may only read passed such an apply before, and a build that runs it must not turn red.
    it('and says so without failing when Roark does not take it', async () => {
      refusal = { status: 403, message: 'This key does not have write permissions.' };
      expect(await cli('apply', checkout())).toBe(EXIT.ok);
      expect(stderr).toContain('No changes; project already matches the config.\n');
      expect(stderr).toContain('Roark could not save where this config is in your repository: ');
      expect(stderr).toContain('This key does not have write permissions.');
    });

    it('with the repository a person names, and fails when Roark does not take that one', async () => {
      const dir = checkout();
      expect(await cli('apply', dir, '--repository', 'acme/agents')).toBe(EXIT.ok);
      expect(requests.at(-1)).toMatchObject({
        path: '/v1/config/apply',
        body: { prune: false, source: { repository: 'acme/agents', branch: 'main', whenUnchanged: 'SAVE' } },
      });
      expect(stderr).toBe(
        'No changes; project already matches the config.\nThe place of this config is acme/agents, branch main.\n',
      );

      stderr = '';
      refusal = { status: 403, message: 'This key does not have write permissions.' };
      expect(await cli('apply', dir, '--repository', 'acme/agents')).toBe(EXIT.auth);
      expect(stderr).not.toContain('The place of this config');
    });

    // From a feature branch it took that branch and named only the repository, which had not changed.
    it.each([
      ['the branch', [{ repository: 'acme/agents', branch: 'dev' }], 'acme/agents, branch main (was dev)'],
      [
        'the repository',
        [{ repository: 'acme/old', branch: 'main' }],
        'acme/agents, branch main (was acme/old)',
      ],
      [
        'both',
        [{ repository: 'acme/old', branch: 'dev' }],
        'acme/agents, branch main (was acme/old, branch dev)',
      ],
      [
        'the places of two agents',
        [
          { repository: 'acme/agents', branch: 'dev' },
          { repository: 'acme/old', branch: null },
        ],
        'acme/agents, branch main (was dev and acme/old)',
      ],
    ])('and says what it was before, when it moves %s', async (_, before, line) => {
      keptSources = before;
      expect(await cli('apply', checkout(), '--repository', 'acme/agents')).toBe(EXIT.ok);
      expect(stderr).toContain(`\nThe place of this config is now ${line}.\n`);
    });

    // Without a branch Roark opens no pull request, so nobody may read this as the branch it had before.
    it('and says when no branch is known', async () => {
      expect(await cli('apply', yamlDirectory(), '--repository', 'acme/agents')).toBe(EXIT.ok);
      expect(stderr).toContain('\nThe place of this config is acme/agents, no branch known.\n');
    });
  });
});

describe('config apply result', () => {
  it.each([
    'published v9 (prompt). The draft in Roark now builds on it.',
    'published v9 (prompt). A draft in Roark changed the same settings (prompt); it was kept and needs review there.',
    'saved on the draft in Roark, not live (prompt)',
  ])('prints what happened to the draft: %s', async (note) => {
    detail = note;
    await cli('apply', yamlDirectory(), '--yes');
    expect(stdout).toContain(`  ~ agent/frontdesk (applied)\n      ${note}\n`);
  });

  it('keeps the note in --json', async () => {
    detail = 'published v9 (prompt)';
    await cli('apply', yamlDirectory(), '--yes', '--json');
    expect((JSON.parse(stdout) as { changes: { detail: string }[] }).changes[0]?.detail).toBe(detail);
  });

  it('prints a change the server had nothing to say about on one line', async () => {
    await cli('apply', yamlDirectory(), '--yes');
    expect(stdout).toBe('  ~ agent/frontdesk (applied)\n\n0 to create, 1 to update, 0 to delete, 0 failed\n');
  });
});
