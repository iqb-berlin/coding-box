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
    return /^data:image\/(?:png|jpe?g|gif|webp|bmp|avif|x-icon|svg\+xml);base64,[a-z0-9+/]+={0,2}$/i.test(src);
  }
  try {
    const { protocol } = new URL(src, 'https://example.invalid');
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

function containsImage(html: string): boolean {
  if (!/<img\b/i.test(html)) return false;
  const document = parseDocument(html);
  return !!DomUtils.findOne(element => {
    const src = element.attribs['src']?.trim();
    if (element.name !== 'img' || !src || !isImageSource(src)) return false;

    // Images in a template or another inert container do not appear in the instructions.
    for (let parent = element.parent; parent; parent = parent.parent) {
      if (DomUtils.isTag(parent) && ['template', 'noscript', 'textarea', 'title', 'svg'].includes(parent.name)) {
        return false;
      }
    }
    return true;
  }, document.children);
}

/** Manual coding also uses instructions authored as a standalone image. */
export function hasManualInstruction(code: { manualInstruction?: string | null }): boolean {
  const html = code.manualInstruction;
  return !!html && (getVisibleManualInstructionText(html).length > 0 || containsImage(html));
}
