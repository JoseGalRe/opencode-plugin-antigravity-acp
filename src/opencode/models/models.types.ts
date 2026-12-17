import type { SessionConfigOption } from '@agentclientprotocol/sdk';

/**
 * The provider ID under which the models appear in OpenCode, as in `antigravity/gemini-4-neon`.
 */
export const PROVIDER_ID = 'antigravity';

/**
 * The ACP session config option that selects the model.
 */
export const MODEL_OPTION_ID = 'model';

/**
 * The ACP session config option that selects the thinking level; its values become OpenCode model variants.
 */
export const THOUGHT_LEVEL_OPTION_ID = 'thought_level';

/**
 * Which of the models `agy` offers the plugin lists and runs (the `models` option): `gemini`, the default, only
 * Gemini models (Google's forum reply of 2026-11-02 reserves the others for its own surfaces); `all` every model `agy`
 * offers this client, Claude included, under that model's own terms (§8 of the Antigravity terms). See the
 * terms-of-service section of AGENTS.md.
 */
export type ModelScope = (typeof MODEL_SCOPES)[number];

/**
 * The values the `models` option takes, the default first.
 */
export const MODEL_SCOPES: readonly ['gemini', 'all'] = ['gemini', 'all'];

/**
 * Catalog fields of an ACP session response, shared by discovery, resume and fork.
 */
export type CatalogSource = {
  /**
   * Selectors for the base model and its current thinking levels. Missing or null when unavailable.
   */
  readonly configOptions?: readonly SessionConfigOption[] | null | undefined;
  /**
   * Optional model list preserved by the SDK outside its stable types. Validate it before using variant IDs.
   */
  readonly models?: unknown;
};

/**
 * One model `agy` offers, as listed in the `model` config option of `session/new`.
 */
export type AgyModel = {
  /**
   * The option value `agy` expects in `session/set_config_option`, also used as the OpenCode model ID
   * (`gemini-4-neon`).
   */
  readonly id: string;
  /**
   * The display name `agy` gives it (`Gemini 4 Neon`).
   */
  readonly name: string;
  /**
   * Thinking levels offered for this model, in display order. Empty for models without a level selector.
   */
  readonly thoughtLevels: readonly string[];
  /**
   * The context window in tokens, as `agy` reported it in a turn's `usage_update` (`size`). Missing until the model
   * has run a turn; the default window applies meanwhile.
   */
  readonly contextWindow?: number;
};

/**
 * What `agy` offers this client: the models it may use and the thinking levels they accept.
 */
export type AgyCatalog = {
  /**
   * The models offered: as `agy` listed them in the runtime's catalog, limited to the `models` option's scope
   * (`limitCatalog`) once the plugin registers them. Empty when `agy` listed none.
   */
  readonly models: readonly AgyModel[];
};

/**
 * A catalog read from storage, before the first live session refreshes it.
 */
export type RestoredCatalog = AgyCatalog & {
  /**
   * Set for legacy catalogs whose levels were global. Setup keeps their windows and requests fresh variants.
   * Omitted when discovery can wait for the next turn.
   */
  readonly refresh?: true;
};

/**
 * The catalog as the plugin saves it in plugin storage, to register the models at once on the next start.
 */
export type SavedCatalog = AgyCatalog & {
  /**
   * The `models` option the catalog was limited to when saved. A catalog saved under `gemini`, or before the plugin
   * saved this field, lacks the other models, so `parseCatalog` does not use it under `all`.
   */
  readonly scope: ModelScope;
};
