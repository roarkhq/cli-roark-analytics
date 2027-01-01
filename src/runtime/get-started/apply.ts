/**
 * Preview the config, confirm it, apply it.
 *
 * Its own module for the same reason as the run phase: it is a self-contained step with one
 * decision in it, where the question-asking steps thread one `Setup` through shared state.
 */

import type Roark from '@roarkanalytics/sdk';

import { readConfigDirectory, type ConfigBundle, type LoadedConfig } from '../config-bundle';
import { readConfigModule } from '../config-module';
import { trySendSource } from '../config-report';
import { configSourceOf } from '../config-source';
import { changeCount, formatChanges } from '../config-changes';
import { write } from '../output';
import { note } from './ladder';
import { applyCommand, configPathOf, type Target } from './target';
import type { ConfigChange } from './types';
import type { Prompter } from './prompt';

interface ApplyPhase {
  client: Roark;
  prompter: Prompter;
  say: (text: string) => void;
  binaryName: string;
  color: boolean;
  quiet: boolean;
  options: Record<string, unknown>;
  target: Target;
}

// `prune: false`, always. What this writes is a subset of a real config, and a quickstart
// that deleted a resource someone already managed would be indefensible.
const loadTarget = (target: Target): Promise<LoadedConfig> =>
  target.format === 'ts' ?
    readConfigModule(configPathOf(target), { prune: false })
  : readConfigDirectory(configPathOf(target), { prune: false });

/**
 * Preview the config, confirm it, apply it.
 *
 * Its own function for the same reason as `startRun`: it is a self-contained phase with one
 * decision in it, and the steps around it are not - they thread one `Setup` through shared
 * local state. `stopped` carries the one case the caller cannot infer, a user who said no,
 * where the files are written and the right thing is to stop without running anything.
 */
export const applyConfig = async (
  phase: ApplyPhase,
): Promise<{ stopped: true } | { stopped: false; applied: ConfigChange[] | undefined }> => {
  const { client, prompter, say, binaryName, color, quiet, options, target } = phase;

  const { bundle, agents } = await loadTarget(target);

  const preview = await client.config.diff(bundle as never);
  const submitted = async (): Promise<ConfigBundle> => {
    const source = await configSourceOf({ readFrom: configPathOf(target), agents });
    return source ? { ...bundle, source } : bundle;
  };
  const count = changeCount(preview.data.summary as unknown as Record<string, number>);

  say('');
  if (count === 0) {
    say('Nothing to apply: the project already matches this config.');
    const line = await trySendSource(
      client,
      await submitted(),
      (repository) => `run \`${applyCommand(binaryName, target)} --repository ${repository}\``,
    );
    if (line !== undefined) say(note(line, color));
    return { stopped: false, applied: undefined };
  }

  say(formatChanges(preview.data as never));
  say(note('Nothing is deleted: this applies without pruning.', color));

  const go = options['yes'] === true || (await prompter.confirm(`Apply ${count} change(s)?`, true));
  if (!go) {
    say('');
    say(
      `Stopped before applying. The config is written; run \`${applyCommand(
        binaryName,
        target,
      )}\` when ready.`,
    );
    if (!quiet) write(target.label);
    return { stopped: true };
  }

  const response = await client.config.apply((await submitted()) as never);
  say(formatChanges(response.data as never));
  return { stopped: false, applied: response.data.changes };
};
