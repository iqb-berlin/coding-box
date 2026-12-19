import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ILike, Repository } from 'typeorm';
import Ajv, { ValidateFunction } from 'ajv';
import addFormats from 'ajv-formats';
import FileUpload from '../../entities/file_upload.entity';
import codingSchemeSchema from '../../../schemas/coding-scheme.schema.json';
import type {
  SchemaValidationResult
} from './test-file-validation.types';

@Injectable()
export class CodingSchemeValidationService {
  private readonly logger = new Logger(CodingSchemeValidationService.name);
  private codingSchemeValidator: ValidateFunction | null = null;

  constructor(@InjectRepository(FileUpload) private readonly fileUploadRepository: Repository<FileUpload>) {}

  private getCodingSchemeValidator(): ValidateFunction {
    if (!this.codingSchemeValidator) {
      const ajv = new Ajv({ allErrors: true, strict: false });
      addFormats(ajv);
      this.codingSchemeValidator = ajv.compile(
        codingSchemeSchema as unknown as Record<string, unknown>
      );
    }
    return this.codingSchemeValidator;
  }

  private static isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }

  private normalizeLegacyCodingSchemeForValidation(
    codingScheme: unknown
  ): { value: unknown; warnings: string[] } {
    if (!CodingSchemeValidationService.isRecord(codingScheme)) {
      return { value: codingScheme, warnings: [] };
    }

    const variableCodings = codingScheme.variableCodings;
    if (!Array.isArray(variableCodings)) {
      return { value: codingScheme, warnings: [] };
    }

    const legacyCodeModelLabels: string[] = [];
    const normalizedVariableCodings = variableCodings.map((variable, index) => {
      if (
        !CodingSchemeValidationService.isRecord(variable) ||
        variable.codeModel !== 'NONE'
      ) {
        return variable;
      }

      const normalizedVariable = { ...variable };
      delete normalizedVariable.codeModel;

      let label = `#${index + 1}`;
      if (typeof normalizedVariable.id === 'string' && normalizedVariable.id) {
        label = normalizedVariable.id;
      } else if (
        typeof normalizedVariable.alias === 'string' &&
        normalizedVariable.alias
      ) {
        label = normalizedVariable.alias;
      }

      legacyCodeModelLabels.push(label);
      return normalizedVariable;
    });

    return {
      value: {
        ...codingScheme,
        variableCodings: normalizedVariableCodings
      },
      warnings: this.createLegacyCodeModelWarnings(legacyCodeModelLabels)
    };
  }

  private createLegacyCodeModelWarnings(labels: string[]): string[] {
    if (labels.length === 0) {
      return [];
    }

    if (labels.length === 1) {
      return [
        `Legacy codeModel "NONE" wurde bei Variable "${labels[0]}" als fehlender Wert behandelt.`
      ];
    }

    const preview = labels
      .slice(0, 3)
      .map(label => `"${label}"`)
      .join(', ');
    const suffix = labels.length > 3 ? ', ...' : '';
    return [
      `Legacy codeModel "NONE" wurde bei ${labels.length} Variablen als fehlender Wert behandelt (z. B. ${preview}${suffix}).`
    ];
  }

  private formatAjvErrors(validator: ValidateFunction): string[] {
    return (validator.errors || []).map(error => {
      const location = error.instancePath || '/';
      const message = error.message || 'ist nicht schema-konform';
      const additionalProperty =
        error.keyword === 'additionalProperties' &&
        typeof error.params?.additionalProperty === 'string' ?
          ` (${error.params.additionalProperty})` :
          '';
      return `${location} ${message}${additionalProperty}`;
    });
  }

  async validateAllCodingSchemes(
    workspaceId: number
  ): Promise<Map<string, SchemaValidationResult>> {
    const results = new Map<string, SchemaValidationResult>();

    const codingSchemeFiles = await this.fileUploadRepository.find({
      where: {
        workspace_id: workspaceId,
        file_type: 'Resource',
        file_id: ILike('%.VOCS')
      },
      select: { file_id: true, filename: true, data: true }
    });

    if (codingSchemeFiles.length === 0) {
      return results;
    }

    const validator = this.getCodingSchemeValidator();

    for (const file of codingSchemeFiles) {
      const key = (file.file_id || file.filename || '').toUpperCase();

      try {
        let metadata: unknown;
        try {
          metadata = JSON.parse(file.data);
        } catch (parseError) {
          const message =
            parseError instanceof Error ?
              parseError.message :
              'Unknown JSON parse error';
          results.set(key, {
            schemaValid: false,
            errors: [`Invalid JSON in coding scheme: ${message}`]
          });
          continue;
        }

        const normalized = this.normalizeLegacyCodingSchemeForValidation(
          metadata
        );
        const valid = validator(normalized.value);
        if (!valid) {
          const errors = this.formatAjvErrors(validator);
          results.set(key, {
            schemaValid: false,
            errors,
            warnings: normalized.warnings
          });
          const maxErrors = 10;
          this.logger.warn(
            `JSON schema validation failed: Resource:${key} (errors: ${errors.length}) ${JSON.stringify(errors.slice(0, maxErrors))}`
          );
        } else {
          results.set(key, {
            schemaValid: true,
            errors: [],
            warnings: normalized.warnings
          });
          this.logger.debug(`JSON schema validation ok: Resource:${key}`);
        }
        if (normalized.warnings.length > 0) {
          this.logger.debug(
            `JSON schema validation warnings: Resource:${key} ${JSON.stringify(normalized.warnings)}`
          );
        }
      } catch (e) {
        const message =
          e instanceof Error ?
            e.message :
            'Unknown coding scheme validation error';
        results.set(key, { schemaValid: false, errors: [message] });
        this.logger.error(
          `JSON schema validation error: Resource:${key}: ${message}`,
          e instanceof Error ? e.stack : undefined
        );
      }
    }

    return results;
  }
}
