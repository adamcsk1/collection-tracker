import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { apiStateToken, initialApiState } from '@services/api/api-store';
import { ThemeService } from '@services/theme/theme-service';
import { initialThemeState, themeStateToken } from '@services/theme/theme-store';
import { TranslateService } from '@services/translate-service';
import { NgxSignalTranslateService } from 'ngx-signal-translate';
import { provideStore } from 'ngx-simple-signal-store';
import { EMPTY, Subject, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { initialMainState, mainStateToken } from '../main/main-store';
import { settingsRoutes } from './settings-routes';
import { SettingsService } from './settings-service';
import { SettingsWriteQueue } from './settings-write-queue';
import { TagManagementService } from './tag-management/tag-management-service';

describe('settings routes', () => {
  const ensureUserSettingsLoaded = vi.fn();
  const preloadUserTagManagement = vi.fn();
  const storeFormData = vi.fn();

  beforeEach(() => {
    ensureUserSettingsLoaded.mockReset();
    preloadUserTagManagement.mockReset();
    storeFormData.mockReset();
    TestBed.configureTestingModule({
      providers: [
        provideRouter(settingsRoutes),
        provideStore(initialMainState, mainStateToken),
        provideStore(initialThemeState, themeStateToken),
        provideStore(initialApiState, apiStateToken),
        { provide: SettingsService, useValue: { ensureUserSettingsLoaded, storeFormData } },
        { provide: TagManagementService, useValue: { preloadUserTagManagement } },
        { provide: ThemeService, useValue: { themeOptions: () => [{ text: 'Dark', value: 'dark' }] } },
        { provide: TranslateService, useValue: { languageOptions: () => [{ text: 'English', value: 'en' }] } },
        { provide: NgxSignalTranslateService, useValue: { translate: (key: string) => key } },
      ],
    });
  });

  it('waits for saved preferences before opening Basics and preserves them on the first edit', async () => {
    const ready = new Subject<void>();
    ensureUserSettingsLoaded.mockReturnValue(ready);
    const harness = await RouterTestingHarness.create();
    const navigation = harness.navigateByUrl('/basics');
    await vi.waitFor(() => expect(ensureUserSettingsLoaded).toHaveBeenCalledOnce());
    expect(harness.routeNativeElement).toBeNull();

    TestBed.inject(themeStateToken).setState('theme', 'dark');
    TestBed.inject(mainStateToken).setState('backgroundAnimation', false);
    ready.next();
    await navigation;
    expect(storeFormData).not.toHaveBeenCalled();
    const form = harness.routeNativeElement!;
    form.querySelector<HTMLInputElement>('[data-test-id="settings-animated-background"] input')!.click();
    expect(storeFormData).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ animatedBackground: false, backgroundAnimation: false, theme: 'dark' })
    );
  });

  it.each(['basics', 'tag-management'])('waits for a dispatched restore before resolving %s', async (section) => {
    const pending = new Subject<void>();
    const writes = TestBed.inject(SettingsWriteQueue);
    const wait = vi.spyOn(writes, 'waitForPendingSaves');
    writes.run(() => pending).subscribe();
    const load = section === 'basics' ? ensureUserSettingsLoaded : preloadUserTagManagement;
    load.mockReturnValueOnce(EMPTY);
    const navigation = TestBed.inject(Router).navigateByUrl(`/${section}`);
    await vi.waitFor(() => expect(wait).toHaveBeenCalledOnce());
    expect(load).not.toHaveBeenCalled();
    pending.complete();
    expect(await navigation).toBe(false);
    expect(load).toHaveBeenCalledOnce();
  });

  it('waits for the tag list independently and cancels navigation after a failed or superseded read', async () => {
    const pending = new Subject<void>();
    preloadUserTagManagement.mockReturnValueOnce(pending).mockReturnValueOnce(EMPTY);
    const router = TestBed.inject(Router);
    const navigation = router.navigateByUrl('/tag-management');
    await vi.waitFor(() => expect(preloadUserTagManagement).toHaveBeenCalledOnce());
    expect(router.url).toBe('/');
    pending.error(new Error('network'));
    expect(await navigation).toBe(false);
    expect(await router.navigateByUrl('/tag-management')).toBe(false);
    expect(ensureUserSettingsLoaded).not.toHaveBeenCalled();
  });

  it.each(['basics', 'collection-list-display', 'features', 'shares'])(
    'does not activate %s after a failed or superseded read',
    async (section) => {
      ensureUserSettingsLoaded.mockReturnValueOnce(throwError(() => new Error('network'))).mockReturnValueOnce(EMPTY);
      const router = TestBed.inject(Router);
      expect(await router.navigateByUrl(`/${section}`)).toBe(false);
      expect(await router.navigateByUrl(`/${section}`)).toBe(false);
      expect(ensureUserSettingsLoaded).toHaveBeenCalledTimes(2);
    }
  );
});
