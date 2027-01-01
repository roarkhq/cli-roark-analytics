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

/**
 * Send the source of a bundle that the preview found nothing to change in. It never prunes: nothing
 * was shown to the person. A bundle without a source has nothing to tell. Answers with what Roark kept.
 */
export const sendSource = async (client: Roark, bundle: ConfigBundle): Promise<KeptSource[]> => {
  if (!bundle.source) return [];
  const response = (await client.config.apply({ ...bundle, prune: false } as never)) as {
    data?: { keptSources?: KeptSource[] };
  };
  return response.data?.keptSources ?? [];
};

/**
 * The same for a source nobody asked to send: the project matches, so a failure is a line and not an error.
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
    const places = kept.map(
      (place) => `${place.repository}${place.branch ? `, branch ${place.branch},` : ''}`,
    );
    const asPlace = kept.length === 1 ? 'as the place of this config' : 'as the places of this config';
    return `Roark keeps ${places.join(' and ')} ${asPlace}. To change that, ${howToChange(repository)}.`;
  } catch (error) {
    return `Roark could not save where this config is in your repository: ${
      error instanceof Error ? error.message : String(error)
    }`;
  }
};
