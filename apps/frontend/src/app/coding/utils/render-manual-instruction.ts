import createDOMPurify, { Config } from 'dompurify';

export type FormulaRenderer = typeof import('katex').renderToString;

// Isolate the instruction policy from other DOMPurify users.
const purifier = createDOMPurify();
const policy: Config = {
  USE_PROFILES: { html: true, mathMl: true },
  ADD_TAGS: ['aspect-nodeview-math-formula', 'semantics', 'annotation'],
  ADD_ATTR: ['formula', 'encoding'],
  FORBID_TAGS: ['style', 'form', 'input', 'textarea', 'button', 'select', 'option', 'audio', 'video', 'source'],
  FORBID_ATTR: ['srcset', 'autofocus', 'contenteditable', 'data-pm-slice', 'data-style']
};

const instructionStyles = [
  'color', 'background-color', 'font-family', 'font-size', 'font-weight', 'font-style',
  'text-decoration', 'text-align', 'vertical-align', 'white-space', 'line-height',
  'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'text-indent',
  'list-style-type', 'list-style-position', 'float', 'width', 'height', 'max-width',
  'border-collapse',
  ...['top', 'right', 'bottom', 'left'].flatMap(side => [
    `border-${side}-width`, `border-${side}-style`, `border-${side}-color`
  ])
];

if (purifier.isSupported) {
  purifier.addHook('uponSanitizeAttribute', (_node, data) => {
    if (data.attrName !== 'style') return;
    const input = document.createElement('span').style;
    const output = document.createElement('span').style;
    input.cssText = data.attrValue;
    instructionStyles.forEach(property => {
      const value = input.getPropertyValue(property);
      if (value && !/[\\<>@]|(?:url|expression|var)\s*\(/i.test(value)) output.setProperty(property, value);
    });
    data.attrValue = output.cssText;
    data.keepAttr = !!data.attrValue;
  });
  // TeX annotations are metadata, even if an imported annotation contains elements.
  purifier.addHook('uponSanitizeElement', (node, { tagName }) => {
    if (tagName === 'annotation' && node instanceof Element && node.childElementCount) {
      node.replaceChildren(node.textContent || '');
    }
  });
}

const PLACEHOLDER_REGEX = /\\placeholder(?:\[[^\]]*])?\{([^{}]*)}/g;
const EMPTY_SCRIPT_REGEX = /([_^])\{\s*}/g;
const EXPONENTIAL_E_REGEX = /\\exponentialE\b/g;

const normalizeFormulaLatex = (latex: string): string => latex
  .trim()
  .replace(PLACEHOLDER_REGEX, '$1')
  .replace(EMPTY_SCRIPT_REGEX, '')
  .replace(EXPONENTIAL_E_REGEX, '\\mathrm{e}');

const formulaSelector = '.iqb-math-formula[data-latex], aspect-nodeview-math-formula[formula]';

function decodeFormulaToken(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function restoreFormulaTokens(root: DocumentFragment): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const tokens: Text[] = [];
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (node.data.includes('[[iqb-math:') && !node.parentElement?.closest(
      'math, .iqb-math-formula, aspect-nodeview-math-formula'
    )) tokens.push(node);
  }
  tokens.forEach(token => {
    const replacement = document.createDocumentFragment();
    let offset = 0;
    const pattern = /\[\[iqb-math:([\s\S]*?)]]/g;
    let match = pattern.exec(token.data);
    while (match) {
      replacement.append(token.data.slice(offset, match.index));
      const span = document.createElement('span');
      span.classList.add('iqb-math-formula');
      span.setAttribute('data-latex', decodeFormulaToken(match[1]));
      replacement.append(span);
      offset = match.index + match[0].length;
      match = pattern.exec(token.data);
    }
    replacement.append(token.data.slice(offset));
    token.replaceWith(replacement);
  });
}

export function renderManualInstruction(html: string, renderMath?: FormulaRenderer): {
  html: string;
  needsRenderer: boolean;
} {
  if (!purifier.isSupported) return { html: '', needsRenderer: false };
  let needsRenderer = false;
  const template = document.createElement('template');
  template.innerHTML = purifier.sanitize(html, policy);
  restoreFormulaTokens(template.content);
  template.content.querySelectorAll(formulaSelector).forEach(formula => {
    const latex = normalizeFormulaLatex(formula.getAttribute('data-latex') ?? formula.getAttribute('formula') ?? '');
    if (!latex) return;
    const output = formula.ownerDocument.createElement('span');
    output.className = 'iqb-math-formula';
    const style = formula.getAttribute('style');
    if (style) output.setAttribute('style', style);
    if (renderMath) {
      output.innerHTML = renderMath(latex, {
        output: 'mathml', trust: false, throwOnError: false, strict: 'ignore'
      });
    } else {
      // Keep formula-only choices readable while loading or if the chunk is unavailable.
      output.textContent = latex;
      needsRenderer = true;
    }
    formula.replaceWith(output);
  });
  return { html: purifier.sanitize(template.innerHTML, policy), needsRenderer };
}
