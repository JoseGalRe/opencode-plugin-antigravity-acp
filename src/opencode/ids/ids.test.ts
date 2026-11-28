import { describe, expect, it } from 'vite-plus/test';

import { toModelId, toProviderId, toVariantId } from './ids.ts';

describe('branded ID helpers', () => {
  it('accepts non-empty strings', () => {
    expect(toModelId('gemini-4-neon')).toBe('gemini-4-neon');
    expect(toProviderId('antigravity')).toBe('antigravity');
    expect(toVariantId('high')).toBe('high');
  });

  it('rejects empty strings', () => {
    expect(() => toModelId('')).toThrow('model ID');
    expect(() => toProviderId('')).toThrow('provider ID');
    expect(() => toVariantId('')).toThrow('variant ID');
  });
});
