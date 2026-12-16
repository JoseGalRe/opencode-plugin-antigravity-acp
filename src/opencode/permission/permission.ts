import type { PermissionCheck } from './permission.types.ts';
import type { PermissionOption, RequestPermissionRequest, RequestPermissionResponse, ToolKind } from '@agentclientprotocol/sdk';

/**
 * The OpenCode permission action for each ACP tool kind; kinds missing here use `antigravity`.
 */
const ACTIONS: Readonly<Partial<Record<ToolKind, string>>> = {
  read: 'read',
  edit: 'edit',
  delete: 'edit',
  move: 'edit',
  execute: 'shell',
  search: 'grep',
  fetch: 'webfetch',
};

const FALLBACK_ACTION = 'antigravity';

/**
 * Describes an `agy` permission request in the terms of OpenCode's permission rules.
 *
 * @param request The `session/request_permission` request.
 *
 * @returns The action, resources and prompt details for `ctx.permission.assert`.
 */
export function permissionCheckFor(request: RequestPermissionRequest): PermissionCheck {
  const { toolCall } = request;
  const kind = toolCall.kind ?? 'other';
  const action = ACTIONS[kind] ?? FALLBACK_ACTION;
  const title = toolCall.title ?? kind;

  return {
    action,
    resources: resourcesOf(
      action,
      title,
      toolCall.rawInput,
      toolCall.locations?.map((location) => location.path),
    ),
    metadata: { title, kind },
  };
}

/**
 * Answers only for this call. OpenCode owns persistent decisions; a one-time answer must never become a saved rule.
 *
 * @param options The options `agy` offered.
 * @param allowed Whether OpenCode allowed the action.
 *
 * @returns The one-time option or `cancelled` when only a persistent decision would match.
 */
export function answerPermission(options: readonly PermissionOption[], allowed: boolean): RequestPermissionResponse {
  const kind = allowed ? 'allow_once' : 'reject_once';
  const option = options.find((candidate) => candidate.kind === kind);

  return option ? { outcome: { outcome: 'selected', optionId: option.optionId } } : { outcome: { outcome: 'cancelled' } };
}

/**
 * Says why `ctx.permission.assert` refused, for the user: `agy` itself only reports "user denied", whatever the
 * cause (a deny rule, the user's decline, nobody present to approve, a session OpenCode no longer knows).
 *
 * @param error What `assert` rejected with.
 *
 * @returns The error's message, else its tag (`Permission.DeclinedError`), else a fixed text.
 */
export function refusalReason(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) {
    return error.message;
  }

  const tag: unknown = error !== null && typeof error === 'object' ? Reflect.get(error, '_tag') : undefined;

  return typeof tag === 'string' && tag.length > 0 ? tag : 'OpenCode gave no reason.';
}

function resourcesOf(action: string, title: string, rawInput: unknown, paths: readonly string[] | undefined): string[] {
  if (action === 'shell') {
    const command = stringField(rawInput, 'command');

    return [command ?? title];
  }

  if (paths && paths.length > 0) {
    return [...paths];
  }

  return [stringField(rawInput, 'path') ?? stringField(rawInput, 'url') ?? title];
}

function stringField(value: unknown, key: string): string | undefined {
  if (value === null || typeof value !== 'object' || !(key in value)) {
    return undefined;
  }

  const field: unknown = Reflect.get(value, key);

  return typeof field === 'string' && field.length > 0 ? field : undefined;
}
