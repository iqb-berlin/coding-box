import type { CodingItem } from './coding-item-builder.service';
import { buildGeoGebraFileName, decodeGeoGebraValue } from './geogebra-export.util';

/** Per-archive limits, unique attachment names and relative Excel hyperlinks. */
export class GeoGebraArchiveRows {
  private readonly usedRelativePaths = new Set<string>();
  private totalBytes = 0;
  private fileCount = 0;

  constructor(
    private readonly limits: { maxFileCount: number; maxBytes: number },
    private readonly append: (buffer: Buffer, relativePath: string) => void
  ) {}

  get count(): number {
    return this.fileCount;
  }

  toWorksheetRow(item: CodingItem, responseId: number) {
    const geoGebraBuffer = decodeGeoGebraValue(item.value);

    if (!geoGebraBuffer) return item;

    const nextFileCount = this.fileCount + 1;
    if (nextFileCount > this.limits.maxFileCount) {
      throw new Error(
        `GeoGebra-ZIP-Export abgebrochen: ${nextFileCount} GeoGebra-Dateien überschreiten das Limit von ${this.limits.maxFileCount}.`
      );
    }
    const nextBytes = this.totalBytes + geoGebraBuffer.length;
    if (nextBytes > this.limits.maxBytes) {
      throw new Error(
        `GeoGebra-ZIP-Export abgebrochen: ${nextBytes} Bytes GeoGebra-Daten überschreiten das Limit von ${this.limits.maxBytes} Bytes.`
      );
    }

    const relativePath = this.createUniqueGeoGebraRelativePath(
      {
        responseId,
        personLogin: item.person_login,
        personCode: item.person_code,
        bookletName: item.booklet_name,
        unitKey: item.unit_key,
        variableId: item.variable_id
      }
    );

    this.append(geoGebraBuffer, relativePath);
    this.fileCount = nextFileCount;
    this.totalBytes = nextBytes;
    return {
      ...item,
      value: {
        text: relativePath.split('/').pop() || relativePath,
        hyperlink: relativePath
      }
    };
  }

  private createUniqueGeoGebraRelativePath(
    parts: {
      responseId: number;
      personLogin?: string;
      personCode?: string;
      bookletName?: string;
      unitKey?: string;
      variableId?: string;
    }
  ): string {
    const baseFileName = buildGeoGebraFileName(parts);
    let relativePath = `geogebra/${baseFileName}`;
    let suffix = 2;

    while (this.usedRelativePaths.has(relativePath)) {
      relativePath = `geogebra/${baseFileName.replace(/\.ggb$/, `-${suffix}.ggb`)}`;
      suffix += 1;
    }

    this.usedRelativePaths.add(relativePath);
    return relativePath;
  }
}
