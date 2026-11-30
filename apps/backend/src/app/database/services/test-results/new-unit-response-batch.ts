import { Repository } from 'typeorm';
import { ResponseEntity } from '../../entities/response.entity';
import { statusStringToNumber } from '../../utils/response-status-converter';
import { TcMergeResponse, TcMergeSubForms } from '../shared';

export type ResponseInsertEntry = {
  unitid: number;
  variableid: string;
  status: number;
  value: string | null;
  subform: string;
};

export function toResponseEntry(unitid: number, subform: string, response: TcMergeResponse): ResponseInsertEntry {
  let value: string | null = null;
  if (response.value !== null) {
    value = typeof response.value === 'object' ? JSON.stringify(response.value) : String(response.value);
  }
  return {
    unitid: Number(unitid),
    variableid: response.id,
    status: statusStringToNumber(response.status) || 0,
    value,
    subform
  };
}

/** Only used for new units in a shared transaction, where undo tracks the whole unit. */
export class NewUnitResponseBatch {
  private pending: ResponseInsertEntry[] = [];

  constructor(private readonly repository: Repository<ResponseEntity>) {}

  forUnit(isNew: boolean, forms: TcMergeSubForms[]): NewUnitResponseBatch | undefined {
    return isNew && new Set(forms.map(form => form.id)).size === forms.length ? this : undefined;
  }

  async add(entries: ResponseInsertEntry[]): Promise<void> {
    for (const entry of entries) {
      this.pending.push(entry);
      if (this.pending.length === 1000) await this.flush();
    }
  }

  async flush(): Promise<void> {
    if (this.pending.length === 0) return;
    // Detach before awaiting. Other units can enqueue while PostgreSQL is writing.
    const entries = this.pending;
    this.pending = [];
    await this.repository.createQueryBuilder().insert().values(entries).updateEntity(false)
      .execute();
  }
}
