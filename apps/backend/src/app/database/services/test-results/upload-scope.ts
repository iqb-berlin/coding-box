import type { TestResultsUploadJobData } from '../../../job-queue/job-queue.service';
import type { Person, TcMergeUnit } from '../shared/types';

function selectResponse(unit: TcMergeUnit, subform: string, variableId: string): TcMergeUnit {
  return {
    ...unit,
    subforms: (unit.subforms || []).map(form => ({
      ...form,
      responses: (form.id || '') === subform ?
        (form.responses || []).filter(response => response.id === variableId) : []
    }))
  };
}

function normalizeFilters(filters: TestResultsUploadJobData['scopeFilters']) {
  return {
    group: filters?.groupName?.trim(),
    booklet: filters?.bookletName?.trim(),
    unit: filters?.unitNameOrAlias?.trim(),
    variable: filters?.variableId?.trim() || '',
    subform: filters?.subform?.trim() || ''
  };
}

export function filterImportedPersons(
  persons: Person[], scope: NonNullable<TestResultsUploadJobData['scope']>,
  filters: TestResultsUploadJobData['scopeFilters'] = {}
): Person[] {
  if (!Array.isArray(persons) || !persons.length) return [];
  if (scope === 'workspace' || scope === 'person') return persons;
  const {
    group, booklet, unit, variable, subform
  } = normalizeFilters(filters);
  if (scope === 'group') return group ? persons.filter(person => person.group === group) : [];
  if (scope === 'booklet' && !booklet) return [];
  if (scope === 'unit' && !unit) return [];
  if (scope === 'response' && !variable) return [];

  return persons.map(person => ({
    ...person,
    booklets: (person.booklets || [])
      .filter(b => scope !== 'booklet' || b.id === booklet)
      .map(b => ({
        ...b,
        units: (b.units || [])
          .filter(u => scope !== 'unit' || u.id === unit || u.alias === unit)
          .map(u => (scope === 'response' ? selectResponse(u, subform, variable) : u))
          .filter(u => scope !== 'response' || u.subforms.some(form => form.responses.length > 0))
      }))
      .filter(b => b.units.length > 0)
  })).filter(person => person.booklets.length > 0);
}
