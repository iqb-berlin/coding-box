import { codingIssueShortcut, codingShortcutFocus } from './coding-shortcuts';

describe('codingShortcutFocus', () => {
  function focusFor(element: HTMLElement, options: KeyboardEventInit = {}) {
    const event = new KeyboardEvent('keydown', { key: '1', ...options });
    element.dispatchEvent(event);
    return codingShortcutFocus(event);
  }

  it('accepts shortcuts on the document, code rows and the scrolling panel only', () => {
    expect(focusFor(document.body)).toBe('coding');
    const row = document.createElement('div');
    row.dataset.codeId = '1';
    expect(focusFor(row)).toBe('coding');
    const panel = document.createElement('div');
    panel.dataset.codingShortcuts = '';
    expect(focusFor(panel)).toBe('coding');
    expect(focusFor(document.createElement('textarea'))).toBe('input');
    for (const tag of ['button', 'a', 'select', 'div']) {
      expect(focusFor(document.createElement(tag))).toBe('control');
    }
  });

  it.each(['ctrlKey', 'metaKey', 'altKey', 'shiftKey', 'isComposing'])('ignores %s', flag => {
    expect(focusFor(document.body, { [flag]: true })).toBe('control');
  });
});

describe('codingIssueShortcut', () => {
  it.each([
    ['NumpadDivide', -1], ['Slash', -1], ['NumpadAdd', -2], ['NumpadMultiply', -3],
    ['NumpadSubtract', -4], ['Minus', -4], ['Digit1', undefined]
  ] as const)('maps %s to its coding issue', (key, id) => {
    expect(codingIssueShortcut(key)).toBe(id);
  });
});
