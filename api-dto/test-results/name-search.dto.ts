import type { UnitTagDto } from '../unit-tags/unit-tag.dto';

interface BookletMatch {
  bookletId: number;
  bookletName: string;
  personId: number;
  personLogin: string;
  personCode: string;
  personGroup: string;
}

interface UnitMatch {
  unitId: number;
  unitName: string;
  unitAlias: string | null;
}

export interface SearchBookletItem extends BookletMatch {
  units: UnitMatch[];
}

export interface SearchUnitItem extends BookletMatch, UnitMatch {
  tags: UnitTagDto[];
  responses: {
    variableId: string;
    value: string;
    status: string;
    // PostgreSQL bigint values are serialized as decimal strings by the driver.
    code: number | string | null;
    score: number | string | null;
    codedStatus?: string;
  }[];
}

interface SearchResult<T> {
  data: T[];
  /** Count of all matching entries after exclusions and deduplication, before paging. */
  total: number;
}

export type UnitSearchResult = SearchResult<SearchUnitItem>;
export type BookletSearchResult = SearchResult<SearchBookletItem>;
