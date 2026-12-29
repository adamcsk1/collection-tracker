import { describe, expect, it } from 'vitest';
import { isSafePathParameter } from './path-parameter-util';

describe('isSafePathParameter', () => {
  it.each(['', '  ', '/item', 'item/', 'a//b', './item', 'a/../b', 'a/. ', 'a\\b', 'a\0b', '\ud800'])(
    'rejects unsafe or unencodable %j',
    (value) => expect(isSafePathParameter(value)).toBe(false)
  );

  it.each(['catalog/123?edition=2#disc%1', '映画/🎬', 'a...b'])('accepts %s', (value) => {
    expect(isSafePathParameter(value)).toBe(true);
  });
});
