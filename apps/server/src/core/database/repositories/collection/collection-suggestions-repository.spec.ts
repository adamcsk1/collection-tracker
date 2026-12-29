import { expect, it } from 'vitest';
import { getDatabase } from '../../database';
import {
  findCollectionItemSuggestions,
  findGenreSuggestions,
  findTagSuggestions,
} from './collection-suggestions-repository';

it('matches Unicode prefixes and text without changing suggested display values', () => {
  const db = getDatabase();
  db.exec(`
    INSERT INTO users (username_hash, user_token_hash) VALUES ('viewer', 'token');
    INSERT INTO collection_items
      (username_hash, external_provider, external_item_id, list_type, title, title_lower, year, contributors,
       description, image, content_hash, content_type)
      VALUES ('viewer', 'omdb', 'tt123', 'library', 'Title', 'title', '', 'Ödön', 'Ünnep', '', 'hash', 'movie');
    INSERT INTO collection_item_tags (item_id, tag) SELECT id, '#Álom' FROM collection_items;
    INSERT INTO collection_item_genres (item_id, genre) SELECT id, 'Életrajz' FROM collection_items;
  `);
  expect(findTagSuggestions(db, 'viewer', '#ál', 5)).toEqual(['#Álom']);
  expect(findGenreSuggestions(db, 'viewer', 'él', 5)).toEqual(['Életrajz']);
  for (const search of ['ödön', 'ünnep']) {
    expect(findCollectionItemSuggestions(db, 'viewer', search, 5)).toEqual([
      { label: 'Title', value: 'tt123', kind: 'title' },
    ]);
  }
});
