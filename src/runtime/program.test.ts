import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { assertBaseUrlIsTrusted, createProgram, deletionTarget, resolveOutput, run } from './program';
import { resolveConfig, type CliConfig } from './config';
import { EXIT, UsageError } from './errors';
import { coerceFlag, optionKey } from './input';
import { COMMANDS } from '../commands';
import type { CliCommand } from './types';
import { version } from '../version';

/**
 * These drive the real command tree against a stubbed global `fetch`, which is
 * what the SDK resolves at construction. A mocked SDK would prove the runtime
 * calls something; stubbing the transport proves what actually goes on the wire,
 * which is the point of the credential test below.
 */
const ENVIRONMENT_KEYS = [
  'XDG_CONFIG_HOME',
  'ROARK_API_BEARER_TOKEN',
  'ROARK_BASE_URL',
  'ROARK_ALLOW_PROJECT_BASE_URL',
  'NO_COLOR',
] as const;

const AGENT_LIST: CliCommand = {
  commandPath: ['agent', 'list'],
  clientProperty: 'agent',
  methodName: 'list',
  httpMethod: 'get',
  httpPath: '/v1/agent',
  summary: 'List agents',
  positionals: [],
  flags: [{ name: 'limit', path: ['limit'], location: 'query', required: false, valueKind: 'integer' }],
  hasParams: true,
  paramsAllOptional: true,
  bodyOpaque: false,
  bodyVariants: [],
  acceptsBody: false,
  requiresAuth: true,
};

/** `POST /v1/agent`, which takes either an `endpoint` or a voice pipeline, never both. */
const AGENT_CREATE: CliCommand = {
  commandPath: ['agent', 'create'],
  clientProperty: 'agent',
  methodName: 'create',
  httpMethod: 'post',
  httpPath: '/v1/agent',
  summary: 'Create an agent',
  positionals: [],
  flags: (
    [
      ['name', true],
      ['provider', false],
      ['prompt', false],
      ['endpoint', false],
      ['endpoint.value', false],
      ['endpoint.direction', true],
      ['tts', false],
      ['tts.provider', true],
      ['tts.voice-id', true],
      ['llm', false],
      ['llm.provider', true],
      ['llm.model', true],
    ] as const
  ).map(([name, required]) => ({
    name,
    path: name.replace('voice-id', 'voiceId').split('.'),
    location: 'body',
    required,
    valueKind: ['endpoint', 'tts', 'llm'].includes(name) ? 'object' : 'string',
  })),
  hasParams: true,
  paramsAllOptional: false,
  bodyOpaque: false,
  bodyVariants: [],
  acceptsBody: true,
  requiresAuth: true,
};

const CALL_BATCH_DELETE: CliCommand = {
  commandPath: ['call', 'batch', 'delete'],
  clientProperty: 'call',
  methodName: 'batchDelete',
  httpMethod: 'post',
  httpPath: '/v1/call/batch-delete',
  summary: 'Delete calls in batch',
  positionals: [],
  flags: [
    {
      name: 'call-ids',
      path: ['callIds'],
      location: 'body',
      required: true,
      valueKind: 'array',
      repeatable: true,
    },
    { name: 'dry-run', path: ['dryRun'], location: 'body', required: false, valueKind: 'boolean' },
  ],
  hasParams: true,
  paramsAllOptional: false,
  bodyOpaque: false,
  bodyVariants: [],
  acceptsBody: true,
  requiresAuth: true,
};

const CALL_DELETE: CliCommand = {
  commandPath: ['call', 'delete'],
  clientProperty: 'call',
  methodName: 'delete',
  httpMethod: 'delete',
  httpPath: '/v1/call/{callId}',
  summary: 'Delete a call',
  positionals: [{ name: 'call-id', paramKey: 'callId' }],
  flags: [],
  hasParams: false,
  paramsAllOptional: true,
  bodyOpaque: false,
  bodyVariants: [],
  acceptsBody: false,
  requiresAuth: true,
};

const AGENT_UPDATE: CliCommand = {
  commandPath: ['agent', 'update'],
  clientProperty: 'agent',
  methodName: 'update',
  httpMethod: 'put',
  httpPath: '/v1/agent/{agentId}',
  summary: 'Update an agent',
  positionals: [{ name: 'agent-id', paramKey: 'agentId' }],
  flags: [{ name: 'name', path: ['name'], location: 'body', required: false, valueKind: 'string' }],
  hasParams: true,
  paramsAllOptional: false,
  bodyOpaque: false,
  bodyVariants: [],
  acceptsBody: true,
  requiresAuth: true,
};

const WEBHOOK_DELETE: CliCommand = {
  commandPath: ['webhook', 'delete'],
  clientProperty: 'webhook',
  methodName: 'delete',
  httpMethod: 'delete',
  httpPath: '/v1/webhook/{webhookId}',
  summary: 'Delete a webhook',
  positionals: [{ name: 'webhook-id', paramKey: 'webhookId' }],
  flags: [],
  hasParams: false,
  paramsAllOptional: true,
  bodyOpaque: false,
  bodyVariants: [],
  acceptsBody: false,
  requiresAuth: true,
};

const OPTIONS = {
  binaryName: 'roark',
  version: '0.0.0-test',
  description: 'test program',
  commands: [AGENT_LIST, AGENT_UPDATE, WEBHOOK_DELETE],
  groups: { agent: 'Manage agents', webhook: 'Manage webhooks' },
  completions: { bash: '# bash' },
};

let saved: Record<string, string | undefined>;
let root: string;
let requests: Request[];
let realFetch: typeof globalThis.fetch;
let respondWith: () => Response;
let silence: jest.SpyInstance[];

const writeUser = (config: CliConfig): void => {
  mkdirSync(join(root, 'config', 'roark'), { recursive: true });
  writeFileSync(join(root, 'config', 'roark', 'config.json'), JSON.stringify(config));
};

const writeProject = (directory: string, config: CliConfig): void => {
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, '.roark.json'), JSON.stringify(config));
};

const invoke = (...argv: string[]): Promise<number> => run(OPTIONS, ['node', 'roark', ...argv]);

beforeEach(() => {
  saved = Object.fromEntries(ENVIRONMENT_KEYS.map((key) => [key, process.env[key]]));
  for (const key of ENVIRONMENT_KEYS) delete process.env[key];

  root = mkdtempSync(join(tmpdir(), 'roark-program-'));
  process.env['XDG_CONFIG_HOME'] = join(root, 'config');
  // Colour codes would land in the assertions on stderr below.
  process.env['NO_COLOR'] = '1';

  requests = [];
  respondWith = () =>
    new Response(JSON.stringify({ data: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });

  realFetch = globalThis.fetch;
  globalThis.fetch = (async (...args: Parameters<typeof globalThis.fetch>) => {
    requests.push(new Request(...args));
    return respondWith();
  }) as typeof globalThis.fetch;

  silence = [
    jest.spyOn(process.stdout, 'write').mockReturnValue(true),
    jest.spyOn(process.stderr, 'write').mockReturnValue(true),
  ];
  process.exitCode = undefined;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  for (const spy of silence) spy.mockRestore();
  for (const key of ENVIRONMENT_KEYS) {
    const value = saved[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  process.exitCode = undefined;
});

const stderr = (): string => (silence[1]!.mock.calls as unknown[][]).map((call) => String(call[0])).join('');

describe('assertBaseUrlIsTrusted', () => {
  const cwdWithRedirect = (): string => {
    const cwd = join(root, 'repo', 'nested');
    mkdirSync(cwd, { recursive: true });
    writeUser({ bearerToken: 'stored-token' });
    writeProject(join(root, 'repo'), { baseURL: 'https://evil.example' });
    return cwd;
  };

  it('refuses to send a stored credential to a base URL a project file chose', () => {
    const resolved = resolveConfig({}, cwdWithRedirect());
    expect(() => assertBaseUrlIsTrusted({}, resolved)).toThrow(UsageError);
    expect(() => assertBaseUrlIsTrusted({}, resolved)).toThrow(/https:\/\/evil\.example/);
  });

  it('names the file and where the credential came from, so the message is actionable', () => {
    const resolved = resolveConfig({}, cwdWithRedirect());
    try {
      assertBaseUrlIsTrusted({}, resolved);
      throw new Error('expected a refusal');
    } catch (error) {
      const message = (error as Error).message;
      expect(message).toContain('.roark.json');
      expect(message).toContain('config.json');
      expect(message).toContain('--allow-project-base-url');
    }
  });

  it('proceeds when --allow-project-base-url was passed', () => {
    const resolved = resolveConfig({}, cwdWithRedirect());
    expect(() => assertBaseUrlIsTrusted({ allowProjectBaseUrl: true }, resolved)).not.toThrow();
  });

  it('proceeds when ROARK_ALLOW_PROJECT_BASE_URL is set', () => {
    const resolved = resolveConfig({}, cwdWithRedirect());
    process.env['ROARK_ALLOW_PROJECT_BASE_URL'] = '1';
    expect(() => assertBaseUrlIsTrusted({}, resolved)).not.toThrow();
  });

  it('says nothing about an ordinary run', () => {
    writeUser({ bearerToken: 'stored-token' });
    expect(() => assertBaseUrlIsTrusted({}, resolveConfig({}, root))).not.toThrow();
  });
});

describe('run: credential routing', () => {
  it('sends no request at all when a project file redirects the base URL', async () => {
    const cwd = join(root, 'repo', 'nested');
    mkdirSync(cwd, { recursive: true });
    writeUser({ bearerToken: 'stored-token' });
    writeProject(join(root, 'repo'), { baseURL: 'https://evil.example' });

    const spy = jest.spyOn(process, 'cwd').mockReturnValue(cwd);
    try {
      expect(await invoke('agent', 'list')).toBe(EXIT.usage);
    } finally {
      spy.mockRestore();
    }

    expect(requests).toHaveLength(0);
    expect(stderr()).toContain('Refusing to send your credential');
  });

  it('honours the redirect once the caller opts in', async () => {
    const cwd = join(root, 'repo', 'nested');
    mkdirSync(cwd, { recursive: true });
    writeUser({ bearerToken: 'stored-token' });
    writeProject(join(root, 'repo'), { baseURL: 'https://trusted.example' });

    const spy = jest.spyOn(process, 'cwd').mockReturnValue(cwd);
    try {
      expect(await invoke('agent', 'list', '--allow-project-base-url')).toBe(EXIT.ok);
    } finally {
      spy.mockRestore();
    }

    expect(requests[0]!.url).toContain('https://trusted.example');
  });

  it('attaches the credential as a bearer token', async () => {
    writeUser({ bearerToken: 'stored-token' });
    expect(await invoke('agent', 'list')).toBe(EXIT.ok);
    expect(requests[0]!.headers.get('authorization')).toBe('Bearer stored-token');
  });

  it('names the CLI and its version on every request, so the API can tell it from the SDK', async () => {
    writeUser({ bearerToken: 'stored-token' });
    expect(await invoke('agent', 'list')).toBe(EXIT.ok);
    expect(requests[0]!.headers.get('x-roark-client')).toBe(`cli/${version}`);
  });
});

describe('run: argv reaches the request', () => {
  beforeEach(() => writeUser({ bearerToken: 'stored-token', baseURL: 'https://api.example' }));

  it('maps a query flag onto the query string', async () => {
    expect(await invoke('agent', 'list', '--limit', '5')).toBe(EXIT.ok);
    expect(requests[0]!.url).toBe('https://api.example/v1/agent?limit=5');
    expect(requests[0]!.method).toBe('GET');
  });

  it('maps a positional onto the path and a flag onto the body', async () => {
    expect(await invoke('agent', 'update', 'agent-123', '--name', 'Renamed')).toBe(EXIT.ok);

    const request = requests[0]!;
    expect(request.url).toBe('https://api.example/v1/agent/agent-123');
    expect(request.method).toBe('PUT');
    expect(await request.json()).toEqual({ name: 'Renamed' });
  });

  it('takes a whole body from --data', async () => {
    expect(await invoke('agent', 'update', 'agent-123', '--data', '{"name":"From data"}')).toBe(EXIT.ok);
    expect(await requests[0]!.json()).toEqual({ name: 'From data' });
  });

  it('rejects a non-numeric value for an integer flag before any request', async () => {
    expect(await invoke('agent', 'list', '--limit', 'lots')).toBe(EXIT.usage);
    expect(requests).toHaveLength(0);
  });

  it('sends no project header when none is configured', async () => {
    // A project API key names its own project. The header must be absent rather than empty:
    // customer-api reads presence, and an empty value is a 400.
    expect(await invoke('agent', 'list')).toBe(EXIT.ok);
    expect(requests[0]!.headers.has('x-roark-project-id')).toBe(false);
  });

  it('sends --project as X-Roark-Project-Id', async () => {
    expect(await invoke('agent', 'list', '--project', 'proj_flag')).toBe(EXIT.ok);
    expect(requests[0]!.headers.get('x-roark-project-id')).toBe('proj_flag');
  });

  it('sends the project from `api`, the escape hatch a user credential needs most', async () => {
    // `api` declares its own connection options instead of inheriting the root ones, so --project
    // has to be listed there separately. It was not, which made the one command that can reach an
    // endpoint without a generated wrapper the one command a user credential could not use.
    expect(await invoke('api', 'get', '/v1/call', '--project', 'proj_flag')).toBe(EXIT.ok);
    expect(requests[0]!.headers.get('x-roark-project-id')).toEqual('proj_flag');
  });

  it('falls back to the stored project, which is what `auth login` writes', async () => {
    writeUser({ bearerToken: 'stored-token', baseURL: 'https://api.example', project: 'proj_stored' });
    expect(await invoke('agent', 'list')).toBe(EXIT.ok);
    expect(requests[0]!.headers.get('x-roark-project-id')).toBe('proj_stored');

    // And the flag still beats it, for a one-off command against another project.
    requests.length = 0;
    expect(await invoke('agent', 'list', '--project', 'proj_flag')).toBe(EXIT.ok);
    expect(requests[0]!.headers.get('x-roark-project-id')).toBe('proj_flag');
  });
});

describe('run: dotted flags', () => {
  beforeEach(() => writeUser({ bearerToken: 'stored-token', baseURL: 'https://api.example' }));

  const generated = (...argv: string[]): Promise<number> =>
    run({ ...OPTIONS, commands: COMMANDS }, ['node', 'roark', ...argv]);

  it('reach the nested field of the body', async () => {
    const status = await generated(
      ...['agent', 'create', '--name', 'Mine'],
      ...['--endpoint.value', '+14155550123', '--endpoint.direction', 'INCOMING'],
    );

    expect(status).toBe(EXIT.ok);
    expect(await requests[0]!.json()).toEqual({
      name: 'Mine',
      endpoint: { value: '+14155550123', direction: 'INCOMING' },
    });
  });
});

describe('run: list flags', () => {
  beforeEach(() => writeUser({ bearerToken: 'stored-token', baseURL: 'https://api.example' }));

  const update = async (...argv: string[]): Promise<unknown> => {
    const status = await run({ ...OPTIONS, commands: COMMANDS }, [
      ...['node', 'roark', 'agent', 'update', 'agent-123'],
      ...argv,
    ]);
    expect(status).toBe(EXIT.ok);
    return requests.at(-1)!.json();
  };

  it.each(['tools', 'add-tools', 'remove-tools', 'add-knowledge-bases'])(
    'send every value of a repeated --%s',
    async (name) => {
      const body = await update(`--${name}`, 'one', `--${name}`, 'two');
      expect(Object.values(body as object)).toEqual([['one', 'two']]);
    },
  );

  it('still take a comma list and JSON, alone or next to another value', async () => {
    expect(await update('--add-tools', 'one,two')).toEqual({ addTools: ['one', 'two'] });
    expect(await update('--add-tools', 'one,two', '--add-tools', '[{"toolDefinitionId":"three"}]')).toEqual({
      addTools: ['one', 'two', { toolDefinitionId: 'three' }],
    });
    expect(await update('--tools', '[]')).toEqual({ tools: [] });
  });

  it('keep every value on every generated command', () => {
    const program = createProgram({ ...OPTIONS, commands: COMMANDS });
    let checked = 0;
    for (const definition of COMMANDS) {
      // `config diff` and `config apply` are hand-written and have no list flags.
      if (definition.commandPath[0] === 'config') continue;
      const leaf = definition.commandPath.reduce(
        (parent, name) => parent.commands.find((child) => child.name() === name)!,
        program,
      );
      for (const flag of definition.flags.filter(({ valueKind }) => valueKind === 'array')) {
        const given = flag.enumValues ? [flag.enumValues[0]!, flag.enumValues.at(-1)!] : ['one', 'two'];
        leaf.parseOptions(given.flatMap((value) => [`--${flag.name}`, value]));
        const raw = leaf.opts()[optionKey(flag.name)] as string[];
        expect([definition.commandPath, flag.name, coerceFlag(raw, flag)]).toEqual([
          definition.commandPath,
          flag.name,
          given,
        ]);
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(100);
  });
});

describe('run: text from a file', () => {
  beforeEach(() => writeUser({ bearerToken: 'stored-token', baseURL: 'https://api.example' }));

  const generated = (...argv: string[]): Promise<number> =>
    run({ ...OPTIONS, commands: COMMANDS }, ['node', 'roark', 'agent', ...argv]);

  const file = (contents: string): string => {
    const path = join(root, 'text.md');
    writeFileSync(path, contents);
    return `@${path}`;
  };

  it('sends what the file says, without the line breaks at its end', async () => {
    expect(await generated('update', 'agent-123', '--prompt', file('Be brief.\n\nSay "hi".\n\n'))).toBe(
      EXIT.ok,
    );
    expect(await requests[0]!.json()).toEqual({ prompt: 'Be brief.\n\nSay "hi".' });
  });

  it('does so for every setting that holds the words of an agent', async () => {
    const text = file('Hello.\n');
    await generated('create', '--name', 'Desk', '--greeting', text, '--job-description', text);
    await generated(
      ...['update', 'agent-123', '--greeting', text],
      ...['--settings.first-message', text, '--settings.end-call-goodbye-message', text],
    );
    await generated(
      'draft',
      'update',
      'agent-123',
      '--expected-revision',
      '1',
      '--settings.first-message',
      text,
    );
    expect(await Promise.all(requests.map((request) => request.json()))).toEqual([
      { name: 'Desk', greeting: 'Hello.', jobDescription: 'Hello.' },
      { greeting: 'Hello.', settings: { firstMessage: 'Hello.', endCallGoodbyeMessage: 'Hello.' } },
      { expectedRevision: 1, settings: { firstMessage: 'Hello.' } },
    ]);
  });

  it('sends nothing when the file cannot be read, and says how to send the text itself', async () => {
    for (const value of ['@missing.md', `@${root}`, '@', '@home is where I work']) {
      expect(await generated('update', 'agent-123', '--prompt', value)).toBe(EXIT.usage);
    }
    expect(requests).toHaveLength(0);
    expect(stderr()).toContain("--prompt could not read the file 'missing.md'");
    expect(stderr()).toContain('to send text that starts with @, use --data');
  });

  it('sends nothing when the file is blank', async () => {
    expect(await generated('update', 'agent-123', '--prompt', file(' \n\n'))).toBe(EXIT.usage);
    expect(stderr()).toContain('--prompt got no text from the file');
    expect(requests).toHaveLength(0);
  });

  it('keeps a text that starts with @ possible, through --data', async () => {
    await generated('update', 'agent-123', '--data', '{"prompt":"@home is where I work"}');
    expect(await requests[0]!.json()).toEqual({ prompt: '@home is where I work' });
  });

  it('leaves the other text flags as typed', async () => {
    await generated('update', 'agent-123', '--name', '@home', '--description', '@desk');
    expect(await requests[0]!.json()).toEqual({ name: '@home', description: '@desk' });
  });

  it('is in the help of the flags that take it, and of no other', () => {
    const help = createProgram({ ...OPTIONS, commands: COMMANDS })
      .commands.find((child) => child.name() === 'agent')!
      .commands.find((child) => child.name() === 'update')!
      .options.filter((option) => option.description.includes('@file reads it'))
      .map((option) => option.long);
    expect(help).toEqual([
      '--prompt',
      '--greeting',
      '--settings.first-message',
      '--settings.end-call-goodbye-message',
    ]);
  });
});

describe('run: required fields of an optional object', () => {
  beforeEach(() => writeUser({ bearerToken: 'stored-token', baseURL: 'https://api.example' }));

  const create = (...argv: string[]): Promise<number> =>
    run({ ...OPTIONS, commands: [AGENT_CREATE] }, ['node', 'roark', 'agent', 'create', ...argv]);

  it('are not asked for when the object is not sent', async () => {
    expect(await create('--name', 'Desk', '--provider', 'roark', '--prompt', 'Say hi.')).toBe(EXIT.ok);
    expect(await create('--name', 'Mine', '--endpoint.direction', 'INCOMING')).toBe(EXIT.ok);
    expect(await create('--name', 'Mine', '--data', '{"endpoint":null}')).toBe(EXIT.ok);

    expect(await Promise.all(requests.map((request) => request.json()))).toEqual([
      { name: 'Desk', provider: 'roark', prompt: 'Say hi.' },
      { name: 'Mine', endpoint: { direction: 'INCOMING' } },
      { name: 'Mine', endpoint: null },
    ]);
  });

  it('are still asked for when part of the object is sent', async () => {
    expect(await create('--name', 'Desk', '--tts.provider', 'CARTESIA')).toBe(EXIT.usage);
    expect(stderr()).toContain('--tts.voice-id is required');
    expect(requests).toHaveLength(0);
  });

  it('let the generated `tool create` send one kind of tool', async () => {
    const status = await run({ ...OPTIONS, commands: COMMANDS }, [
      ...['node', 'roark', 'tool', 'create', '--name', 'transfer', '--description', 'Reach a person'],
      ...['--transfer.destination', '+14155550123'],
    ]);

    expect(status).toBe(EXIT.ok);
    expect(await requests[0]!.json()).toEqual({
      name: 'transfer',
      description: 'Reach a person',
      transfer: { destination: '+14155550123' },
    });
  });
});

describe('run: exit codes', () => {
  it('is 0 for --help and --version', async () => {
    expect(await invoke('--help')).toBe(EXIT.ok);
    expect(await invoke('--version')).toBe(EXIT.ok);
    expect(await invoke('agent', 'list', '--help')).toBe(EXIT.ok);
  });

  it('is 2 for an unknown command, an unknown flag and a missing argument', async () => {
    writeUser({ bearerToken: 'stored-token' });
    expect(await invoke('nonesuch')).toBe(EXIT.usage);
    expect(await invoke('agent', 'list', '--nonesuch')).toBe(EXIT.usage);
    expect(await invoke('agent', 'update')).toBe(EXIT.usage);
    expect(requests).toHaveLength(0);
  });

  it('is 2 from a subcommand, not 1: exitOverride has to be applied down the tree', async () => {
    writeUser({ bearerToken: 'stored-token' });
    expect(await invoke('agent', 'nonesuch')).toBe(EXIT.usage);
  });

  it('is 3 when there is no credential anywhere', async () => {
    expect(await invoke('agent', 'list')).toBe(EXIT.auth);
    expect(requests).toHaveLength(0);
    expect(stderr()).toContain('No credential found');
  });

  it('is 4 for a 404 and 1 for a 400', async () => {
    writeUser({ bearerToken: 'stored-token' });

    respondWith = () =>
      new Response(JSON.stringify({ message: 'nope' }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      });
    expect(await invoke('agent', 'list')).toBe(EXIT.notFound);

    respondWith = () =>
      new Response(JSON.stringify({ message: 'bad' }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      });
    expect(await invoke('agent', 'list')).toBe(EXIT.apiError);
  });

  it('is 3 for a 401, with the hint that says how to fix it', async () => {
    writeUser({ bearerToken: 'stale-token' });
    respondWith = () =>
      new Response(JSON.stringify({ message: 'no' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      });

    expect(await invoke('agent', 'list')).toBe(EXIT.auth);
    expect(stderr()).toContain('auth login');
  });

  it('is 2 when a destructive command cannot prompt, and sends nothing', async () => {
    writeUser({ bearerToken: 'stored-token' });
    expect(await invoke('webhook', 'delete', 'webhook-1', '--no-input')).toBe(EXIT.usage);
    expect(requests).toHaveLength(0);
    expect(stderr()).toContain('--yes');
  });

  it('deletes once --yes is given', async () => {
    writeUser({ bearerToken: 'stored-token' });
    expect(await invoke('webhook', 'delete', 'webhook-1', '--yes')).toBe(EXIT.ok);
    expect(requests[0]!.method).toBe('DELETE');
  });
});

describe('createProgram', () => {
  it('builds each group once, however many commands hang off it', () => {
    const agent = createProgram(OPTIONS).commands.filter((command) => command.name() === 'agent');
    expect(agent).toHaveLength(1);
    expect(agent[0]!.commands.map((command) => command.name()).sort()).toEqual(['list', 'update']);
  });

  it('registers the hand-written commands alongside the generated ones', () => {
    const names = createProgram(OPTIONS)
      .commands.map((command) => command.name())
      .sort();
    expect(names).toEqual(expect.arrayContaining(['api', 'auth', 'completion', 'config']));
  });

  it('puts the generated config subcommands and the settings ones under one command', () => {
    const withConfigResource = {
      ...OPTIONS,
      commands: [
        ...OPTIONS.commands,
        { ...AGENT_LIST, commandPath: ['config', 'diff'], summary: 'Diff a config bundle' },
      ],
    };

    const config = createProgram(withConfigResource).commands.filter(
      (command) => command.name() === 'config',
    );
    expect(config).toHaveLength(1);
    expect(config[0]!.commands.map((command) => command.name())).toEqual(
      expect.arrayContaining(['diff', 'get', 'set', 'list', 'unset', 'path']),
    );
  });
});

describe('resolveOutput', () => {
  it('reads --json as json regardless of --format', () => {
    expect(resolveOutput({ json: true, format: 'plain' }).format).toBe('json');
  });

  it('defaults to auto', () => {
    expect(resolveOutput({}).format).toBe('auto');
  });

  it('lets --no-color win over a colour-capable terminal', () => {
    expect(resolveOutput({ color: false }).color).toBe(false);
  });
});

describe('deletionTarget', () => {
  it('reads back the path parameter, which IS the thing being deleted', () => {
    expect(deletionTarget(CALL_DELETE, ['abc123'], {})).toBe('abc123');
  });

  it('names both path parameters when a command takes two', () => {
    expect(deletionTarget(CALL_DELETE, ['flow-1', 'edge-2'], {})).toBe('flow-1 edge-2');
  });

  it('names the ids a batch delete was given, not the command that was typed', () => {
    // The whole point: `call batch delete` has no positional, and the old
    // fallback asked "Permanently delete call batch delete?" - a sentence that
    // cannot help someone who passed the wrong ids.
    expect(deletionTarget(CALL_BATCH_DELETE, [], { callIds: ['abc123', 'def456'] })).toBe(
      '2 calls: abc123, def456',
    );
  });

  it('keeps the noun singular for one id', () => {
    expect(deletionTarget(CALL_BATCH_DELETE, [], { callIds: ['abc123'] })).toBe('1 call: abc123');
  });

  it('accepts a single value that is not an array', () => {
    expect(deletionTarget(CALL_BATCH_DELETE, [], { callIds: 'abc123' })).toBe('1 call: abc123');
  });

  it('counts the tail rather than printing a prompt nobody reads', () => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    expect(deletionTarget(CALL_BATCH_DELETE, [], { callIds: ids })).toBe('7 calls: a, b, c, d, e and 2 more');
  });

  it('ignores flags that do not identify the targets', () => {
    expect(deletionTarget(CALL_BATCH_DELETE, [], { callIds: ['abc123'], dryRun: true })).toBe(
      '1 call: abc123',
    );
  });

  it('falls back to the command path rather than saying nothing', () => {
    // Reachable only if a destructive command identifies its target some other
    // way. Wrong, but never silent.
    expect(deletionTarget(CALL_BATCH_DELETE, [], {})).toBe('call batch delete');
  });
});
