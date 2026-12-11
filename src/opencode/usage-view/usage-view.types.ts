/**
 * When the TUI's session sidebar shows the Antigravity quota, from the plugin option `sidebar` or the palette's toggle:
 * `session` (the default) only in a session that has used an `antigravity` model, `always` in every session, `off`
 * never.
 */
export type SidebarMode = 'session' | 'always' | 'off';

/**
 * What the TUI keeps in its durable storage, under `sidebar`: survives restarts and stays in step across open TUIs.
 */
export type SidebarState = {
  /**
   * The mode the palette's toggle chose, ahead of the option; `null` follows the option.
   */
  mode: SidebarMode | null;
};

/**
 * The sidebar modes, for checking the option.
 */
export const SIDEBAR_MODES: readonly SidebarMode[] = ['session', 'always', 'off'];

/**
 * A model as OpenCode's session data names it: the part `usedProvider` reads.
 */
export type ModelLike = {
  /**
   * The provider's ID, such as `antigravity`.
   */
  readonly providerID: string;
};

/**
 * A session, or one of its messages, as OpenCode's TUI data hands it over: the part `usedProvider` reads.
 */
export type SessionLike = {
  /**
   * A message's kind, such as `assistant`; absent on a session. `usedProvider` does not read it.
   */
  readonly type?: string;
  /**
   * The session's selected model, or the model that answered a message; absent when there is none.
   */
  readonly model?: ModelLike;
};

/**
 * A quota window as `agy usage --json` names it in a bucket's `window`.
 */
export type UsageWindow = '5h' | 'weekly';

/**
 * The quota windows the TUI shows for each model group, in order: the ones OpenChamber's Antigravity Usage card shows.
 */
export const USAGE_WINDOWS: readonly UsageWindow[] = ['5h', 'weekly'];

/**
 * One row of the TUI's quota table: one window of one model group, shaped as an option of the TUI's select dialog,
 * which draws the category as a heading, the description beside the title and the footer on the right. The sidebar
 * shows the same row as `label` and `detail`.
 */
export type UsageRow = {
  /**
   * The model group: `Gemini models`, `Others`, or the group's own name for a second non-Gemini group.
   */
  readonly category: string;
  /**
   * The window (`5h`, `weekly`), padded so the descriptions line up.
   */
  readonly title: string;
  /**
   * How much of the window is used, such as `12.5% used`; `quota info unavailable` when `agy` did not say.
   */
  readonly description: string;
  /**
   * When the window resets, such as `resets in 3h 12m`; `not used yet` for a window with no reset, or `no reset time`
   * when the share is unknown too.
   */
  readonly footer: string;
  /**
   * The row's position, unique within the table; the dialog answers it when the row is chosen.
   */
  readonly value: number;
  /**
   * The row's short name for the TUI's sidebar, such as `Gemini 5h` or `Others weekly`.
   */
  readonly label: string;
  /**
   * The row's short figures for the TUI's sidebar: the share used (`unavailable` when `agy` did not say) and, when the
   * window has a reset, how long until it, such as `12.5% · 3h 12m`.
   */
  readonly detail: string;
};
