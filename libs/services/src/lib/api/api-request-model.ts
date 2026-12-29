import type { HttpContext } from '@angular/common/http';
import type { CollectionItemModel } from '@shared/models/collection-item-model';

export type TrackingSource = Pick<CollectionItemModel, 'externalProvider' | 'externalItemId' | 'ownerShareCode'>;

export interface ApiRequestOptions {
  context?: HttpContext;
  suppressErrorAlert?: boolean;
}
