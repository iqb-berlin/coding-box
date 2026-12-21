import type { CodingShortcutFocus } from '../../../coding/utils/coding-shortcuts';

export interface ReplayKeyboardState {
  key: string;
  focus: CodingShortcutFocus;
  authenticationBlocked: boolean;
  codingMode: boolean;
  currentIndex: number;
  unitCount: number;
  hasNavigationVariable: boolean;
  hasEditableVariable: boolean;
  codeShortcutsEnabled: boolean;
  hasSelection: boolean;
  saving: boolean;
  saveFailed: boolean;
  readOnly: boolean;
}

export interface ReplayKeyboardAction {
  preventDefault: boolean;
  blurInput?: boolean;
  waitForSave?: boolean;
  targetIndex?: number;
  codeId?: number;
}

/** Decides keyboard intent; the component owns focus, rendering and event emission. */
export function replayKeyboardAction(state: ReplayKeyboardState): ReplayKeyboardAction {
  if (state.focus === 'control') return { preventDefault: false };
  if (state.focus === 'input') {
    return { preventDefault: state.key === 'Enter', blurInput: state.key === 'Enter' };
  }
  if (state.authenticationBlocked && ['Enter', 'ArrowRight', 'ArrowLeft'].includes(state.key)) {
    return { preventDefault: true };
  }
  if (!state.codingMode) return { preventDefault: false };
  if (state.key === 'ArrowRight' || (state.key === 'Enter' && state.hasNavigationVariable)) {
    return forwardAction(state);
  }
  if (state.key === 'ArrowLeft' && state.currentIndex > 0) {
    return { preventDefault: true, targetIndex: state.currentIndex - 1 };
  }
  if (/^[0-9]$/.test(state.key) && state.codeShortcutsEnabled && state.hasEditableVariable && !state.readOnly) {
    return { preventDefault: true, codeId: Number(state.key) };
  }
  return { preventDefault: false };
}

function forwardAction(state: ReplayKeyboardState): ReplayKeyboardAction {
  const hasNext = state.currentIndex + 1 < state.unitCount;
  if (state.saving && !state.readOnly) return { preventDefault: true, waitForSave: hasNext };
  if (state.saveFailed) return { preventDefault: true };
  const allowed = state.hasSelection || (state.key === 'ArrowRight' && state.readOnly);
  return {
    preventDefault: allowed || state.key === 'ArrowRight',
    ...(allowed && hasNext ? { targetIndex: state.currentIndex + 1 } : {})
  };
}
