import { createElement, insert, setProp } from '@opentui/solid';
import { createSignal } from 'solid-js';

import { PROVIDER_ID } from './opencode/models/models.types.ts';
import {
  formatUsageError,
  isUsageSnapshot,
  readSidebarMode,
  toggleSidebarMode,
  usageRows,
  usedProvider,
} from './opencode/usage-view/usage-view.ts';
import { USAGE_RPC } from './opencode/usage/usage.types.ts';

import type { SidebarMode, SidebarState, UsageRow } from './opencode/usage-view/usage-view.types.ts';
import type { Plugin } from '@opencode/plugin/tui';
import type { DomNode, JSX } from '@opentui/solid';

/**
 * The title of the quota dialog and of the command that opens it.
 */
const TITLE = 'Antigravity usage';

/**
 * The heading of the quota's section in the session sidebar.
 */
const SIDEBAR_TITLE = 'Antigravity';

/**
 * An OpenTUI `<text>` with one line in it, as JSX would build `<text fg={color}>{content}</text>`.
 *
 * @param content The line.
 * @param color A theme color, such as `context.theme.text.muted`.
 * @param bold `true` to set the line in bold, as a section heading.
 *
 * @returns The element.
 */
function textNode(content: string, color: unknown, bold = false): DomNode {
  const text = createElement('text');

  setProp(text, 'fg', color);

  if (bold) {
    const strong = createElement('b');

    insert(strong, content);
    insert(text, strong);
  } else {
    insert(text, content);
  }

  return text;
}

/**
 * Registers the command `antigravity.usage` (palette and `/agy-usage`), which shows the quota as a table, a section of
 * the session sidebar that keeps it in view, and the command `antigravity.sidebar`, which turns that section on or
 * off. Both read the server part's `antigravity` RPC; the sidebar follows its `updated` event, sent after each turn,
 * and stays empty while there is no quota to show. When it shows comes from the plugin option `sidebar`
 * (`SidebarMode`), unless the toggle chose otherwise.
 *
 * @param context The TUI plugin context.
 *
 * @returns Stops following the `updated` event.
 */
function setup(context: Plugin.Context): Plugin.Cleanup {
  const option = readSidebarMode(context.options.sidebar);

  const location = context.location ?? context.data.location.default();
  const rpc = context.client.rpc(USAGE_RPC);

  const syncing = new Set<string>();

  const [rows, setRows] = createSignal<UsageRow[]>([]);

  const [stored, updateStored] = context.storage.store<SidebarState>('sidebar', {
    initial: {
      mode: null,
    },
  });

  function sidebarMode(): SidebarMode {
    return stored.mode ?? option;
  }

  function messagesOf(sessionID: string): ReturnType<Plugin.Context['data']['session']['message']['list']> {
    // The list stays empty until the TUI has loaded the session's messages: ask once per session.
    if (!syncing.has(sessionID)) {
      syncing.add(sessionID);
      context.data.session.message.sync(sessionID).catch(hide);
    }

    return context.data.session.message.list(sessionID);
  }

  function shownIn(sessionID: string): boolean {
    const mode = sidebarMode();

    return (
      mode === 'always' ||
      (mode === 'session' && usedProvider(PROVIDER_ID, context.data.session.get(sessionID), messagesOf(sessionID)))
    );
  }

  function toggleMode(draft: SidebarState): void {
    draft.mode = toggleSidebarMode(sidebarMode(), option);
  }

  async function toggleCallback(): Promise<void> {
    await updateStored(toggleMode);

    context.ui.toast.show({
      message: sidebarMode() === 'off' ? 'Antigravity sidebar hidden' : `Antigravity sidebar: ${sidebarMode()}`,
    });
  }

  function show(snapshot: unknown): void {
    setRows(isUsageSnapshot(snapshot) ? usageRows(snapshot, Date.now()) : []);
  }

  function hide(): void {
    setRows([]);
  }

  function updatedCallback(event: { readonly data: unknown }): void {
    show(event.data);
  }

  async function runCallback(): Promise<void> {
    let message = 'The quota came in an unknown shape.';

    try {
      const route = context.ui.router.current();
      const snapshot = await rpc.usage(route.type === 'session' ? { sessionID: route.sessionID } : {}, { location });

      const options = isUsageSnapshot(snapshot) ? usageRows(snapshot, Date.now()) : [];

      // Session counts are a point-in-time reading, not part of the sidebar's live account updates.
      setRows(options.filter((row) => row.category !== 'Session'));

      if (options.length > 0) {
        await context.ui.dialog.select({ title: TITLE, options });

        return;
      }

      if (isUsageSnapshot(snapshot)) {
        message = 'agy reported no quota.';
      }
    } catch (error: unknown) {
      message = formatUsageError(error);
    }

    await context.ui.dialog.alert({ title: TITLE, message });
  }

  function layerCallback(): ReturnType<Parameters<Plugin.Context['keymap']['layer']>[0]> {
    return {
      mode: 'global',
      commands: [
        {
          id: 'antigravity.usage',
          title: TITLE,
          group: 'Antigravity',
          palette: true,
          slash: {
            name: 'agy-usage',
          },
          run: runCallback,
        },
        {
          id: 'antigravity.sidebar',
          title: 'Antigravity: toggle sidebar',
          group: 'Antigravity',
          palette: true,
          run: toggleCallback,
        },
      ],
    };
  }

  function rowNode(row: UsageRow): DomNode {
    const line = createElement('box');

    setProp(line, 'flexDirection', 'row');
    setProp(line, 'justifyContent', 'space-between');

    insert(line, [textNode(row.label, context.theme.text.base), textNode(row.detail, context.theme.text.muted)]);

    return line;
  }

  function sidebarCallback(input: { readonly sessionID: string }): JSX.Element {
    const section = createElement('box');

    function sectionNodes(): DomNode[] {
      const current = rows();

      if (current.length === 0 || !shownIn(input.sessionID)) {
        return [];
      }

      return [textNode(SIDEBAR_TITLE, context.theme.text.base, true), ...current.map(rowNode)];
    }

    insert(section, sectionNodes);

    return section;
  }

  rpc.usage({}, { location }).then(show, hide);

  context.ui.slot({ append: 'sidebar.content', render: sidebarCallback });
  context.keymap.layer(layerCallback);

  return rpc.events.on('updated', updatedCallback);
}

/**
 * The OpenCode TUI plugin, the package's `./tui` export. A plain object, like the server part: `Plugin.define` only
 * returns its argument, and a value import would bundle `@opencode/plugin/tui`. `@opentui/solid` and `solid-js` stay
 * imports: OpenCode's TUI hands the plugin its own copies of them. The id is not the package name: the TUI stores the
 * plugin's state under `plugin.<id>.<key>`, and refuses a segment with `@` or `/` (`Invalid storage segment`).
 */
const plugin: Plugin.Definition = {
  id: 'josegalre-opencode-plugin-antigravity-acp.tui',
  setup,
};

export default plugin;
