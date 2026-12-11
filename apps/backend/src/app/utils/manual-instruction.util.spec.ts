import {
  getVisibleManualInstructionText,
  hasVisibleManualInstruction
} from './manual-instruction.util';

describe('manual-instruction.util', () => {
  it.each([
    '<img src="data:image/png;base64,AAAA" alt="Instruktion">',
    '<img src="data:image/png;base64,AA\nAA">',
    '<img src="data:image/svg+xml,%3Csvg%2F%3E">',
    '<span class="iqb-math-formula" data-latex="x^2"></span>',
    '<aspect-nodeview-math-formula formula="x^2"></aspect-nodeview-math-formula>'
  ])('includes image-only and formula-only codes when preparing jobs', manualInstruction => {
    expect(hasVisibleManualInstruction({ manualInstruction })).toBe(true);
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
