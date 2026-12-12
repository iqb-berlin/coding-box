import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const root = () => path.resolve(process.cwd(), 'temp', 'external-coding-import');
const jobDirectory = /^(?:[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}|[0-9a-f]{64})$/;
const orphanGraceMs = 2 * 60 * 60 * 1000;

export function createExternalCodingImportFile(content: Buffer, id: string = randomUUID()): string {
  if (!jobDirectory.test(id)) throw new Error('Invalid import identifier');
  fs.mkdirSync(root(), { recursive: true, mode: 0o700 });
  const directory = path.join(root(), id);
  fs.mkdirSync(directory, { mode: 0o700 });
  const file = path.join(directory, 'import');
  try {
    fs.writeFileSync(file, content, { flag: 'wx', mode: 0o600 });
    return file;
  } catch (error) {
    fs.rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

export function externalImportJobId(file: string): string | undefined {
  const directory = path.dirname(path.resolve(file));
  const id = path.basename(directory);
  return path.basename(file) === 'import' && path.dirname(directory) === root() && jobDirectory.test(id) ? id : undefined;
}

export function isPrivateImportFile(file: string): boolean {
  const directory = path.dirname(path.resolve(file));
  return !!externalImportJobId(file) || (path.basename(file) === 'import' &&
    /^external-coding-import-[a-zA-Z0-9]{6}$/.test(path.basename(directory)) &&
    path.dirname(directory) === path.resolve(os.tmpdir()));
}

export function removeExternalCodingImportFile(file: string): void {
  fs.rmSync(file, { force: true });
  // Jobs from older deployments can have siblings in a shared directory.
  if (!isPrivateImportFile(file)) return;
  try {
    fs.rmdirSync(path.dirname(file));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export function cleanupRemovedImport(queueName: string, file: unknown): void {
  if (queueName === 'external-coding-import' && typeof file === 'string' && isPrivateImportFile(file)) {
    removeExternalCodingImportFile(file);
  }
}

export async function pruneExternalCodingImports(
  canRemove: (id: string) => Promise<boolean>,
  warn: (message: string) => void
): Promise<void> {
  await fs.promises.mkdir(root(), { recursive: true, mode: 0o700 });
  for (const entry of await fs.promises.readdir(root(), { withFileTypes: true })) {
    if (!entry.isDirectory() || !jobDirectory.test(entry.name)) continue;
    const directory = path.join(root(), entry.name);
    try {
      if ((await fs.promises.stat(directory)).mtimeMs > Date.now() - orphanGraceMs) continue;
      if (await canRemove(entry.name)) removeExternalCodingImportFile(path.join(directory, 'import'));
    } catch (error) {
      warn(`Could not prune coding import ${entry.name}: ${String(error)}`);
    }
  }
}
