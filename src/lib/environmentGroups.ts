import type { Environment } from '../types';

/** Environments whose name has no `-` prefix land in this group. */
export const ENV_GROUP_OTHER = '';

/** Pinned group that always sits last and shows every environment. */
export const ENV_GROUP_ALL = '__all__';

export interface EnvironmentGroup {
  key: string;
  /** Raw prefix, or "" for the catch-all group, or ENV_GROUP_ALL for the pinned one. */
  label: string;
  items: Environment[];
}

/** The group name is literally the prefix before the first dash — no renaming. */
export function environmentGroupKey(name: string): string {
  const dash = name.indexOf('-');
  return dash > 0 ? name.slice(0, dash) : ENV_GROUP_OTHER;
}

/**
 * Groups are ordered by size (biggest first) so the group you use most sits
 * leftmost; the catch-all group is pinned last, followed by the "all" group.
 */
export function groupEnvironments(
  environments: Environment[],
  labels: { all: string; other: string },
): EnvironmentGroup[] {
  const byKey = new Map<string, Environment[]>();
  for (const environment of environments) {
    const key = environmentGroupKey(environment.name);
    const bucket = byKey.get(key);
    if (bucket) bucket.push(environment);
    else byKey.set(key, [environment]);
  }

  const groups: EnvironmentGroup[] = [...byKey.entries()]
    .map(([key, items]) => ({
      key,
      label: key === ENV_GROUP_OTHER ? labels.other : key,
      items,
    }))
    .sort((a, b) => {
      const otherA = a.key === ENV_GROUP_OTHER ? 1 : 0;
      const otherB = b.key === ENV_GROUP_OTHER ? 1 : 0;
      return otherA - otherB || b.items.length - a.items.length || a.key.localeCompare(b.key);
    });

  groups.push({ key: ENV_GROUP_ALL, label: labels.all, items: environments });
  return groups;
}

/**
 * Returns the variable name that made an environment match, or null when the
 * name itself matched. `query` is expected to be trimmed and lower-cased.
 */
export function matchEnvironment(
  environment: Environment,
  query: string,
): { hit: boolean; variable: string | null } {
  if (!query) return { hit: true, variable: null };
  if (environment.name.toLowerCase().includes(query)) return { hit: true, variable: null };
  const variable = environment.variables.find((item) => item.key.toLowerCase().includes(query));
  return variable ? { hit: true, variable: variable.key } : { hit: false, variable: null };
}