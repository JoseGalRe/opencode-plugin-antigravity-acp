/**
 * The longest `header` OpenCode's `question` tool takes, in characters; a longer field title is cut and ends with `…`.
 */
export const HEADER_LIMIT: number = 30;

/**
 * The OpenCode tool an `elicitation/create` form is asked through.
 */
export const QUESTION_TOOL: string = 'question';

/**
 * How OpenCode's `question` tool words its result for the model (OpenCode 2.5): the answers, as
 * `"<question>"="<answer>, <answer>"` joined by `, `, between these two texts. An unanswered question reads
 * `Unanswered`.
 */
export const QUESTION_RESULT: QuestionResultText = {
  prefix: 'User has answered your questions: ',
  suffix: ". You can now continue with the user's answers in mind.",
  unanswered: 'Unanswered',
};

/**
 * The fixed texts of the `question` tool's result.
 */
export type QuestionResultText = {
  /**
   * What the result starts with, before the first answer.
   */
  readonly prefix: string;
  /**
   * What the result ends with, after the last answer.
   */
  readonly suffix: string;
  /**
   * What stands for a question the user left without an answer.
   */
  readonly unanswered: string;
};

/**
 * One choice of a question, as OpenCode's `question` tool takes it.
 */
export type QuestionOption = {
  /**
   * The text the user picks; the answer carries it back.
   */
  readonly label: string;
  /**
   * What the choice means; empty when the form gave nothing.
   */
  readonly description: string;
};

/**
 * One question, as OpenCode's `question` tool takes it in `questions`.
 */
export type OpenCodeQuestion = {
  /**
   * The whole question: the field's description when it also has a title, else its title, its description, the
   * form's message or its key.
   */
  readonly question: string;
  /**
   * The short label OpenCode shows above it: the field's title when it also has a description, else `Question <n>`
   * (its place in the form); cut to `HEADER_LIMIT` characters.
   */
  readonly header: string;
  /**
   * The choices; empty for a field that takes free text, which OpenCode always offers.
   */
  readonly options: readonly QuestionOption[];
  /**
   * `true` when the user may pick several choices; omitted otherwise.
   */
  readonly multiple?: true;
};

/**
 * One choice of a form field: the value `agy` expects back and the label the user sees.
 */
export type FieldChoice = {
  /**
   * The value the answer sends for this choice (`agy` numbers them: `"1"`, `"2"`, …).
   */
  readonly value: string;
  /**
   * The text shown for it, and how OpenCode's answer names it.
   */
  readonly label: string;
  /**
   * What the choice means, from the form; empty when it gave nothing.
   */
  readonly description: string;
};

/**
 * How one field of the form is asked and answered.
 */
export type FormField =
  | {
      /**
       * One choice among `choices`: a `string` field with `oneOf` or `enum`.
       */
      readonly kind: 'single';
      /**
       * The field's key in the form.
       */
      readonly key: string;
      /**
       * The choices, in the form's order.
       */
      readonly choices: readonly FieldChoice[];
      /**
       * The key of the field that takes a free-text answer to this one (`agy`'s `q1_other` for `q1`), if the form has
       * one.
       */
      readonly other: string | undefined;
    }
  | {
      /**
       * Any number of `choices`: an `array` field whose `items` have `anyOf` or `enum`.
       */
      readonly kind: 'multiple';
      /**
       * The field's key in the form.
       */
      readonly key: string;
      /**
       * The choices, in the form's order.
       */
      readonly choices: readonly FieldChoice[];
      /**
       * The key of the field that takes a free-text answer to this one, if the form has one.
       */
      readonly other: string | undefined;
    }
  | {
      /**
       * Yes or no: a `boolean` field.
       */
      readonly kind: 'boolean';
      /**
       * The field's key in the form.
       */
      readonly key: string;
    }
  | {
      /**
       * Free text: a `string`, `number` or `integer` field without choices.
       */
      readonly kind: 'text';
      /**
       * The field's key in the form.
       */
      readonly key: string;
      /**
       * The field's JSON type; a number type takes the answer only when it reads as one.
       */
      readonly type: 'string' | 'number' | 'integer';
    };

/**
 * An `elicitation/create` form turned into a call to OpenCode's `question` tool.
 */
export type QuestionForm = {
  /**
   * The original field schemas, including the hidden write-in fields, for checking the final answer.
   */
  readonly properties: Readonly<Record<string, unknown>>;
  /**
   * Only the patterns the adapter can check with bounded work, compiled before asking.
   */
  readonly patterns: ReadonlyMap<string, RegExp>;
  /**
   * Keys that must be present in an accepted answer.
   */
  readonly required: readonly string[];
  /**
   * The `questions` input of the call, one per field, in the form's order.
   */
  readonly questions: readonly OpenCodeQuestion[];
  /**
   * The fields, in the same order as `questions`, to turn the answers back into the form's content.
   */
  readonly fields: readonly FormField[];
};

/**
 * A multiple-choice answer read against the field's choices.
 */
export type PickedChoices = {
  /**
   * The values of the choices the answer named, in its order.
   */
  readonly picked: string[];
  /**
   * What the answer holds besides them: the user's typed answer, or `''`.
   */
  readonly rest: string;
};

/**
 * The content of an accepted form: each answered field's value under its key.
 */
export type FormContent = Record<string, string | number | boolean | string[]>;
