import { firstValueFrom, of, Subject, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { createSettingsLoader } from './settings-loader-util';

describe('createSettingsLoader', () => {
  it('shares and retries reads without reapplying cached data', async () => {
    const read = vi.fn(() => of('saved')).mockReturnValueOnce(throwError(() => new Error('offline')));
    const apply = vi.fn();
    const load = createSettingsLoader(read, apply);
    await expect(firstValueFrom(load())).rejects.toThrow('offline');
    await firstValueFrom(load());
    await firstValueFrom(load());
    expect(read).toHaveBeenCalledTimes(2);
    expect(apply).toHaveBeenCalledExactlyOnceWith('saved');
  });

  it('does not open a waiting editor with stale data after an import', () => {
    const startup = new Subject<string>();
    const read = vi.fn(() => of('imported')).mockReturnValueOnce(startup);
    const apply = vi.fn();
    const ready = vi.fn();
    const load = createSettingsLoader(read, apply);
    load().subscribe(ready);
    load(true).subscribe();
    startup.next('old');
    startup.complete();
    expect(ready).not.toHaveBeenCalled();
    expect(apply).toHaveBeenCalledExactlyOnceWith('imported');
  });
});
