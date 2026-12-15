import type { SchemaObject } from '@nestjs/swagger';

/** Fields set by GlobalHttpExceptionFilter on JSON error responses. */
export const httpErrorSchema: SchemaObject = {
  type: 'object',
  required: ['statusCode', 'message', 'requestId', 'timestamp', 'path'],
  properties: {
    statusCode: { type: 'integer' },
    message: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] },
    requestId: { type: 'string' },
    timestamp: { type: 'string' },
    path: { type: 'string' }
  }
};
