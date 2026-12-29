/**
 * Build a config-as-code bundle from a directory of YAML files.
 *
 * This is the one client-side step: read `*.yaml` / `*.yml` under a directory, parse each, inline
 * any `file://` references, and collect them into the `{ resources, prune }` body the API's
 * `config diff` / `config apply` endpoints take. The server validates and reconciles — so this
 * loader stays deliberately schema-agnostic (no per-kind knowledge), and any drift is caught by
 * the API, not silently accepted here.
 */

import { readdir, readFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';

import { parse as parseYaml } from 'yaml';

import { agentPlacesOf, type AgentPlace, type ConfigSource, type ValueFile } from './config-source';
import { UsageError } from './errors';

/**
 * A directory that exists but holds no resources.
 *
 * Its own class so a caller can tell "nothing here yet" from "this config is broken" without
 * matching on the message text, which would break silently the day the wording changes.
 * `get-started` treats it as a fresh start; everyone else still sees a UsageError and exit 2.
 */
export class EmptyConfigDirectoryError extends UsageError {}

export interface ConfigBundle {
  resources: Array<Record<string, unknown>>;
  prune?: boolean;
  /** Save changes to agents Roark runs on their drafts instead of making them live. */
  saveAsDraft?: boolean;
  /** Where the apply runs, from `config-source.ts`. Sent with an apply only. */
  source?: ConfigSource;
}

/** A bundle and the files its agents came from, as paths on this computer. */
export interface LoadedConfig {
  bundle: ConfigBundle;
  agents: AgentPlace[];
}

const FILE_PREFIX = 'file://';

/**
 * Resolve a single `file://relative/path` reference against the config root and return the file it
 * names. Absolute paths and any path that escapes the root are rejected — a config repo should
 * only ever inline files it ships.
 */
const fileRefOf = (value: string, root: string): string => {
  const rel = value.slice(FILE_PREFIX.length);
  const target = isAbsolute(rel) ? rel : join(root, rel);
  if (relative(root, target).startsWith('..')) {
    throw new UsageError(`prompt path escapes the config directory: ${value}`);
  }
  return target;
};

/**
 * Deep-walk a parsed resource and replace every string that begins with `file://` with the
 * referenced file's contents. Kind-agnostic: it inlines a `file://` wherever it appears (prompts,
 * backstories, step content, …) so the loader needs no schema. Each file it inlines is added to
 * `inlined`, with the place in the resource its text went to.
 */
const inlineFileRefs = async (
  value: unknown,
  root: string,
  inlined: ValueFile[],
  at: string[] = [],
): Promise<unknown> => {
  if (typeof value === 'string') {
    if (!value.startsWith(FILE_PREFIX)) return value;
    const file = fileRefOf(value, root);
    inlined.push({ at: at.join('.'), file });
    return readFile(file, 'utf8');
  }
  if (Array.isArray(value)) {
    return Promise.all(
      value.map((item, index) => inlineFileRefs(item, root, inlined, [...at, String(index)])),
    );
  }
  if (value && typeof value === 'object') {
    const entries = await Promise.all(
      Object.entries(value).map(
        async ([key, val]) => [key, await inlineFileRefs(val, root, inlined, [...at, key])] as const,
      ),
    );
    return Object.fromEntries(entries);
  }
  return value;
};

/**
 * Load every resource YAML under `dir` into a bundle. Files are read in sorted order for a
 * deterministic result; each must be a single mapping with a `kind` and a `name`. Duplicate
 * `kind/name` pairs are rejected up front (the server would reject them too, less clearly).
 */
export const readConfigDirectory = async (
  dir: string,
  options: { prune?: boolean } = {},
): Promise<LoadedConfig> => {
  const root = resolve(dir);
  let entries: string[];
  try {
    entries = (await readdir(root, { recursive: true })).filter(
      (rel) => rel.endsWith('.yaml') || rel.endsWith('.yml'),
    );
  } catch {
    throw new UsageError(`config directory not found: ${dir}`);
  }
  entries.sort();

  const resources: Array<Record<string, unknown>> = [];
  const agents: AgentPlace[] = [];
  const seen = new Map<string, string>();

  for (const rel of entries) {
    if (rel.endsWith('roark.lock.json')) continue;
    let raw: unknown;
    try {
      raw = parseYaml(await readFile(join(root, rel), 'utf8'));
    } catch (error) {
      throw new UsageError(`${rel}: invalid YAML: ${(error as Error).message}`);
    }
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) continue;

    const inlined: ValueFile[] = [];
    const resource = (await inlineFileRefs(raw, root, inlined)) as Record<string, unknown>;
    const kind = resource['kind'];
    const name = resource['name'];
    if (typeof kind !== 'string' || typeof name !== 'string') {
      throw new UsageError(`${rel}: every resource needs a string 'kind' and 'name'`);
    }
    const key = `${kind}/${name}`;
    const prior = seen.get(key);
    if (prior) throw new UsageError(`${rel}: duplicate ${key} (also defined in ${prior})`);
    seen.set(key, rel);
    resources.push(resource);
    agents.push(...agentPlacesOf(resource, join(root, rel), inlined));
  }

  if (resources.length === 0) {
    throw new EmptyConfigDirectoryError(`no config resources (*.yaml) found under ${dir}`);
  }

  return { bundle: { resources, ...(options.prune === undefined ? {} : { prune: options.prune }) }, agents };
};

/** `readConfigDirectory` for a caller that needs the bundle alone. */
export const buildBundle = async (dir: string, options: { prune?: boolean } = {}): Promise<ConfigBundle> =>
  (await readConfigDirectory(dir, options)).bundle;
