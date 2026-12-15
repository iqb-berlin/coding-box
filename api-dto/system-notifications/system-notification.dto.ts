import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  SystemNotificationSeverity,
  SystemNotificationType
} from './system-notification.types';

export { SystemNotificationSeverity, SystemNotificationType } from './system-notification.types';

export class SystemNotificationDto {
  @ApiProperty()
  id!: number;

  @ApiProperty({ enum: SystemNotificationType })
  type!: SystemNotificationType;

  @ApiProperty({ enum: SystemNotificationSeverity })
  severity!: SystemNotificationSeverity;

  @ApiProperty({ maxLength: 160 })
  title!: string;

  @ApiProperty({ maxLength: 2000 })
  message!: string;

  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  startsAt!: string | null;

  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  endsAt!: string | null;

  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  visibleFrom!: string | null;

  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  visibleUntil!: string | null;

  @ApiProperty()
  enabled!: boolean;

  @ApiProperty()
  dismissible!: boolean;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt!: string;
}

export { CreateSystemNotificationDto } from './create-system-notification.dto';
export { UpdateSystemNotificationDto } from './update-system-notification.dto';
