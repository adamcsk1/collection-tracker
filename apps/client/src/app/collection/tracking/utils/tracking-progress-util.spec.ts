import { describe, expect, it } from 'vitest';
import { episodesInSeasons, formatTrackingEpisode, isTrackingCompleted } from './tracking-progress-util';

describe('tracking progress util', () => {
  it('keeps only completed episodes within the saved seasons', () => {
    const episodes = [
      { season: 1, episode: 2 },
      { season: 2, episode: 1 },
      { season: 2, episode: 2 },
    ];
    expect(episodesInSeasons(episodes, [{ season: 2, episodes: 1 }])).toEqual([{ season: 2, episode: 1 }]);
    expect(episodesInSeasons(episodes, [])).toEqual([]);
  });

  it('formats a watched episode', () => {
    expect(formatTrackingEpisode({ season: 1, episode: 2 })).toBe('S01E02');
  });

  it('returns null when no watched episode exists', () => {
    expect(formatTrackingEpisode(null)).toBeNull();
  });

  it('detects completed tracking progress', () => {
    expect(
      isTrackingCompleted(
        'tracking',
        [
          { season: 1, episodes: 2 },
          { season: 2, episodes: 1 },
        ],
        [
          { season: 1, episode: 1 },
          { season: 1, episode: 2 },
          { season: 2, episode: 1 },
        ]
      )
    ).toBe(true);
  });

  it('does not complete when the item is not a tracking item', () => {
    expect(isTrackingCompleted('library', [{ season: 1, episodes: 1 }], [{ season: 1, episode: 1 }])).toBe(false);
  });

  it('does not complete when metadata is missing', () => {
    expect(isTrackingCompleted('tracking', [], [{ season: 1, episode: 1 }])).toBe(false);
  });

  it('does not complete when only some episodes are watched', () => {
    expect(isTrackingCompleted('tracking', [{ season: 1, episodes: 2 }], [{ season: 1, episode: 1 }])).toBe(false);
  });
});
