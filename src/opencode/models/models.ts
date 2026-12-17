import { toModelId, toProviderId, toVariantId } from '../ids/ids.ts';

import { MODEL_OPTION_ID, PROVIDER_ID, THOUGHT_LEVEL_OPTION_ID } from './models.types.ts';

import type { AgyCatalog, AgyModel, CatalogSource, ModelScope, RestoredCatalog } from './models.types.ts';
import type { SessionConfigOption, SessionConfigSelectOption } from '@agentclientprotocol/sdk';
import type { Model } from '@opencode/plugin';

/**
 * The context window reported for a model until it has run a turn, in tokens. `agy` lists no window per model; it
 * reports the window in each turn's `usage_update` (1,048,576 for Gemini 4 Neon with agy 1.5.16), which then
 * replaces this.
 */
const CONTEXT_WINDOW = 1_048_576;

/**
 * The output limit reported for every model, in tokens; an assumption for the same reason as `CONTEXT_WINDOW`.
 */
const OUTPUT_LIMIT = 65_536;

/**
 * A session opened on a model without a level selector can still list other models with these effort suffixes.
 * Match complete IDs: `gemini-pro-orchestrator-neon` is itself a model.
 */
const EFFORT_ORDER = ['none', 'low', 'medium', 'high', 'xhigh', 'max'] as const;

/**
 * Reads the models and thinking levels from the config options of a `session/new` response, every model `agy` offers;
 * `limitCatalog` applies the `models` option.
 *
 * @param session The ACP response, including `models.availableModels` when available. Without it, use the
 * session's thinking levels as on older servers.
 *
 * @returns The catalog; empty lists when an option is missing.
 */
export function readCatalog(session: CatalogSource): AgyCatalog {
  const { configOptions } = session;

  const ids = availableModelIds(session.models);
  const levels = selectValues(configOptions, THOUGHT_LEVEL_OPTION_ID).map((option) => option.value);
  const candidates = [...new Set([...EFFORT_ORDER, ...levels])];

  const models = selectValues(configOptions, MODEL_OPTION_ID).map(({ value: id, name }) => {
    const matched = candidates.filter((level) => ids.has(`${id}-${level}`));
    const thoughtLevels = matched.length > 0 || ids.has(id) ? matched : levels;

    return { id, name, thoughtLevels };
  });

  return { models };
}

/**
 * The stable ACP v1 types omit `models`, but the SDK preserves it on the wire (agy 1.6.0).
 */
function availableModelIds(models: unknown): Set<string> {
  const ids = new Set<string>();

  if (models && typeof models === 'object' && 'availableModels' in models && Array.isArray(models.availableModels)) {
    const entries: readonly unknown[] = models.availableModels;

    for (const entry of entries) {
      if (entry && typeof entry === 'object' && 'modelId' in entry && typeof entry.modelId === 'string') {
        ids.add(entry.modelId);
      }
    }
  }

  return ids;
}

/**
 * Limits a catalog to the models the `models` option allows.
 *
 * @param catalog The catalog, as `agy` listed it.
 * @param scope The `models` option.
 *
 * @returns The catalog with only the allowed models; the same object when none is left out.
 */
export function limitCatalog(catalog: AgyCatalog, scope: ModelScope): AgyCatalog {
  const models = catalog.models.filter((model) => allowsModel(scope, model.id));

  return models.length === catalog.models.length ? catalog : { models };
}

/**
 * Whether the `models` option allows a model.
 *
 * @param scope The `models` option.
 * @param id A model value from `agy` (`gemini-4-neon`, `claude-opus-5-5`).
 *
 * @returns `true` for every model with `all`, for Gemini models only with `gemini`.
 */
export function allowsModel(scope: ModelScope, id: string): boolean {
  return scope === 'all' || isGeminiModel(id);
}

/**
 * Reads a catalog saved in plugin storage, checking its shape and keeping only the models the `models` option allows
 * again (it may have been saved under another setting). Under `all`, a catalog not saved under `all` is not used:
 * it lacks the models the narrower scope left out, so `agy` must list them again.
 *
 * @param value The stored JSON, or `undefined` when nothing was saved.
 * @param scope The `models` option.
 *
 * @returns The catalog, or `undefined` when nothing usable was stored.
 */
export function parseCatalog(value: unknown, scope: ModelScope): RestoredCatalog | undefined {
  if (value === null || typeof value !== 'object' || !('models' in value)) {
    return undefined;
  }

  if (scope === 'all' && !('scope' in value && value.scope === 'all')) {
    return undefined;
  }

  const { models } = value;

  if (!Array.isArray(models)) {
    return undefined;
  }

  const legacy = 'thoughtLevels' in value && Array.isArray(value.thoughtLevels);
  const entries: readonly unknown[] = models;

  const parsed = entries
    .map((entry) => (legacy && entry && typeof entry === 'object' ? { ...entry, thoughtLevels: [] } : entry))
    .filter(isAgyModel)
    .filter((model) => allowsModel(scope, model.id))
    .map(({ id, name, thoughtLevels, contextWindow }) =>
      isTokenCount(contextWindow) ? { id, name, thoughtLevels, contextWindow } : { id, name, thoughtLevels },
    );

  if (parsed.length === 0) {
    return undefined;
  }

  return legacy ? { models: parsed, refresh: true } : { models: parsed };
}

/**
 * Keeps the context windows already learned when `agy` sends the catalog again: its config options carry no window,
 * so a fresh catalog would otherwise forget them.
 *
 * @param next The catalog `agy` just sent.
 * @param previous The catalog known so far, if any.
 *
 * @returns `next`, with each model's window from `previous` when `next` has none.
 */
export function keepContextWindows(next: AgyCatalog, previous: AgyCatalog | undefined): AgyCatalog {
  const windows = new Map(previous?.models.map((model) => [model.id, model.contextWindow]));

  return {
    models: next.models.map((model) => {
      const contextWindow = model.contextWindow ?? windows.get(model.id);

      return contextWindow === undefined ? model : { ...model, contextWindow };
    }),
  };
}

/**
 * Records the context window `agy` reported for a model.
 *
 * @param catalog The catalog known so far.
 * @param modelId The model that reported it (`gemini-4-neon`).
 * @param contextWindow The window in tokens.
 *
 * @returns The updated catalog, or `undefined` when nothing changes: unknown model, invalid window or same window.
 */
export function withContextWindow(catalog: AgyCatalog, modelId: string, contextWindow: number): AgyCatalog | undefined {
  const model = catalog.models.find(({ id }) => id === modelId);

  if (!model || !isTokenCount(contextWindow) || model.contextWindow === contextWindow) {
    return undefined;
  }

  return {
    models: catalog.models.map((known) => (known === model ? { ...known, contextWindow } : known)),
  };
}

/**
 * Whether a model ID names a Gemini model, Orchestrator variants included.
 *
 * @param id A model value from `agy` (`gemini-4-neon`, `claude-opus-5-5`).
 *
 * @returns `true` for IDs that start with `gemini`.
 */
export function isGeminiModel(id: string): boolean {
  return id.toLowerCase().startsWith('gemini');
}

/**
 * Describes one `agy` model to OpenCode, with a variant per thinking level.
 *
 * @param model The model from the catalog.
 *
 * @returns The model definition for `ctx.provider.transform`.
 */
export function toModelInfo(model: AgyModel): Model.Info {
  return {
    id: toModelId(model.id),
    modelID: toModelId(model.id),
    providerID: toProviderId(PROVIDER_ID),
    name: model.name,
    capabilities: {
      tools: true,
      // agy 1.5.27 takes PDF, audio and video embedded (a PDF verified 2026-12-09); older versions read a PDF through a
      // `resource_link` and get audio and video only as links. OpenCode 2.5.0 refuses audio and video for an `ai-sdk`
      // model whatever this list says; `toAcpPrompt` reads them back from the stored message.
      input: ['text', 'image', 'pdf', 'audio', 'video'],
      output: ['text'],
    },
    variants: model.thoughtLevels.map((level) => ({ id: toVariantId(level) })),
    time: {
      released: 0,
    },
    cost: [],
    status: 'active',
    enabled: true,
    limit: {
      context: model.contextWindow ?? CONTEXT_WINDOW,
      output: OUTPUT_LIMIT,
    },
  };
}

function isTokenCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function isAgyModel(value: unknown): value is AgyModel {
  return (
    value !== null &&
    typeof value === 'object' &&
    'id' in value &&
    'name' in value &&
    typeof value.id === 'string' &&
    typeof value.name === 'string' &&
    'thoughtLevels' in value &&
    Array.isArray(value.thoughtLevels) &&
    value.thoughtLevels.every((level) => typeof level === 'string')
  );
}

/**
 * Reads an ACP selector, flattening grouped options for catalog discovery and live variant checks.
 *
 * @param configOptions The session's current configuration, if supplied.
 * @param id The selector ID.
 *
 * @returns All offered choices, or an empty list if there is no such selector.
 */
export function selectValues(
  configOptions: readonly SessionConfigOption[] | null | undefined,
  id: string,
): readonly SessionConfigSelectOption[] {
  const option = configOptions?.find((candidate) => candidate.id === id);

  if (option?.type !== 'select') {
    return [];
  }

  return option.options.flatMap((entry) => ('group' in entry ? entry.options : [entry]));
}
