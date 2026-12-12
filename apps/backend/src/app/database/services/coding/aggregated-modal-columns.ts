import {
  calculateModalValue, formatModalCandidates, getModalTieLabel, mapCodeForExport
} from '../../../utils/coding-utils';

const MODAL_VALUE_HEADER = 'Häufigster Wert';
const DEVIATION_COUNT_HEADER = 'Anzahl der Abweichungen';
const MODAL_TIE_HEADER = 'Modalwert-Gleichstand';
const MODAL_CANDIDATES_HEADER = 'Modalwert-Kandidaten';
export const COMMENTS_HEADER = 'Kommentare';

export const MODAL_HEADERS = [MODAL_VALUE_HEADER, DEVIATION_COUNT_HEADER, MODAL_TIE_HEADER, MODAL_CANDIDATES_HEADER];

export function writeModalColumns(row: Record<string, unknown>, codes: number[], format: (code: number | null) => number | null = mapCodeForExport): void {
  if (!codes.length) {
    MODAL_HEADERS.forEach(header => { row[header] = ''; });
    return;
  }
  const modalResult = calculateModalValue(codes);
  row[MODAL_VALUE_HEADER] = format(modalResult.modalValue) ?? '';
  row[DEVIATION_COUNT_HEADER] = modalResult.deviationCount;
  row[MODAL_TIE_HEADER] = getModalTieLabel(modalResult);
  row[MODAL_CANDIDATES_HEADER] = formatModalCandidates(modalResult, format);
}
