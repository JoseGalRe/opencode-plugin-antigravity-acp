import type { PromptMessage } from '../ai-sdk/ai-sdk.types.ts';

/**
 * One content part of an OpenCode user message: text or a file.
 */
export type UserPart = Extract<PromptMessage, { role: 'user' }>['content'][number];

/**
 * A file part of an OpenCode user message, such as an attached image or document.
 */
export type FilePart = Extract<UserPart, { type: 'file' }>;

/**
 * A file attached to a user message that `agy` reads from disk: anything but text and images, unless `agy` takes it
 * embedded (audio, video and PDF up to 20 MB with agy 1.5.27). `agy` 1.5.16 ignores such files embedded in the prompt,
 * and reads one it is given a `resource_link` to.
 */
export type StagedFile = {
  /**
   * The file's bytes.
   */
  readonly data: Uint8Array;
  /**
   * Its media type (`application/pdf`).
   */
  readonly mediaType: string;
  /**
   * The name OpenCode gave it (`report.pdf`); `undefined` when it has none.
   */
  readonly filename: string | undefined;
};

/**
 * Writes an attached file where `agy` can read it, and says where.
 *
 * @param file The file to write.
 *
 * @returns The absolute path of the written file.
 *
 * @example
 * ```ts
 * const stageFile: StageFile = (file) => attachments.write(file);
 * ```
 */
export type StageFile = (file: StagedFile) => Promise<string>;

/**
 * Says whether `agy` takes audio, video and PDF files embedded in the prompt. Called only for a prompt that has such
 * a file.
 *
 * @returns Resolves to `true` when it does; a rejection fails the prompt's conversion.
 *
 * @example
 * ```ts
 * const embedsMedia: EmbedsMedia = () => runtime.embedsMedia();
 * ```
 */
export type EmbedsMedia = () => Promise<boolean>;

/**
 * An audio or video file of the user's message as OpenCode stored it, which OpenCode itself does not hand to the
 * model: OpenCode 2.5.0 gives audio and video only to Gemini's own APIs (`generate-content`, `interactions`) and puts
 * its refusal in their place for an `ai-sdk` model such as an `antigravity` one.
 */
export type HeldFile = {
  /**
   * The file's name, as OpenCode's refusal quotes it (`clip.mp4`).
   */
  readonly filename: string;
  /**
   * Its media type (`video/mp4`, `audio/wav`).
   */
  readonly mediaType: string;
  /**
   * Its bytes, in base64, as OpenCode stores an inline file.
   */
  readonly data: string;
};

/**
 * One message of OpenCode's `context` hook (`event.messages`), as much of it as telling conversation messages from
 * OpenCode's own harness notices needs.
 */
export type ContextMessage = {
  /**
   * The message's role (`system`, `user`, `assistant`, `tool`).
   */
  readonly role: string;
  /**
   * The stored session message's metadata, for reading only; `undefined` when none was recorded.
   */
  readonly metadata?: Readonly<Record<string, unknown>> | undefined;
};

/**
 * Reads the audio and video files of the user's message being answered, as OpenCode stored them. Called at most once
 * per prompt, and only when OpenCode refused one of them.
 *
 * @returns Resolves to the files, or none when they cannot be read; it does not reject.
 *
 * @example
 * ```ts
 * const heldFiles: HeldFiles = () => context.heldFiles?.(sessionID) ?? Promise.resolve([]);
 * ```
 */
export type HeldFiles = () => Promise<readonly HeldFile[]>;
