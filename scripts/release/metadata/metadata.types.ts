/**
 * The release API destination and the name of its credential, resolved before pushing.
 */
export type ReleaseTarget = {
  /**
   * HTTP(S) server URL including any path prefix, without a trailing slash.
   */
  readonly base: string;
  /**
   * Name of the environment variable the release script reads for this destination.
   */
  readonly tokenEnv: string;
};

/**
 * A repository as named in a Git remote.
 */
export type Repository = {
  /**
   * The user or organization that owns it (`josegalre`).
   */
  readonly owner: string;
  /**
   * The repository's name, without `.git` (`opencode-plugin-antigravity-acp`).
   */
  readonly name: string;
};
