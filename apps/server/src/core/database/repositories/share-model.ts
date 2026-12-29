import type {
  CollectionItemContentTypeModel,
  CollectionListTypeModel,
  UserShareGrantApiModel,
} from '@shared/models/api-model';

export interface UserShareGrantRow {
  id: number;
  owner_username_hash: string;
  shared_with_username_hash: string;
  list_type: CollectionListTypeModel;
  content_type: CollectionItemContentTypeModel;
  can_read: number;
  can_create: number;
  can_update: number;
  can_delete: number;
  scope_mode: 'selected' | 'all';
}

export interface SelectedItemShareRow extends UserShareGrantRow {
  external_provider: string;
  external_item_id: string;
  created_at: string;
  is_default_owner: number;
}

export interface UserShareDetailsRow {
  share_id: number;
  direction: 'incoming' | 'outgoing';
  owner_username_hash: string;
  shared_with_username_hash: string;
  counterpart_username: string | null;
  counterpart_display_name: string | null;
  counterpart_avatar_revision: string | null;
  grant_id: number | null;
  list_type: CollectionListTypeModel | null;
  content_type: CollectionItemContentTypeModel | null;
  can_read: number | null;
  can_create: number | null;
  can_update: number | null;
  can_delete: number | null;
  scope_mode: 'selected' | 'all' | null;
}

export interface UserShareDetailsModel {
  direction: UserShareDetailsRow['direction'];
  ownerUsernameHash: string;
  sharedWithUsernameHash: string;
  counterpartUsername: string | null;
  counterpartDisplayName: string | null;
  counterpartAvatarRevision: string | null;
  grants: UserShareGrantApiModel[];
}

export interface CollectionItemShareDetails {
  sharedWithUsernameHash: string;
  sharedWithUsername: string | null;
  sharedWithDisplayName: string | null;
  sharedWithAvatarRevision: string | null;
  readMode: 'none' | 'selected' | 'all';
  permissions: Omit<UserShareGrantApiModel, 'listType' | 'contentType' | 'readMode'> | null;
}

export interface CollectionItemShareSelection {
  sharedWithUsernameHash: string;
  permissions?: Omit<UserShareGrantApiModel, 'listType' | 'contentType' | 'readMode'>;
}

export interface ShareScopeItemAccess {
  authorized: boolean;
  itemIds: number[];
}
