/**
 * An apply with nothing to change still tells Roark where the config is: Roark may not know yet, or
 * a file was moved since. Shared by `config apply` and `get-started`.
 *
 * What such an apply may move is in the source: the branch when it ran on the default one, the repository only
 * when a person named it. Roark answers with what it kept.
 */

import type Roark from '@roarkanalytics/sdk';

import type { ConfigBundle } from './config-bundle';

/** A repository and branch Roark goes on with. */
interface KeptSource {
  repository: string;
  /** Null when no apply named it. */
  branch: string | null;
}

/** `acme/voice-agents, branch main`. */
const placeText = ({ repository, branch }: KeptSource): string =>
  branch ? `${repository}, branch ${branch}` : repository;

/** What a place was before, less what stayed the same. Undefined when all of it did. */
const beforeText = (before: KeptSource, now: KeptSource): string | undefined => {
  const isSameRepository = before.repository.toLowerCase() === now.repository.toLowerCase();
  if (before.branch === now.branch) return isSameRepository ? undefined : before.repository;
  return isSameRepository && before.branch ? before.branch : placeText(before);
};

/**
 * Send the source of a bundle that the preview found nothing to change in. It never prunes: nothing
 * was shown to the person. A bundle without a source has nothing to tell. Answers with what Roark kept.
 */
const sendSource = async (client: Roark, bundle: ConfigBundle): Promise<KeptSource[]> => {
  if (!bundle.source) return [];
  const response = (await client.config.apply({ ...bundle, prune: false } as never)) as {
    data?: { keptSources?: KeptSource[] };
  };
  return response.data?.keptSources ?? [];
};

/**
 * Makes the repository a person named, and the branch this ran on, the place of the config. Says what that changed:
 * Roark answers only with what it keeps, so it is asked to keep everything first.
 */
export const moveSource = async (
  client: Roark,
  bundle: ConfigBundle,
  repository: string,
): Promise<string> => {
  const before = await sendSource(client, { ...bundle, source: { ...bundle.source, whenUnchanged: 'KEEP' } });
  await sendSource(client, bundle);
  const now = { repository, branch: bundle.source?.branch ?? null };
  const place = now.branch ? placeText(now) : `${repository}, no branch known`;
  const was = before.flatMap((one) => beforeText(one, now) ?? []);
  return was.length === 0 ?
      `The place of this config is ${place}.`
    : `The place of this config is now ${place} (was ${was.join(' and ')}).`;
};

/**
 * Sends a source nobody asked to send: the project matches, so a failure is a line and not an error.
 * `howToChange` says what to do to make the repository of this apply the place of the config.
 */
export const trySendSource = async (
  client: Roark,
  bundle: ConfigBundle,
  howToChange: (repository: string) => string,
): Promise<string | undefined> => {
  try {
    const kept = await sendSource(client, bundle);
    const repository = bundle.source?.repository;
    if (kept.length === 0 || repository === undefined) return undefined;
    const places = kept.map((place) => `${placeText(place)}${place.branch ? ',' : ''}`);
    const asPlace = kept.length === 1 ? 'as the place of this config' : 'as the places of this config';
    return `Roark keeps ${places.join(' and ')} ${asPlace}. To change that, ${howToChange(repository)}.`;
  } catch (error) {
    return `Roark could not save where this config is in your repository: ${
      error instanceof Error ? error.message : String(error)
    }`;
  }
};
