import { describe, it, expect } from 'vitest';
import { shouldNotify } from './nowPlayingSettings';

describe('shouldNotify', () => {
  it('follows the mode and window state', () => {
    expect(shouldNotify('always', false)).toBe(true);
    expect(shouldNotify('unfocused', true)).toBe(true);
    expect(shouldNotify('unfocused', false)).toBe(false);
    expect(shouldNotify('off', true)).toBe(false);
  });
});
