import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { of, Subject, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as MainUtil from '@shared/utils/redirect-to-login-util';
import { SettingsService } from '../settings/settings-service';
import { TagManagementService } from '../settings/tag-management/tag-management-service';
import { MainService } from './main-service';
import { TokenValidationService } from './token-validation-service';

@Component({ selector: 'ct-token-validation-test-host', template: '', standalone: true })
class TestHostComponent {}

describe('TokenValidationService', () => {
  let fixture: ComponentFixture<TestHostComponent>;
  let service: TokenValidationService;
  let router: { navigate: ReturnType<typeof vi.fn> };
  let mainService: { tokenValid: ReturnType<typeof vi.fn> };
  let settingsService: { preloadUserSettings: ReturnType<typeof vi.fn> };
  let tagManagementService: { preloadUserTagManagement: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    mainService = { tokenValid: vi.fn(() => null) };
    router = { navigate: vi.fn() };
    settingsService = { preloadUserSettings: vi.fn(() => of(void 0)) };
    tagManagementService = { preloadUserTagManagement: vi.fn(() => of(void 0)) };

    TestBed.configureTestingModule({
      imports: [TestHostComponent],
      providers: [
        TokenValidationService,
        { provide: MainService, useValue: mainService },
        { provide: SettingsService, useValue: settingsService },
        { provide: TagManagementService, useValue: tagManagementService },
        provideRouter([]),
        { provide: Router, useValue: router },
      ],
    });

    service = TestBed.inject(TokenValidationService);
    fixture = TestBed.createComponent(TestHostComponent);
  });

  it('preloads settings and tag management when token is valid', () => {
    mainService.tokenValid.mockReturnValue(true);

    service.startValidation();
    fixture.detectChanges();

    expect(router.navigate).not.toHaveBeenCalled();
    expect(settingsService.preloadUserSettings).toHaveBeenCalled();
    expect(tagManagementService.preloadUserTagManagement).toHaveBeenCalled();
  });

  it('keeps the tag request alive when the initial settings read fails', async () => {
    mainService.tokenValid.mockReturnValue(true);
    const settings = new Subject<void>();
    const tags = new Subject<void>();
    settingsService.preloadUserSettings.mockReturnValue(settings);
    tagManagementService.preloadUserTagManagement.mockReturnValue(tags);
    service.startValidation();
    await fixture.whenStable();

    settings.error(new Error('settings unavailable'));
    expect(tags.observed).toBe(true);
    tags.complete();
  });

  it('keeps the settings request alive when tag management fails', async () => {
    mainService.tokenValid.mockReturnValue(true);
    const settings = new Subject<void>();
    settingsService.preloadUserSettings.mockReturnValue(settings);
    tagManagementService.preloadUserTagManagement.mockReturnValue(throwError(() => new Error('tags unavailable')));
    service.startValidation();
    await fixture.whenStable();

    expect(settings.observed).toBe(true);
    settings.complete();
  });

  it('redirects to login when token validation fails', () => {
    mainService.tokenValid.mockReturnValue(false);
    const redirectSpy = vi.spyOn(MainUtil, 'redirectToLogin').mockImplementation(() => {});

    service.startValidation();
    fixture.detectChanges();

    expect(redirectSpy).toHaveBeenCalled();
    redirectSpy.mockRestore();
  });

  it('does not navigate when token is null (pending)', () => {
    service.startValidation();
    fixture.detectChanges();

    expect(router.navigate).not.toHaveBeenCalled();
  });
});
