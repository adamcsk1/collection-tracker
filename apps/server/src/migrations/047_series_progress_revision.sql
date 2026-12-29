-- Season metadata can change during initialization. Only newer progress or an explicit clear cancels completion.
ALTER TABLE collection_items ADD COLUMN progress_revision INTEGER NOT NULL DEFAULT 0;

DROP TRIGGER tracking_episode_insert;
DROP TRIGGER tracking_episode_update;
DROP TRIGGER tracking_episode_delete;
DROP TRIGGER tracking_state_insert;
DROP TRIGGER tracking_state_update;
DROP TRIGGER tracking_state_delete;

CREATE TRIGGER tracking_episode_insert AFTER INSERT ON series_completed_episodes
BEGIN
  UPDATE collection_items SET tracking_revision = tracking_revision + 1, progress_revision = progress_revision + 1
  WHERE id = NEW.item_id;
END;

CREATE TRIGGER tracking_episode_update AFTER UPDATE ON series_completed_episodes
BEGIN
  UPDATE collection_items SET tracking_revision = tracking_revision + 1, progress_revision = progress_revision + 1
  WHERE id IN (OLD.item_id, NEW.item_id);
END;

CREATE TRIGGER tracking_episode_delete AFTER DELETE ON series_completed_episodes
BEGIN
  UPDATE collection_items SET tracking_revision = tracking_revision + 1, progress_revision = progress_revision + 1
  WHERE id = OLD.item_id;
END;

CREATE TRIGGER tracking_state_insert AFTER INSERT ON collection_item_tracker_state
BEGIN
  UPDATE collection_items SET tracking_revision = tracking_revision + 1, progress_revision = progress_revision + 1
  WHERE id = NEW.item_id;
END;

CREATE TRIGGER tracking_state_update AFTER UPDATE ON collection_item_tracker_state
WHEN OLD.completed_at IS NOT NEW.completed_at OR OLD.progress_current IS NOT NEW.progress_current
  OR OLD.progress_total IS NOT NEW.progress_total
BEGIN
  UPDATE collection_items SET tracking_revision = tracking_revision + 1, progress_revision = progress_revision + 1
  WHERE id IN (OLD.item_id, NEW.item_id);
END;

CREATE TRIGGER tracking_state_delete AFTER DELETE ON collection_item_tracker_state
BEGIN
  UPDATE collection_items SET tracking_revision = tracking_revision + 1, progress_revision = progress_revision + 1
  WHERE id = OLD.item_id;
END;
