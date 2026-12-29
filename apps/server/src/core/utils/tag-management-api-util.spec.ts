import { describe, expect, it } from 'vitest';
import { isTagManagementList } from './tag-management-api-util';

describe('isTagManagementList', () => {
  const config = {
    tag: '#series',
    color: null,
    useForImageBadge: true,
    useForImageBorder: false,
    useForTextColor: false,
    weight: 1.5,
  };

  it('allows clearing the list and preserving fractional weights and nullable colors', () => {
    expect(isTagManagementList([])).toBe(true);
    expect(isTagManagementList([config, { ...config, tag: '#book', color: '#123456' }])).toBe(true);
  });

  it('rejects duplicate names even when the configuration differs', () => {
    expect(isTagManagementList([config, { ...config, weight: 2 }])).toBe(false);
  });

  it.each([{ weight: Infinity }, { weight: '1' }, { useForImageBadge: 1 }, { color: false }])(
    'rejects malformed entries anywhere in a replacement: %j',
    (invalid) => {
      expect(isTagManagementList([config, { ...config, tag: '#book', ...invalid }])).toBe(false);
    }
  );
});
