import { describe, expect, it } from 'vite-plus/test';

import { elicitationAnswer, questionFormOf } from './elicitation.ts';
import { QUESTION_RESULT } from './elicitation.types.ts';

import type { CallToolResult } from '../../mcp/bridge/bridge.types.ts';
import type { QuestionForm } from './elicitation.types.ts';
import type { CreateElicitationRequest } from '@agentclientprotocol/sdk';

const AGY_FORM: CreateElicitationRequest = {
  sessionId: 'agy-1',
  toolCallId: 'call-1',
  mode: 'form',
  message: 'The agent has 2 questions.',
  requestedSchema: {
    type: 'object',
    properties: {
      q1: {
        type: 'string',
        title: 'Pick a letter',
        oneOf: [
          { const: '1', title: 'A' },
          { const: '2', title: 'B', description: 'The second one' },
        ],
      },
      q1_other: { type: 'string', title: 'Other', description: 'Optional free-form answer to: Pick a letter' },
      q2: {
        type: 'array',
        title: 'Pick colors',
        items: {
          anyOf: [
            { const: '1', title: 'Red' },
            { const: '2', title: 'Red, dark' },
            { const: '3', title: 'Blue' },
          ],
        },
      },
      q2_other: { type: 'string', title: 'Other' },
    },
  },
};

function form(
  properties: Record<string, unknown>,
  message = 'Fill this in',
  required: string[] = [],
): CreateElicitationRequest {
  return {
    sessionId: 'agy-1',
    mode: 'form',
    message,
    requestedSchema: { type: 'object', properties, required },
  };
}

function result(...answers: Array<[string, string]>): CallToolResult {
  const formatted = answers.map(([question, answer]) => `"${question}"="${answer}"`).join(', ');

  return { content: [{ type: 'text', text: `${QUESTION_RESULT.prefix}${formatted}${QUESTION_RESULT.suffix}` }] };
}

function odd(text: string): CallToolResult {
  return {
    content: [
      { type: 'image', data: 'AA==', mimeType: 'image/png' },
      { type: 'text', text },
    ],
  };
}

function wrapped(inner: string): string {
  return `${QUESTION_RESULT.prefix}${inner}${QUESTION_RESULT.suffix}`;
}

function formOf(request: CreateElicitationRequest): QuestionForm {
  const built = questionFormOf(request);

  if (!built) {
    throw new Error('no form');
  }

  return built;
}

describe('questionFormOf', () => {
  it("asks agy's questions with their choices, and keeps each `_other` field for a typed answer", () => {
    expect(questionFormOf(AGY_FORM)).toMatchObject({
      questions: [
        {
          question: 'Pick a letter',
          header: 'Question 1',
          options: [
            { label: 'A', description: '' },
            { label: 'B', description: 'The second one' },
          ],
        },
        {
          question: 'Pick colors',
          header: 'Question 2',
          options: [
            { label: 'Red', description: '' },
            { label: 'Red, dark', description: '' },
            { label: 'Blue', description: '' },
          ],
          multiple: true,
        },
      ],
      fields: [
        {
          kind: 'single',
          key: 'q1',
          other: 'q1_other',
          choices: [
            { value: '1', label: 'A', description: '' },
            { value: '2', label: 'B', description: 'The second one' },
          ],
        },
        {
          kind: 'multiple',
          key: 'q2',
          other: 'q2_other',
          choices: [
            { value: '1', label: 'Red', description: '' },
            { value: '2', label: 'Red, dark', description: '' },
            { value: '3', label: 'Blue', description: '' },
          ],
        },
      ],
    });
  });

  it('asks plain choices, yes or no, and free text, naming each question as best it can', () => {
    const built = formOf(
      form({
        size: { type: 'string', description: 'Which size?', enum: ['S', 'M'] },
        tags: { type: 'array', items: { type: 'string', enum: ['x', 'y'] } },
        agree: { type: 'boolean', title: 'Do you agree with every one of the terms?' },
        count: { type: 'integer' },
        ratio: { type: 'number', title: '  ' },
        name: { type: 'string', title: 'Name' },
        note_other: { type: 'string', title: 'Note' },
        legal: { type: 'string', title: 'Your full legal name as on the passport', description: 'Used for the ticket' },
        same: { type: 'string', title: 'Same', description: 'Same' },
      }),
    );

    expect(built.questions).toEqual([
      {
        question: 'Which size?',
        header: 'Question 1',
        options: [
          { label: 'S', description: '' },
          { label: 'M', description: '' },
        ],
      },
      {
        question: 'Fill this in',
        header: 'Question 2',
        options: [
          { label: 'x', description: '' },
          { label: 'y', description: '' },
        ],
        multiple: true,
      },
      {
        question: 'Do you agree with every one of the terms?',
        header: 'Question 3',
        options: [
          { label: 'Yes', description: '' },
          { label: 'No', description: '' },
        ],
      },
      { question: 'Fill this in', header: 'Question 4', options: [] },
      { question: 'Fill this in', header: 'Question 5', options: [] },
      { question: 'Name', header: 'Question 6', options: [] },
      { question: 'Note', header: 'Question 7', options: [] },
      { question: 'Used for the ticket', header: 'Your full legal name as on th…', options: [] },
      { question: 'Same', header: 'Question 9', options: [] },
    ]);

    expect(built.fields.map((field) => field.kind)).toEqual([
      'single',
      'multiple',
      'boolean',
      'text',
      'text',
      'text',
      'text',
      'text',
      'text',
    ]);

    expect(formOf(form({ id: { type: 'string', title: '', choices: [] } }, '')).questions[0]?.question).toBe('id');
  });

  it('asks nothing for a request that is not a form, has no fields, or has one OpenCode cannot ask', () => {
    expect(
      questionFormOf({ sessionId: 'agy-1', mode: 'url', message: 'Sign in', elicitationId: 'e1', url: 'https://example.com' }),
    ).toBeUndefined();

    expect(questionFormOf({ sessionId: 'agy-1', mode: 'form', message: 'x' })).toBeUndefined();
    expect(questionFormOf(form({}))).toBeUndefined();
    expect(questionFormOf(form({ files: { type: 'array', items: { type: 'string' } } }))).toBeUndefined();
    expect(questionFormOf(form({ when: { type: 'date' } }))).toBeUndefined();
    expect(questionFormOf(form({ x: { type: 'number' } }, 'X', ['y']))).toBeUndefined();
    expect(questionFormOf(form({ x: { type: 'string', enum: ['a'] }, x_other: { type: 'integer' } }))).toBeUndefined();

    expect(
      questionFormOf(form({ x: { type: 'string', enum: ['a'] }, x_other: { type: 'string', enum: ['b'] } })),
    ).toBeUndefined();

    expect(questionFormOf(form({ pick: { type: 'string', oneOf: [{ const: 'x' }] } }))?.questions[0]?.options).toEqual([
      { label: 'x', description: '' },
    ]);

    expect(questionFormOf(form({ pick: { type: 'string', oneOf: [] } }))).toBeUndefined();
    expect(questionFormOf(form({ pick: { type: 'string', oneOf: [{ const: 1, title: 'x' }] } }))).toBeUndefined();
    expect(questionFormOf(form({ pick: { type: 'string', enum: [] } }))).toBeUndefined();
    expect(questionFormOf(form({ pick: { type: 'array', items: { enum: ['x', ''] } } }))).toBeUndefined();
    expect(questionFormOf(form({ pick: { type: 'string', enum: ['Unanswered'] } }))).toBeUndefined();
    expect(questionFormOf(form({ pick: { type: 'string', enum: ['A', 'A'] } }))).toBeUndefined();
  });
});

describe('elicitationAnswer', () => {
  const agy = formOf(AGY_FORM);

  it('turns labels into their values and a typed answer into the `_other` field', () => {
    expect(elicitationAnswer(agy, result(['Pick a letter', 'B'], ['Pick colors', 'Red, dark, Blue, teal, mint']))).toEqual({
      action: 'accept',
      content: { q1: '2', q2: ['2', '3'], q2_other: 'teal, mint' },
    });

    expect(elicitationAnswer(agy, result(['Pick a letter', 'C'], ['Pick colors', 'Red']))).toEqual({
      action: 'accept',
      content: { q1_other: 'C', q2: ['1'] },
    });

    expect(elicitationAnswer(agy, result(['Pick a letter', QUESTION_RESULT.unanswered], ['Pick colors', 'teal']))).toEqual({
      action: 'accept',
      content: { q2_other: 'teal' },
    });
  });

  it('reads yes or no, numbers and text, and omits unanswered optional fields', () => {
    const fields = formOf(
      form({
        size: { type: 'string', title: 'Size', enum: ['S', 'M'] },
        tags: { type: 'array', title: 'Tags', items: { enum: ['x', 'y'] } },
        agree: { type: 'boolean', title: 'Agree' },
        count: { type: 'integer', title: 'Count' },
        ratio: { type: 'number', title: 'Ratio' },
        name: { type: 'string', title: 'Name' },
      }),
    );

    expect(
      elicitationAnswer(
        fields,
        result(['Size', 'S'], ['Tags', 'x'], ['Agree', 'No'], ['Count', '3'], ['Ratio', '0.5'], ['Name', 'Ada']),
      ),
    ).toEqual({ action: 'accept', content: { size: 'S', tags: ['x'], agree: false, count: 3, ratio: 0.5, name: 'Ada' } });

    expect(
      elicitationAnswer(
        fields,
        result(['Size', 'M'], ['Tags', 'y'], ['Agree', 'Yes'], ['Count', ''], ['Ratio', ''], ['Name', '']),
      ),
    ).toEqual({
      action: 'accept',
      content: { size: 'M', tags: ['y'], agree: true },
    });
  });

  it.each(['^(a+)+$', '^[z-a]+$', `^${'a'.repeat(255)}$`, 3])('refuses unsupported patterns before asking: %s', (pattern) => {
    expect(questionFormOf(form({ key: { type: 'string', pattern } }))).toBeUndefined();
  });

  it('shows constraints and defaults without silently supplying them, even for required fields', () => {
    const fields = formOf(
      form(
        {
          count: { type: 'integer', title: 'Count', minimum: 0, maximum: 10, default: 0 },
          agree: { type: 'boolean', title: 'Agree', default: false },
        },
        'Settings',
        ['count'],
      ),
    );

    const count = 'Count (Required; Minimum: 0; Maximum: 10; Default: 0)';
    const agree = 'Agree (Default: false)';

    expect(fields.questions.map(({ question }) => question)).toEqual([count, agree]);

    expect(elicitationAnswer(fields, result([count, '0'], [agree, 'Unanswered']))).toEqual({
      action: 'accept',
      content: { count: 0 },
    });

    expect(elicitationAnswer(fields, result([count, 'Unanswered'], [agree, 'No']))).toEqual({ action: 'cancel' });
    expect(elicitationAnswer(fields, result([count, 'abc'], [agree, 'Yes']))).toEqual({ action: 'cancel' });
    expect(elicitationAnswer(fields, result([count, 'Unanswered'], [agree, 'Unanswered']))).toEqual({ action: 'decline' });
  });

  it.each([
    [{ type: 'string', enum: ['small', 'large'] }, 'large', 'medium'],
    [{ type: 'boolean' }, 'No', 'Maybe'],
    [{ type: 'integer', maximum: 10 }, '10', '99'],
    [{ type: 'integer' }, '2', '2.5'],
    [{ type: 'number', minimum: -1 }, '-1', '-1.1'],
    [{ type: 'number' }, '1e2', '0xff'],
    [{ type: 'number' }, '0', '1e999'],
    [{ type: 'array', items: { enum: ['x', 'y'] }, minItems: 2 }, 'x, y', 'x'],
    [{ type: 'array', items: { enum: ['x', 'y'] }, maxItems: 1 }, 'x', 'x, y'],
    [{ type: 'array', items: { enum: ['x', 'y'] } }, 'y', 'x, unknown'],
    [{ type: 'array', items: { enum: ['x', 'y'] } }, 'y', 'y, y'],
    [{ type: 'string', minLength: 2 }, '🌙x', '🌙'],
    [{ type: 'string', maxLength: 1 }, '🌙', 'xy'],
    [{ type: 'string', pattern: '^[A-Z]{2}$' }, 'AB', 'abc'],
    [{ type: 'string', format: 'email' }, 'name@example.com', 'name'],
    [{ type: 'string', format: 'uri' }, 'urn:example:demo', 'bad uri'],
    [{ type: 'string', format: 'date' }, '2024-02-29', '2025-02-29'],
    [{ type: 'string', format: 'date-time' }, '2024-02-29T10:00:00+02:00', '2024-02-29T10:00:00'],
  ] as const)('checks %j before accepting the whole form', (schema, good, bad) => {
    const fields = formOf(form({ key: schema }));
    const question = fields.questions[0]?.question ?? '';

    expect(elicitationAnswer(fields, result([question, good])).action).toBe('accept');
    expect(elicitationAnswer(fields, result([question, bad]))).toEqual({ action: 'cancel' });
  });

  it('names suggested choices by label rather than exposing internal option IDs', () => {
    const options = [
      { const: '1', title: 'Red' },
      { const: '2', title: 'Blue' },
    ];

    const fields = formOf(
      form({
        color: { type: 'string', title: 'Color', oneOf: options, default: '2' },
        colors: { type: 'array', title: 'Colors', items: { anyOf: options }, default: ['1', '2'] },
        unknown: { type: 'string', title: 'Unknown', enum: ['X'], default: 'Y' },
      }),
    );

    expect(fields.questions.map(({ question }) => question)).toEqual([
      'Color (Default: Blue)',
      'Colors (Default: Red, Blue)',
      'Unknown',
    ]);
  });

  it('checks typed alternatives and unrecognized output against the original schema too', () => {
    const properties = {
      key: { type: 'string', enum: ['A'] },
      key_other: { type: 'string', maxLength: 2 },
    };

    const fields = formOf(form(properties, 'Pick'));

    expect(elicitationAnswer(fields, result(['Pick', 'long']))).toEqual({ action: 'cancel' });
    expect(elicitationAnswer(fields, odd('long'))).toEqual({ action: 'cancel' });
    expect(elicitationAnswer(formOf(form(properties, 'Pick', ['key'])), odd('B'))).toEqual({ action: 'cancel' });
  });

  it('cancels the form when the question failed', () => {
    expect(
      elicitationAnswer(agy, { content: [{ type: 'text', text: 'The user dismissed this question' }], isError: true }),
    ).toEqual({
      action: 'cancel',
    });
  });

  it('hands over a result it cannot read as the first free-text answer, or cancels when no field takes one', () => {
    expect(elicitationAnswer(agy, odd('B and Red'))).toEqual({ action: 'accept', content: { q1_other: 'B and Red' } });

    expect(elicitationAnswer(agy, odd(wrapped('"Other"="B"')))).toMatchObject({
      content: { q1_other: wrapped('"Other"="B"') },
    });

    expect(elicitationAnswer(agy, odd(wrapped('"Pick a letter"="B"')))).toMatchObject({
      action: 'accept',
      content: { q1_other: expect.any(String) },
    });

    expect(elicitationAnswer(agy, odd(wrapped('"Pick a letter"="B", "Pick colors"="Red')))).toMatchObject({
      content: { q1_other: expect.any(String) },
    });

    const numbers = formOf(form({ count: { type: 'integer', title: 'Count' }, name: { type: 'string', title: 'Name' } }));

    expect(elicitationAnswer(numbers, odd('three'))).toEqual({ action: 'accept', content: { name: 'three' } });

    expect(elicitationAnswer(formOf(form({ agree: { type: 'boolean' }, count: { type: 'number' } })), odd('yes'))).toEqual({
      action: 'cancel',
    });

    expect(elicitationAnswer(formOf(form({ size: { type: 'string', enum: ['S'] } })), odd('S'))).toEqual({ action: 'cancel' });
  });
});
