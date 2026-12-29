import { DestroyRef, effect, inject, Injectable, Injector } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { catchError, EMPTY } from 'rxjs';
import { redirectToLogin } from '@shared/utils/redirect-to-login-util';
import { SettingsService } from '../settings/settings-service';
import { TagManagementService } from '../settings/tag-management/tag-management-service';
import { MainService } from './main-service';

@Injectable({ providedIn: 'root' })
export class TokenValidationService {
  private readonly main = inject(MainService);
  private readonly settings = inject(SettingsService);
  private readonly tagManagement = inject(TagManagementService);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);

  public startValidation(): void {
    const tokenValidationEffect = effect(
      () => {
        const tokenValidated = this.main.tokenValid();
        if (tokenValidated) {
          for (const preload of [this.settings.preloadUserSettings(), this.tagManagement.preloadUserTagManagement()]) {
            preload
              .pipe(
                catchError(() => EMPTY),
                takeUntilDestroyed(this.destroyRef)
              )
              .subscribe();
          }
          tokenValidationEffect.destroy();
        } else if (tokenValidated === false) {
          redirectToLogin();
          tokenValidationEffect.destroy();
        }
      },
      { injector: this.injector }
    );

    if (this.main.tokenValid() === false) {
      redirectToLogin();
      tokenValidationEffect.destroy();
    }
  }
}
