import {
  getVisibleManualInstructionText,
  hasVisibleManualInstruction
} from './manual-instruction.util';

describe('manual-instruction.util', () => {
  it('includes an image-only code when preparing manual coding jobs', () => {
    expect(hasVisibleManualInstruction({
      manualInstruction: '<img src="data:image/png;base64,AAAA" alt="Instruktion">'
    })).toBe(true);
  });

  it('treats visually empty HTML instructions as missing', () => {
    expect(hasVisibleManualInstruction({
      manualInstruction: '<p style="margin-top: 0; min-height: 1em">&nbsp;</p>'
    })).toBe(false);
  });

  it('treats zero-width characters as missing', () => {
    expect(hasVisibleManualInstruction({
      manualInstruction: '<p>&#8203;\u200d\ufeff</p>'
    })).toBe(false);
  });

  it('does not throw for invalid numeric HTML entities', () => {
    expect(getVisibleManualInstructionText('&#999999999999;')).toBe('&#999999999999;');
    expect(getVisibleManualInstructionText('&#xFFFFFFFF;')).toBe('&#xFFFFFFFF;');
  });
});
