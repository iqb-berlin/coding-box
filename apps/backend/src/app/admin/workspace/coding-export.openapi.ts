import type { ApiResponseOptions, ApiQueryOptions } from '@nestjs/swagger';
import {
  EXPORT_VERSIONS,
  type ExportVersion
} from '../../../../../../api-dto/coding/export-request.dto';

export const defaultExportVersion: ExportVersion = 'v2';
export const exportVersionQuery = {
  name: 'version',
  required: false,
  description: 'Coding version to export',
  enum: [...EXPORT_VERSIONS],
  default: defaultExportVersion
};

export const exportQueries = {
  trainingRequired: {
    name: 'trainingRequired',
    required: false,
    description: 'Filter variables by coder training requirement',
    type: Boolean
  },
  requiredAuthToken: {
    name: 'authToken',
    required: true,
    description: 'Authentication token for generating replay URLs',
    type: String
  },
  serverUrl: {
    name: 'serverUrl',
    required: false,
    description: 'Server URL to use for generating links',
    type: String
  },
  includeReplayUrls: {
    name: 'includeReplayUrls',
    required: false,
    description: 'Include replay URLs in the export',
    type: Boolean
  },
  includeResponseValues: {
    name: 'includeResponseValues',
    required: false,
    description: 'Include response values in the export',
    type: Boolean
  },
  includeGeoGebraResponseValues: {
    name: 'includeGeoGebraResponseValues',
    required: false,
    description:
      'Include GeoGebra response values as raw strings instead of placeholders',
    type: Boolean
  },
  missingsProfileId: {
    name: 'missingsProfileId',
    required: true,
    description: 'Missing profile used to resolve versioned missing values.',
    type: Number
  },
  includeGeoGebraFiles: {
    name: 'includeGeoGebraFiles',
    required: false,
    description:
      'Return a ZIP package with GeoGebra responses as .ggb files and Excel hyperlinks',
    type: Boolean
  },
  outputCommentsInsteadOfCodes: {
    name: 'outputCommentsInsteadOfCodes',
    required: false,
    type: Boolean,
    description: 'Output comments in code columns instead of code values'
  },
  includeReplayUrl: {
    name: 'includeReplayUrl',
    required: false,
    type: Boolean,
    description: 'Include replay URL column with hyperlinks to play back tasks'
  },
  authToken: {
    name: 'authToken',
    required: false,
    type: String,
    description: 'Authentication token for generating replay URLs'
  },
  anonymizeCoders: {
    name: 'anonymizeCoders',
    required: false,
    type: Boolean,
    description:
      'Anonymize coder names (rename to K1, K2, etc. in random order)'
  },
  usePseudoCoders: {
    name: 'usePseudoCoders',
    required: false,
    type: Boolean,
    description: 'Use pseudo coder names for double-coding (always K1 and K2)'
  },
  doubleCodingMethod: {
    name: 'doubleCodingMethod',
    required: false,
    enum: ['new-row-per-variable', 'new-column-per-coder', 'most-frequent'],
    description: 'Method for handling double coding'
  },
  includeComments: {
    name: 'includeComments',
    required: false,
    type: Boolean,
    description: 'Include comments column with all coders comments'
  },
  includeModalValue: {
    name: 'includeModalValue',
    required: false,
    type: Boolean,
    description:
      'Include modal value, deviation count, modal tie and modal candidate columns'
  },
  excludeAutoCoded: {
    name: 'excludeAutoCoded',
    required: false,
    type: Boolean,
    description:
      'Exclude automatically coded variables, limiting export to manually coded (CODING_INCOMPLETE) variables only. Default: false'
  },
  includeDoubleCoded: {
    name: 'includeDoubleCoded',
    required: false,
    type: Boolean,
    description: 'Include double coding indicator column (0 or 1)'
  },
  singleCodeColumn: {
    name: 'outputCommentsInsteadOfCodes',
    required: false,
    type: Boolean,
    description: 'Output comments in code column instead of code values'
  }
} satisfies Record<string, ApiQueryOptions>;

export const exportResponses = {
  getCodingListAsCsv: {
    description: 'Coding list exported as CSV',
    content: {
      'text/csv': {
        schema: {
          type: 'string',
          format: 'binary'
        }
      }
    }
  },
  getCodingListAsExcel: {
    description: 'Coding list exported as Excel',
    content: {
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': {
        schema: {
          type: 'string',
          format: 'binary'
        }
      }
    }
  },
  getCodingListAsJson: {
    description: 'Coding list exported as JSON',
    content: {
      'application/json': {
        schema: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              unit_key: { type: 'string' },
              unit_alias: { type: 'string' },
              person_login: { type: 'string' },
              person_code: { type: 'string' },
              person_group: { type: 'string' },
              booklet_name: { type: 'string' },
              variable_id: { type: 'string' },
              variable_page: { type: 'string' },
              variable_anchor: { type: 'string' },
              url: { type: 'string' }
            }
          }
        }
      }
    }
  },
  getCodingResultsByVersion: {
    description: 'Coding results for specified version exported as CSV',
    content: {
      'text/csv': {
        schema: {
          type: 'string',
          format: 'binary'
        }
      }
    }
  },
  getCodingResultsByVersionAsExcel: {
    description:
      'Coding results for specified version exported as Excel or as ZIP when GeoGebra files are included',
    content: {
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': {
        schema: {
          type: 'string',
          format: 'binary'
        }
      },
      'application/zip': {
        schema: {
          type: 'string',
          format: 'binary'
        }
      }
    }
  },
  exportCodingResultsAggregated: {
    description: 'Aggregated coding results exported as Excel',
    content: {
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': {
        schema: {
          type: 'string',
          format: 'binary'
        }
      }
    }
  },
  exportCodingResultsByCoder: {
    description: 'Coding results by coder exported as Excel',
    content: {
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': {
        schema: {
          type: 'string',
          format: 'binary'
        }
      }
    }
  },
  exportCodingResultsByVariable: {
    description: 'Coding results by variable exported as Excel',
    content: {
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': {
        schema: {
          type: 'string',
          format: 'binary'
        }
      }
    }
  },
  exportCodingResultsDetailed: {
    description: 'Detailed coding results exported as CSV',
    content: {
      'text/csv': {
        schema: {
          type: 'string',
          format: 'binary'
        }
      }
    }
  },
  exportCodingTimesReport: {
    description: 'Coding times report exported as Excel',
    content: {
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': {
        schema: {
          type: 'string',
          format: 'binary'
        }
      }
    }
  },
  startExportJob: {
    description: 'Export job created successfully',
    schema: {
      type: 'object',
      properties: {
        jobId: { type: 'string', description: 'ID of the created export job' },
        message: { type: 'string' }
      }
    }
  },
  getPsychometricDomainCandidates: {
    description:
      'Complete and incomplete VOMD fields that can be considered for psychometric domain grouping'
  },
  getItemDatasetOptions: {
    description:
      'Selectable VOMD items and mapping issues for the item dataset export'
  },
  getExportJobStatus: {
    description: 'Export job status retrieved successfully',
    schema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: [
            'pending',
            'processing',
            'completed',
            'failed',
            'cancelled',
            'paused'
          ],
          description: 'Current status of the export job'
        },
        progress: {
          type: 'number',
          description: 'Progress percentage (0-100)'
        },
        progressPhase: {
          type: 'string',
          enum: ['preparing', 'counting', 'writing', 'finalizing', 'completed'],
          description: 'Current export progress phase'
        },
        processedRows: {
          type: 'number',
          description: 'Number of rows already written, when available'
        },
        totalRows: {
          type: 'number',
          description: 'Estimated total number of rows, when available'
        },
        progressMessage: {
          type: 'string',
          description: 'Optional human-readable progress message'
        },
        result: {
          type: 'object',
          description:
            'Export metadata without internal storage paths (only available when status is completed)'
        },
        error: {
          type: 'string',
          description: 'Error message (only available when status is failed)'
        }
      }
    }
  },
  downloadExport: {
    description: 'Export file downloaded successfully',
    content: {
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': {
        schema: {
          type: 'string',
          format: 'binary'
        }
      }
    }
  },
  downloadArchivedItemMatrixDiagnostics: {
    description: 'Complete cell diagnosis as CSV',
    content: {
      'text/csv': { schema: { type: 'string', format: 'binary' } }
    }
  },
  downloadIncompleteItemMatrix: {
    description: 'Explicitly requested incomplete item matrix package',
    content: {
      'application/zip': {
        schema: { type: 'string', format: 'binary' }
      }
    }
  },
  getExportJobs: {
    description: 'List of export jobs for the workspace',
    schema: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          jobId: { type: 'string' },
          status: {
            type: 'string',
            enum: [
              'pending',
              'processing',
              'completed',
              'failed',
              'cancelled',
              'paused'
            ]
          },
          progress: { type: 'number' },
          progressPhase: {
            type: 'string',
            enum: [
              'preparing',
              'counting',
              'writing',
              'finalizing',
              'completed'
            ]
          },
          processedRows: { type: 'number' },
          totalRows: { type: 'number' },
          progressMessage: { type: 'string' },
          exportType: { type: 'string' },
          createdAt: { type: 'number' }
        }
      }
    }
  },
  deleteExportJob: {
    description: 'Export job deleted successfully',
    schema: {
      type: 'object',
      properties: {
        success: { type: 'boolean' },
        message: { type: 'string' }
      }
    }
  },
  cancelExportJob: {
    description: 'Export job cancelled successfully',
    schema: {
      type: 'object',
      properties: {
        success: { type: 'boolean' },
        message: { type: 'string' }
      }
    }
  }
} satisfies Record<string, ApiResponseOptions>;
