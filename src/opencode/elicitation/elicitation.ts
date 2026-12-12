import { regexes } from 'zod';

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
 * Only compile anchored sequences of simple atoms with at most one repetition, at the end.
 * A pattern supplied by an agent must not be able to tie up the editor with exponential backtracking.
 */
const SIMPLE_PATTERN = /^\^(?:[a-zA-Z0-9 _/-]|\\[dws]|\[[a-zA-Z0-9 _/-]+\])+(?:[+*?]|\{\d{1,3}(?:,\d{0,3})?\})?\$$/u;

/**
 * Constraints to show alongside the prompt. Defaults are suggestions, never answers on the user's behalf.
 */
const HINTS = {
  minimum: 'Minimum',
  maximum: 'Maximum',
  minLength: 'Minimum length',
  maxLength: 'Maximum length',
  minItems: 'Minimum selections',
  maxItems: 'Maximum selections',
  format: 'Format',
  pattern: 'Pattern',
  default: 'Default',
} as const;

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

  const schema = fieldOf(request, 'requestedSchema');
  const properties = fieldOf(schema, 'properties');
  const required: unknown = fieldOf(schema, 'required') ?? [];

  if (
    !isRecord(properties) ||
    !Array.isArray(required) ||
    !required.every((key: unknown): key is string => typeof key === 'string' && Object.hasOwn(properties, key))
  ) {
    return undefined;
  }

  const keys = Object.keys(properties);
  const patterns = new Map<string, RegExp>();

  const others = new Set(
    keys.filter((key) => key.endsWith(OTHER_SUFFIX) && hasChoices(properties[key.slice(0, -OTHER_SUFFIX.length)])),
  );

  const questions: OpenCodeQuestion[] = [];
  const fields: FormField[] = [];

  for (const key of keys) {
    const property = properties[key];
    const pattern = fieldOf(property, 'pattern');

    if (pattern != null) {
      if (typeof pattern !== 'string' || pattern.length > 256 || !SIMPLE_PATTERN.test(pattern)) {
        return undefined;
      }

      try {
        patterns.set(key, new RegExp(pattern, 'u'));
      } catch {
        // Bad character ranges or reversed repetition bounds.
        return undefined;
      }
    }

    if (others.has(key)) {
      if (fieldOf(property, 'type') !== 'string' || hasChoices(property)) {
        return undefined;
      }

      continue;
    }

    const field = formFieldOf(key, property, others.has(`${key}${OTHER_SUFFIX}`) ? `${key}${OTHER_SUFFIX}` : undefined);

    if (!field) {
      return undefined;
    }

    if ('choices' in field) {
      // OpenCode returns labels, not indexes. Empty, repeated or reserved labels cannot round-trip.
      const labels = new Set(field.choices.map(({ label }) => label));

      if (labels.size !== field.choices.length || labels.has('') || labels.has(QUESTION_RESULT.unanswered)) {
        return undefined;
      }
    }

    fields.push(field);
    questions.push(questionOf(field, property, request.message, questions.length + 1, required.includes(key)));
  }

  return fields.length > 0 ? { questions, fields, properties, required, patterns } : undefined;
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
 * @returns `accept` for a complete valid answer, `decline` when the user skipped every question, or `cancel` on
 * dismissal, invalid input or failure.
 */
export function elicitationAnswer(form: QuestionForm, result: CallToolResult): CreateElicitationResponse {
  if (result.isError) {
    return { action: 'cancel' };
  }

  const text = result.content.map((item) => (item.type === 'text' ? item.text : '')).join('');
  const answers = answersOf(text, form.questions);

  if (!answers) {
    const fallback = form.fields.map(freeTextKey).find((key) => key !== undefined);

    return fallback === undefined ? { action: 'cancel' } : checkedAnswer(form, { [fallback]: text });
  }

  if (answers.every((answer) => answer === QUESTION_RESULT.unanswered)) {
    return { action: 'decline' };
  }

  const entries: [string, FormContent[string]][] = [];

  for (const [index, field] of form.fields.entries()) {
    const values = contentOf(field, answers[index]);

    if (!values) {
      return { action: 'cancel' };
    }

    entries.push(...Object.entries(values));
  }

  return checkedAnswer(form, Object.fromEntries(entries));
}

function checkedAnswer(form: QuestionForm, content: FormContent): CreateElicitationResponse {
  if (!form.required.every((key) => Object.hasOwn(content, key))) {
    return { action: 'cancel' };
  }

  for (const [key, value] of Object.entries(content)) {
    if (!fits(form.properties[key], value, form.patterns.get(key))) {
      return { action: 'cancel' };
    }
  }

  return { action: 'accept', content };
}

function fits(schema: unknown, value: FormContent[string], pattern: RegExp | undefined): boolean {
  if (typeof value === 'boolean') {
    return true;
  }

  if (typeof value === 'number') {
    return inRange(value, fieldOf(schema, 'minimum'), fieldOf(schema, 'maximum'));
  }

  if (Array.isArray(value)) {
    return inRange(value.length, fieldOf(schema, 'minItems'), fieldOf(schema, 'maxItems'));
  }

  // JSON Schema counts code points, not UTF-16 units or grapheme clusters.
  const length = Array.from(value).length;

  if (!inRange(length, fieldOf(schema, 'minLength'), fieldOf(schema, 'maxLength')) || (pattern && !pattern.test(value))) {
    return false;
  }

  const format = fieldOf(schema, 'format');

  switch (format) {
    case 'date':
      return regexes.date.test(value);
    case 'date-time':
      return regexes.datetime({ offset: true }).test(value);
    case 'email':
      return regexes.email.test(value);
    case 'uri':
      return !/\s/u.test(value) && URL.canParse(value);
    default:
      return format == null;
  }
}

function inRange(value: number, min: unknown, max: unknown): boolean {
  return (typeof min !== 'number' || value >= min) && (typeof max !== 'number' || value <= max);
}

function formFieldOf(key: string, schema: unknown, other: string | undefined): FormField | undefined {
  const type = fieldOf(schema, 'type');

  switch (type) {
    case 'string': {
      const choices = choicesOf(schema);

      if (choices) {
        return { kind: 'single', key, choices, other };
      }

      return fieldOf(schema, 'oneOf') == null && fieldOf(schema, 'enum') == null ? { kind: 'text', key, type } : undefined;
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
function questionOf(field: FormField, schema: unknown, message: string, number: number, required: boolean): OpenCodeQuestion {
  const title = firstText(fieldOf(schema, 'title'));
  const description = firstText(fieldOf(schema, 'description'));

  const labelled = title !== undefined && description !== undefined && title !== description;
  const prompt = (labelled ? description : (title ?? description ?? firstText(message))) ?? field.key;
  const hints = required ? ['Required'] : [];

  for (const [key, name] of Object.entries(HINTS)) {
    const value = fieldOf(schema, key);

    if (key === 'default' && value != null && 'choices' in field) {
      const defaults: unknown[] = Array.isArray(value) ? value : [value];
      const labels = field.choices.filter((choice) => defaults.includes(choice.value)).map(({ label }) => label);

      if (labels.length > 0) {
        hints.push(`${name}: ${labels.join(', ')}`);
      }
    } else if (value != null) {
      hints.push(`${name}: ${typeof value === 'string' ? value : JSON.stringify(value)}`);
    }
  }

  const question = hints.length > 0 ? `${prompt} (${hints.join('; ')})` : prompt;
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
 * @returns The answers including OpenCode's skipped markers, or `undefined` for another shape.
 */
function answersOf(text: string, questions: readonly OpenCodeQuestion[]): string[] | undefined {
  const { prefix, suffix } = QUESTION_RESULT;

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

    answers.push(rest.slice(0, end));
    rest = rest.slice(end + (next ? 3 : 1));
  }

  return answers;
}

function contentOf(field: FormField, answer: string | undefined): FormContent | undefined {
  if (!answer || answer === QUESTION_RESULT.unanswered) {
    return {};
  }

  switch (field.kind) {
    case 'single': {
      const choice = field.choices.find(({ label }) => label === answer);

      if (choice) {
        return { [field.key]: choice.value };
      }

      return field.other === undefined ? undefined : { [field.other]: answer };
    }

    case 'multiple': {
      const { picked, rest } = pickChoices(answer, field.choices);

      if ((rest !== '' && field.other === undefined) || new Set(picked).size !== picked.length) {
        return undefined;
      }

      return {
        ...(picked.length > 0 ? { [field.key]: picked } : {}),
        ...(rest !== '' && field.other !== undefined ? { [field.other]: rest } : {}),
      };
    }

    case 'boolean': {
      return answer === 'Yes' || answer === 'No' ? { [field.key]: answer === 'Yes' } : undefined;
    }

    default: {
      if (field.type === 'string') {
        return { [field.key]: answer };
      }

      const value = Number(answer);
      const valid = field.type === 'integer' ? Number.isSafeInteger(value) : Number.isFinite(value);

      return valid && /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[Ee][+-]?\d+)?$/u.test(answer.trim()) ? { [field.key]: value } : undefined;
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
