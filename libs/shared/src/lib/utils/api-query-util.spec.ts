import { describe, expect, it } from 'vitest';
import { setApiQueryParameter } from './api-query-util';

describe('setApiQueryParameter', () => {
  it('omits absent filters and preserves false and zero', () => {
    const query = new URLSearchParams();
    setApiQueryParameter(query, 'cursor', undefined);
    setApiQueryParameter(query, 'tags', []);
    setApiQueryParameter(query, 'favorite', false);
    setApiQueryParameter(query, 'offset', 0);
    expect(query.toString()).toBe('favorite=false&offset=0');
  });

  it('keeps literal commas and parameter boundaries after URL decoding', () => {
    const query = new URLSearchParams();
    setApiQueryParameter(query, 'tags', ['#red,blue', '#a+b']);
    setApiQueryParameter(query, 'genres', ['Rock, Pop & Soul']);
    const parsed = new URLSearchParams(query.toString());
    expect(parsed.getAll('listFormat')).toEqual(['repeated']);
    expect(parsed.getAll('tags')).toEqual(['#red,blue', '#a+b']);
    expect(parsed.getAll('genres')).toEqual(['Rock, Pop & Soul']);
  });
});
