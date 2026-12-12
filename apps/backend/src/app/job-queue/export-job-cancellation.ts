import { Injectable } from '@nestjs/common';
import type { Job } from 'bullmq';

@Injectable()
export class ExportJobCancellation {
  private readonly controllers = new Map<string, AbortController>();

  createSignal(jobId: string): AbortSignal {
    const controller = new AbortController();
    this.controllers.set(jobId, controller);
    return controller.signal;
  }

  clearSignal(jobId: string): void {
    this.controllers.delete(jobId);
  }

  async mark(job: Job<Record<string, unknown>>, jobId: string): Promise<void> {
    // Other workers see the persisted flag. Signal a local worker only after that write succeeds.
    await job.updateData({ ...job.data, isCancelled: true });
    this.controllers.get(jobId)?.abort();
  }
}
