import { ApiProperty } from '@nestjs/swagger';
import type { RequestBody } from '../request-contracts';

export type ChunkedUploadInitRequestDto = RequestBody<'ChunkedUploadInitRequestDto'>;

export class ChunkedUploadInitResponseDto {
  @ApiProperty({ type: String, description: 'Unique upload session ID' })
  uploadId!: string;

  @ApiProperty({ type: Number, description: 'Chunk size in bytes' })
  chunkSize!: number;

  @ApiProperty({ type: Number, description: 'Total number of chunks expected' })
  totalChunks!: number;
}

export { ChunkedUploadChunkResponseDto } from './chunked-upload-chunk-response.dto';

export type ChunkedUploadCompleteRequestDto = RequestBody<'ChunkedUploadCompleteRequestDto'>;
