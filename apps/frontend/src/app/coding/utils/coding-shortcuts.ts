import { Code, CodingScheme } from '../../models/coding-interfaces';
import { findVariableCodingByPublicId } from './coding-scheme.util';
import { hasManualInstruction } from './manual-coding.util';

export type CodingShortcutFocus = 'coding' | 'input' | 'control';

/** Only the document and the code area share the job's keyboard shortcuts. */
export function codingShortcutFocus(event: KeyboardEvent): CodingShortcutFocus {
  if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
    return 'control';
  }
  const target = event.target instanceof Element ? event.target : document.activeElement;
  if (target?.matches('textarea, input:not([type]), input[type="text"]')) return 'input';
  if (target === document.body || target?.matches('[data-code-id], [data-coding-shortcuts]')) return 'coding';
  return 'control';
}

export function findShortcutCode(scheme: CodingScheme | null, variableId: string, id: number): Code | undefined {
  const variable = findVariableCodingByPublicId(scheme, variableId);
  return variable?.codes.find(code => code.id === id && hasManualInstruction(code));
}

export function codingIssueShortcut(key: string): number | undefined {
  switch (key) {
    case 'NumpadDivide':
    case 'Slash': return -1;
    case 'NumpadMultiply': return -3;
    case 'NumpadSubtract':
    case 'Minus': return -4;
    case 'NumpadAdd': return -2;
    default: return undefined;
  }
}
