import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { UnitInfoDto } from '../../../../../../../api-dto/unit-info/unit-info.dto';
import FileUpload from '../../entities/file_upload.entity';
import { parseUnitXml } from './unit-xml';

@Injectable()
export class UnitInfoService {
  constructor(
    @InjectRepository(FileUpload)
    private fileUploadRepository: Repository<FileUpload>
  ) {}

  async getUnitInfo(workspaceId: number, unitId: string): Promise<UnitInfoDto> {
    const unitFile = await this.fileUploadRepository.findOne({
      where: {
        workspace_id: workspaceId,
        file_id: unitId
      }
    });

    if (!unitFile) {
      throw new Error(`Unit with ID ${unitId} not found in workspace ${workspaceId}`);
    }

    const unitXml = unitFile.data;
    return parseUnitXml(unitXml);
  }
}
