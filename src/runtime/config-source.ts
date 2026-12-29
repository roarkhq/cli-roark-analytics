/**
 * Where an apply runs: the repository, branch and commit, and the file of each agent.
 *
 * Roark shows it on the agent's page and names the file when it hands out lines for the config. In a
 * GitHub Actions run it comes from the run's variables, as the checkout there is often on no branch;
 * anywhere else from git. Nothing here can fail an apply: what cannot be read is left out, and with
 * nothing to say no source is sent.
 *
 * It never holds a user name or password of a remote, nor a path outside the repository.
 */

import { execFile } from 'node:child_process';
import { realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, relative, sep } from 'node:path';

import { UsageError } from './errors';

/** A file whose text a config takes in through `file://`, and the place in the resource it goes to. */
export interface ValueFile {
  /** `prompt`, or `settings.subAgents.0.systemPrompt`. */
  at: string;
  file: string;
}

export interface AgentPlace {
  name: string;
  /** The project an organization config lists the agent under. */
  project?: string;
  file?: string;
  valueFiles?: ValueFile[];
}

export interface ConfigSource {
  repositoryHost?: string;
  repository?: string;
  branch?: string;
  commitSha?: string;
  origin?: 'GITHUB_ACTIONS' | 'GIT';
  /** With paths from the top of the repository. */
  agents?: AgentPlace[];
}

type Remote = Pick<ConfigSource, 'repositoryHost' | 'repository'>;
type Checkout = Omit<ConfigSource, 'agents'>;

const REPOSITORY = /^[\w.-]+(\/[\w.-]+)+$/;
// A name with a real ending. `github.com-work` and `work` are aliases from somebody's ssh config.
const HOST = /^[a-z0-9.-]+\.([a-z]+|\d+)(:\d+)?$/i;
const GIT_TIMEOUT_MS = 2_000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The agents one resource holds: itself, or those a `kind: project` lists. */
export const agentPlacesOf = (resource: unknown, file: string, inlined: ValueFile[] = []): AgentPlace[] => {
  if (!isRecord(resource)) return [];
  const { kind, name, resources } = resource;
  if (typeof name !== 'string') return [];
  if (kind === 'agent') {
    const valueFiles = [...inlined].sort((a, b) => a.at.localeCompare(b.at));
    return [{ name, file, ...(valueFiles.length === 0 ? {} : { valueFiles }) }];
  }
  if (kind !== 'project' || !Array.isArray(resources)) return [];
  return resources.flatMap((nested: unknown, index) => {
    const prefix = `resources.${index}.`;
    const own = inlined.flatMap(({ at, file: value }) =>
      at.startsWith(prefix) ? [{ at: at.slice(prefix.length), file: value }] : [],
    );
    return isRecord(nested) && nested['kind'] === 'agent' ?
        agentPlacesOf(nested, file, own).map((place) => ({ ...place, project: name }))
      : [];
  });
};

/** `--repository`. What was typed is not repeated in the error, as an address can hold a password. */
export const readRepositoryOption = (value: unknown): string | undefined => {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !REPOSITORY.test(value)) {
    throw new UsageError('--repository takes the repository as owner/name, such as acme/voice-agents');
  }
  return value;
};

/** The host and `owner/name` of a git remote, without the sign-in it can hold. */
export const remoteOf = (address: string | undefined): Remote => {
  if (!address) return {};
  const parts = address.includes('://') ? urlPartsOf(address) : scpPartsOf(address);
  const repository = parts?.path.replace(/^\/+|\/+$/g, '').replace(/\.git$/, '');
  if (!parts || !repository || !REPOSITORY.test(repository)) return {};
  return { ...(HOST.test(parts.host) ? { repositoryHost: parts.host.toLowerCase() } : {}), repository };
};

const urlPartsOf = (address: string): { host: string; path: string } | undefined => {
  try {
    const url = new URL(address);
    if (!/^(https?|ssh|git):$/.test(url.protocol)) return undefined;
    // The port of an ssh address is no part of the name people know the host by.
    return { host: url.protocol.startsWith('http') ? url.host : url.hostname, path: url.pathname };
  } catch {
    return undefined;
  }
};

/** `git@github.com:acme/agents.git`. One letter before the colon is a drive on Windows. */
const scpPartsOf = (address: string): { host: string; path: string } | undefined => {
  const match = /^(?:[^@/\s]+@)?([\w.-]{2,}):([^:@\s]+)$/.exec(address);
  return match?.[1] && match[2] ? { host: match[1], path: match[2] } : undefined;
};

/** What git prints, or undefined when it is not installed, fails, or takes too long. */
const git = (cwd: string, args: string[]): Promise<string | undefined> =>
  new Promise((done) => {
    execFile(
      'git',
      ['-c', 'core.fsmonitor=false', ...args],
      {
        cwd,
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
      },
      (error, stdout) => done(error ? undefined : stdout.trim()),
    );
  });

/** The address of `origin`, or of the one remote there is. */
const remoteAddressOf = async (top: string): Promise<string | undefined> => {
  const remotes = (await git(top, ['remote']))?.split('\n').filter(Boolean) ?? [];
  const name =
    remotes.includes('origin') ? 'origin'
    : remotes.length === 1 ? remotes[0]
    : undefined;
  return name === undefined ? undefined : git(top, ['config', '--get', `remote.${name}.url`]);
};

const readGit = async (top: string): Promise<Checkout> => {
  const [address, branch, commitSha] = await Promise.all([
    remoteAddressOf(top),
    git(top, ['symbolic-ref', '--short', '--quiet', 'HEAD']),
    git(top, ['rev-parse', '--verify', '--quiet', 'HEAD']),
  ]);
  return {
    ...remoteOf(address),
    ...(branch ? { branch } : {}),
    ...(commitSha ? { commitSha } : {}),
    origin: 'GIT',
  };
};

/** What the variables of a GitHub Actions run say, or undefined outside one. */
const readActions = (env: NodeJS.ProcessEnv): Checkout | undefined => {
  const repository = env['GITHUB_REPOSITORY'];
  if (env['GITHUB_ACTIONS'] !== 'true' || !repository || !REPOSITORY.test(repository)) return undefined;
  const { repositoryHost } = remoteOf(`${env['GITHUB_SERVER_URL'] ?? 'https://github.com'}/${repository}`);
  const pullRequestBranch = env['GITHUB_HEAD_REF'];
  const branch =
    pullRequestBranch || (env['GITHUB_REF_TYPE'] === 'branch' ? env['GITHUB_REF_NAME'] : undefined);
  // On a pull request GITHUB_SHA is a merge GitHub made for the run, which is on no branch.
  const commitSha = pullRequestBranch ? undefined : env['GITHUB_SHA'];
  return {
    ...(repositoryHost ? { repositoryHost } : {}),
    repository,
    ...(branch ? { branch } : {}),
    ...(commitSha ? { commitSha } : {}),
    origin: 'GITHUB_ACTIONS',
  };
};

/** A run can check out another repository or another commit than the one it runs for. */
const isRunsOwnCheckout = (run: Checkout, checkout: Checkout, env: NodeJS.ProcessEnv): boolean =>
  (checkout.repository === undefined ||
    checkout.repository.toLowerCase() === run.repository?.toLowerCase()) &&
  (checkout.commitSha === undefined ||
    checkout.commitSha === env['GITHUB_SHA'] ||
    Boolean(env['GITHUB_HEAD_REF']));

/** A path from the top of the repository, or undefined for a file outside it. */
const pathInRepository = async (top: string, file: string): Promise<string | undefined> => {
  const path = relative(top, await realpath(file));
  return path === '' || isAbsolute(path) || path.split(sep)[0] === '..' ?
      undefined
    : path.split(sep).join('/');
};

const agentInRepository = async (
  top: string,
  { file, valueFiles, ...agent }: AgentPlace,
): Promise<AgentPlace> => {
  const path = file === undefined ? undefined : await pathInRepository(top, file);
  const values = await Promise.all(
    (valueFiles ?? []).map(async (value) => ({
      at: value.at,
      file: await pathInRepository(top, value.file),
    })),
  );
  const inside = values.flatMap((value) =>
    value.file === undefined ? [] : [{ at: value.at, file: value.file }],
  );
  return {
    ...agent,
    ...(path === undefined ? {} : { file: path }),
    ...(inside.length === 0 ? {} : { valueFiles: inside }),
  };
};

/**
 * Whether the commit holds the config as it is applied. Text that is not committed is in no commit, so
 * naming one would point at something else. A TypeScript config can import any file beside it, so there
 * every changed file counts, but not one git has never seen, such as what a build left behind.
 */
const isCommitted = async (folder: string, readFrom: string): Promise<boolean> => {
  const status = (...args: string[]) => git(folder, ['status', '--porcelain', ...args]);
  const changes =
    folder === readFrom ?
      [await status('--', '.')]
    : await Promise.all([status('--untracked-files=no', '--', '.'), status('--', basename(readFrom))]);
  return changes.every((change) => change === '');
};

const readSource = async (
  readFrom: string,
  agents: AgentPlace[],
  env: NodeJS.ProcessEnv,
): Promise<ConfigSource | undefined> => {
  const folder = (await stat(readFrom)).isDirectory() ? readFrom : dirname(readFrom);
  const gitTop = await git(folder, ['rev-parse', '--show-toplevel']);
  const checkout = gitTop ? await readGit(gitTop) : undefined;
  const run = readActions(env);
  const found = run && (!checkout || isRunsOwnCheckout(run, checkout, env)) ? run : checkout;
  if (!found) return undefined;

  const { commitSha, ...rest } = found;
  const committed = !gitTop || commitSha === undefined || (await isCommitted(folder, readFrom));
  const top = gitTop || env['GITHUB_WORKSPACE'];
  const topPath = top ? await realpath(top) : undefined;
  return {
    ...rest,
    ...(commitSha && committed ? { commitSha } : {}),
    ...(topPath && agents.length > 0 ?
      { agents: await Promise.all(agents.map((agent) => agentInRepository(topPath, agent))) }
    : {}),
  };
};

/** Where an apply of the config at `readFrom` runs. Undefined when neither GitHub Actions nor git says. */
export const configSourceOf = async ({
  readFrom,
  agents,
  repository,
  env = process.env,
}: {
  /** The config folder, or the TypeScript config file. */
  readFrom: string;
  agents: AgentPlace[];
  /** The repository a person named, over the one that is found. */
  repository?: string | undefined;
  env?: NodeJS.ProcessEnv;
}): Promise<ConfigSource | undefined> => {
  const source = await readSource(readFrom, agents, env).catch(() => undefined);
  return repository === undefined ? source : { ...source, repository };
};
