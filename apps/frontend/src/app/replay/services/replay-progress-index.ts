import type { UnitsReplayUnit } from './units-replay.service';

interface ProgressEntry {
  occurrences: number;
  completed: boolean;
  open: boolean;
}

/** One scope per session. A key can occur more than once in the visible sequence. */
export class ReplayProgressIndex {
  private readonly entries = new Map<string, ProgressEntry>();
  completed = 0;
  open = 0;

  constructor(
    readonly units: UnitsReplayUnit[],
    keyFor: (unit: UnitsReplayUnit) => string,
    private readonly isCompleted: (key: string) => boolean,
    private readonly isOpen: (key: string) => boolean
  ) {
    for (const unit of units) {
      if (!unit.variableId) continue;
      const key = keyFor(unit);
      const entry = this.entries.get(key) ?? {
        occurrences: 0, completed: isCompleted(key), open: isOpen(key)
      };
      entry.occurrences += 1;
      this.entries.set(key, entry);
      if (entry.completed) this.completed += 1;
      if (entry.open) this.open += 1;
    }
  }

  update(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    const completed = this.isCompleted(key);
    const open = this.isOpen(key);
    if (entry.completed !== completed) this.completed += completed ? entry.occurrences : -entry.occurrences;
    if (entry.open !== open) this.open += open ? entry.occurrences : -entry.occurrences;
    entry.completed = completed;
    entry.open = open;
  }
}
