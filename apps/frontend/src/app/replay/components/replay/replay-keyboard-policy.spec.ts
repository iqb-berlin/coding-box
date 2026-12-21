import { ReplayKeyboardState, replayKeyboardAction } from './replay-keyboard-policy';

describe('replay keyboard policy', () => {
  const state: ReplayKeyboardState = {
    key: 'ArrowRight', focus: 'coding', authenticationBlocked: false, codingMode: true, currentIndex: 0, unitCount: 2, hasNavigationVariable: true, hasEditableVariable: true, codeShortcutsEnabled: true, hasSelection: true, saving: false, saveFailed: false, readOnly: false
  };
  it('keeps form editing and authentication ahead of navigation', () => {
    expect(replayKeyboardAction({ ...state, focus: 'input' })).toEqual({ preventDefault: false, blurInput: false });
    expect(replayKeyboardAction({ ...state, focus: 'input', key: 'Enter' })).toEqual({ preventDefault: true, blurInput: true });
    expect(replayKeyboardAction({ ...state, authenticationBlocked: true })).toEqual({ preventDefault: true });
  });
  it.each(['ArrowRight', 'Enter', '2'])('leaves %s to the focused control', key => {
    expect(replayKeyboardAction({ ...state, focus: 'control', key })).toEqual({ preventDefault: false });
  });
  it('can turn off single-key coding without disabling navigation', () => {
    const disabled = { ...state, codeShortcutsEnabled: false };
    expect(replayKeyboardAction({ ...disabled, key: '1' })).toEqual({ preventDefault: false });
    expect(replayKeyboardAction({ ...disabled, key: 'Enter' }).targetIndex).toBe(1);
    expect(replayKeyboardAction(disabled).targetIndex).toBe(1);
  });
  it.each(['ArrowRight', 'Enter'])('defers %s during both first saves and changes, except at the end', key => {
    const saving = { ...state, key, saving: true };
    expect(replayKeyboardAction({ ...saving, hasSelection: false })).toEqual({ preventDefault: true, waitForSave: true });
    expect(replayKeyboardAction(saving)).toEqual({ preventDefault: true, waitForSave: true });
    expect(replayKeyboardAction({ ...saving, currentIndex: 1 }).waitForSave).toBe(false);
    expect(replayKeyboardAction({ ...saving, focus: 'control' }).waitForSave).toBeUndefined();
  });
  it('blocks forward navigation after failed saves but permits going back', () => {
    expect(replayKeyboardAction({ ...state, saveFailed: true })).toEqual({ preventDefault: true });
    expect(replayKeyboardAction({
      ...state, currentIndex: 1, saveFailed: true, key: 'ArrowLeft'
    })).toEqual({ preventDefault: true, targetIndex: 0 });
    expect(replayKeyboardAction({ ...state, currentIndex: 1 })).toEqual({ preventDefault: true });
  });
  it('permits read-only navigation without selection and restricts numeric editing', () => {
    expect(replayKeyboardAction({ ...state, readOnly: true, hasSelection: false })).toEqual({ preventDefault: true, targetIndex: 1 });
    expect(replayKeyboardAction({ ...state, key: '0' })).toEqual({ preventDefault: true, codeId: 0 });
    expect(replayKeyboardAction({ ...state, key: '0', readOnly: true })).toEqual({ preventDefault: false });
    expect(replayKeyboardAction({ ...state, key: '0', hasEditableVariable: false })).toEqual({ preventDefault: false });
    expect(replayKeyboardAction({ ...state, key: 'Enter', hasSelection: false })).toEqual({ preventDefault: false });
  });
});
