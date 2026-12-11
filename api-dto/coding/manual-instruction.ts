import { DomUtils, parseDocument } from 'htmlparser2';

function decodeHtmlEntities(value: string): string {
  return value.replace(/&(#(\d+)|#x([0-9a-f]+)|[a-z]+);/gi, (entity, body, decimal, hex) => {
    if (decimal) {
      return decodeCodePoint(Number(decimal), entity);
    }
    if (hex) {
      return decodeCodePoint(parseInt(hex, 16), entity);
    }

    switch (body.toLowerCase()) {
      case 'amp':
        return '&';
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      case 'nbsp':
        return ' ';
      default:
        return entity;
    }
  });
}

function decodeCodePoint(codePoint: number, fallback: string): string {
  if (
    !Number.isInteger(codePoint) ||
    codePoint < 0 ||
    codePoint > 0x10ffff
  ) {
    return fallback;
  }

  return String.fromCodePoint(codePoint);
}

export function getVisibleManualInstructionText(manualInstruction?: string | null): string {
  if (!manualInstruction) return '';

  const withoutComments = manualInstruction.replace(/<!--[\s\S]*?(?:-->|$)/g, ' ');
  return decodeHtmlEntities(withoutComments.replace(/<[^>]*>/g, ' '))
    .replace(/\u00a0/g, ' ')
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isImageSource(src: string): boolean {
  if (/^data:/i.test(src)) {
    const comma = src.indexOf(',');
    if (comma < 0) return false;
    const type = src.slice(5, comma);
    const data = src.slice(comma + 1);
    if (/^image\/svg\+xml(?:;charset=[a-z0-9_-]+)?$/i.test(type)) return !!data.trim();
    return /^image\/(?:png|jpe?g|gif|webp|bmp|avif|x-icon|svg\+xml)(?:;charset=[a-z0-9_-]+)?;base64$/i.test(type) &&
      /^[a-z0-9+/]+={0,2}$/i.test(data.replace(/[\t\n\f\r ]/g, ''));
  }
  try {
    const { protocol } = new URL(src, 'https://example.invalid');
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

function containsInstructionMedia(html: string): boolean {
  if (!/<(?:img|span|aspect-nodeview-math-formula)\b/i.test(html)) return false;
  const document = parseDocument(html);
  return !!DomUtils.findOne(element => {
    const { name, attribs } = element;
    const isFormula = (name === 'aspect-nodeview-math-formula' && !!attribs['formula']?.trim()) ||
      (name === 'span' && attribs['class']?.split(/\s+/).includes('iqb-math-formula') && !!attribs['data-latex']?.trim());
    if (!isFormula) {
      const src = attribs['src']?.trim();
      if (name !== 'img' || !src || !isImageSource(src)) return false;
    }

    // Content in an inert container does not appear in the instructions.
    for (let parent = element.parent; parent; parent = parent.parent) {
      if (DomUtils.isTag(parent) && ['template', 'noscript', 'textarea', 'title', 'svg'].includes(parent.name)) {
        return false;
      }
    }
    return true;
  }, document.children);
}

/** Manual coding also uses instructions authored as a standalone image or formula. */
export function hasManualInstruction(code: { manualInstruction?: string | null }): boolean {
  const html = code.manualInstruction;
  return !!html && (getVisibleManualInstructionText(html).length > 0 || containsInstructionMedia(html));
}
