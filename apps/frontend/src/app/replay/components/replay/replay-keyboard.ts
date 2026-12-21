import { codingShortcutFocus } from '../../../coding/utils/coding-shortcuts';
import type { ReplayCodingService } from '../../services/replay-coding.service';
import type { UnitsReplay, UnitsReplayUnit } from '../../services/units-replay.service';
import { ReplayKeyboardAction, replayKeyboardAction } from './replay-keyboard-policy';

interface KeyboardContext {
  units: UnitsReplay | null;
  testPerson: string;
  codingMode: boolean;
  authenticationBlocked: boolean;
  codeShortcutsEnabled: boolean;
  readOnly: boolean;
}

interface PendingSave {
  forward?: () => void;
}

/** One forward request per save. Changing the selection or leaving the case cancels it. */
export class ReplayKeyboard {
  private pending?: PendingSave;

  constructor(private readonly coding: ReplayCodingService) {}

  reset(): void {
    this.pending = undefined;
  }

  async trackSave<T>(save: Promise<T>): Promise<T> {
    const pending: PendingSave = {};
    this.pending = pending;
    try {
      const result = await save;
      if (this.pending === pending) pending.forward?.();
      return result;
    } finally {
      if (this.pending === pending) this.reset();
    }
  }

  handle(
    event: KeyboardEvent,
    context: KeyboardContext,
    navigate: (target: UnitsReplayUnit) => void
  ): number | undefined {
    const { units } = context;
    const action = this.actionFor(event, context);
    if (action.preventDefault) event.preventDefault();
    if (action.blurInput && document.activeElement instanceof HTMLElement) document.activeElement.blur();
    if (action.targetIndex !== undefined && units?.units[action.targetIndex]) {
      navigate(units.units[action.targetIndex]);
    }
    if (action.waitForSave && this.pending && units) {
      const index = units.currentUnitIndex;
      const unit = units.units[index];
      this.pending.forward = () => {
        if (!this.coding.hasSaveError && !this.coding.isUnitSavePending(unit) && this.coding.isUnitCoded(unit)) {
          navigate(units.units[index + 1]);
        }
      };
    }
    return action.codeId;
  }

  private actionFor(event: KeyboardEvent, context: KeyboardContext): ReplayKeyboardAction {
    const { units, testPerson } = context;
    const index = units?.currentUnitIndex ?? 0;
    const unit = units?.units[index];
    const variableId = unit?.variableId || this.coding.currentVariableId;
    const forward = event.key === 'Enter' || event.key === 'ArrowRight';
    return replayKeyboardAction({
      key: event.key,
      focus: codingShortcutFocus(event),
      authenticationBlocked: context.authenticationBlocked,
      codingMode: context.codingMode && !!units,
      currentIndex: index,
      unitCount: units?.units.length ?? 0,
      hasNavigationVariable: !!variableId,
      hasEditableVariable: !!this.coding.currentVariableId,
      codeShortcutsEnabled: context.codeShortcutsEnabled,
      hasSelection: forward && !!unit && this.coding.selectedCodes.has(
        this.coding.generateCompositeKey(testPerson, unit.name, variableId)
      ),
      saving: !!this.pending,
      saveFailed: this.coding.hasSaveError,
      readOnly: context.readOnly
    });
  }
}
