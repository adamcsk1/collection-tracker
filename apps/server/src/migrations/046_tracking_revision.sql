ALTER TABLE collection_items ADD COLUMN tracking_revision INTEGER NOT NULL DEFAULT 0;

-- A tracker can change without a metadata edit or a change to its completion date.
CREATE TRIGGER tracking_state_insert AFTER INSERT ON collection_item_tracker_state
BEGIN
  UPDATE collection_items SET tracking_revision = tracking_revision + 1 WHERE id = NEW.item_id;
END;

CREATE TRIGGER tracking_state_update AFTER UPDATE ON collection_item_tracker_state
WHEN OLD.completed_at IS NOT NEW.completed_at OR OLD.progress_current IS NOT NEW.progress_current
  OR OLD.progress_total IS NOT NEW.progress_total
BEGIN
  UPDATE collection_items SET tracking_revision = tracking_revision + 1 WHERE id = NEW.item_id;
END;

CREATE TRIGGER tracking_state_delete AFTER DELETE ON collection_item_tracker_state
BEGIN
  UPDATE collection_items SET tracking_revision = tracking_revision + 1 WHERE id = OLD.item_id;
END;

CREATE TRIGGER tracking_season_insert AFTER INSERT ON series_tracking_seasons
BEGIN
  UPDATE collection_items SET tracking_revision = tracking_revision + 1 WHERE id = NEW.item_id;
END;

CREATE TRIGGER tracking_season_update AFTER UPDATE ON series_tracking_seasons
BEGIN
  UPDATE collection_items SET tracking_revision = tracking_revision + 1 WHERE id IN (OLD.item_id, NEW.item_id);
END;

CREATE TRIGGER tracking_season_delete AFTER DELETE ON series_tracking_seasons
BEGIN
  UPDATE collection_items SET tracking_revision = tracking_revision + 1 WHERE id = OLD.item_id;
END;

CREATE TRIGGER tracking_episode_insert AFTER INSERT ON series_completed_episodes
BEGIN
  UPDATE collection_items SET tracking_revision = tracking_revision + 1 WHERE id = NEW.item_id;
END;

CREATE TRIGGER tracking_episode_update AFTER UPDATE ON series_completed_episodes
BEGIN
  UPDATE collection_items SET tracking_revision = tracking_revision + 1 WHERE id IN (OLD.item_id, NEW.item_id);
END;

CREATE TRIGGER tracking_episode_delete AFTER DELETE ON series_completed_episodes
BEGIN
  UPDATE collection_items SET tracking_revision = tracking_revision + 1 WHERE id = OLD.item_id;
END;
