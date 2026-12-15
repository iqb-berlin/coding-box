import { ApiProperty } from '@nestjs/swagger';

export class ChunkedUploadChunkResponseDto {
  @ApiProperty({ type: Boolean, description: 'Whether the chunk was received' })
  received!: boolean;

  @ApiProperty({ type: Number, description: 'Number of chunks received so far' })
  chunksReceived!: number;

  @ApiProperty({ type: Number, description: 'Total number of chunks expected' })
  totalChunks!: number;
}
