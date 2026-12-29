export const setApiQueryParameter = (query: URLSearchParams, name: string, value: unknown): void => {
  if (value === undefined) return;
  if (Array.isArray(value)) {
    // A single repeated value containing a comma is indistinguishable from a legacy comma-separated list.
    if (value.length) query.set('listFormat', 'repeated');
    for (const entry of value) query.append(name, entry);
    return;
  }
  query.set(name, String(value));
};
