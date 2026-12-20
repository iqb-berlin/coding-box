import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type {
  BookletSearchResult, SearchUnitItem, UnitSearchResult
} from '../../../../../../../api-dto/test-results/name-search.dto';
import { Booklet } from '../../entities/booklet.entity';
import { Unit } from '../../entities/unit.entity';
import { statusNumberToString } from '../../utils/response-status-converter';
import { UnitTagService } from '../workspace/unit-tag.service';
import { WorkspaceExclusionService } from '../workspace/workspace-exclusion.service';
import { createExclusionMatcher } from '../workspace/workspace-exclusion-query.util';
import { applyExclusionsToQuery, applyIgnoredBookletsToQuery } from './test-results.util';

type PageOptions = { page?: number; limit?: number };

function pagination({ page = 1, limit = 10 }: PageOptions) {
  const size = Math.max(1, limit || 10);
  return { skip: (Math.max(1, page) - 1) * size, size };
}

function bookletMatch(booklet: Booklet) {
  return {
    bookletId: booklet.id,
    bookletName: booklet.bookletinfo.name,
    personId: booklet.person.id,
    personLogin: booklet.person.login,
    personCode: booklet.person.code,
    personGroup: booklet.person.group
  };
}

function unitMatch(unit: Unit) {
  return { unitId: unit.id, unitName: unit.name, unitAlias: unit.alias };
}

@Injectable()
export class TestResultsNameSearchService {
  constructor(
    @InjectRepository(Unit) private readonly units: Repository<Unit>,
    @InjectRepository(Booklet) private readonly booklets: Repository<Booklet>,
    private readonly tags: UnitTagService,
    private readonly exclusions: WorkspaceExclusionService
  ) {}

  async findUnitsByName(workspaceId: number, unitName: string, options: PageOptions = {}): Promise<UnitSearchResult> {
    if (!workspaceId || !unitName) throw new Error('Both workspaceId and unitName are required.');
    const { skip, size } = pagination(options);
    const exclusions = await this.exclusions.resolveExclusionsForQueries(workspaceId);

    // Keep the first occurrence per logical match. Group by columns, not a joined string:
    // names can contain separators and duplicate occurrences may straddle page boundaries.
    const matches = this.units.createQueryBuilder('unit')
      .select('MIN(unit.id)')
      .innerJoin('unit.booklet', 'booklet')
      .innerJoin('booklet.person', 'person')
      .innerJoin('booklet.bookletinfo', 'bookletinfo')
      .where('unit.name = :unitName', { unitName })
      .andWhere('person.workspace_id = :workspaceId', { workspaceId })
      .andWhere('person.consider = :consider', { consider: true })
      .groupBy('person.group, person.code, person.login, bookletinfo.name, unit.name');
    applyExclusionsToQuery(matches, exclusions);

    const query = this.units.createQueryBuilder('entry')
      .where(`entry.id IN (${matches.getQuery()})`, matches.getParameters());
    const total = await query.getCount();
    if (skip >= total) return { data: [], total };

    const units = await query
      .innerJoinAndSelect('entry.booklet', 'booklet')
      .innerJoinAndSelect('booklet.person', 'person')
      .innerJoinAndSelect('booklet.bookletinfo', 'bookletinfo')
      .leftJoinAndSelect('entry.responses', 'response')
      .orderBy('entry.id', 'ASC')
      .skip(skip)
      .take(size)
      .getMany();
    const tags = await this.tags.findAllByUnitIds(workspaceId, units.map(unit => unit.id));
    const byUnit = new Map<number, SearchUnitItem['tags']>();
    for (const tag of tags) {
      const group = byUnit.get(tag.unitId) ?? [];
      group.push(tag);
      byUnit.set(tag.unitId, group);
    }
    const data = units.map(unit => ({
      ...unitMatch(unit),
      ...bookletMatch(unit.booklet),
      tags: byUnit.get(unit.id) ?? [],
      responses: unit.responses.map(response => ({
        variableId: response.variableid,
        value: response.value || '',
        status: statusNumberToString(response.status) || 'UNSET',
        code: response.code_v1,
        score: response.score_v1,
        codedStatus: statusNumberToString(response.status_v1) || 'UNSET'
      }))
    }));
    return { data, total };
  }

  async findBookletsByName(workspaceId: number, bookletName: string, options: PageOptions = {}): Promise<BookletSearchResult> {
    if (!workspaceId || !bookletName) throw new Error('Both workspaceId and bookletName are required.');
    const { skip, size } = pagination(options);
    const exclusions = await this.exclusions.resolveExclusionsForQueries(workspaceId);
    const query = this.booklets.createQueryBuilder('booklet')
      .innerJoinAndSelect('booklet.person', 'person')
      .innerJoinAndSelect('booklet.bookletinfo', 'bookletinfo')
      .where('bookletinfo.name ILIKE :bookletName', { bookletName: `%${bookletName}%` })
      .andWhere('person.workspace_id = :workspaceId', { workspaceId })
      .andWhere('person.consider = :consider', { consider: true });
    applyIgnoredBookletsToQuery(query, exclusions.ignoredBooklets);
    const total = await query.getCount();
    if (skip >= total) return { data: [], total };
    const booklets = await query.leftJoinAndSelect('booklet.units', 'unit')
      .orderBy('booklet.id', 'ASC').skip(skip).take(size)
      .getMany();
    const excluded = createExclusionMatcher(exclusions);
    const data = booklets.map(booklet => ({
      ...bookletMatch(booklet),
      units: (booklet.units ?? []).filter(unit => !excluded(booklet.bookletinfo.name, unit.name)).map(unitMatch)
    }));
    return { data, total };
  }
}
