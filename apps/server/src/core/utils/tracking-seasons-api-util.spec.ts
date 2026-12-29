import { describe, expect, it } from 'vitest';
import { normalizeCompletedEpisodes, normalizeTrackingSeasons } from './tracking-seasons-api-util';

describe('normalizeCompletedEpisodes', () => {
  it('sorts valid episodes and rejects duplicates and out-of-range values', () => {
    const first = { season: 1, episode: 1 };
    const second = { season: 1, episode: 2 };
    const last = { season: 50, episode: 100 };
    expect(normalizeCompletedEpisodes([last, second, first])).toEqual([first, second, last]);
    expect(normalizeCompletedEpisodes([first, first])).toBeNull();
    expect(normalizeCompletedEpisodes([{ season: 51, episode: 1 }])).toBeNull();
    expect(normalizeCompletedEpisodes([{ season: 1, episode: 101 }])).toBeNull();
  });
});

describe('normalizeTrackingSeasons', () => {
  it('preserves empty placeholders and full-length supplementary Unicode titles', () => {
    const seasons = [{ season: 1, episodes: 2, titles: ['', '📺'.repeat(1024)] }];
    expect(normalizeTrackingSeasons({ seasons })).toEqual(seasons);
  });

  it('rejects an oversized array rather than silently dropping titles', () => {
    const seasons = [{ season: 1, episodes: 100, titles: Array<string>(101).fill('Title') }];
    expect(normalizeTrackingSeasons({ seasons })).toBeNull();
  });

  it('requires integer season numbers and episode counts', () => {
    expect(normalizeTrackingSeasons({ seasons: [{ season: 1.5, episodes: 1 }] })).toBeNull();
    expect(normalizeTrackingSeasons({ seasons: [{ season: 1, episodes: 1.5 }] })).toBeNull();
  });
});
