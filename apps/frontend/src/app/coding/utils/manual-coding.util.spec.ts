import {
  getVisibleManualInstructionText,
  hasManualInstruction
} from './manual-coding.util';

describe('manual-coding.util', () => {
  it.each([
    '<p><IMG ALT="Hinweis" SRC="data:image/png;base64,AAAA"></p>',
    '<img src="/images/coding.jpg">',
    '<img src="https://example.test/instruction.webp">'
  ])('counts a standalone image as a manual instruction', manualInstruction => {
    expect(hasManualInstruction({ manualInstruction })).toBe(true);
  });

  it.each([
    '<img alt="Kein Bild">',
    '<img src="">',
    '<img src="data:text/plain;base64,AAAA">',
    '<template><img src="/hidden.png"></template>',
    '<!-- <img src="/comment.png"> -->'
  ])('excludes missing and inert images', manualInstruction => {
    expect(hasManualInstruction({ manualInstruction })).toBe(false);
  });

  it('treats visually empty HTML instructions as missing', () => {
    expect(hasManualInstruction({
      manualInstruction: '<p style="margin-top: 0; min-height: 1em">&nbsp;</p>'
    })).toBe(false);
  });

  it('treats zero-width characters as missing', () => {
    expect(hasManualInstruction({
      manualInstruction: '<p>&#8203;\u200d\ufeff</p>'
    })).toBe(false);
  });

  it('does not throw for invalid numeric HTML entities', () => {
    expect(getVisibleManualInstructionText('&#999999999999;')).toBe('&#999999999999;');
    expect(getVisibleManualInstructionText('&#xFFFFFFFF;')).toBe('&#xFFFFFFFF;');
  });
});
