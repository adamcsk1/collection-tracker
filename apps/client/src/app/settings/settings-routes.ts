import { inject } from '@angular/core';
import { CanActivateFn, Routes } from '@angular/router';
import { catchError, defaultIfEmpty, map, Observable, of, switchMap } from 'rxjs';
import { Settings } from './settings';
import { SettingsService } from './settings-service';
import { SettingsWriteQueue } from './settings-write-queue';
import { TagManagementService } from './tag-management/tag-management-service';

const waitForLoad = (load: () => Observable<void>) =>
  inject(SettingsWriteQueue)
    .waitForPendingSaves()
    .pipe(
      switchMap(load),
      map(() => true),
      defaultIfEmpty(false),
      catchError(() => of(false))
    );

const userSettingsGuard: CanActivateFn = () => {
  const settings = inject(SettingsService);
  return waitForLoad(() => settings.ensureUserSettingsLoaded());
};
const tagManagementGuard: CanActivateFn = () => {
  const tags = inject(TagManagementService);
  return waitForLoad(() => tags.preloadUserTagManagement());
};

export const settingsRoutes: Routes = [
  {
    path: '',
    component: Settings,
    children: [
      {
        path: 'basics',
        canActivate: [userSettingsGuard],
        data: { titleKey: 'Basics' },
        loadComponent: () => import('./basics/basics').then((module) => module.SettingsBasics),
      },
      {
        path: 'account',
        data: { titleKey: 'User' },
        loadComponent: () => import('./account-actions/account-actions').then((module) => module.AccountActions),
      },
      {
        path: 'access-tokens',
        data: { titleKey: 'AccessTokens' },
        loadComponent: () => import('./access-tokens/access-tokens').then((module) => module.AccessTokens),
      },
      {
        path: 'tag-management',
        canActivate: [tagManagementGuard],
        data: { titleKey: 'TagManagement' },
        loadComponent: () => import('./tag-management/tag-management').then((module) => module.TagManagement),
      },
      {
        path: 'collection-list-display',
        canActivate: [userSettingsGuard],
        data: { titleKey: 'CollectionListDisplay' },
        loadComponent: () =>
          import('./collection-list-display/collection-list-display').then(
            (module) => module.SettingsCollectionListDisplay
          ),
      },
      {
        path: 'features',
        canActivate: [userSettingsGuard],
        data: { titleKey: 'Features' },
        loadComponent: () => import('./features/features').then((module) => module.SettingsFeatures),
      },
      {
        path: 'media-refresh',
        data: { titleKey: 'MediaRefresh' },
        loadComponent: () => import('./media-refresh/media-refresh').then((module) => module.SettingsMediaRefresh),
      },
      {
        path: 'manage-tracker-data',
        data: { titleKey: 'ManageTrackerData' },
        loadComponent: () =>
          import('./manage-tracker-data/manage-tracker-data').then((module) => module.SettingsManageTrackerData),
      },
      {
        path: 'shares',
        canActivate: [userSettingsGuard],
        data: { titleKey: 'Shares' },
        loadComponent: () => import('./shares/shares').then((module) => module.SettingsShares),
      },
      {
        path: 'export-import',
        data: { titleKey: 'ExportImport' },
        loadComponent: () => import('./export-import/export-import').then((module) => module.ExportImport),
      },
      {
        path: '',
        pathMatch: 'full',
        redirectTo: 'basics',
      },
    ],
  },
];
