export const isSafePathParameter = (value: string): boolean =>
  !/[\\\p{Cc}\p{Cs}]/u.test(value) &&
  value
    .trim()
    .split('/')
    .every((segment) => segment !== '' && segment !== '.' && segment !== '..');
