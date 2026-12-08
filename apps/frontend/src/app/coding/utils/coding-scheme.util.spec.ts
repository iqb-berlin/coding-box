import { CodingScheme } from '../../models/coding-interfaces';
import { findVariableCodingByPublicId } from './coding-scheme.util';

describe('findVariableCodingByPublicId', () => {
  const collisionScheme = {
    version: '1.0',
    variableCodings: [
      { id: '04', alias: '02', codes: [] },
      { id: '07', alias: '04', codes: [] }
    ]
  } as unknown as CodingScheme;

  it('prefers public aliases over colliding technical ids', () => {
    expect(findVariableCodingByPublicId(collisionScheme, '02')?.id).toBe('04');
    expect(findVariableCodingByPublicId(collisionScheme, '04')?.id).toBe('07');
  });

  it('selects the MMB102 scoring rules for its public output', () => {
    const placeholder = {
      id: 'M0_XX00_CMCa', alias: '01', sourceType: 'BASE_NO_VALUE', codes: []
    };
    const total = { id: '01', sourceType: 'SUM_SCORE', deriveSources: ['01a', '01b', '01c', '01d'] };
    const scheme = { variableCodings: [placeholder, total] } as unknown as CodingScheme;
    expect(findVariableCodingByPublicId(scheme, '01')).toBe(total);
  });

  it('falls back to technical ids when no alias matches', () => {
    expect(findVariableCodingByPublicId(collisionScheme, '07')?.alias).toBe('04');
  });
});
