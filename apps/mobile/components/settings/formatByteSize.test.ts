import { describe, expect, test } from 'bun:test';
import { formatByteSize } from './formatByteSize';

describe('formatByteSize', () => {
  test('keeps bytes exact below one kibibyte', () => {
    expect(formatByteSize(512, 'en')).toBe('512 byte');
  });

  test('scales larger values without implying false precision', () => {
    expect(formatByteSize(1_536, 'en')).toBe('1.5 kB');
    expect(formatByteSize(1_572_864, 'en')).toBe('1.5 MB');
  });
});
