import { parseStringPromise } from 'xml2js';
import type FileUpload from '../../entities/file_upload.entity';

export interface VariableType {
  readonly type: string;
  readonly multiple: boolean;
  readonly nullable: boolean;
}

// A null entry is a known variable without an unambiguous base type.
// Absence from the map means the variable is not defined.
type Definitions = Map<string, VariableType | null>;
type Catalog = Map<string, Definitions>;
interface XmlVariable {
  $?: {
    id?: string;
    alias?: string;
    type?: string;
    multiple?: string | boolean;
    nullable?: string | boolean;
  };
}

interface UnitXml {
  Metadata?: { Id?: string };
  BaseVariables?: { Variable?: XmlVariable | XmlVariable[] };
  DerivedVariables?: { Variable?: XmlVariable | XmlVariable[] };
}

export function normalizeUnitKey(name?: string | null): string {
  return String(name || '').trim().toUpperCase().replace(/\.XML$/, '');
}

function addDefinition(definitions: Definitions, key: string, value: VariableType | null): void {
  if (!key) return;
  const previous = definitions.get(key);
  if (previous === undefined) {
    definitions.set(key, value);
  } else if (previous && (
    previous.type !== value?.type ||
    previous.multiple !== value.multiple ||
    previous.nullable !== value.nullable
  )) {
    // Bulk deletion uses validation findings. Never let file order settle a conflict.
    definitions.set(key, null);
  }
}

function registerVariables(definitions: Definitions, entries: XmlVariable | XmlVariable[] | undefined, base: boolean) {
  if (!entries) return;
  for (const variable of Array.isArray(entries) ? entries : [entries]) {
    const attrs = variable?.$;
    if (!attrs) continue;
    const type = attrs.type?.trim().toLowerCase();
    const rule = base && type && type !== 'no-value' ? {
      type,
      multiple: attrs.multiple === 'true' || attrs.multiple === true,
      nullable: attrs.nullable !== 'false' && attrs.nullable !== false
    } : null;
    addDefinition(definitions, attrs.alias?.trim() || '', rule);
    addDefinition(definitions, attrs.id?.trim() || '', rule);
  }
}

export async function buildUnitVariableCatalog(
  files: Pick<FileUpload, 'data' | 'file_id' | 'filename'>[],
  onInvalidXml: (name: string) => void
): Promise<Catalog> {
  const catalog: Catalog = new Map();
  for (const file of files) {
    let unit: UnitXml | undefined;
    try {
      const parsed: { Unit?: UnitXml } | null = await parseStringPromise(file.data.toString(), { explicitArray: false });
      unit = parsed?.Unit;
    } catch {
      onInvalidXml(file.filename || file.file_id);
      continue;
    }
    const metadataId = unit?.Metadata?.Id;
    if (!unit || !metadataId) continue;
    const basename = String(file.filename || '').trim().replace(/\.[^.]+$/u, '');
    const keys = new Set([metadataId, file.file_id, basename].map(normalizeUnitKey).filter(Boolean));
    const definitions: Definitions = new Map();
    registerVariables(definitions, unit.BaseVariables?.Variable, true);
    registerVariables(definitions, unit.DerivedVariables?.Variable, false);
    for (const key of keys) {
      // Share immutable rules, but keep conflicts local to the matching unit name.
      const existing = catalog.get(key);
      if (!existing) {
        catalog.set(key, new Map(definitions));
      } else {
        definitions.forEach((value, id) => addDefinition(existing, id, value));
      }
    }
  }
  return catalog;
}
