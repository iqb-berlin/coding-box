import { once } from 'node:events';
import type { Writable } from 'node:stream';
import { toError } from '../../../utils/error.util';

/** A disconnected reader cannot drain a full CSV buffer. Stop the producer on close. */
export class CsvTransfer {
  private readonly controller = new AbortController();

  constructor(
    private readonly stream: Writable,
    private readonly checkCancellation?: () => Promise<void>
  ) {}

  private readonly abort = () => this.controller.abort();

  readonly check = async (): Promise<void> => {
    await this.checkCancellation?.();
    this.controller.signal.throwIfAborted();
  };

  async write(row: object): Promise<void> {
    const { signal } = this.controller;
    if (this.stream.destroyed) this.abort();
    signal.throwIfAborted();
    if (!this.stream.write(row)) {
      await once(this.stream, 'drain', { signal });
      await this.check();
    }
  }

  async run(produce: () => Promise<void>, cleanup: () => void): Promise<void> {
    this.stream.once('close', this.abort);
    try {
      await produce();
      if (!this.stream.destroyed) this.stream.end();
    } catch (error) {
      if (!this.stream.destroyed) this.stream.destroy(toError(error));
    } finally {
      this.stream.off('close', this.abort);
      cleanup();
    }
  }
}
