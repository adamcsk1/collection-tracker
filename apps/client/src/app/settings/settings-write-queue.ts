import { Injectable } from '@angular/core';
import { defer, finalize, Observable, shareReplay } from 'rxjs';

@Injectable({ providedIn: 'root' })
export class SettingsWriteQueue {
  private readonly pending: Array<() => void> = [];
  private readonly waiters = new Set<() => void>();

  public run<Result>(write: () => Observable<Result>): Observable<Result> {
    return new Observable<Result>((subscriber) => {
      const start = () => {
        // Once dispatched the server may commit even if the initiating page goes away.
        defer(write)
          .pipe(
            finalize(() => this.advance()),
            shareReplay(1)
          )
          .subscribe(subscriber);
      };
      if (this.pending.push(start) === 1) start();
      return () => {
        const index = this.pending.indexOf(start);
        if (index > 0) this.pending.splice(index, 1);
      };
    });
  }

  public waitForPendingSaves(): Observable<void> {
    return new Observable((subscriber) => {
      const ready = () => {
        subscriber.next();
        subscriber.complete();
      };
      if (!this.pending.length) return ready();
      this.waiters.add(ready);
      return () => this.waiters.delete(ready);
    });
  }

  private advance(): void {
    this.pending.shift();
    if (this.pending.length) return this.pending[0]();
    for (const ready of this.waiters) {
      if (this.pending.length) break;
      this.waiters.delete(ready);
      ready();
    }
  }
}
