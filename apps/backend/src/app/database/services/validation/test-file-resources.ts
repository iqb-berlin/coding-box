import FileUpload from '../../entities/file_upload.entity';
import { ReplayCompatibilityWarning } from '../../../../../../../api-dto/files/file-validation-result.dto';
import type { FileStatus, ValidationData, UnitRefs } from './test-file-validation.types';

type ParsedPlayerVersion = {
  id: string;
  module: string;
  major: number;
  minor: number;
  patch: number;
};

const ASPECT_PLAYER_MODULE = 'IQB-PLAYER-ASPECT';
const ASPECT_PLAYER_REPLAY_ALIAS_MIN_VERSION = {
  major: 2,
  minor: 9,
  patch: 4
};
const ASPECT_PLAYER_REPLAY_ALIAS_REQUIRED_PLAYER = 'IQB-PLAYER-ASPECT-2.9.4';

export function detectReplayCompatibilityWarnings(
  validationResults: { units: { files: FileStatus[] } }[],
  unitMap: ReadonlyMap<string, Pick<UnitRefs, 'playerRefs'>>,
  resourceIdsArray: string[]
): ReplayCompatibilityWarning[] {
  const usedUnits = new Set<string>();

  validationResults.forEach(result => {
    result.units.files
      .filter(file => file.exists && !file.ignored)
      .forEach(file => usedUnits.add(file.filename.toUpperCase()));
  });

  const warningsByKey = new Map<string, ReplayCompatibilityWarning>();

  usedUnits.forEach(unitId => {
    const refs = unitMap.get(unitId);
    refs?.playerRefs.forEach(playerRef => {
      const resolvedPlayer = resolvePlayerRef(
        playerRef,
        resourceIdsArray
      );

      if (!resolvedPlayer) {
        return;
      }

      const parsed = parsePlayerVersion(
        resolvedPlayer
      );

      if (
        parsed?.module !== ASPECT_PLAYER_MODULE ||
        isVersionAtLeast(
          parsed,
          ASPECT_PLAYER_REPLAY_ALIAS_MIN_VERSION
        )
      ) {
        return;
      }

      const key = `${unitId}|${playerRef}|${resolvedPlayer}`;
      warningsByKey.set(key, {
        unit: unitId,
        requestedPlayer: playerRef,
        resolvedPlayer,
        requiredPlayer: ASPECT_PLAYER_REPLAY_ALIAS_REQUIRED_PLAYER,
        message:
          'Elementgenaue Replay-Markierungen benötigen data-element-alias; ' +
          `${resolvedPlayer} stellt dieses DOM-Merkmal noch nicht bereit.`
      });
    });
  });

  return Array.from(warningsByKey.values()).sort((a, b) => {
    const unitCompare = a.unit.localeCompare(b.unit);
    if (unitCompare !== 0) return unitCompare;
    return a.requestedPlayer.localeCompare(b.requestedPlayer);
  });
}

function resolvePlayerRef(
  ref: string,
  allResourceIds: string[]
): string | null {
  const parsedRef = parsePlayerVersion(ref);
  if (!parsedRef) {
    return allResourceIds.includes(ref) ? ref : null;
  }

  const candidates = allResourceIds
    .map(id => parsePlayerVersion(id))
    .filter((candidate): candidate is ParsedPlayerVersion => !!candidate)
    .filter(candidate => candidate.module === parsedRef.module &&
      candidate.major === parsedRef.major);

  const sameMinor = candidates
    .filter(candidate => candidate.minor === parsedRef.minor)
    .sort(comparePlayerVersionsDesc);

  if (sameMinor.length > 0) {
    return sameMinor[0].id;
  }

  const sameMajor = candidates
    .sort(comparePlayerVersionsDesc);

  return sameMajor[0]?.id || null;
}

function parsePlayerVersion(
  value: string | undefined | null
): ParsedPlayerVersion | null {
  const normalized = (value || '').trim().toUpperCase().replace(/\\/g, '/');
  const basename = normalized.split('/').pop() || normalized;
  const withoutExtension = basename.replace(/\.(HTML|HTM)$/, '');
  const match = withoutExtension.match(/^(.+)-(\d+)\.(\d+)(?:\.(\d+))?$/);

  if (!match) {
    return null;
  }

  return {
    id: withoutExtension,
    module: match[1],
    major: Number.parseInt(match[2], 10),
    minor: Number.parseInt(match[3], 10),
    patch: match[4] ? Number.parseInt(match[4], 10) : 0
  };
}

function comparePlayerVersionsDesc(
  a: ParsedPlayerVersion,
  b: ParsedPlayerVersion
): number {
  if (b.minor !== a.minor) {
    return b.minor - a.minor;
  }
  return b.patch - a.patch;
}

function isVersionAtLeast(
  version: Pick<ParsedPlayerVersion, 'major' | 'minor' | 'patch'>,
  minimum: Pick<ParsedPlayerVersion, 'major' | 'minor' | 'patch'>
): boolean {
  if (version.major !== minimum.major) {
    return version.major > minimum.major;
  }
  if (version.minor !== minimum.minor) {
    return version.minor > minimum.minor;
  }
  return version.patch >= minimum.patch;
}

export function resourceFileMatchesRef(
  ref: string,
  file: Pick<FileUpload, 'file_id' | 'filename'>
): boolean {
  const refTokens = createResourceTokens(
    ref
  );
  const fileTokens = new Set([
    ...createResourceTokens(file.file_id),
    ...createResourceTokens(file.filename)
  ]);

  return refTokens.some(token => fileTokens.has(token));
}

function createResourceTokens(value: string | undefined | null): string[] {
  if (!value) {
    return [];
  }

  let normalized = value.trim().replace(/\\/g, '/');
  try {
    normalized = decodeURIComponent(normalized);
  } catch {
    // Keep the original value if it is not URI encoded.
  }

  if (!normalized) {
    return [];
  }

  const tokens = new Set<string>();
  const add = (token: string) => {
    const upper = token.trim().toUpperCase();
    if (upper) {
      tokens.add(upper);
      tokens.add(upper.replace('@', '-'));
    }
  };

  add(normalized);
  ['.VOCS', '.XML', '.HTML', '.JSON', '.VOUD', '.VOMD'].forEach(ext => {
    add(`${normalized}${ext}`);
  });

  const lastDot = normalized.lastIndexOf('.');
  if (lastDot > 0) {
    add(normalized.substring(0, lastDot));
  }

  if (normalized.includes('/')) {
    const basename = normalized.split('/').pop();
    if (basename) {
      add(basename);
      const basenameLastDot = basename.lastIndexOf('.');
      if (basenameLastDot > 0) {
        add(basename.substring(0, basenameLastDot));
      }
    }
  }

  return Array.from(tokens);
}

export function containsGeoGebraDefinition(data: string): boolean {
  if (!data) {
    return false;
  }

  const lower = data.toLowerCase();
  const compact = lower.replace(/\s/g, '');
  if (
    lower.includes('geogebra') ||
    lower.includes('"ggb-file"') ||
    lower.includes('"appdefinition"') ||
    compact.includes('"type":"geometry"')
  ) {
    return true;
  }

  try {
    return containsGeoGebraJsonValue(JSON.parse(data));
  } catch {
    return false;
  }
}

function containsGeoGebraJsonValue(value: unknown): boolean {
  if (!value) {
    return false;
  }

  if (typeof value === 'string') {
    const normalized = value.toLowerCase();
    return normalized.includes('geogebra') || normalized.includes('ggb-file');
  }

  if (Array.isArray(value)) {
    return value.some(item => containsGeoGebraJsonValue(item));
  }

  if (typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>).some(
      ([key, child]) => {
        if (
          key === 'appDefinition' ||
          (key === 'type' && String(child).toLowerCase() === 'geometry') ||
          (key === 'format' && String(child).toLowerCase() === 'ggb-file')
        ) {
          return true;
        }
        return containsGeoGebraJsonValue(child);
      }
    );
  }

  return false;
}

/** A reference without a patch level accepts any patch of its major and minor version. */
function playerPatchPrefix(normalizedRef: string): string | null {
  const reg =
    /^(\D+?)[@V-]?(\d+)\.(\d+)(?:\.(\d+))?(?:-\S+?)?(?:\.(\D{3,4}))?$/;
  const match = normalizedRef.match(reg);

  if (!match || match[4]) return null;
  const [, module, major, minor] = match;
  return `${module}-${major}.${minor}.`;
}

export function playerRefExists(
  ref: string,
  allResourceIds: string[]
): boolean {
  if (allResourceIds.includes(ref)) {
    return true;
  }

  const normalizedRef = (ref || '').trim().toUpperCase().replace(/\\/g, '/');
  if (!normalizedRef) {
    return false;
  }

  if (allResourceIds.includes(normalizedRef)) {
    return true;
  }

  const prefix = playerPatchPrefix(normalizedRef);
  if (!prefix) return false;
  return allResourceIds.some(
    id => id && typeof id === 'string' && id.toUpperCase().startsWith(prefix)
  );
}

export function collectUsedFileTokens(
  validationResults: ValidationData[], usedTestTakerFileIds: Set<string>, allResourceIds: string[]
): Set<string> {
  const usedTokens = new Set(usedTestTakerFileIds);

  const addPlayerPatchTokens = (token: string): void => {
    const normalized = (token || '').trim().toUpperCase().replace(/\\/g, '/');
    const prefix = playerPatchPrefix(normalized);
    if (!prefix) return;
    for (const id of allResourceIds) {
      if (typeof id === 'string' && id.toUpperCase().startsWith(prefix)) usedTokens.add(id.toUpperCase());
    }
  };

  const addToken = (token: string | undefined | null): void => {
    if (!token) {
      return;
    }
    const normalized = token.trim().replace(/\\/g, '/');
    if (!normalized) {
      return;
    }
    const upper = normalized.toUpperCase();
    usedTokens.add(upper);

    const lastDot = normalized.lastIndexOf('.');
    if (lastDot > 0) {
      usedTokens.add(normalized.substring(0, lastDot).toUpperCase());
    }

    if (normalized.includes('/')) {
      const basename = normalized.split('/').pop();
      if (basename) {
        usedTokens.add(basename.toUpperCase());
        const baseLastDot = basename.lastIndexOf('.');
        if (baseLastDot > 0) {
          usedTokens.add(basename.substring(0, baseLastDot).toUpperCase());
        }
      }
    }

    usedTokens.add(`${upper}.VOCS`);
    usedTokens.add(`${upper}.XML`);
    usedTokens.add(`${upper}.HTML`);
    usedTokens.add(`${upper}.JSON`);
  };

  validationResults.forEach(result => {
    addToken(result.testTaker);
    result.booklets.files.forEach(f => addToken(f.filename));
    result.units.files.forEach(f => addToken(f.filename));
    result.schemes.files.forEach(f => addToken(f.filename));
    result.schemer.files.forEach(f => {
      addToken(f.filename);
      addPlayerPatchTokens(f.filename);
    });
    result.definitions.files.forEach(f => addToken(f.filename));
    result.player.files.forEach(f => {
      addToken(f.filename);
      addPlayerPatchTokens(f.filename);
    });
    result.metadata.files.forEach(f => addToken(f.filename));
  });

  return usedTokens;
}

export function resourceExists(ref: string, resourceIds: Set<string>): boolean {
  const path = ref.replace(/\\/g, '/');
  const matches = (name: string): boolean => {
    if (['', '.VOCS', '.XML', '.HTML', '.JSON'].some(extension => resourceIds.has(name + extension))) return true;
    const dot = name.lastIndexOf('.');
    return dot > 0 && resourceIds.has(name.substring(0, dot));
  };
  if (matches(path)) return true;
  const basename = path.slice(path.lastIndexOf('/') + 1);
  return basename !== path && !!basename && matches(basename);
}
