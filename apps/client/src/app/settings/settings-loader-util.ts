import { defer, filter, map, Observable, shareReplay, tap } from 'rxjs';

export const createSettingsLoader = <Value>(load: () => Observable<Value>, apply: (value: Value) => void) => {
  let current: Observable<void> | undefined;
  return (reload = false): Observable<void> => {
    if (!reload && current) return current;
    const request: Observable<void> = defer(load).pipe(
      // A full import can supersede an in-flight startup read.
      filter(() => current === request),
      tap(apply),
      map(() => void 0),
      shareReplay(1)
    );
    current = request;
    return request;
  };
};
