import { HEADER_LIMIT, QUESTION_RESULT } from './elicitation.types.ts';

import type { CallToolResult } from '../../mcp/bridge/bridge.types.ts';
import type {
  FieldChoice,
  FormContent,
  FormField,
  OpenCodeQuestion,
  PickedChoices,
  QuestionForm,
  QuestionOption,
} from './elicitation.types.ts';
import type { CreateElicitationRequest, CreateElicitationResponse } from '@agentclientprotocol/sdk';

/**
 * The end of the key of a field that takes a free-text answer to the field before it (`q1_other` for `q1`).
 */
const OTHER_SUFFIX = '_other';

/**
 * The choices a `boolean` field is asked with, `true` first.
 */
const BOOLEAN_OPTIONS: readonly QuestionOption[] = [
  {
    label: 'Yes',
    description: '',
  },
  {
    label: 'No',
    description: '',
  },
];

/**
 * Turns an `elicitation/create` form into the input of OpenCode's `question` tool: one question per field, with its
 * choices. A field `<key>_other` next to a field `<key>` with choices is not asked on its own: OpenCode always lets the
 * user type an answer, and a typed one goes there.
 *
 * @param request The request `agy` sent.
 *
 * @returns The questions and the fields to read the answers into, or `undefined` when the request is not a form or
 * holds a field OpenCode cannot ask (an array without choices, a type it does not know) or none at all.
 */
export function questionFormOf(request: CreateElicitationRequest): QuestionForm | undefined {
  if (request.mode !== 'form') {
    return undefined;
  }

  const properties = fieldOf(fieldOf(request, 'requestedSchema'), 'properties');

  if (!isRecord(properties)) {
    return undefined;
  }

  const keys = Object.keys(properties);

  const others = new Set(
    keys.filter((key) => key.endsWith(OTHER_SUFFIX) && hasChoices(properties[key.slice(0, -OTHER_SUFFIX.length)])),
  );

  const questions: OpenCodeQuestion[] = [];
  const fields: FormField[] = [];

  for (const key of keys) {
    if (others.has(key)) {
      continue;
    }

    const schema = properties[key];
    const field = formFieldOf(key, schema, others.has(`${key}${OTHER_SUFFIX}`) ? `${key}${OTHER_SUFFIX}` : undefined);

    if (!field) {
      return undefined;
    }

    fields.push(field);
    questions.push(questionOf(field, schema, request.message, questions.length + 1));
  }

  return fields.length > 0 ? { questions, fields } : undefined;
}

/**
 * Turns what OpenCode's `question` tool returned into the answer to the form. A failed call (the user dismissed the
 * questions, or the turn ended first) cancels the form. A choice's label becomes its value, and a typed answer goes to
 * the field's `_other` field when it has one. A result in a shape this does not read is handed over whole as the
 * free-text answer of the first field that takes one, so the user's answer still reaches `agy`.
 *
 * @param form The form the questions were built from.
 * @param result What the `question` tool returned.
 *
 * @returns `accept` with the content, or `cancel`.
 */
export function elicitationAnswer(form: QuestionForm, result: CallToolResult): CreateElicitationResponse {
  if (result.isError) {
    return { action: 'cancel' };
  }

  const text = result.content.map((item) => (item.type === 'text' ? item.text : '')).join('');
  const answers = answersOf(text, form.questions);

  if (!answers) {
    const fallback = form.fields.map(freeTextKey).find((key) => key !== undefined);

    return fallback === undefined ? { action: 'cancel' } : { action: 'accept', content: { [fallback]: text } };
  }

  const content: FormContent = {};

  for (const [index, field] of form.fields.entries()) {
    Object.assign(content, contentOf(field, answers[index]));
  }

  return { action: 'accept', content };
}

function formFieldOf(key: string, schema: unknown, other: string | undefined): FormField | undefined {
  const type = fieldOf(schema, 'type');

  switch (type) {
    case 'string': {
      const choices = choicesOf(schema);

      return choices ? { kind: 'single', key, choices, other } : { kind: 'text', key, type };
    }

    case 'array': {
      const choices = choicesOf(fieldOf(schema, 'items'));

      return choices ? { kind: 'multiple', key, choices, other } : undefined;
    }

    case 'boolean': {
      return { kind: 'boolean', key };
    }

    case 'number':
    case 'integer': {
      return { kind: 'text', key, type };
    }

    default: {
      return undefined;
    }
  }
}

/**
 * Words one field as a question. OpenCode shows `header` as the field's title and `question` under it, so a field with
 * a title and a description of its own gets both; one that holds only its question (`agy`'s) is numbered instead, so
 * the question shows once.
 */
function questionOf(field: FormField, schema: unknown, message: string, number: number): OpenCodeQuestion {
  const title = firstText(fieldOf(schema, 'title'));
  const description = firstText(fieldOf(schema, 'description'));

  const labelled = title !== undefined && description !== undefined && title !== description;
  const question = (labelled ? description : (title ?? description ?? firstText(message))) ?? field.key;
  const label = labelled ? title : `Question ${number}`;
  const header = label.length > HEADER_LIMIT ? `${label.slice(0, HEADER_LIMIT - 1)}…` : label;

  switch (field.kind) {
    case 'single': {
      return { question, header, options: field.choices.map(optionOf) };
    }

    case 'multiple': {
      return { question, header, options: field.choices.map(optionOf), multiple: true };
    }

    case 'boolean': {
      return { question, header, options: BOOLEAN_OPTIONS };
    }

    default: {
      return { question, header, options: [] };
    }
  }
}

function optionOf(choice: FieldChoice): QuestionOption {
  return { label: choice.label, description: choice.description };
}

function hasChoices(schema: unknown): boolean {
  return choicesOf(schema) !== undefined || choicesOf(fieldOf(schema, 'items')) !== undefined;
}

/**
 * The choices of a schema: titled ones from `oneOf` or `anyOf` (`{ const, title }`), plain ones from `enum`.
 */
function choicesOf(schema: unknown): FieldChoice[] | undefined {
  const titled = fieldOf(schema, 'oneOf') ?? fieldOf(schema, 'anyOf');

  if (Array.isArray(titled) && titled.length > 0) {
    const choices = titled.map((option: unknown): FieldChoice | undefined => {
      const value = fieldOf(option, 'const');

      return typeof value === 'string'
        ? {
            value,
            label: firstText(fieldOf(option, 'title')) ?? value,
            description: firstText(fieldOf(option, 'description')) ?? '',
          }
        : undefined;
    });

    return choices.every((choice) => choice !== undefined) ? choices : undefined;
  }

  const plain = fieldOf(schema, 'enum');

  if (Array.isArray(plain) && plain.length > 0 && plain.every((value) => typeof value === 'string')) {
    return plain.map((value) => ({ value, label: value, description: '' }));
  }

  return undefined;
}

/**
 * Reads each question's answer out of the `question` tool's text (`QUESTION_RESULT`), knowing the questions in order.
 *
 * @returns The answers, `''` for an unanswered question, or `undefined` when the text is in another shape.
 */
function answersOf(text: string, questions: readonly OpenCodeQuestion[]): string[] | undefined {
  const { prefix, suffix, unanswered } = QUESTION_RESULT;

  if (!text.startsWith(prefix) || !text.endsWith(suffix)) {
    return undefined;
  }

  const answers: string[] = [];

  let rest = text.slice(prefix.length, text.length - suffix.length);

  for (const [index, { question }] of questions.entries()) {
    const head = `"${question}"="`;

    if (!rest.startsWith(head)) {
      return undefined;
    }

    rest = rest.slice(head.length);

    const next = questions[index + 1];
    const end = next ? rest.indexOf(`", "${next.question}"="`) : rest.length - 1;

    if (end < 0 || (!next && !rest.endsWith('"'))) {
      return undefined;
    }

    const answer = rest.slice(0, end);

    answers.push(answer === unanswered ? '' : answer);
    rest = rest.slice(end + (next ? 3 : 1));
  }

  return answers;
}

function contentOf(field: FormField, answer: string | undefined): FormContent {
  if (!answer) {
    return {};
  }

  switch (field.kind) {
    case 'single': {
      const choice = field.choices.find(({ label }) => label === answer);

      return choice ? { [field.key]: choice.value } : { [field.other ?? field.key]: answer };
    }

    case 'multiple': {
      const { picked, rest } = pickChoices(answer, field.choices);

      return {
        ...(picked.length > 0 ? { [field.key]: picked } : {}),
        ...(rest !== '' && field.other !== undefined ? { [field.other]: rest } : {}),
      };
    }

    case 'boolean': {
      return answer === 'Yes' || answer === 'No' ? { [field.key]: answer === 'Yes' } : {};
    }

    default: {
      if (field.type === 'string') {
        return { [field.key]: answer };
      }

      const value = Number(answer);
      const valid = field.type === 'integer' ? Number.isInteger(value) : Number.isFinite(value);

      return valid ? { [field.key]: value } : {};
    }
  }
}

/**
 * Reads the labels a multiple-choice answer starts with (OpenCode joins them with `, `), longest label first so one
 * that holds another is read whole; what is left is the user's typed answer.
 */
function pickChoices(answer: string, choices: readonly FieldChoice[]): PickedChoices {
  const longestFirst = choices.toSorted((a, b) => b.label.length - a.label.length);
  const picked: string[] = [];

  let rest = answer;
  let choice = leadingChoice(rest, longestFirst);

  while (choice) {
    picked.push(choice.value);
    rest = rest.slice(Math.min(rest.length, choice.label.length + 2));
    choice = leadingChoice(rest, longestFirst);
  }

  return { picked, rest };
}

/**
 * The choice whose label the text starts with, as the whole text or followed by OpenCode's `, `.
 */
function leadingChoice(text: string, choices: readonly FieldChoice[]): FieldChoice | undefined {
  return choices.find(({ label }) => text === label || text.startsWith(`${label}, `));
}

function freeTextKey(field: FormField): string | undefined {
  switch (field.kind) {
    case 'single':
    case 'multiple': {
      return field.other;
    }

    case 'text': {
      return field.type === 'string' ? field.key : undefined;
    }

    default: {
      return undefined;
    }
  }
}

function firstText(...values: unknown[]): string | undefined {
  return values.find((value): value is string => typeof value === 'string' && value.trim().length > 0);
}

function fieldOf(value: unknown, key: string): unknown {
  return isRecord(value) ? value[key] : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
