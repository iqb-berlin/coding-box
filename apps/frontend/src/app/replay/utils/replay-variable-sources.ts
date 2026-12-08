import { findBaseNoValueShadow } from '../../../../../../api-dto/coding/base-no-value-shadow';
import {
  isDerivedVariables, isVariableId
} from '../../../../../../api-dto/files/replay-variables';
import type { ReplayAssetsPayload } from '../services/replay-backend.service';

interface Coding {
  id: string;
  alias?: string;
  sourceType?: string;
  deriveSources?: unknown;
}

interface Source {
  bases?: string[];
  refs?: unknown;
  invalid?: boolean;
}

function readCodings(data?: string): Coding[] {
  try {
    const codings = data && JSON.parse(data)?.variableCodings;
    return Array.isArray(codings) ? codings.filter(item => isVariableId(item?.id)) : [];
  } catch {
    return [];
  }
}

function addAlias(aliases: Map<string, string | null>, alias: string | undefined, id: string): void {
  if (!isVariableId(alias)) return;
  aliases.set(alias, aliases.has(alias) && aliases.get(alias) !== id ? null : id);
}

/** Undefined selects legacy replay. An empty array is a complete result with no visible sources. */
export function replayVariableSources(assets: ReplayAssetsPayload) {
  const bases = assets.highlightBaseVariables;
  if (!bases) return undefined;
  const scheme = assets.vocs[0];
  const ids = new Map<string, Source | null>();
  const aliases = new Map<string, string | null>();
  const codingAliases = new Map<string, string | null>();
  bases.forEach(({ id, alias, type }) => {
    const noValue = type === 'no-value' || type === 'NO_VALUE';
    if (!isVariableId(id)) return;
    addAlias(aliases, alias, id);
    ids.set(id, ids.has(id) ? null : { bases: noValue ? [] : [id] });
  });
  const seen = new Set<string>();
  const codings = readCodings(scheme?.data);
  const structuralAliases = new Set<string>();
  codings.forEach(coding => {
    const { id, alias, sourceType } = coding;
    addAlias(aliases, alias, id);
    if (isVariableId(alias)) addAlias(codingAliases, alias.trim(), id);
    if (sourceType === 'BASE_NO_VALUE' && isVariableId(alias)) structuralAliases.add(alias.trim());
    const base = sourceType === 'BASE' || sourceType === 'BASE_NO_VALUE';
    if (seen.has(id) || (!base && ids.has(id))) {
      ids.set(id, null);
      return;
    }
    seen.add(id);
    if (!ids.has(id)) {
      // A scheme can outlive a deleted Unit variable. Only the Unit establishes base IDs.
      const node: Source = { invalid: base || !sourceType };
      if (scheme.derivedVariables === undefined && Array.isArray(coding.deriveSources) && coding.deriveSources.length) {
        node.refs = coding.deriveSources;
      }
      ids.set(id, node);
    }
    const node = ids.get(id);
    if (node?.bases && sourceType === 'BASE_NO_VALUE') node.bases = [];
  });
  const lookup = (name: string) => {
    const id = ids.has(name) ? name : aliases.get(name);
    return typeof id === 'string' ? ids.get(id) : id;
  };
  if (isDerivedVariables(scheme?.derivedVariables)) {
    scheme.derivedVariables.forEach(({ id, basedOn }) => {
      const node = lookup(id);
      if (node === undefined) {
        // A Schemer may report a derived ID without exposing IQB variableCodings.
        ids.set(id, { refs: basedOn });
      } else if (node) {
        if (node.bases || node.refs) node.invalid = true;
        node.refs = basedOn;
      }
    });
  }

  return (name?: string) => {
    const selection = name?.trim();
    if (!selection) return undefined;
    // The coding panel selects public scheme aliases. Derivation edges refer to technical IDs first.
    if (structuralAliases.has(selection) && ids.has(selection)) {
      const shadow = findBaseNoValueShadow(codings, selection);
      if (shadow) return resolveSources(shadow.derived.id, lookup);
    }
    const id = codingAliases.has(selection) ? codingAliases.get(selection) : selection;
    return resolveSources(id ?? undefined, lookup);
  };
}

// Iterate rather than recurse so deeply nested imported schemes cannot exhaust the call stack.
function resolveSources(name: string | undefined, lookup: (id: string) => Source | null | undefined): string[] | undefined {
  if (!name) return undefined;
  const pending: (string | Source)[] = [name];
  const active = new Set<Source>();
  const done = new Set<Source>();
  const result = new Set<string>();
  while (pending.length) {
    const next = pending.pop()!;
    if (typeof next !== 'string') {
      active.delete(next);
      done.add(next);
    } else {
      const node = lookup(next);
      if (!node || node.invalid || active.has(node)) return undefined;
      if (done.has(node)) continue;
      if (node.bases) {
        node.bases.forEach(id => result.add(id));
      } else {
        if (!Array.isArray(node.refs) || !node.refs.every(isVariableId)) return undefined;
        active.add(node);
        pending.push(node);
        for (let i = node.refs.length - 1; i >= 0; i--) pending.push(node.refs[i]);
      }
    }
  }
  return [...result];
}
