import { PARAMTYPES_METADATA } from '@nestjs/common/constants';
import { NotFoundException } from '@nestjs/common';
import { WorkspaceFileQueryService } from '../../database/services/workspace/workspace-file-query.service';
import { createRequestValidationPipe } from '../../http/request-validation';
import { WorkspaceFilesContentController } from './workspace-files-content.controller';

describe('Coding scheme download boundary', () => {
  it('accepts alphanumeric unit file identifiers through the request validation pipe', async () => {
    const getUnitContent = jest.fn().mockResolvedValue('<Unit/>');
    const controller = new WorkspaceFilesContentController({ getUnitContent } as never);
    const [, metatype] = Reflect.getMetadata(PARAMTYPES_METADATA, controller, 'getUnitContent');
    const unitId = await createRequestValidationPipe().transform('MMV031', { type: 'param', data: 'unit_id', metatype });
    await expect(controller.getUnitContent(23, String(unitId))).resolves.toEqual({ content: '<Unit/>' });
    expect(getUnitContent).toHaveBeenCalledWith(23, 'MMV031');
  });

  it.each(['MATHE01', 'Mathe01'])('locates the stored Unit %s using its result identifier', async storedId => {
    const findOneBy = jest.fn(async ({ workspace_id, file_id, file_type }) => (
      workspace_id === 7 && file_id === storedId && file_type === 'Unit' ? { data: '<Unit/>' } : null
    ));
    const service = new WorkspaceFileQueryService({ findOneBy } as never, {} as never, {} as never);
    await expect(service.getUnitContent(7, 'Mathe01')).resolves.toBe('<Unit/>');
    expect(findOneBy.mock.calls[0][0].file_id).toBe('Mathe01');
    expect(findOneBy).toHaveBeenCalledTimes(storedId === 'Mathe01' ? 1 : 2);
  });

  it('returns a not-found error when the repository has no matching coding scheme', async () => {
    const getCodingSchemeByRef = jest.fn().mockResolvedValue(null);
    const controller = new WorkspaceFilesContentController({ getCodingSchemeByRef } as never);
    await expect(controller.getCodingSchemeFile(47, 'missing.vocs')).rejects.toBeInstanceOf(NotFoundException);
    expect(getCodingSchemeByRef).toHaveBeenCalledWith(47, 'missing.vocs');
  });
});
