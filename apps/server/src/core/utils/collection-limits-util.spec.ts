import { describe, expect, it } from 'vitest';
import { isTagManagementOverLimit, isTagOverLimit } from './collection-limits-util';

describe('collection limits', () => {
  const config = {
    tag: '📺'.repeat(256),
    color: '🎨'.repeat(64),
    useForImageBadge: false,
    useForImageBorder: false,
    useForTextColor: false,
    weight: 1,
  };

  it('counts Unicode code points for tag labels and colors', () => {
    expect(isTagOverLimit(config.tag)).toBe(false);
    expect(isTagOverLimit(`${config.tag}x`)).toBe(true);
    expect(isTagManagementOverLimit([config])).toBe(false);
    expect(isTagManagementOverLimit([{ ...config, color: `${config.color}x` }])).toBe(true);
  });

  it('limits whole tag replacements to the backup count', () => {
    const configs = Array.from({ length: 1000 }, (_, index) => ({ ...config, tag: `#${index}` }));
    expect(isTagManagementOverLimit(configs)).toBe(false);
    expect(isTagManagementOverLimit([...configs, config])).toBe(true);
  });
});
