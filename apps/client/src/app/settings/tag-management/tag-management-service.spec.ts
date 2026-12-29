import { TestBed } from '@angular/core/testing';
import { ApiService } from '@services/api/api-service';
import { NgxSimpleSignalStoreService, provideStore } from 'ngx-simple-signal-store';
import { firstValueFrom, of, Subject, throwError } from 'rxjs';
import type { TagManagementModel } from './tag-management-model';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TagManagementService } from './tag-management-service';
import { SettingsWriteQueue } from '../settings-write-queue';
import {
  initialTagManagementState,
  tagManagementStateToken,
  type TagManagementState,
} from '../../tag-management/tag-management-store';

describe('TagManagementService', () => {
  let service: TagManagementService;
  let api: {
    getUserTagManagement: ReturnType<typeof vi.fn>;
    updateUserTagManagement: ReturnType<typeof vi.fn>;
    renameTag: ReturnType<typeof vi.fn>;
  };
  let tagManagementState: NgxSimpleSignalStoreService<TagManagementState>;

  beforeEach(() => {
    api = {
      getUserTagManagement: vi.fn(() =>
        of([
          {
            tag: '#low',
            color: '#111111',
            useForImageBorder: false,
            useForTextColor: false,
            useForImageBadge: false,
            weight: 1,
          },
          {
            tag: '#high',
            color: '#222222',
            useForImageBorder: true,
            useForTextColor: false,
            useForImageBadge: false,
            weight: 9,
          },
        ])
      ),
      updateUserTagManagement: vi.fn((configs: unknown) => of(configs)),
      renameTag: vi.fn(() =>
        of({
          renamedItemCount: 1,
          tagManagement: [
            {
              tag: '#renamed',
              color: '#333333',
              useForImageBorder: false,
              useForTextColor: true,
              useForImageBadge: false,
              weight: 5,
            },
          ],
        })
      ),
    };

    TestBed.configureTestingModule({
      providers: [
        TagManagementService,
        { provide: ApiService, useValue: api },
        provideStore(initialTagManagementState, tagManagementStateToken),
      ],
    });

    service = TestBed.inject(TagManagementService);
    tagManagementState = TestBed.inject(tagManagementStateToken);
  });

  it('preloads user configs and stores them sorted by weight', () => {
    service.preloadUserTagManagement().subscribe();

    expect(api.getUserTagManagement).toHaveBeenCalled();
    expect(tagManagementState.state.configs()).toEqual([
      {
        tag: '#high',
        color: '#222222',
        useForImageBorder: true,
        useForTextColor: false,
        useForImageBadge: false,
        weight: 9,
      },
      {
        tag: '#low',
        color: '#111111',
        useForImageBorder: false,
        useForTextColor: false,
        useForImageBadge: false,
        weight: 1,
      },
    ]);
  });

  it('shares one read with the editor without replaying stale configs after edits', () => {
    const pending = new Subject<TagManagementModel>();
    api.getUserTagManagement.mockReturnValueOnce(pending);
    const ready = vi.fn();
    const startup = service.preloadUserTagManagement();
    startup.subscribe();
    expect(service.preloadUserTagManagement()).toBe(startup);
    service.preloadUserTagManagement().subscribe(ready);
    expect(ready).not.toHaveBeenCalled();
    pending.next([]);
    pending.complete();
    expect(ready).toHaveBeenCalledOnce();
    service.renameTag('#old', '#renamed').subscribe();
    service.preloadUserTagManagement().subscribe();
    expect(tagManagementState.state.configs()[0].tag).toBe('#renamed');
    expect(api.getUserTagManagement).toHaveBeenCalledOnce();
  });

  it('ignores a superseded read and retries failed import reloads before allowing edits', async () => {
    const pending = new Subject<TagManagementModel>();
    api.getUserTagManagement.mockReturnValueOnce(pending).mockReturnValueOnce(throwError(() => new Error('network')));
    const stale = vi.fn();
    service.preloadUserTagManagement().subscribe(stale);
    await expect(firstValueFrom(service.preloadUserTagManagement(true))).rejects.toThrow('network');
    await firstValueFrom(service.preloadUserTagManagement());
    pending.next([]);
    pending.complete();
    expect(stale).not.toHaveBeenCalled();
    expect(tagManagementState.state.configs().map(({ tag }) => tag)).toEqual(['#high', '#low']);
    expect(api.getUserTagManagement).toHaveBeenCalledTimes(3);
  });

  it('does not export rejected tag imports or undo a newer reload on failure', async () => {
    await firstValueFrom(service.preloadUserTagManagement());
    const previous = tagManagementState.state.configs();
    const invalid = [{ ...previous[0], color: 'x'.repeat(65) }];
    api.updateUserTagManagement.mockReturnValueOnce(throwError(() => new Error('invalid')));
    await expect(firstValueFrom(service.syncUserTagManagement(invalid))).rejects.toThrow('invalid');
    expect(tagManagementState.state.configs()).toEqual(previous);

    const pending = new Subject<TagManagementModel>();
    api.updateUserTagManagement.mockReturnValueOnce(pending);
    const save = firstValueFrom(service.syncUserTagManagement(invalid));
    api.getUserTagManagement.mockReturnValueOnce(of([]));
    await firstValueFrom(service.preloadUserTagManagement(true));
    pending.error(new Error('late'));
    await expect(save).rejects.toThrow('late');
    expect(tagManagementState.state.configs()).toEqual([]);
  });

  it('serializes successful replacements, renames and restores while preserving the newest draft', () => {
    service.preloadUserTagManagement().subscribe();
    const saved = service.confirmedConfigs;
    const first = new Subject<TagManagementModel>();
    const last = new Subject<TagManagementModel>();
    api.updateUserTagManagement.mockReturnValueOnce(first).mockReturnValueOnce(last);
    const earlier = [{ ...saved[0], tag: '#first' }];
    const latest = [{ ...saved[0], tag: '#last' }];
    service.syncUserTagManagement(earlier).subscribe();
    service.syncUserTagManagement(latest).subscribe();
    service.renameTag('#last', '#renamed').subscribe();
    const restore = vi.fn(() => of(void 0));
    TestBed.inject(SettingsWriteQueue).run(restore).subscribe();
    expect(api.updateUserTagManagement).toHaveBeenCalledExactlyOnceWith(earlier);
    expect(service.confirmedConfigs).toEqual(saved);
    expect(tagManagementState.state.configs()).toEqual(latest);
    first.next(earlier);
    first.complete();
    expect(api.updateUserTagManagement).toHaveBeenLastCalledWith(latest);
    expect(service.confirmedConfigs).toEqual(earlier);
    expect(tagManagementState.state.configs()).toEqual(latest);
    expect(api.renameTag).not.toHaveBeenCalled();
    expect(restore).not.toHaveBeenCalled();
    last.next(latest);
    expect(service.confirmedConfigs).toEqual(latest);
    last.complete();
    expect(api.renameTag).toHaveBeenCalledExactlyOnceWith('#last', '#renamed');
    expect(service.confirmedConfigs[0].tag).toBe('#renamed');
    expect(restore).toHaveBeenCalledOnce();
  });

  it.each(['reject', 'cancel', 'reverse'])('rolls overlapping unsaved drafts back to confirmed tags: %s', (order) => {
    service.preloadUserTagManagement().subscribe();
    const saved = tagManagementState.state.configs();
    const first = new Subject<TagManagementModel>();
    const second = new Subject<TagManagementModel>();
    api.updateUserTagManagement.mockReturnValueOnce(first).mockReturnValueOnce(second);
    const edit = (color: string) =>
      service.syncUserTagManagement([{ ...saved[0], color }]).subscribe({ error: vi.fn() });
    const earlier = edit('#445566');
    const later = edit('#778899');
    expect(tagManagementState.state.configs()[0].color).toBe('#778899');
    if (order === 'cancel') {
      earlier.unsubscribe();
      later.unsubscribe();
    } else {
      if (order === 'reverse') second.error(new Error('rejected'));
      first.error(new Error('rejected'));
      if (order === 'reject') second.error(new Error('rejected'));
    }
    service.preloadUserTagManagement().subscribe();
    expect(tagManagementState.state.configs()).toEqual(saved);
  });

  it.each([true, false])('keeps the last confirmed save when a newer edit fails (first settles first: %s)', (early) => {
    service.preloadUserTagManagement().subscribe();
    const saved = tagManagementState.state.configs();
    const first = new Subject<TagManagementModel>();
    const second = new Subject<TagManagementModel>();
    api.updateUserTagManagement.mockReturnValueOnce(first).mockReturnValueOnce(second);
    const accepted = [{ ...saved[0], color: '#445566' }];
    service.syncUserTagManagement(accepted).subscribe();
    service.syncUserTagManagement([]).subscribe({ error: vi.fn() });
    if (early) first.next(accepted);
    expect(tagManagementState.state.configs()).toEqual([]);
    second.error(new Error('rejected'));
    if (!early) first.next(accepted);
    first.complete();
    expect(tagManagementState.state.configs()).toEqual(accepted);
  });

  it('ignores a late acknowledgement after an import reload', () => {
    service.preloadUserTagManagement().subscribe();
    const saved = tagManagementState.state.configs();
    const pending = new Subject<TagManagementModel>();
    api.updateUserTagManagement.mockReturnValueOnce(pending);
    service.syncUserTagManagement([]).subscribe();
    service.preloadUserTagManagement(true).subscribe();
    pending.next([]);
    pending.complete();
    expect(tagManagementState.state.configs()).toEqual(saved);
    api.updateUserTagManagement.mockReturnValueOnce(throwError(() => new Error('rejected')));
    service.syncUserTagManagement([]).subscribe({ error: vi.fn() });
    expect(tagManagementState.state.configs()).toEqual(saved);
  });

  it('syncs sorted configs to API and updates state', () => {
    const input = [
      {
        tag: '#low',
        color: '#111111',
        useForImageBorder: false,
        useForTextColor: false,
        useForImageBadge: false,
        weight: 1,
      },
      {
        tag: '#high',
        color: '#222222',
        useForImageBorder: true,
        useForTextColor: false,
        useForImageBadge: false,
        weight: 9,
      },
    ];

    service.syncUserTagManagement(input).subscribe();

    expect(api.updateUserTagManagement).toHaveBeenCalledWith([
      {
        tag: '#high',
        color: '#222222',
        useForImageBorder: true,
        useForTextColor: false,
        useForImageBadge: false,
        weight: 9,
      },
      {
        tag: '#low',
        color: '#111111',
        useForImageBorder: false,
        useForTextColor: false,
        useForImageBadge: false,
        weight: 1,
      },
    ]);
    expect(tagManagementState.state.configs()).toEqual([
      {
        tag: '#high',
        color: '#222222',
        useForImageBorder: true,
        useForTextColor: false,
        useForImageBadge: false,
        weight: 9,
      },
      {
        tag: '#low',
        color: '#111111',
        useForImageBorder: false,
        useForTextColor: false,
        useForImageBadge: false,
        weight: 1,
      },
    ]);
  });

  it('falls back to zero weight when sorting malformed configs', () => {
    const malformedInput = [
      {
        tag: '#missing-weight',
        color: '#111111',
        useForImageBorder: false,
        useForTextColor: false,
        useForImageBadge: false,
      } as any,
      {
        tag: '#weighted',
        color: '#222222',
        useForImageBorder: true,
        useForTextColor: false,
        useForImageBadge: false,
        weight: 3,
      },
    ];

    service.syncUserTagManagement(malformedInput).subscribe();

    expect(api.updateUserTagManagement).toHaveBeenCalledWith([
      {
        tag: '#weighted',
        color: '#222222',
        useForImageBorder: true,
        useForTextColor: false,
        useForImageBadge: false,
        weight: 3,
      },
      {
        tag: '#missing-weight',
        color: '#111111',
        useForImageBorder: false,
        useForTextColor: false,
        useForImageBadge: false,
      },
    ]);
  });

  it('keeps order stable when all weights are missing', () => {
    const malformedInput = [
      {
        tag: '#a',
        color: '#111111',
        useForImageBorder: false,
        useForTextColor: false,
        useForImageBadge: false,
      } as any,
      {
        tag: '#b',
        color: '#222222',
        useForImageBorder: false,
        useForTextColor: false,
        useForImageBadge: false,
      } as any,
    ];

    service.syncUserTagManagement(malformedInput).subscribe();

    expect(api.updateUserTagManagement).toHaveBeenCalledWith([
      {
        tag: '#a',
        color: '#111111',
        useForImageBorder: false,
        useForTextColor: false,
        useForImageBadge: false,
      },
      {
        tag: '#b',
        color: '#222222',
        useForImageBorder: false,
        useForTextColor: false,
        useForImageBadge: false,
      },
    ]);
  });

  it('renames a tag, returns the API result, and stores returned configs sorted by weight', () => {
    let renamedItemCount = 0;

    service.renameTag('#old', '#renamed').subscribe((response) => {
      renamedItemCount = response.renamedItemCount;
    });

    expect(api.renameTag).toHaveBeenCalledWith('#old', '#renamed');
    expect(renamedItemCount).toBe(1);
    expect(tagManagementState.state.configs()).toEqual([
      {
        tag: '#renamed',
        color: '#333333',
        useForImageBorder: false,
        useForTextColor: true,
        useForImageBadge: false,
        weight: 5,
      },
    ]);
  });

  it('does not update stored configs when no owned items were renamed', () => {
    const initialConfigs = [
      {
        tag: '#old',
        color: '#111111',
        useForImageBorder: false,
        useForTextColor: false,
        useForImageBadge: false,
        weight: 1,
      },
    ];
    tagManagementState.setState('configs', initialConfigs);
    api.renameTag.mockReturnValueOnce(of({ renamedItemCount: 0, tagManagement: [] }));

    service.renameTag('#old', '#new').subscribe();

    expect(tagManagementState.state.configs()).toEqual(initialConfigs);
  });
});
