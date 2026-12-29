import type { TagManagementApiRequestModel } from '@shared/models/api-model';

export const isTagManagementList = (value: unknown): value is TagManagementApiRequestModel => {
  if (!Array.isArray(value)) return false;
  const tags = new Set<string>();
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
    const config = entry as Record<string, unknown>;
    if (
      typeof config.tag !== 'string' ||
      tags.has(config.tag) ||
      (config.color !== null && typeof config.color !== 'string') ||
      typeof config.useForImageBorder !== 'boolean' ||
      typeof config.useForTextColor !== 'boolean' ||
      typeof config.useForImageBadge !== 'boolean' ||
      typeof config.weight !== 'number' ||
      !Number.isFinite(config.weight)
    )
      return false;
    tags.add(config.tag);
  }
  return true;
};
