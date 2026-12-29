import { describe, expect, it } from 'vitest';
import { isEpisodeTitle } from './episode-title-util';

describe('isEpisodeTitle', () => {
  it('accepts empty placeholders but not nulls', () => {
    expect(isEpisodeTitle('')).toBe(true);
    expect(isEpisodeTitle(null)).toBe(false);
  });

  it.each(['a', '📺'])('allows up to 1,024 Unicode code points (%s)', (character) => {
    expect(isEpisodeTitle(character.repeat(1024))).toBe(true);
    expect(isEpisodeTitle(character.repeat(1025))).toBe(false);
  });
});
