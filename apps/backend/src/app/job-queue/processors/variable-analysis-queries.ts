import { Repository, SelectQueryBuilder } from 'typeorm';
import { ResponseEntity } from '../../database/entities/response.entity';
import { VariableAnalysisOptions } from '../../../../../../api-dto/coding/variable-analysis-options';
import type { StatusRow, SummaryRow } from './variable-analysis-counts.util';
import { getEmptyVariableAnalysisValueSql, getVariableAnalysisColumns } from './variable-analysis-query.util';

interface SchemaValueCountRow {
  unitName: string;
  variableId: string;
  value: string | null;
  count: string | number;
  validCount: string | number;
  nullCount: string | number;
}

export interface MultipleResponseRow {
  responseId: string | number;
  unitName: string;
  variableId: string;
  value: string | null;
  status: string | number | null;
}

interface AnalysisSql {
  sql: string;
  parameters: unknown[];
}

export interface AnalysisValueRow {
  unitName: string;
  variableId: string;
  value: string;
  isEmptyValue?: boolean;
  valueLength: string | number;
  valueHash?: string;
  responseId: string | number;
  count: string | number;
  validCount: string | number;
  nullCount: string | number;
}

export function getDedupedAnalysisSql(
  query: SelectQueryBuilder<ResponseEntity>,
  logicalKeys: string[],
  options: VariableAnalysisOptions = {}
): AnalysisSql {
  const columns = getVariableAnalysisColumns(options);
  const analysisRowsQuery = query.clone()
    .select('response.id', 'responseId')
    .addSelect('unit.name', 'unitName')
    .addSelect('response.variableid', 'variableId')
    .addSelect(columns.value, 'value')
    .addSelect(getEmptyVariableAnalysisValueSql('response.value'), 'rawValueIsEmpty')
    .addSelect(columns.status, 'status')
    .addSelect(`(${columns.valid})`, 'analysisValid')
    .addSelect(
      `
        ROW_NUMBER() OVER (
          PARTITION BY
            person.id,
            booklet.id,
            unit.name,
            response.variableid,
            COALESCE(response.subform, '')
          ORDER BY
            CASE WHEN response.value IS NULL OR response.value = '' THEN 1 ELSE 0 END ASC,
            response.id DESC
        )
      `,
      'analysisRank'
    );
  const [sourceSql, sourceParameters] =
    analysisRowsQuery.getQueryAndParameters();

  if (logicalKeys.length === 0) {
    return {
      sql: `SELECT * FROM (${sourceSql}) analysis_source WHERE 1 = 0`,
      parameters: sourceParameters
    };
  }

  const logicalKeysParameter = `$${sourceParameters.length + 1}`;
  return {
    sql: `
      SELECT *
      FROM (${sourceSql}) analysis_source
      WHERE analysis_source."analysisRank" = 1
        AND CONCAT(
          UPPER(analysis_source."unitName"),
          CHR(31),
          analysis_source."variableId"
        ) = ANY(${logicalKeysParameter})
    `,
    parameters: [...sourceParameters, logicalKeys]
  };
}

export class VariableAnalysisQueries {
  constructor(private readonly responses: Repository<ResponseEntity>) {}

  summaries(analysisSql: AnalysisSql): Promise<SummaryRow[]> {
    return this.responses.query(
      `
        SELECT
          analysis_rows."unitName" AS "unitName",
          analysis_rows."variableId" AS "variableId",
          COUNT(*) AS "totalCount",
          SUM(CASE WHEN analysis_rows."analysisValid" THEN 1 ELSE 0 END) AS "validCount",
          COUNT(*) FILTER (WHERE analysis_rows."rawValueIsEmpty") AS "emptyCount",
          COUNT(DISTINCT COALESCE(analysis_rows."value", '')) AS "distinctValueCount"
        FROM (${analysisSql.sql}) analysis_rows
        GROUP BY analysis_rows."unitName", analysis_rows."variableId"
      `,
      analysisSql.parameters
    );
  }

  topValues(analysisSql: AnalysisSql, maxValues: number, previewLength: number): Promise<AnalysisValueRow[]> {
    const maxValuesParameter = `$${analysisSql.parameters.length + 1}`;
    const maxValuePreviewLengthParameter = `$${analysisSql.parameters.length + 2}`;
    return this.responses.query(
      `
        SELECT
          ranked_values."unitName",
          ranked_values."variableId",
          LEFT(ranked_values."value", ${maxValuePreviewLengthParameter}) AS "value",
          ${getEmptyVariableAnalysisValueSql('ranked_values."value"')} AS "isEmptyValue",
          LENGTH(ranked_values."value") AS "valueLength",
          md5(ranked_values."value") AS "valueHash",
          ranked_values."responseId",
          ranked_values."nullCount",
          ranked_values."count",
          ranked_values."validCount"
        FROM (
          SELECT
            grouped_values.*,
            ROW_NUMBER() OVER (
              PARTITION BY grouped_values."unitName", grouped_values."variableId"
              ORDER BY grouped_values."count" DESC, grouped_values."value" ASC
            ) AS "rank"
          FROM (
            SELECT
              analysis_rows."unitName" AS "unitName",
              analysis_rows."variableId" AS "variableId",
              COALESCE(analysis_rows."value", '') AS "value",
              MIN(analysis_rows."responseId") AS "responseId",
              COUNT(*) FILTER (WHERE analysis_rows."value" IS NULL) AS "nullCount",
              COUNT(*) AS "count",
              SUM(CASE WHEN analysis_rows."analysisValid" THEN 1 ELSE 0 END) AS "validCount"
            FROM (${analysisSql.sql}) analysis_rows
            GROUP BY
              analysis_rows."unitName",
              analysis_rows."variableId",
              COALESCE(analysis_rows."value", '')
          ) grouped_values
        ) ranked_values
        WHERE ranked_values."rank" <= ${maxValuesParameter}
        ORDER BY ranked_values."unitName" ASC, ranked_values."variableId" ASC, ranked_values."count" DESC
      `,
      [...analysisSql.parameters, maxValues, previewLength]
    );
  }

  statuses(analysisSql: AnalysisSql): Promise<StatusRow[]> {
    return this.responses.query(
      `
        SELECT
          analysis_rows."unitName" AS "unitName",
          analysis_rows."variableId" AS "variableId",
          analysis_rows."status" AS "status",
          COUNT(*) AS "count"
        FROM (${analysisSql.sql}) analysis_rows
        GROUP BY
          analysis_rows."unitName",
          analysis_rows."variableId",
          analysis_rows."status"
        ORDER BY
          analysis_rows."unitName" ASC,
          analysis_rows."variableId" ASC,
          COUNT(*) DESC
      `,
      analysisSql.parameters
    );
  }

  schemaCounts(analysisSql: AnalysisSql, schemaValueFilters: { logicalKey: string; value: string }[]): Promise<SchemaValueCountRow[]> {
    const schemaValueFiltersParameter =
      `$${analysisSql.parameters.length + 1}`;
    return this.responses.query(
      `
        SELECT
          analysis_rows."unitName" AS "unitName",
          analysis_rows."variableId" AS "variableId",
          COALESCE(analysis_rows."value", '') AS "value",
          COUNT(*) FILTER (WHERE analysis_rows."value" IS NULL) AS "nullCount",
          COUNT(*) AS "count",
          SUM(CASE WHEN analysis_rows."analysisValid" THEN 1 ELSE 0 END) AS "validCount"
        FROM (${analysisSql.sql}) analysis_rows
        INNER JOIN jsonb_to_recordset(${schemaValueFiltersParameter}::jsonb)
          AS schema_filter("logicalKey" text, "value" text)
          ON schema_filter."logicalKey" = CONCAT(
            UPPER(analysis_rows."unitName"),
            CHR(31),
            analysis_rows."variableId"
          )
          AND schema_filter."value" = COALESCE(analysis_rows."value", '')
        GROUP BY
          analysis_rows."unitName",
          analysis_rows."variableId",
          COALESCE(analysis_rows."value", '')
      `,
      [
        ...analysisSql.parameters,
        JSON.stringify(schemaValueFilters)
      ]
    );
  }

  longValues(ids: (number | string)[]): Promise<{ responseId: number; value: string | null }[]> {
    if (!ids.length) return Promise.resolve([]);
    return this.responses.query('SELECT id AS "responseId", value FROM response WHERE id = ANY($1::int[])', [ids]);
  }

  async* multipleResponsePages(
    query: SelectQueryBuilder<ResponseEntity>, logicalKeys: string[]
  ): AsyncGenerator<MultipleResponseRow[]> {
    const chunkSize = 100;
    const pageSize = 5000;
    for (let index = 0; index < logicalKeys.length; index += chunkSize) {
      const analysisSql = getDedupedAnalysisSql(query, logicalKeys.slice(index, index + chunkSize));
      let lastResponseId: string | number = 0;
      let hasMore = true;
      while (hasMore) {
        const lastResponseIdParameter =
          `$${analysisSql.parameters.length + 1}`;
        const limitParameter = `$${analysisSql.parameters.length + 2}`;
        const responseRows: MultipleResponseRow[] =
          await this.responses.query(
            `
              SELECT
                analysis_rows."responseId" AS "responseId",
                analysis_rows."unitName" AS "unitName",
                analysis_rows."variableId" AS "variableId",
                analysis_rows."value" AS "value",
                analysis_rows."status" AS "status"
              FROM (${analysisSql.sql}) analysis_rows
              WHERE analysis_rows."responseId" > ${lastResponseIdParameter}
              ORDER BY analysis_rows."responseId" ASC
              LIMIT ${limitParameter}
            `,
            [
              ...analysisSql.parameters,
              lastResponseId,
              pageSize
            ]
          );

        if (responseRows.length === 0) break;
        yield responseRows;
        lastResponseId = responseRows[responseRows.length - 1].responseId;
        hasMore = responseRows.length === pageSize && lastResponseId != null;
      }
    }
  }
}
