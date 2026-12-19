import { Logger } from '@nestjs/common';
import type { Response } from 'express';
import type { Readable } from 'stream';

const logger = new Logger('CodingExportDownload');

export function exportContentType(fileName: string, exportType: string): string {
  const name = fileName.toLowerCase();
  if (name.endsWith('.csv') || exportType === 'detailed') return 'text/csv; charset=utf-8';
  if (name.endsWith('.json')) return 'application/json; charset=utf-8';
  if (name.endsWith('.zip')) return 'application/zip';
  return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
}

export function pipeExportStream(
  stream: Readable,
  res: Response,
  context: string
): Promise<void> {
  return new Promise(resolve => {
    let settled = false;

    const settle = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };

    stream.once('error', (error: Error) => {
      logger.error(`${context}: ${error.message}`, error.stack);

      if (!res.destroyed && !res.writableEnded) {
        if (!res.headersSent) {
          res.removeHeader('Content-Length');
          res.removeHeader('Content-Disposition');
          res.status(500).json({ error: 'Export failed' });
        } else {
          res.end();
        }
      }

      settle();
    });

    res.once('finish', settle);
    res.once('close', () => {
      if (!settled && !res.writableEnded) {
        stream.destroy();
      }
      settle();
    });
    stream.pipe(res);
  });
}

export function sendExcelExport(res: Response, buffer: Buffer, name: string): void {
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename=${name}-${new Date().toISOString().slice(0, 10)}.xlsx`);
  res.send(buffer);
}
