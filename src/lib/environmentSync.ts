import type { Environment, EnvironmentVariable } from '../types';
import { environmentGroupKey } from './environmentGroups';

export type EnvironmentSyncScope = 'group' | 'all' | 'custom';

export interface EnvironmentSyncEffect {
  added: number;
  overwritten: number;
}

/** Other environments a sync can target; the source environment is never included. */
export function environmentSyncTargets(
  environments: Environment[],
  source: Environment,
  scope: EnvironmentSyncScope,
  customIds: ReadonlySet<string>,
): Environment[] {
  const others = environments.filter((environment) => environment.id !== source.id);
  if (scope === 'all') return others;
  if (scope === 'custom') {
    return others.filter((environment) => customIds.has(environment.id));
  }
  const group = environmentGroupKey(source.name);
  return others.filter((environment) => environmentGroupKey(environment.name) === group);
}

/** How many variable writes will add a new key vs. overwrite an existing one. */
export function environmentSyncEffect(
  sourceVariables: EnvironmentVariable[],
  targets: Environment[],
  keys: string[],
): EnvironmentSyncEffect {
  const sourceKeys = new Set(sourceVariables.map((variable) => variable.key));
  const wanted = keys.filter((key) => sourceKeys.has(key));
  let added = 0;
  let overwritten = 0;
  for (const target of targets) {
    const existing = new Set(target.variables.map((variable) => variable.key));
    for (const key of wanted) {
      if (existing.has(key)) overwritten += 1;
      else added += 1;
    }
  }
  return { added, overwritten };
}

/**
 * Copies the chosen variables into a target's variable list. Existing keys are
 * overwritten in place, missing keys are appended (in source order), and the
 * target's own variables are left untouched.
 */
export function mergeSyncedVariables(
  targetVariables: EnvironmentVariable[],
  sourceVariables: EnvironmentVariable[],
  keys: string[],
): EnvironmentVariable[] {
  const source = new Map<string, EnvironmentVariable>();
  for (const variable of sourceVariables) source.set(variable.key, variable);
  const wanted = new Set(keys.filter((key) => source.has(key)));
  if (!wanted.size) return targetVariables;

  const existing = new Set(targetVariables.map((variable) => variable.key));
  const merged = targetVariables.map((variable) => {
    if (!wanted.has(variable.key)) return variable;
    const from = source.get(variable.key)!;
    return { ...variable, value: from.value, enabled: from.enabled, secret: from.secret };
  });
  for (const key of keys) {
    if (!wanted.has(key) || existing.has(key)) continue;
    existing.add(key);
    const from = source.get(key)!;
    merged.push({
      key: from.key,
      value: from.value,
      enabled: from.enabled,
      secret: from.secret,
    });
  }
  return merged;
}
