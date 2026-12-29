DELETE FROM collection_owner_defaults
WHERE NOT EXISTS (
  SELECT 1 FROM user_share_grants
  WHERE owner_username_hash = collection_owner_defaults.owner_username_hash
    AND shared_with_username_hash = collection_owner_defaults.username_hash
    AND list_type = collection_owner_defaults.list_type
    AND content_type = collection_owner_defaults.content_type
    AND can_create = 1
);

CREATE TRIGGER cleanup_owner_default_after_grant_delete
AFTER DELETE ON user_share_grants
BEGIN
  DELETE FROM collection_owner_defaults
  WHERE username_hash = OLD.shared_with_username_hash
    AND owner_username_hash = OLD.owner_username_hash
    AND list_type = OLD.list_type
    AND content_type = OLD.content_type;
END;
