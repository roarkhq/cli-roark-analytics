/**
 * Where an apply runs: the repository, branch and commit, the folder it reads paths from, and the file of
 * each agent.
 *
 * Roark shows it on the agent's page and names the file when it hands out lines for the config. In a
 * GitHub Actions run it comes from the run's variables, as the checkout there is often on no branch;
 * anywhere else from git. Nothing here can fail an apply: what cannot be read is left out, and with
 * nothing to say no source is sent.
 *
 * It never holds a user name or password of a remote, nor a path outside the repository.
 */

import { execFile } from 'node:child_process';
import { readFile, realpath, stat } from 'node:fs/promises';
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
  /**
   * The folder the paths in the config are read from, from the top of the repository: the config folder, or
   * the one a TypeScript config runs in. Empty when it is the top itself.
   */
  root?: string;
  /** With paths from the top of the repository. */
  agents?: AgentPlace[];
  whenUnchanged?: WhenUnchanged;
}

/**
 * What an apply that changes nothing does with the repository and branch Roark has for an agent. `SAVE`: this
 * apply takes their place. `SAVE_BRANCH`: its branch does, in the same repository only. `KEEP`: both stay.
 */
type WhenUnchanged = 'SAVE' | 'SAVE_BRANCH' | 'KEEP';

type Remote = Pick<ConfigSource, 'repositoryHost' | 'repository'>;
/** With the default branch of the repository, which is not sent. */
type Checkout = Omit<ConfigSource, 'root' | 'agents' | 'whenUnchanged'> & { defaultBranch?: string };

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

/** `origin`, or the one remote there is. */
const remoteNameOf = async (top: string): Promise<string | undefined> => {
  const remotes = (await git(top, ['remote']))?.split('\n').filter(Boolean) ?? [];
  return (
    remotes.includes('origin') ? 'origin'
    : remotes.length === 1 ? remotes[0]
    : undefined
  );
};

/** The address of the remote, and its default branch as git noted it when the repository was cloned. */
const readRemote = async (top: string): Promise<Remote & { defaultBranch?: string }> => {
  const name = await remoteNameOf(top);
  if (name === undefined) return {};
  const branches = `refs/remotes/${name}/`;
  const [address, head] = await Promise.all([
    git(top, ['config', '--get', `remote.${name}.url`]),
    git(top, ['symbolic-ref', '--quiet', `${branches}HEAD`]),
  ]);
  return {
    ...remoteOf(address),
    ...(head?.startsWith(branches) ? { defaultBranch: head.slice(branches.length) } : {}),
  };
};

const readGit = async (top: string): Promise<Checkout> => {
  const [remote, branch, commitSha] = await Promise.all([
    readRemote(top),
    git(top, ['symbolic-ref', '--short', '--quiet', 'HEAD']),
    git(top, ['rev-parse', '--verify', '--quiet', 'HEAD']),
  ]);
  return {
    ...remote,
    ...(branch ? { branch } : {}),
    ...(commitSha ? { commitSha } : {}),
    origin: 'GIT',
  };
};

/** The branch a pull request comes from: its last commit, and whether it is in the repository of the run. */
interface PullRequestHead {
  sha?: string | undefined;
  isFork: boolean;
}

/** What GitHub says of the event a run was started with, of which no variable tells. */
interface RunEvent {
  pull_request?: { head?: { sha?: string; repo?: { full_name?: string } | null } };
  repository?: { default_branch?: string };
}

const readEvent = async (env: NodeJS.ProcessEnv): Promise<RunEvent> => {
  const path = env['GITHUB_EVENT_PATH'];
  const text = path ? await readFile(path, 'utf8').catch(() => undefined) : undefined;
  if (!text) return {};
  try {
    const event: unknown = JSON.parse(text);
    return isRecord(event) ? (event as RunEvent) : {};
  } catch {
    return {};
  }
};

const pullRequestHeadOf = ({ pull_request }: RunEvent, env: NodeJS.ProcessEnv): PullRequestHead => {
  const head = pull_request?.head;
  const from = head?.repo?.full_name;
  return {
    sha: head?.sha,
    isFork: from !== undefined && from.toLowerCase() !== env['GITHUB_REPOSITORY']?.toLowerCase(),
  };
};

/**
 * What a GitHub Actions run says of the folder it checked out. Undefined outside a run, and when the run
 * checked out another repository or another commit than its own: its variables say nothing of those.
 */
const readActions = async (
  env: NodeJS.ProcessEnv,
  checkout: Checkout | undefined,
): Promise<Checkout | undefined> => {
  const repository = env['GITHUB_REPOSITORY'];
  if (env['GITHUB_ACTIONS'] !== 'true' || !repository || !REPOSITORY.test(repository)) return undefined;
  if (checkout?.repository && checkout.repository.toLowerCase() !== repository.toLowerCase())
    return undefined;

  const headRef = env['GITHUB_HEAD_REF'];
  const event = await readEvent(env);
  const head: PullRequestHead = headRef ? pullRequestHeadOf(event, env) : { isFork: false };
  const isAtHead = head.sha !== undefined && checkout?.commitSha === head.sha;
  const isAtRun = checkout?.commitSha === undefined || checkout.commitSha === env['GITHUB_SHA'];
  if (!isAtHead && !isAtRun) return undefined;

  // `pull_request_target` runs on the branch the pull request goes into. Any other run for a pull request is on a
  // merge GitHub made for it, which is on no branch.
  const isAtMerge = Boolean(headRef) && !isAtHead && env['GITHUB_EVENT_NAME'] !== 'pull_request_target';
  const runBranch = env['GITHUB_REF_TYPE'] === 'branch' ? env['GITHUB_REF_NAME'] : undefined;
  const pullRequestBranch = head.isFork ? undefined : headRef;
  const branch = isAtHead || isAtMerge ? pullRequestBranch : runBranch;
  const commitSha =
    isAtHead ? head.sha
    : isAtMerge ? undefined
    : env['GITHUB_SHA'];
  const defaultBranch = event.repository?.default_branch ?? checkout?.defaultBranch;
  const { repositoryHost } = remoteOf(`${env['GITHUB_SERVER_URL'] ?? 'https://github.com'}/${repository}`);
  return {
    ...(repositoryHost ? { repositoryHost } : {}),
    repository,
    ...(branch ? { branch } : {}),
    ...(commitSha ? { commitSha } : {}),
    ...(defaultBranch ? { defaultBranch } : {}),
    origin: 'GITHUB_ACTIONS',
  };
};

const isOutside = (path: string): boolean => isAbsolute(path) || path.split(sep)[0] === '..';

/** A path from the top of the repository: empty for the top itself, undefined for a path outside it. */
const pathInRepository = async (top: string, path: string): Promise<string | undefined> => {
  const real = await realpath(path).catch(() => undefined);
  if (real === undefined) return undefined;
  const inside = relative(top, real);
  return isOutside(inside) ? undefined : inside.split(sep).join('/');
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

// Files git ignores do not show as changes, so the ones a config loads are looked up by name.
const areInGit = async (top: string, files: string[]): Promise<boolean> => {
  const found = await Promise.all(files.map((file) => pathInRepository(top, file)));
  const paths = [...new Set(found.flatMap((path) => (path === undefined ? [] : [path])))];
  if (found.includes(undefined)) return false;
  if (paths.length === 0) return true;
  const [known, changed] = await Promise.all([
    git(top, ['--literal-pathspecs', 'ls-files', '-z', '--', ...paths]),
    git(top, ['--literal-pathspecs', 'status', '--porcelain', '--', ...paths]),
  ]);
  const tracked = new Set(known?.split('\0'));
  return changed === '' && paths.every((path) => tracked.has(path));
};

/**
 * Whether the commit holds the config as it is applied. Text that is not committed is in no commit, so
 * naming one would point at something else. A TypeScript config can import any file of the repository, so
 * there every changed file counts, but not one git has never seen, such as what a build left behind.
 */
const isCommitted = async (
  top: string,
  folder: string,
  readFrom: string,
  agents: AgentPlace[],
): Promise<boolean> => {
  const status = (cwd: string, ...args: string[]) => git(cwd, ['status', '--porcelain', ...args]);
  const changes =
    folder === readFrom ?
      await Promise.all([
        status(folder, '--', '.'),
        git(folder, ['ls-files', '--others', '--ignored', '--exclude-standard', '--', '*.yaml', '*.yml']),
      ])
    : await Promise.all([status(top, '--untracked-files=no'), status(folder, '--', basename(readFrom))]);
  const loaded = agents.flatMap(({ file, valueFiles = [] }) => [
    ...(file === undefined ? [] : [file]),
    ...valueFiles.map((value) => value.file),
  ]);
  return changes.every((change) => change === '') && (await areInGit(top, loaded));
};

const readSource = async (
  readFrom: string,
  agents: AgentPlace[],
  runFolder: string,
  env: NodeJS.ProcessEnv,
): Promise<ConfigSource | undefined> => {
  const isFolder = (await stat(readFrom)).isDirectory();
  const folder = isFolder ? readFrom : dirname(readFrom);
  const gitTop = await git(folder, ['rev-parse', '--show-toplevel']);
  const top = gitTop || env['GITHUB_WORKSPACE'];
  const topPath = top ? await realpath(top) : undefined;
  // Without git only the workspace of a run is known to hold its repository.
  if (!gitTop && (!topPath || isOutside(relative(topPath, await realpath(folder))))) return undefined;
  const checkout = gitTop ? await readGit(gitTop) : undefined;
  const found = (await readActions(env, checkout)) ?? checkout;
  if (!found) return undefined;

  const { commitSha, defaultBranch, ...rest } = found;
  const committed =
    !gitTop ||
    commitSha === undefined ||
    (await isCommitted(await realpath(gitTop), folder, readFrom, agents));
  const root =
    topPath === undefined ? undefined : await pathInRepository(topPath, isFolder ? folder : runFolder);
  return {
    ...rest,
    ...(commitSha && committed ? { commitSha } : {}),
    ...(root === undefined ? {} : { root }),
    ...(topPath && agents.length > 0 ?
      { agents: await Promise.all(agents.map((agent) => agentInRepository(topPath, agent))) }
    : {}),
    // A config is applied from the default branch once a change is merged, and from any other one before that.
    whenUnchanged: rest.branch !== undefined && rest.branch === defaultBranch ? 'SAVE_BRANCH' : 'KEEP',
  };
};

/** A source with the repository a person named. A host read with another name may not be where that one is. */
export const inRepository = (source: ConfigSource | undefined, repository: string): ConfigSource => {
  const { repositoryHost, ...rest } = source ?? {};
  const isSame = source?.repository?.toLowerCase() === repository.toLowerCase();
  return {
    ...(isSame && repositoryHost ? { repositoryHost } : {}),
    ...rest,
    repository,
    whenUnchanged: 'SAVE',
  };
};

/** Where an apply of the config at `readFrom` runs. Undefined when neither GitHub Actions nor git says. */
export const configSourceOf = async ({
  readFrom,
  agents,
  repository,
  runFolder = process.cwd(),
  env = process.env,
}: {
  /** The config folder, or the TypeScript config file. */
  readFrom: string;
  agents: AgentPlace[];
  /** The repository a person named, over the one that is found. */
  repository?: string | undefined;
  /** The folder the apply runs in. */
  runFolder?: string;
  env?: NodeJS.ProcessEnv;
}): Promise<ConfigSource | undefined> => {
  const source = await readSource(readFrom, agents, runFolder, env).catch(() => undefined);
  return repository === undefined ? source : inRepository(source, repository);
};
