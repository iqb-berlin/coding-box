interface PlayerReadyMessage {
  type: string;
  metadata?: unknown;
  apiVersion?: unknown;
  specVersion?: unknown;
}

export interface ReplayStateNotification {
  timeStamp?: string;
  playerState?: { validPages?: unknown; currentPage?: string | number | null };
  unitState?: { presentationProgress?: string; responseProgress?: string; dataParts?: Record<string, string> };
}

function metadataVersion(metadata: unknown): unknown {
  let parsed: unknown = metadata;
  if (typeof metadata === 'string') {
    try {
      parsed = JSON.parse(metadata);
    } catch {
      return undefined;
    }
  }
  return parsed && typeof parsed === 'object' && 'specVersion' in parsed ? parsed.specVersion : undefined;
}

function reportedVersion(message: PlayerReadyMessage): string {
  return [metadataVersion(message.metadata), message.apiVersion, message.specVersion]
    .find((version): version is string => typeof version === 'string' && /\d/.test(version)) || '';
}

export function getPlayerApiVersion(message: PlayerReadyMessage): number {
  if (message.type === 'vo.FromPlayer.ReadyNotification') return 1;
  return Number(reportedVersion(message).match(/\d+/)?.[0] ?? 2);
}

export function supportsHighlightContract(message: PlayerReadyMessage): boolean {
  if (message.type !== 'vopReadyNotification') return false;
  const match = /^v?(\d+)\.(\d+)(?:\.\d+)?$/.exec(reportedVersion(message));
  return !!match && (Number(match[1]) === 7 || (Number(match[1]) === 6 && Number(match[2]) >= 3));
}

export function getReplayDisplayConfig(
  apiVersion: number,
  print: boolean,
  { targets, selectedOnly, page }: { targets?: string[]; selectedOnly: boolean; page: string }
) {
  const selected = selectedOnly && !!targets?.length;
  const printLayout = print || selected;
  const target = targets ? { elementsToHighlight: targets } : { startPage: page };
  if (apiVersion >= 7) {
    return {
      ...target,
      pagingMode: printLayout ? 'CONCAT_SCROLL' : 'BUTTONS',
      ...(printLayout ? { printMode: selected ? 'SELECTED_ELEMENTS_ONLY' : 'ON' } : {})
    };
  }
  return {
    ...target,
    stateReportPolicy: 'eager',
    pagingMode: printLayout ? 'concat-scroll' : 'buttons',
    ...(printLayout ? { printMode: selected ? 'selected-elements-only' : 'on' } : {})
  };
}
