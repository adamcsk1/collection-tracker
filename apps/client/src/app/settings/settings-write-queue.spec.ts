import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { SettingsWriteQueue } from './settings-write-queue';

describe('SettingsWriteQueue', () => {
  it('cancels work only before dispatch and waits for active requests even after navigation', () => {
    const writes = TestBed.inject(SettingsWriteQueue);
    const pending = new Subject<void>();
    const cancelled = vi.fn(() => of(void 0));
    const last = vi.fn(() => of(void 0));
    const active = writes.run(() => pending).subscribe();
    writes.run(cancelled).subscribe().unsubscribe();
    writes.run(last).subscribe();
    active.unsubscribe();
    expect(pending.observed).toBe(true);
    expect(last).not.toHaveBeenCalled();
    pending.complete();
    expect(cancelled).not.toHaveBeenCalled();
    expect(last).toHaveBeenCalledOnce();
  });

  it('keeps waiting if an earlier listener starts a write and releases the queue after errors', () => {
    const writes = TestBed.inject(SettingsWriteQueue);
    const first = new Subject<void>();
    const second = new Subject<void>();
    const ready = vi.fn();
    writes.run(() => first).subscribe();
    writes.waitForPendingSaves().subscribe(() => writes.run(() => second).subscribe({ error: vi.fn() }));
    writes.waitForPendingSaves().subscribe(ready);
    first.complete();
    expect(ready).not.toHaveBeenCalled();
    second.error(new Error('failed'));
    expect(ready).toHaveBeenCalledOnce();
    writes.run(() => throwError(() => new Error('immediate'))).subscribe({ error: vi.fn() });
    writes.waitForPendingSaves().subscribe(ready);
    expect(ready).toHaveBeenCalledTimes(2);
  });
});
