/**
 * An apply with nothing to change still tells Roark where the config is: Roark may not know yet, or
 * a file was moved since. Shared by `config apply` and `get-started`.
 */

import type Roark from '@roarkanalytics/sdk';

import type { ConfigBundle } from './config-bundle';

/**
 * Send the source of a bundle that the preview found nothing to change in. It never prunes: nothing
 * was shown to the person. A bundle without a source has nothing to tell.
 */
export const sendSource = async (client: Roark, bundle: ConfigBundle): Promise<void> => {
  if (bundle.source) await client.config.apply({ ...bundle, prune: false } as never);
};

/** The same for a source nobody asked to send: the project matches, so a failure is a line and not an error. */
export const trySendSource = (client: Roark, bundle: ConfigBundle): Promise<string | undefined> =>
  sendSource(client, bundle).then(
    () => undefined,
    (error: unknown) =>
      `Roark could not save where this config is in your repository: ${
        error instanceof Error ? error.message : String(error)
      }`,
  );
