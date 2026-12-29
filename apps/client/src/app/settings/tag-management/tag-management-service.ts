import { inject, Injectable } from '@angular/core';
import { TagManagementModel } from './tag-management-model';
import { tagManagementStateToken } from '../../tag-management/tag-management-store';
import { ApiService } from '@services/api/api-service';
import { defer, finalize, map, Observable, switchMap, tap } from 'rxjs';
import { RenameTagApiResponseModel } from '@shared/models/api-model';
import { createSettingsLoader } from '../settings-loader-util';
import { SettingsWriteQueue } from '../settings-write-queue';

@Injectable({ providedIn: 'root' })
export class TagManagementService {
  private readonly api = inject(ApiService);
  private readonly writes = inject(SettingsWriteQueue);
  private readonly tagManagementState = inject(tagManagementStateToken);
  private confirmed = this.tagManagementState.state.configs();
  private revision = 0;
  private confirmedRevision = 0;
  public readonly preloadUserTagManagement = createSettingsLoader(
    () => this.api.getUserTagManagement(),
    (configs) => this.confirm(this.sortTagManagement(configs))
  );

  public get confirmedConfigs(): TagManagementModel {
    return this.confirmed;
  }

  public syncUserTagManagement(configs: TagManagementModel): Observable<void> {
    return defer(() => {
      const revision = ++this.revision;
      const sortedConfigs = this.sortTagManagement(configs);
      this.tagManagementState.setState('configs', sortedConfigs);
      return this.writes
        .run(() => this.saveConfigs(sortedConfigs, revision))
        .pipe(
          finalize(() => {
            if (this.tagManagementState.state.configs() === sortedConfigs)
              this.tagManagementState.setState('configs', this.confirmed);
          })
        );
    });
  }

  public mergeUserTagManagement(
    merge: (saved: TagManagementModel) => Observable<TagManagementModel>
  ): Observable<void> {
    // Reserve the write before reading the baseline so a full restore cannot overtake the merge.
    return this.writes.run(() =>
      this.preloadUserTagManagement().pipe(
        switchMap(() => merge(this.confirmed)),
        switchMap((configs) => this.saveConfigs(this.sortTagManagement(configs), ++this.revision))
      )
    );
  }

  private saveConfigs(configs: TagManagementModel, revision: number): Observable<void> {
    return this.api.updateUserTagManagement(configs).pipe(
      tap(() => this.confirm(configs, revision)),
      map(() => void 0)
    );
  }

  private confirm(configs: TagManagementModel, revision = ++this.revision): void {
    if (revision < this.confirmedRevision) return;
    if (revision === this.revision || this.tagManagementState.state.configs() === this.confirmed)
      this.tagManagementState.setState('configs', configs);
    this.confirmed = configs;
    this.confirmedRevision = revision;
  }

  public renameTag(oldTag: string, newTag: string): Observable<RenameTagApiResponseModel> {
    return this.writes.run(() =>
      this.api.renameTag(oldTag, newTag).pipe(
        tap((response) => {
          if (response.renamedItemCount > 0) this.confirm(this.sortTagManagement(response.tagManagement));
        })
      )
    );
  }

  private sortTagManagement(configs: TagManagementModel): TagManagementModel {
    return [...configs].sort((a, b) => (b.weight ?? 0) - (a.weight ?? 0));
  }
}
