import { signal, SimpleChange } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { GermanTranslationsTestingModule, translateGerman } from '../../../../testing/german-translations';
import { CodingScheme } from '../../../models/coding-interfaces';
import { CodeSelectorComponent } from './code-selector.component';

describe('CodeSelectorComponent', () => {
  let component: CodeSelectorComponent;
  let fixture: ComponentFixture<CodeSelectorComponent>;

  const interleavedUnitsData = {
    id: 1,
    name: 'job',
    currentUnitIndex: 0,
    units: [
      {
        id: 1,
        name: 'UNIT1',
        alias: 'UNIT1',
        bookletId: 0,
        testPerson: 'tp1@code1@grp@booklet',
        variableId: 'V1',
        variableAnchor: 'V1'
      },
      {
        id: 2,
        name: 'UNIT1',
        alias: 'UNIT1',
        bookletId: 0,
        testPerson: 'tp2@code2@grp@booklet',
        variableId: 'V2',
        variableAnchor: 'V2'
      },
      {
        id: 3,
        name: 'UNIT1',
        alias: 'UNIT1',
        bookletId: 0,
        testPerson: 'tp3@code3@grp@booklet',
        variableId: 'V1',
        variableAnchor: 'V1'
      }
    ]
  };

  const mixedCodingScheme: CodingScheme = {
    version: '1.0',
    variableCodings: [
      {
        id: 'VAR1',
        alias: 'VAR1',
        label: 'Variable 1',
        sourceType: 'BASE',
        processing: [],
        codeModel: 'MANUAL_AND_RULES',
        manualInstruction: '<p>General instruction</p>',
        codes: [
          {
            id: 1,
            type: 'FULL_CREDIT',
            label: 'Manual code',
            score: 1,
            ruleSetOperatorAnd: false,
            ruleSets: [],
            manualInstruction: '<p>Manual instruction</p>'
          },
          {
            id: 2,
            type: 'RESIDUAL',
            label: 'Auto code',
            score: 0,
            ruleSetOperatorAnd: false,
            ruleSets: [],
            manualInstruction: ''
          },
          {
            id: 3,
            type: 'RESIDUAL',
            label: 'Whitespace code',
            score: 0,
            ruleSetOperatorAnd: false,
            ruleSets: [],
            manualInstruction: '   '
          },
          {
            id: 4,
            type: 'RESIDUAL',
            label: 'Visually empty HTML code',
            score: 0,
            ruleSetOperatorAnd: false,
            ruleSets: [],
            manualInstruction: '<p style="margin-top: 0; min-height: 1em"></p>'
          }
        ]
      }
    ]
  };

  const issueOnlyCodingScheme: CodingScheme = {
    version: '1.0',
    variableCodings: [
      {
        id: 'VAR2',
        alias: 'VAR2',
        label: 'Variable 2',
        sourceType: 'BASE',
        processing: [],
        codeModel: 'MANUAL_AND_RULES',
        manualInstruction: '<p>Only general instruction</p>',
        codes: [
          {
            id: 4,
            type: 'RESIDUAL',
            label: 'Auto code',
            score: 0,
            ruleSetOperatorAnd: false,
            ruleSets: [],
            manualInstruction: ''
          },
          {
            id: 5,
            type: 'RESIDUAL',
            label: 'Whitespace code',
            score: 0,
            ruleSetOperatorAnd: false,
            ruleSets: [],
            manualInstruction: '   '
          }
        ]
      }
    ]
  };

  const originalScrollIntoView = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');

  beforeAll(() => {
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: jest.fn() });
  });

  afterAll(() => {
    if (originalScrollIntoView) {
      Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalScrollIntoView);
    } else {
      Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
    }
  });

  it('renders formula tokens and selects imported formula-only codes', async () => {
    const scheme = JSON.parse(JSON.stringify(mixedCodingScheme));
    scheme.variableCodings[0].manualInstruction = '<p>Wert [[iqb-math:x%5E2]]</p>';
    scheme.variableCodings[0].codes[0].manualInstruction =
      '<aspect-nodeview-math-formula formula="\\placeholder[id]{n}"></aspect-nodeview-math-formula>';
    fixture.componentRef.setInput('codingScheme', scheme);
    fixture.componentRef.setInput('variableId', 'VAR1');
    fixture.componentRef.setInput('isCodingActive', true);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.general-instruction-row').textContent).toContain('x^2');
    await fixture.whenStable();
    fixture.detectChanges();
    const variable = fixture.nativeElement.querySelector('.general-instruction-row');
    expect(variable.querySelector('math msup')).toBeTruthy();
    expect(variable.textContent).not.toContain('[[iqb-math:');
    const row = fixture.nativeElement.querySelector('[data-code-id="1"]');
    expect(row.querySelector('math mi').textContent).toBe('n');
    const selected = jest.fn();
    component.codeSelected.subscribe(selected);
    row.click();
    expect(selected).toHaveBeenCalledWith(expect.objectContaining({ code: expect.objectContaining({ id: 1 }) }));
  });

  it('renders and selects a code whose instruction is an image', () => {
    const scheme = JSON.parse(JSON.stringify(mixedCodingScheme));
    scheme.variableCodings[0].codes[0].manualInstruction =
      '<img src="data:image/png;base64,AAAA" alt="Bildinstruktion">';
    fixture.componentRef.setInput('codingScheme', scheme);
    fixture.componentRef.setInput('variableId', 'VAR1');
    fixture.componentRef.setInput('isCodingActive', true);
    fixture.detectChanges();
    const row = fixture.nativeElement.querySelector('[data-code-id="1"]');
    expect(row?.querySelector('img')?.alt).toBe('Bildinstruktion');
    const selected = jest.fn();
    component.codeSelected.subscribe(selected);
    row.click();
    expect(selected).toHaveBeenCalledWith(expect.objectContaining({
      code: expect.objectContaining({ id: 1 })
    }));
  });

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [GermanTranslationsTestingModule, FormsModule, TranslateModule.forRoot(), CodeSelectorComponent]
    })
      .compileComponents();

    fixture = TestBed.createComponent(CodeSelectorComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('variableId', 'test-variable');
    fixture.componentRef.setInput('codingScheme', '');
    fixture.detectChanges();
  });

  it.each(['Enter', ' '])('selects a code with %p without triggering window navigation', key => {
    fixture.componentRef.setInput('codingScheme', mixedCodingScheme);
    fixture.componentRef.setInput('variableId', 'VAR1');
    fixture.detectChanges();
    const row = fixture.nativeElement.querySelector('.code-row[data-code-id="1"]') as HTMLElement;
    const select = jest.spyOn(component, 'onSelect');
    const globalKeydown = jest.fn();
    window.addEventListener('keydown', globalKeydown);
    try {
      row.focus();
      expect(document.activeElement).toBe(row);
      row.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      expect(select).toHaveBeenCalledTimes(1);
      expect(select).toHaveBeenCalledWith(1);
      expect(globalKeydown).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', globalKeydown);
    }
  });

  it('does not select a read-only code through the keyboard', () => {
    fixture.componentRef.setInput('codingScheme', mixedCodingScheme);
    fixture.componentRef.setInput('variableId', 'VAR1');
    fixture.componentRef.setInput('isReadOnly', true);
    fixture.detectChanges();
    const select = jest.spyOn(component, 'onSelect');
    const row = fixture.nativeElement.querySelector('.code-row[data-code-id="1"]') as HTMLElement;
    for (const key of ['Enter', ' ']) {
      row.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    }
    expect(select).not.toHaveBeenCalled();
  });

  it('reuses derived code lists and only updates the affected list when comment permissions change', () => {
    fixture.componentRef.setInput('codingScheme', mixedCodingScheme);
    fixture.componentRef.setInput('variableId', 'VAR1');
    fixture.detectChanges();
    const regularCodes = component.regularCodes();
    const issueCodes = component.codingIssueOptionCodes();

    fixture.detectChanges();

    expect(component.regularCodes()).toBe(regularCodes);
    expect(component.codingIssueOptionCodes()).toBe(issueCodes);
    fixture.componentRef.setInput('allowComments', false);
    fixture.detectChanges();
    expect(component.regularCodes()).toBe(regularCodes);
    expect(component.codingIssueOptionCodes().map(item => item.id)).toEqual([-3, -4]);
    expect(fixture.nativeElement.querySelector('textarea')).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-code-id="-2"]')).toBeNull();

    fixture.componentRef.setInput('allowComments', true);
    fixture.detectChanges();
    expect(component.regularCodes()).toBe(regularCodes);
    expect(component.codingIssueOptionCodes().map(item => item.id)).toEqual([-1, -3, -4, -2]);
    expect(fixture.nativeElement.querySelector('textarea')).not.toBeNull();
  });

  it('immediately renders the saved code as legacy when a replacement scheme removes it', () => {
    fixture.componentRef.setInput('codingScheme', mixedCodingScheme);
    fixture.componentRef.setInput('variableId', 'VAR1');
    fixture.componentRef.setInput('preSelectedCodeId', 1);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-code-id="1"]').classList.contains('selected')).toBe(true);
    const replacement: CodingScheme = {
      ...mixedCodingScheme,
      variableCodings: mixedCodingScheme.variableCodings.map(variable => ({
        ...variable, codes: []
      }))
    };

    fixture.componentRef.setInput('codingScheme', replacement);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.legacy-code-row .code-id')?.textContent.trim()).toBe('1');
    expect(fixture.nativeElement.querySelector('[data-code-id="1"]')).toBeNull();
  });

  it('keeps a user selection after the initial render has settled', async () => {
    jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
    try {
      fixture.componentRef.setInput('codingScheme', mixedCodingScheme);
      fixture.componentRef.setInput('variableId', 'VAR1');
      fixture.detectChanges();
      const issueRow = fixture.nativeElement.querySelector('[data-code-id="-3"]') as HTMLElement;

      issueRow.click();
      await jest.advanceTimersByTimeAsync(0);
      fixture.detectChanges();

      expect(component.selectedCodingIssueOption()).toBe(-3);
      expect(issueRow.classList.contains('selected')).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('closes navigation panels only for clicks outside the component', () => {
    component.isVariablePanelOpen.set(true);
    fixture.nativeElement.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(component.isVariablePanelOpen()).toBe(true);

    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    expect(component.isVariablePanelOpen()).toBe(false);
    component.isBundleVariablePanelOpen.set(true);
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(component.isBundleVariablePanelOpen()).toBe(false);
  });

  it('handles window shortcuts and removes the listener when destroyed', () => {
    fixture.componentRef.setInput('codingScheme', mixedCodingScheme);
    fixture.componentRef.setInput('variableId', 'VAR1');
    fixture.detectChanges();
    const selected = jest.fn();
    component.codeSelected.subscribe(selected);
    jest.spyOn(component, 'scrollToCode').mockImplementation(() => {});
    const keyboardHandler = jest.spyOn(component, 'handleKeyboardEvent');
    const event = new KeyboardEvent('keydown', { code: 'NumpadMultiply', cancelable: true });

    window.dispatchEvent(event);

    expect(component.selectedCodingIssueOption()).toBe(-3);
    expect(selected).toHaveBeenCalledWith(expect.objectContaining({ variableId: 'VAR1' }));
    expect(event.defaultPrevented).toBe(true);
    keyboardHandler.mockClear();
    fixture.destroy();
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'NumpadMultiply' }));
    expect(keyboardHandler).not.toHaveBeenCalled();
  });

  it('preserves code rows when reloading the scheme and updates their instructions', () => {
    fixture.componentRef.setInput('codingScheme', mixedCodingScheme);
    fixture.componentRef.setInput('variableId', 'VAR1');
    component.isSupportSectionExpanded.set(true);
    fixture.detectChanges();
    const rows = Array.from(fixture.nativeElement.querySelectorAll('.code-row[data-code-id]')) as HTMLElement[];
    expect(rows.length).toBeGreaterThan(1);

    const updatedScheme: CodingScheme = {
      ...mixedCodingScheme,
      variableCodings: mixedCodingScheme.variableCodings.map(variable => ({
        ...variable,
        codes: variable.codes.map(code => (code.id === 1 ? {
          ...code, manualInstruction: '<p>Updated instruction</p>'
        } : code))
      }))
    };
    fixture.componentRef.setInput('codingScheme', updatedScheme);
    fixture.detectChanges();

    rows.forEach(row => {
      expect(fixture.nativeElement.querySelector(
        `.code-row[data-code-id="${row.dataset.codeId}"]`
      )).toBe(row);
    });
    expect(fixture.nativeElement.querySelector('.code-row[data-code-id="1"]').textContent)
      .toContain('Updated instruction');
  });

  it('filters regular codes without manual instructions from manual selection', () => {
    fixture.componentRef.setInput('codingScheme', mixedCodingScheme);
    fixture.componentRef.setInput('variableId', 'VAR1');

    component.ngOnChanges({
      codingScheme: new SimpleChange(null, mixedCodingScheme, false),
      variableId: new SimpleChange(null, 'VAR1', false)
    });

    expect(component.regularCodes().map(code => code.id)).toEqual([1]);
    expect(component.codingIssueOptionCodes()).toHaveLength(4);
  });

  it('keeps available coding issue options and general instructions visible without regular manual codes', () => {
    fixture.componentRef.setInput('codingScheme', issueOnlyCodingScheme);
    fixture.componentRef.setInput('variableId', 'VAR2');
    const emitSpy = jest.spyOn(component.codeSelected, 'emit');

    component.ngOnChanges({
      codingScheme: new SimpleChange(null, issueOnlyCodingScheme, false),
      variableId: new SimpleChange(null, 'VAR2', false)
    });
    fixture.detectChanges();

    expect(component.regularCodes()).toEqual([]);
    expect(component.codingIssueOptionCodes().map(code => code.id)).toEqual([-1, -3, -4, -2]);
    expect(fixture.nativeElement.querySelector('.general-instruction-row').textContent).toContain(
      'Only general instruction'
    );
    expect(fixture.nativeElement.querySelectorAll('.uncertain-codes-section .code-row')).toHaveLength(4);

    component.onSelect(-1);
    expect(emitSpy).not.toHaveBeenCalled();

    component.onSelect(-2);
    expect(emitSpy).toHaveBeenLastCalledWith({
      variableId: 'VAR2',
      code: null,
      codingIssueOption: expect.objectContaining({ code: -2 })
    });
  });

  it('hides comment-bound coding issue options when comments are disabled', () => {
    fixture.componentRef.setInput('codingScheme', mixedCodingScheme);
    fixture.componentRef.setInput('variableId', 'VAR1');
    fixture.componentRef.setInput('allowComments', false);
    const emitSpy = jest.spyOn(component.codeSelected, 'emit');

    component.ngOnChanges({
      codingScheme: new SimpleChange(null, mixedCodingScheme, false),
      variableId: new SimpleChange(null, 'VAR1', false)
    });
    fixture.detectChanges();

    expect(component.codingIssueOptionCodes().map(code => code.id)).toEqual([-3, -4]);
    expect(fixture.nativeElement.querySelectorAll('.uncertain-codes-section .code-row')).toHaveLength(2);

    component.onSelect(-1);
    component.onSelect(-2);

    expect(emitSpy).not.toHaveBeenCalled();
  });

  it('does not preselect hidden comment-bound coding issue options when comments are disabled', () => {
    jest.useFakeTimers();
    fixture.componentRef.setInput('codingScheme', mixedCodingScheme);
    fixture.componentRef.setInput('variableId', 'VAR1');
    fixture.componentRef.setInput('allowComments', false);
    fixture.componentRef.setInput('preSelectedCodeId', -2);
    fixture.componentRef.setInput('preSelectedCodingIssueOptionId', -2);

    component.ngOnChanges({
      codingScheme: new SimpleChange(null, mixedCodingScheme, false),
      variableId: new SimpleChange(null, 'VAR1', false),
      preSelectedCodeId: new SimpleChange(null, -2, false),
      preSelectedCodingIssueOptionId: new SimpleChange(null, -2, false)
    });
    jest.runOnlyPendingTimers();
    fixture.detectChanges();

    expect(component.codingIssueOptionCodes().map(code => code.id)).toEqual([-3, -4]);
    expect(component.selectedCode()).toBeNull();
    expect(component.selectedCodingIssueOption()).toBeNull();
    expect(component.legacySelectedCode()).toBeNull();
    jest.useRealTimers();
  });

  it('clears selected comment-bound coding issue options when comments are disabled later', () => {
    jest.useFakeTimers();
    fixture.componentRef.setInput('codingScheme', mixedCodingScheme);
    fixture.componentRef.setInput('variableId', 'VAR1');
    fixture.componentRef.setInput('preSelectedCodeId', -2);
    fixture.componentRef.setInput('preSelectedCodingIssueOptionId', -2);

    component.ngOnChanges({
      codingScheme: new SimpleChange(null, mixedCodingScheme, false),
      variableId: new SimpleChange(null, 'VAR1', false),
      preSelectedCodeId: new SimpleChange(null, -2, false),
      preSelectedCodingIssueOptionId: new SimpleChange(null, -2, false)
    });
    jest.runOnlyPendingTimers();

    expect(component.selectedCodingIssueOption()).toBe(-2);

    fixture.componentRef.setInput('allowComments', false);
    component.ngOnChanges({
      allowComments: new SimpleChange(true, false, false)
    });

    expect(component.selectedCode()).toBeNull();
    expect(component.selectedCodingIssueOption()).toBeNull();
    expect(component.legacySelectedCode()).toBeNull();
    jest.useRealTimers();
  });

  it('requires a regular code before selecting code-assignment-uncertain', () => {
    fixture.componentRef.setInput('codingScheme', mixedCodingScheme);
    fixture.componentRef.setInput('variableId', 'VAR1');
    const emitSpy = jest.spyOn(component.codeSelected, 'emit');

    component.ngOnChanges({
      codingScheme: new SimpleChange(null, mixedCodingScheme, false),
      variableId: new SimpleChange(null, 'VAR1', false)
    });

    component.onSelect(-1);

    expect(component.selectedCodingIssueOption()).toBeNull();
    expect(emitSpy).not.toHaveBeenCalled();

    component.onSelect(1);
    component.onSelect(-1);

    expect(component.selectedCode()).toBe(1);
    expect(component.selectedCodingIssueOption()).toBe(-1);
    expect(emitSpy).toHaveBeenLastCalledWith({
      variableId: 'VAR1',
      code: mixedCodingScheme.variableCodings[0].codes[0],
      codingIssueOption: expect.objectContaining({ code: -1 })
    });
  });

  it('keeps manual codes selectable when mixed with empty manual instructions', () => {
    fixture.componentRef.setInput('codingScheme', mixedCodingScheme);
    fixture.componentRef.setInput('variableId', 'VAR1');
    const emitSpy = jest.spyOn(component.codeSelected, 'emit');

    component.ngOnChanges({
      codingScheme: new SimpleChange(null, mixedCodingScheme, false),
      variableId: new SimpleChange(null, 'VAR1', false)
    });
    component.onSelect(1);

    expect(component.selectedCode()).toBe(1);
    expect(emitSpy).toHaveBeenCalledWith({
      variableId: 'VAR1',
      code: mixedCodingScheme.variableCodings[0].codes[0],
      codingIssueOption: null
    });
  });

  it('prefers variable aliases over colliding technical ids when loading codes', () => {
    const collisionCodingScheme: CodingScheme = {
      version: '1.0',
      variableCodings: [
        {
          id: '04',
          alias: '02',
          label: 'Visible 02',
          sourceType: 'BASE',
          processing: [],
          codeModel: 'MANUAL_AND_RULES',
          manualInstruction: '',
          codes: [
            {
              id: 2,
              type: 'FULL_CREDIT',
              label: 'Code for visible 02',
              score: 2,
              ruleSetOperatorAnd: false,
              ruleSets: [],
              manualInstruction: '<p>Manual 02</p>'
            }
          ]
        },
        {
          id: '07',
          alias: '04',
          label: 'Visible 04',
          sourceType: 'BASE',
          processing: [],
          codeModel: 'MANUAL_AND_RULES',
          manualInstruction: '',
          codes: [
            {
              id: 4,
              type: 'FULL_CREDIT',
              label: 'Code for visible 04',
              score: 4,
              ruleSetOperatorAnd: false,
              ruleSets: [],
              manualInstruction: '<p>Manual 04</p>'
            }
          ]
        }
      ]
    };
    const emitSpy = jest.spyOn(component.codeSelected, 'emit');

    fixture.componentRef.setInput('codingScheme', collisionCodingScheme);
    fixture.componentRef.setInput('variableId', '04');
    component.ngOnChanges({
      codingScheme: new SimpleChange(null, collisionCodingScheme, false),
      variableId: new SimpleChange(null, '04', false)
    });
    component.onSelect(4);

    expect(component.regularCodes().map(code => code.id)).toEqual([4]);
    expect(emitSpy).toHaveBeenCalledWith({
      variableId: '04',
      code: collisionCodingScheme.variableCodings[1].codes[0],
      codingIssueOption: null
    });
  });

  it('shows review coder badges for codes selected by previous coders', () => {
    const translateService = TestBed.inject(TranslateService);
    translateService.setTranslation('de', {
      'code-selector': {
        'review-coders-tooltip': 'Von folgenden Kodierern vergeben: {{coders}}'
      }
    }, true);
    translateService.setDefaultLang('de');
    translateService.use('de');

    fixture.componentRef.setInput('codingScheme', mixedCodingScheme);
    fixture.componentRef.setInput('variableId', 'VAR1');
    fixture.componentRef.setInput('reviewCodeSelections', [
      { code: 1, coderNames: ['Coder A', 'Coder B'] },
      { code: 2, coderNames: ['Coder C'] },
      { code: -3, coderNames: ['Coder F', 'Coder G'] },
      { code: -2, coderNames: ['Coder D', 'Coder E'] }
    ]);

    component.ngOnChanges({
      codingScheme: new SimpleChange(null, mixedCodingScheme, false),
      variableId: new SimpleChange(null, 'VAR1', false)
    });
    fixture.detectChanges();

    const badge = fixture.nativeElement.querySelector('.review-code-badge') as HTMLElement;
    const codeRow = fixture.nativeElement.querySelector('.code-row.has-review-code-selection') as HTMLElement;
    const issueBadge = fixture.nativeElement
      .querySelector('.uncertain-codes-section .review-code-badge') as HTMLElement;
    const issueRows = fixture.nativeElement
      .querySelectorAll('.uncertain-codes-section .code-row.has-review-code-selection') as NodeListOf<HTMLElement>;

    expect(component.hasReviewCodeSelection(1)).toBe(true);
    expect(component.getReviewCodeSelectionCount(1)).toBe(2);
    expect(component.hasReviewCodeSelection(2)).toBe(true);
    expect(component.hasReviewCodeSelection(-3)).toBe(true);
    expect(component.getReviewCodeSelectionCount(-2)).toBe(2);
    expect(component.getReviewCodeSelectionCount(99)).toBe(0);
    expect(badge.textContent).toContain('2');
    expect(codeRow).toBeTruthy();
    expect(issueBadge.textContent).toContain('2');
    expect(issueRows).toHaveLength(2);
    expect(component.getCodingIssueOptionRowTooltip(
      component.codingIssueOptionCodes().find(item => item.id === -3)!
    )).toContain('Coder F, Coder G');
    expect(component.getCodingIssueOptionRowTooltip(
      component.codingIssueOptionCodes().find(item => item.id === -2)!
    )).toContain('Coder D, Coder E');

    (codeRow as HTMLElement).click();
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.code-row.selected.has-review-code-selection')).toBeTruthy();
  });

  it('shows a stored legacy code without making it regularly selectable', () => {
    fixture.componentRef.setInput('codingScheme', mixedCodingScheme);
    fixture.componentRef.setInput('variableId', 'VAR1');
    fixture.componentRef.setInput('preSelectedCodeId', 2);

    component.ngOnChanges({
      codingScheme: new SimpleChange(null, mixedCodingScheme, false),
      variableId: new SimpleChange(null, 'VAR1', false),
      preSelectedCodeId: new SimpleChange(null, 2, false)
    });
    fixture.detectChanges();

    expect(component.regularCodes().map(code => code.id)).toEqual([1]);
    expect(component.selectedCode()).toBeNull();
    expect(component.legacySelectedCode()?.id).toBe(2);
    expect(fixture.nativeElement.querySelector('.legacy-code-row')).toBeTruthy();
  });

  it('shows a stored code missing from the current coding scheme', () => {
    fixture.componentRef.setInput('codingScheme', mixedCodingScheme);
    fixture.componentRef.setInput('variableId', 'VAR1');
    fixture.componentRef.setInput('preSelectedCodeId', 99);
    fixture.componentRef.setInput('unitsData', {
      ...interleavedUnitsData,
      currentUnitIndex: 0
    });
    const emitSpy = jest.spyOn(component.unitChanged, 'emit');

    component.ngOnChanges({
      codingScheme: new SimpleChange(null, mixedCodingScheme, false),
      variableId: new SimpleChange(null, 'VAR1', false),
      preSelectedCodeId: new SimpleChange(null, 99, false)
    });
    fixture.detectChanges();
    component.nextUnit();

    expect(component.regularCodes().map(code => code.id)).toEqual([1]);
    expect(component.selectedCode()).toBeNull();
    expect(component.legacySelectedCode()).toEqual({
      id: 99,
      label: '',
      type: 'missingLegacyCode'
    });
    expect(fixture.nativeElement.querySelector('.legacy-code-row')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('.legacy-code-note').textContent).toContain(
      translateGerman('code-selector.legacy-code-missing-note')
    );
    expect(component.hasNextUnit()).toBe(true);
    expect(emitSpy).toHaveBeenCalledWith(component.unitsData().units[1]);
  });

  it('counts a stored legacy code as current selection for navigation', () => {
    fixture.componentRef.setInput('codingScheme', mixedCodingScheme);
    fixture.componentRef.setInput('variableId', 'VAR1');
    fixture.componentRef.setInput('preSelectedCodeId', 2);
    fixture.componentRef.setInput('unitsData', {
      ...interleavedUnitsData,
      currentUnitIndex: 0
    });
    const emitSpy = jest.spyOn(component.unitChanged, 'emit');

    component.ngOnChanges({
      codingScheme: new SimpleChange(null, mixedCodingScheme, false),
      variableId: new SimpleChange(null, 'VAR1', false),
      preSelectedCodeId: new SimpleChange(null, 2, false)
    });
    component.nextUnit();

    expect(component.hasNextUnit()).toBe(true);
    expect(emitSpy).toHaveBeenCalledWith(component.unitsData().units[1]);
  });

  it('clears stored legacy code when selecting a current manual code', () => {
    fixture.componentRef.setInput('codingScheme', mixedCodingScheme);
    fixture.componentRef.setInput('variableId', 'VAR1');
    fixture.componentRef.setInput('preSelectedCodeId', 2);

    component.ngOnChanges({
      codingScheme: new SimpleChange(null, mixedCodingScheme, false),
      variableId: new SimpleChange(null, 'VAR1', false),
      preSelectedCodeId: new SimpleChange(null, 2, false)
    });
    component.onSelect(1);

    expect(component.legacySelectedCode()).toBeNull();
    expect(component.selectedCode()).toBe(1);
  });

  it('clears stored legacy code when selecting a standalone coding issue option', () => {
    fixture.componentRef.setInput('codingScheme', mixedCodingScheme);
    fixture.componentRef.setInput('variableId', 'VAR1');
    fixture.componentRef.setInput('preSelectedCodeId', 2);
    const emitSpy = jest.spyOn(component.codeSelected, 'emit');

    component.ngOnChanges({
      codingScheme: new SimpleChange(null, mixedCodingScheme, false),
      variableId: new SimpleChange(null, 'VAR1', false),
      preSelectedCodeId: new SimpleChange(null, 2, false)
    });
    component.onSelect(-2);

    expect(component.legacySelectedCode()).toBeNull();
    expect(component.selectedCodingIssueOption()).toBe(-2);
    expect(emitSpy).toHaveBeenCalledWith({
      variableId: 'VAR1',
      code: null,
      codingIssueOption: expect.objectContaining({ code: -2 })
    });
  });

  it('clears a coding issue option when a regular code resolves an issue review', () => {
    fixture.componentRef.setInput('codingScheme', mixedCodingScheme);
    fixture.componentRef.setInput('variableId', 'VAR1');
    fixture.componentRef.setInput('clearCodingIssueOnRegularSelection', true);
    const emitSpy = jest.spyOn(component.codeSelected, 'emit');

    component.ngOnChanges({
      codingScheme: new SimpleChange(null, mixedCodingScheme, false),
      variableId: new SimpleChange(null, 'VAR1', false)
    });
    component.onSelect(-1);
    component.onSelect(1);

    expect(component.selectedCode()).toBe(1);
    expect(component.selectedCodingIssueOption()).toBeNull();
    expect(emitSpy).toHaveBeenLastCalledWith({
      variableId: 'VAR1',
      code: mixedCodingScheme.variableCodings[0].codes[0],
      codingIssueOption: null
    });
  });

  it('clears stored legacy code when removing the selection', () => {
    fixture.componentRef.setInput('codingScheme', mixedCodingScheme);
    fixture.componentRef.setInput('variableId', 'VAR1');
    fixture.componentRef.setInput('preSelectedCodeId', 2);
    const emitSpy = jest.spyOn(component.codeSelected, 'emit');

    component.ngOnChanges({
      codingScheme: new SimpleChange(null, mixedCodingScheme, false),
      variableId: new SimpleChange(null, 'VAR1', false),
      preSelectedCodeId: new SimpleChange(null, 2, false)
    });
    component.deselectAll();

    expect(component.legacySelectedCode()).toBeNull();
    expect(emitSpy).toHaveBeenCalledWith({
      variableId: 'VAR1',
      code: null,
      codingIssueOption: null
    });
  });

  it('clears the local selection when the coding case changes', () => {
    fixture.componentRef.setInput('codingScheme', mixedCodingScheme);
    fixture.componentRef.setInput('variableId', 'VAR1');
    fixture.componentRef.setInput('codingCaseKey', 'case-1');
    component.ngOnChanges({
      codingScheme: new SimpleChange(null, mixedCodingScheme, false),
      variableId: new SimpleChange(null, 'VAR1', false),
      codingCaseKey: new SimpleChange('', 'case-1', true)
    });
    component.onSelect(1);

    fixture.componentRef.setInput('codingCaseKey', 'case-2');
    component.ngOnChanges({
      codingCaseKey: new SimpleChange('case-1', 'case-2', false)
    });

    expect(component.selectedCode()).toBeNull();
    expect(component.selectedCodingIssueOption()).toBeNull();
    expect(component.legacySelectedCode()).toBeNull();
  });

  it('nextUnit should navigate to immediate next case for interleaved variables', () => {
    fixture.componentRef.setInput('unitsData', {
      ...interleavedUnitsData,
      currentUnitIndex: 0
    });
    component.selectedCode.set(1);
    const emitSpy = jest.spyOn(component.unitChanged, 'emit');

    component.nextUnit();

    expect(emitSpy).toHaveBeenCalledWith(component.unitsData().units[1]);
  });

  it('blocks nextUnit until the current selection has been saved', () => {
    const isUnitCoded = jest.fn().mockReturnValue(false);
    fixture.componentRef.setInput('codingService', { isUnitCoded } as never);
    fixture.componentRef.setInput('unitsData', {
      ...interleavedUnitsData,
      currentUnitIndex: 0
    });
    component.selectedCode.set(1);
    const emitSpy = jest.spyOn(component.unitChanged, 'emit');

    expect(component.hasNextUnit()).toBe(false);
    component.nextUnit();
    expect(emitSpy).not.toHaveBeenCalled();

    isUnitCoded.mockReturnValue(true);

    expect(component.hasNextUnit()).toBe(true);
    component.nextUnit();
    expect(emitSpy).toHaveBeenCalledWith(component.unitsData().units[1]);
  });

  it('blocks nextUnit while an updated selection is still being saved', () => {
    const isUnitSavePending = jest.fn().mockReturnValue(true);
    fixture.componentRef.setInput('codingService', {
      isUnitCoded: jest.fn().mockReturnValue(true),
      isUnitSavePending
    } as never);
    fixture.componentRef.setInput('unitsData', {
      ...interleavedUnitsData,
      currentUnitIndex: 0
    });
    component.selectedCode.set(1);
    const emitSpy = jest.spyOn(component.unitChanged, 'emit');

    expect(component.hasNextUnit()).toBe(false);
    component.nextUnit();
    expect(emitSpy).not.toHaveBeenCalled();

    isUnitSavePending.mockReturnValue(false);

    expect(component.hasNextUnit()).toBe(true);
    component.nextUnit();
    expect(emitSpy).toHaveBeenCalledWith(component.unitsData().units[1]);
  });

  it('blocks nextUnit and focuses notes when new-code-needed has no comment', () => {
    fixture.componentRef.setInput('codingScheme', mixedCodingScheme);
    fixture.componentRef.setInput('variableId', 'VAR1');
    fixture.componentRef.setInput('unitsData', {
      ...interleavedUnitsData,
      currentUnitIndex: 0
    });
    const emitSpy = jest.spyOn(component.unitChanged, 'emit');

    component.ngOnChanges({
      codingScheme: new SimpleChange(null, mixedCodingScheme, false),
      variableId: new SimpleChange(null, 'VAR1', false)
    });
    fixture.detectChanges();
    component.onSelect(-2);
    fixture.detectChanges();

    const notesTextarea = fixture.nativeElement.querySelector('textarea') as HTMLTextAreaElement;
    const focusSpy = jest.spyOn(notesTextarea, 'focus').mockImplementation(() => { });
    component.nextUnit();
    fixture.detectChanges();

    expect(emitSpy).not.toHaveBeenCalled();
    expect(component.newCodeCommentValidationError()).toBe(true);
    expect(fixture.nativeElement.querySelector('.notes-validation-error').textContent).toContain(
      translateGerman('code-selector.new-code-comment-required')
    );
    expect(focusSpy).toHaveBeenCalled();

    fixture.componentRef.setInput('coderNotes', 'needs a new code');
    component.onNotesChanged();
    component.nextUnit();

    expect(component.newCodeCommentValidationError()).toBe(false);
    expect(emitSpy).toHaveBeenCalledWith(component.unitsData().units[1]);
  });

  it('previousUnit should navigate to immediate previous case for interleaved variables', () => {
    fixture.componentRef.setInput('unitsData', {
      ...interleavedUnitsData,
      currentUnitIndex: 2
    });
    const emitSpy = jest.spyOn(component.unitChanged, 'emit');

    component.previousUnit();

    expect(emitSpy).toHaveBeenCalledWith(component.unitsData().units[1]);
  });

  it('focuses the active variable after rendering the opened panel', async () => {
    fixture.componentRef.setInput('showProgress', true);
    fixture.componentRef.setInput('unitsData', interleavedUnitsData);
    fixture.autoDetectChanges();
    await fixture.whenStable();

    const trigger = fixture.nativeElement.querySelector('.variable-trigger-btn') as HTMLButtonElement;
    expect(fixture.nativeElement.querySelector('.variable-panel')).toBeNull();
    trigger.click();
    await fixture.whenStable();

    const activeItem = fixture.nativeElement.querySelector('.variable-panel-item.active') as HTMLElement;
    expect(activeItem).toBeTruthy();
    expect(document.activeElement).toBe(activeItem);
  });

  it('hides the pause button for completed job reviews', () => {
    fixture.componentRef.setInput('showProgress', true);
    fixture.componentRef.setInput('hasCodingJob', true);
    fixture.componentRef.setInput('isCodingJobCompleted', false);
    fixture.componentRef.setInput('isCompletedJobReview', true);

    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.pause-button')).toBeNull();
  });

  it('emits when the compact home button is clicked', () => {
    const openCodingJobsSpy = jest.spyOn(component.openCodingJobs, 'emit');
    fixture.componentRef.setInput('showProgress', true);

    fixture.detectChanges();
    const homeButton = fixture.nativeElement.querySelector('.home-button') as HTMLButtonElement;
    expect(homeButton.getAttribute('aria-label')).toBeTruthy();
    homeButton.click();

    expect(openCodingJobsSpy).toHaveBeenCalled();
  });

  it('keeps general codes and notes expanded by default and lets users collapse them', () => {
    fixture.componentRef.setInput('codingScheme', mixedCodingScheme);
    fixture.componentRef.setInput('variableId', 'VAR1');
    fixture.componentRef.setInput('allowComments', true);

    component.ngOnChanges({
      codingScheme: new SimpleChange(null, mixedCodingScheme, false),
      variableId: new SimpleChange(null, 'VAR1', false)
    });
    fixture.detectChanges();

    expect(component.isSupportSectionExpanded()).toBe(true);
    expect(fixture.nativeElement.querySelectorAll('.uncertain-codes-section .code-row')).toHaveLength(4);
    expect(fixture.nativeElement.querySelector('.notes-field')).toBeTruthy();

    (fixture.nativeElement.querySelector('.support-toggle') as HTMLButtonElement).click();
    fixture.detectChanges();

    expect(component.isSupportSectionExpanded()).toBe(false);
    expect(fixture.nativeElement.querySelector('.uncertain-codes-section')).toBeNull();
    expect(fixture.nativeElement.querySelector('.notes-field')).toBeNull();
  });

  it('expands the support section before focusing missing new-code notes', async () => {
    component.isSupportSectionExpanded.set(false);
    component.selectedCodingIssueOption.set(-2);
    fixture.autoDetectChanges();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('textarea')).toBeNull();

    expect(component.canLeaveCurrentUnit()).toBe(false);
    await fixture.whenStable();

    const notesTextarea = fixture.nativeElement.querySelector('textarea') as HTMLTextAreaElement;
    expect(notesTextarea).toBeTruthy();
    expect(document.activeElement).toBe(notesTextarea);
  });

  it('opens collapsed general codes before scrolling to the rendered support code', async () => {
    fixture.componentRef.setInput('codingScheme', mixedCodingScheme);
    fixture.componentRef.setInput('variableId', 'VAR1');
    component.isSupportSectionExpanded.set(false);
    fixture.autoDetectChanges();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('[data-code-id="-2"]')).toBeNull();
    const scrollSpy = jest.spyOn(HTMLElement.prototype, 'scrollIntoView');
    scrollSpy.mockClear();

    component.scrollToCode(-2);
    expect(scrollSpy).not.toHaveBeenCalled();
    await fixture.whenStable();

    const supportCode = fixture.nativeElement.querySelector('[data-code-id="-2"]') as HTMLElement;
    expect(supportCode).toBeTruthy();
    expect(scrollSpy).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' });
    expect(scrollSpy.mock.contexts).toContain(supportCode);
  });

  it('cancels pending scrolling when the component is destroyed', async () => {
    const querySpy = jest.spyOn(fixture.nativeElement, 'querySelector');
    component.scrollToCode(-2);
    fixture.destroy();
    await fixture.whenStable();
    TestBed.tick();

    expect(querySpy).not.toHaveBeenCalledWith('[data-code-id="-2"]');
  });

  it('does not focus notes if validation is resolved before rendering', async () => {
    fixture.autoDetectChanges();
    await fixture.whenStable();
    const notes = fixture.nativeElement.querySelector('textarea') as HTMLTextAreaElement;
    const focusSpy = jest.spyOn(notes, 'focus');
    component.selectedCodingIssueOption.set(-2);
    expect(component.canLeaveCurrentUnit()).toBe(false);
    fixture.componentRef.setInput('coderNotes', 'New code proposal');
    component.onNotesChanged();
    await fixture.whenStable();

    expect(focusSpy).not.toHaveBeenCalled();
  });

  it('disables and ignores pause while read-only', () => {
    const pauseSpy = jest.spyOn(component.pauseCodingJob, 'emit');
    fixture.componentRef.setInput('showProgress', true);
    fixture.componentRef.setInput('hasCodingJob', true);
    fixture.componentRef.setInput('isCodingJobCompleted', false);
    fixture.componentRef.setInput('isCompletedJobReview', false);
    fixture.componentRef.setInput('isReadOnly', true);

    fixture.detectChanges();
    component.onPauseClick();

    const pauseButton = fixture.nativeElement.querySelector('.pause-button') as HTMLButtonElement;
    expect(pauseButton.disabled).toBe(true);
    expect(pauseSpy).not.toHaveBeenCalled();
  });

  it('disables and ignores navigation while navigation is blocked', () => {
    const unitChangedSpy = jest.spyOn(component.unitChanged, 'emit');
    const navigateSpy = jest.spyOn(component.openNavigateDialog, 'emit');
    fixture.componentRef.setInput('showProgress', true);
    fixture.componentRef.setInput('isNavigationDisabled', true);
    fixture.componentRef.setInput('unitsData', {
      id: 1,
      name: 'Job',
      currentUnitIndex: 0,
      units: [
        {
          id: 1,
          name: 'UNIT_1',
          alias: 'UNIT_1',
          bookletId: 0,
          variableId: 'VAR1'
        },
        {
          id: 2,
          name: 'UNIT_2',
          alias: 'UNIT_2',
          bookletId: 0,
          variableId: 'VAR2'
        }
      ]
    });

    fixture.detectChanges();
    component.toggleVariablePanel();
    component.nextUnit();
    component.onNavigateClick();
    component.selectVariable('UNIT_2::VAR2');
    component.jumpToVariable('UNIT_2::VAR2');

    const nextButton = fixture.nativeElement.querySelector('.next-button') as HTMLButtonElement;
    const navigateButton = fixture.nativeElement.querySelector('.navigate-button') as HTMLButtonElement;
    const variableButton = fixture.nativeElement.querySelector('.variable-trigger-btn') as HTMLButtonElement;
    expect(nextButton.disabled).toBe(true);
    expect(navigateButton.disabled).toBe(true);
    expect(variableButton.disabled).toBe(true);
    expect(component.isVariablePanelOpen()).toBe(false);
    expect(unitChangedSpy).not.toHaveBeenCalled();
    expect(navigateSpy).not.toHaveBeenCalled();
  });

  it('renders small alternating bundle variables as chips including auto-coded variables', () => {
    fixture.componentRef.setInput('showProgress', true);
    fixture.componentRef.setInput('codingService', {
      isUnitCoded: jest.fn().mockReturnValue(false)
    } as never);
    fixture.componentRef.setInput('unitsData', {
      id: 1,
      name: 'Job',
      currentUnitIndex: 0,
      units: [
        {
          id: 1,
          name: 'UNIT_1',
          alias: 'UNIT_1',
          bookletId: 0,
          variableId: 'VAR1',
          bundleContext: {
            bundleId: 9,
            bundleName: 'Bundle',
            caseKey: 'case-1',
            caseOrderingMode: 'alternating',
            variables: [
              {
                responseId: 1,
                unitName: 'UNIT_1',
                variableId: 'VAR1',
                variableAnchor: 'VAR1',
                variablePage: '0',
                status: 'manual-open',
                code: null,
                score: null,
                source: 'manual'
              },
              {
                responseId: 2,
                unitName: 'UNIT_1',
                variableId: 'VAR2',
                variableAnchor: 'VAR2',
                variablePage: '0',
                status: 'auto-coded',
                code: 1,
                score: 1,
                source: 'auto'
              }
            ]
          }
        }
      ]
    });

    fixture.detectChanges();

    const chips = fixture.nativeElement.querySelectorAll('.bundle-variable-chip') as NodeListOf<HTMLButtonElement>;
    expect(chips).toHaveLength(2);
    expect(chips[0].classList.contains('active')).toBe(true);
    expect(chips[1].classList.contains('auto-coded')).toBe(true);
    expect(chips[1].disabled).toBe(true);
    expect(fixture.nativeElement.querySelector('.variable-trigger-btn')).toBeNull();
  });

  it.each([6, 9])('explains skipped variables without a progress counter in bundles of size %i', count => {
    fixture.componentRef.setInput('showProgress', true);
    fixture.componentRef.setInput('codingService', { isUnitCoded: jest.fn().mockReturnValue(false) } as never);
    const variables = Array.from({ length: count }, (_, i) => ({
      responseId: i + 1,
      unitName: 'UNIT',
      variableId: `V${i + 1}`,
      variableAnchor: `V${i + 1}`,
      variablePage: '0',
      status: ['manual-open', 'aggregated', 'empty', 'not-coded', 'manual-open', 'manual-coded'][i] ?? 'not-available',
      source: [0, 4, 5].includes(i) ? 'manual' : 'none',
      code: i === 5 ? 0 : null,
      score: null
    }));
    fixture.componentRef.setInput('unitsData', {
      id: 1,
      name: 'Job',
      currentUnitIndex: 0,
      units: [{
        id: 1,
        name: 'UNIT',
        alias: null,
        bookletId: 0,
        variableId: 'V1',
        variableBundleId: 9,
        bundleContext: {
          bundleId: 9, bundleName: 'Bundle', caseKey: 'P', caseOrderingMode: 'alternating', variables
        }
      }]
    });
    fixture.detectChanges();
    const items = component.bundleVariableNavigationItems;
    expect(items[0].tooltip).toBe('Diese Bündelvariable ist offen.');
    expect(items[1].tooltip).toContain('zusammengefasst');
    expect(items[2].tooltip).toContain('Antwort ist leer');
    expect(items[3].tooltip).toContain('nicht Teil des Kodierjobs');
    expect(items[4].tooltip).toContain('in dieser Ansicht nicht auswählbar');
    expect(items[5].tooltip).toContain('manuell kodiert');
    expect(items[5].tooltip).toContain('in dieser Ansicht nicht auswählbar');
    const emit = jest.spyOn(component.unitChanged, 'emit');
    const view = fixture.nativeElement as HTMLElement;
    view.querySelector<HTMLButtonElement>('.bundle-variable-dropdown-wrapper .variable-trigger-btn')?.click();
    fixture.detectChanges();
    const entries = view.querySelectorAll<HTMLElement>('.bundle-variable-chip, .bundle-variable-dropdown-wrapper .variable-panel-item');
    expect(entries).toHaveLength(count);
    ['aggregiert', 'leer', 'nicht im Job', 'gefiltert', 'gefiltert'].forEach((label, index) => {
      const entry = entries[index + 1];
      expect(entry.textContent).toContain(label);
      expect(entry.matches(':disabled, [aria-disabled="true"]')).toBe(true);
      expect((entry.closest<HTMLElement>('.bundle-chip-wrapper') ?? entry).tabIndex).toBe(0);
      expect(entry.querySelector('.bundle-variable-count, .variable-panel-bar-track, .variable-panel-count')).toBeNull();
      entry.click();
    });
    expect(emit).not.toHaveBeenCalled();
  });

  it('resolves bundle variables by response id across unit-name case variants', () => {
    const bundleContext = {
      bundleId: 9,
      bundleName: 'Bundle',
      caseKey: 'case-1',
      caseOrderingMode: 'alternating' as const,
      variables: [
        {
          responseId: 1,
          unitName: 'Unit_A',
          variableId: 'VAR1',
          variableAnchor: 'VAR1',
          variablePage: '0',
          status: 'manual-open' as const,
          code: null,
          score: null,
          source: 'manual' as const
        },
        {
          responseId: 2,
          unitName: 'unit_a',
          variableId: 'VAR2',
          variableAnchor: 'VAR2',
          variablePage: '0',
          status: 'manual-open' as const,
          code: null,
          score: null,
          source: 'manual' as const
        }
      ]
    };
    fixture.componentRef.setInput('unitsData', {
      id: 1,
      name: 'Job',
      currentUnitIndex: 0,
      units: [
        {
          id: 1,
          name: 'UNIT_A',
          alias: 'UNIT_A',
          bookletId: 0,
          variableId: 'VAR1',
          variableBundleId: 9,
          bundleContext
        },
        {
          id: 2,
          name: 'UNIT_A',
          alias: 'UNIT_A',
          bookletId: 0,
          variableId: 'VAR2',
          variableBundleId: 9,
          bundleContext
        }
      ]
    });

    const secondVariable = component.bundleVariableNavigationItems[1];

    expect(secondVariable.targetUnit?.id).toBe(2);
    expect(secondVariable.disabled).toBe(false);
  });

  it('keeps the navigation dropdown visible for bundle jobs and lists one entry per bundle', () => {
    fixture.componentRef.setInput('showProgress', true);
    fixture.componentRef.setInput('codingService', {
      isUnitCoded: jest.fn().mockReturnValue(false)
    } as never);
    const bundleContext = {
      bundleId: 9,
      bundleName: 'Bundle A',
      caseKey: 'case-1',
      caseOrderingMode: 'alternating' as const,
      variables: [
        {
          responseId: 1,
          unitName: 'UNIT_1',
          variableId: 'VAR1',
          variableAnchor: 'VAR1',
          variablePage: '0',
          status: 'manual-open' as const,
          code: null,
          score: null,
          source: 'manual' as const
        },
        {
          responseId: 2,
          unitName: 'UNIT_1',
          variableId: 'VAR2',
          variableAnchor: 'VAR2',
          variablePage: '0',
          status: 'manual-open' as const,
          code: null,
          score: null,
          source: 'manual' as const
        }
      ]
    };
    fixture.componentRef.setInput('unitsData', {
      id: 1,
      name: 'Job',
      currentUnitIndex: 0,
      units: [
        {
          id: 1,
          name: 'UNIT_1',
          alias: 'UNIT_1',
          bookletId: 0,
          variableId: 'VAR1',
          variableBundleId: 9,
          bundleContext
        },
        {
          id: 2,
          name: 'UNIT_1',
          alias: 'UNIT_1',
          bookletId: 0,
          variableId: 'VAR2',
          variableBundleId: 9,
          bundleContext
        },
        {
          id: 3,
          name: 'UNIT_2',
          alias: 'UNIT_2',
          bookletId: 0,
          variableId: 'VAR3'
        }
      ]
    });

    fixture.detectChanges();

    const trigger = fixture.nativeElement.querySelector('.variable-trigger-btn') as HTMLButtonElement;
    expect(trigger).toBeTruthy();
    expect(trigger.textContent).toContain('Bundle A');
    expect(fixture.nativeElement.querySelectorAll('.bundle-variable-chip')).toHaveLength(2);

    trigger.click();
    fixture.detectChanges();

    const panelItems = fixture.nativeElement.querySelectorAll('.variable-panel-item') as NodeListOf<HTMLElement>;
    expect(component.navigationItems.map(item => item.label)).toEqual(['Bundle A', 'UNIT_2 / VAR3']);
    expect(panelItems).toHaveLength(2);
    expect(panelItems[0].textContent).toContain('Bundle A');
    expect(panelItems[0].textContent).toContain(translateGerman('code-selector.variable-bundle'));
    expect(panelItems[1].textContent).toContain('UNIT_2 / VAR3');
  });

  it('renders continuous bundle variables up to eight as chips', () => {
    fixture.componentRef.setInput('showProgress', true);
    fixture.componentRef.setInput('codingService', {
      isUnitCoded: jest.fn().mockReturnValue(false)
    } as never);
    const variables = ['VAR1', 'VAR2', 'VAR3', 'VAR4', 'VAR5', 'VAR6', 'VAR7', 'VAR8'].map((variableId, index) => ({
      responseId: index + 1,
      unitName: 'UNIT_1',
      variableId,
      variableAnchor: variableId,
      variablePage: '0',
      status: 'manual-open' as const,
      code: null,
      score: null,
      source: 'manual' as const
    }));
    const bundleContext = {
      bundleId: 9,
      bundleName: 'Bundle A',
      caseKey: 'case-1',
      caseOrderingMode: 'continuous' as const,
      variables
    };
    fixture.componentRef.setInput('unitsData', {
      id: 1,
      name: 'Job',
      currentUnitIndex: 0,
      units: variables.map((variable, index) => ({
        id: index + 1,
        name: 'UNIT_1',
        alias: 'UNIT_1',
        bookletId: 0,
        variableId: variable.variableId,
        variableBundleId: 9,
        bundleContext
      }))
    });

    fixture.detectChanges();

    expect(component.shouldShowBundleVariableChips).toBe(true);
    expect(component.shouldShowBundleVariableDropdown).toBe(false);
    expect(fixture.nativeElement.querySelectorAll('.bundle-variable-chip')).toHaveLength(8);
    expect(fixture.nativeElement.querySelector('.bundle-variable-dropdown-wrapper .variable-trigger-btn')).toBeNull();
  });

  it('shows a bundle variable dropdown above eight variables', () => {
    fixture.componentRef.setInput('showProgress', true);
    fixture.componentRef.setInput('codingService', {
      isUnitCoded: jest.fn().mockReturnValue(false)
    } as never);
    const variables = ['VAR1', 'VAR2', 'VAR3', 'VAR4', 'VAR5', 'VAR6', 'VAR7', 'VAR8', 'VAR9'].map((variableId, index) => ({
      responseId: index + 1,
      unitName: 'UNIT_1',
      variableId,
      variableAnchor: variableId,
      variablePage: '0',
      status: 'manual-open' as const,
      code: null,
      score: null,
      source: 'manual' as const
    }));
    const bundleContext = {
      bundleId: 9,
      bundleName: 'Bundle A',
      caseKey: 'case-1',
      caseOrderingMode: 'continuous' as const,
      variables
    };
    fixture.componentRef.setInput('unitsData', {
      id: 1,
      name: 'Job',
      currentUnitIndex: 0,
      units: variables.map((variable, index) => ({
        id: index + 1,
        name: 'UNIT_1',
        alias: 'UNIT_1',
        bookletId: 0,
        variableId: variable.variableId,
        variableBundleId: 9,
        bundleContext
      }))
    });

    fixture.detectChanges();

    const trigger = fixture.nativeElement.querySelector(
      '.bundle-variable-dropdown-wrapper .variable-trigger-btn'
    ) as HTMLButtonElement;
    expect(component.navigationItems.map(item => item.label)).toEqual(['Bundle A']);
    expect(component.shouldShowBundleVariableChips).toBe(false);
    expect(component.shouldShowBundleVariableDropdown).toBe(true);
    expect(trigger).toBeTruthy();
    expect(trigger.textContent).toContain('UNIT_1 / VAR1');
    expect(fixture.nativeElement.querySelectorAll('.bundle-variable-chip')).toHaveLength(0);

    trigger.click();
    fixture.detectChanges();

    const panelItems = fixture.nativeElement.querySelectorAll(
      '.bundle-variable-dropdown-wrapper .variable-panel-item'
    ) as NodeListOf<HTMLElement>;
    expect(panelItems).toHaveLength(9);
    expect(document.activeElement).toBe(panelItems[0]);
    expect(panelItems[8].textContent).toContain('UNIT_1 / VAR9');

    const emitSpy = jest.spyOn(component.unitChanged, 'emit');
    component.selectBundleVariable('UNIT_1::VAR9', false);

    expect(emitSpy).toHaveBeenCalledWith(component.unitsData().units[8]);
  });

  it('keeps bundle variable navigation within the current bundle case', () => {
    fixture.componentRef.setInput('showProgress', true);
    fixture.componentRef.setInput('codingService', {
      isUnitCoded: jest.fn().mockReturnValue(false)
    } as never);
    const variables = ['VAR1', 'VAR2', 'VAR3', 'VAR4', 'VAR5'].map((variableId, index) => ({
      responseId: index + 1,
      unitName: 'UNIT_1',
      variableId,
      variableAnchor: variableId,
      variablePage: '0',
      status: 'manual-open' as const,
      code: null,
      score: null,
      source: 'manual' as const
    }));
    const firstCaseContext = {
      bundleId: 9,
      bundleName: 'Bundle A',
      caseKey: 'case-1',
      caseOrderingMode: 'continuous' as const,
      variables
    };
    const secondCaseContext = {
      ...firstCaseContext,
      caseKey: 'case-2',
      variables: variables.map((variable, index) => ({
        ...variable,
        responseId: index + 6
      }))
    };
    const createCaseUnits = (testPerson: string, bundleContext: typeof firstCaseContext, idOffset: number) => (
      bundleContext.variables.map((variable, index) => ({
        id: idOffset + index,
        name: 'UNIT_1',
        alias: 'UNIT_1',
        bookletId: 0,
        testPerson,
        variableId: variable.variableId,
        variableBundleId: 9,
        bundleContext
      }))
    );
    fixture.componentRef.setInput('unitsData', {
      id: 1,
      name: 'Job',
      currentUnitIndex: 5,
      units: [
        ...createCaseUnits('person-1@code@group@booklet', firstCaseContext, 1),
        ...createCaseUnits('person-2@code@group@booklet', secondCaseContext, 6)
      ]
    });

    const emitSpy = jest.spyOn(component.unitChanged, 'emit');

    component.selectBundleVariable('UNIT_1::VAR5', false);

    expect(emitSpy).toHaveBeenCalledWith(component.unitsData().units[9]);
    expect(emitSpy).not.toHaveBeenCalledWith(component.unitsData().units[4]);
  });

  it('navigates to the first uncoded unit of a selected bundle navigation item', () => {
    fixture.componentRef.setInput('codingService', {
      isUnitCoded: jest.fn((unit: { variableId?: string }) => unit.variableId === 'VAR1')
    } as never);
    fixture.componentRef.setInput('unitsData', {
      id: 1,
      name: 'Job',
      currentUnitIndex: 0,
      units: [
        {
          id: 1,
          name: 'UNIT_1',
          alias: 'UNIT_1',
          bookletId: 0,
          variableId: 'VAR1',
          variableBundleId: 9,
          bundleContext: {
            bundleId: 9,
            bundleName: 'Bundle A',
            caseKey: 'case-1',
            caseOrderingMode: 'continuous',
            variables: []
          }
        },
        {
          id: 2,
          name: 'UNIT_1',
          alias: 'UNIT_1',
          bookletId: 0,
          variableId: 'VAR2',
          variableBundleId: 9
        },
        {
          id: 3,
          name: 'UNIT_2',
          alias: 'UNIT_2',
          bookletId: 0,
          variableId: 'VAR3'
        }
      ]
    });
    const emitSpy = jest.spyOn(component.unitChanged, 'emit');

    component.jumpToNavigationItem('bundle:9');

    expect(emitSpy).toHaveBeenCalledWith(component.unitsData().units[1]);
  });
  it('memoizes navigation lists while reacting to new units and translations', () => {
    fixture.componentRef.setInput('unitsData', {
      id: 1,
      name: 'Job',
      currentUnitIndex: 0,
      units: [{
        id: 1, name: 'UNIT', alias: null, bookletId: 0, variableId: 'V1', variableBundleId: 9
      }]
    });
    const first = component.navigationItems;
    const variables = component.availableVariables;
    expect(component.navigationItems).toBe(first);
    expect(component.availableVariables).toBe(variables);
    fixture.componentRef.setInput('coderNotes', 'unrelated view state');
    expect(component.navigationItems).toBe(first);
    const translate = TestBed.inject(TranslateService);
    translate.setTranslation('de', { 'code-selector': { 'variable-bundle': 'Variablenbündel' } }, true);
    translate.use('de');
    expect(component.navigationItems[0].label).toBe('Variablenbündel 9');
    fixture.componentRef.setInput('unitsData', {
      id: 2,
      name: 'Other job',
      currentUnitIndex: 0,
      units: [{
        id: 2, name: 'OTHER', alias: null, bookletId: 0, variableId: 'V2'
      }]
    });
    expect(component.navigationItems[0].label).toBe('OTHER / V2');
    expect(component.availableVariables[0].variableId).toBe('V2');
  });

  it('tracks a cleared code for the current person even when another person has a code', () => {
    const units = [1, 2].map(id => ({
      id,
      name: 'UNIT',
      alias: null,
      bookletId: 0,
      variableId: 'V1',
      variableBundleId: 9,
      testPerson: `person${id}`,
      bundleContext: {
        bundleId: 9,
        bundleName: 'Bundle',
        caseKey: `case${id}`,
        caseOrderingMode: 'continuous',
        variables: [{
          responseId: id,
          unitName: 'UNIT',
          variableId: 'V1',
          variableAnchor: 'V1',
          variablePage: '0',
          status: 'manual-coded',
          code: 0,
          score: 0,
          source: 'manual'
        }]
      }
    }));
    const data = {
      id: 1, name: 'Job', currentUnitIndex: 0, units
    };
    fixture.componentRef.setInput('unitsData', data);
    expect(component.bundleVariableNavigationItems[0].status).toBe('manual-coded');
    fixture.componentRef.setInput('codingService', { isUnitCoded: (unit: { id: number }) => unit.id === 2 });
    expect(component.bundleVariableNavigationItems[0]).toMatchObject({
      status: 'manual-open', progress: { coded: 1, total: 2 }
    });
    fixture.componentRef.setInput('unitsData', { ...data, currentUnitIndex: 1 });
    expect(component.bundleVariableNavigationItems[0]).toMatchObject({
      status: 'manual-coded', progress: { coded: 1, total: 2 }
    });
  });

  it('keeps cached bundle navigation current after progress and disabled-state changes', () => {
    const coded = signal(false);
    fixture.componentRef.setInput('codingService', { isUnitCoded: () => coded() });
    fixture.componentRef.setInput('unitsData', {
      id: 1,
      name: 'Job',
      currentUnitIndex: 0,
      units: [{
        id: 1,
        name: 'UNIT',
        alias: null,
        bookletId: 0,
        variableId: 'V1',
        variableBundleId: 9,
        bundleContext: {
          bundleId: 9,
          bundleName: 'Bundle',
          caseKey: 'case',
          caseOrderingMode: 'continuous',
          variables: [{
            responseId: 1,
            unitName: 'UNIT',
            variableId: 'V1',
            variableAnchor: '',
            variablePage: '0',
            status: 'manual-open',
            code: null,
            score: null,
            source: 'manual'
          }]
        }
      }]
    });
    const initial = component.bundleVariableNavigationItems;
    expect(initial[0].progress).toEqual({ coded: 0, total: 1, percentage: 0 });
    expect(component.bundleVariableNavigationItems).toBe(initial);
    const translate = TestBed.inject(TranslateService);
    translate.setTranslation('de', { 'code-selector': { 'bundle-open-tooltip': 'Offene Variable' } }, true);
    translate.use('de');
    expect(component.bundleVariableNavigationItems[0].tooltip).toBe('Offene Variable');
    coded.set(true);
    expect(component.bundleVariableNavigationItems[0]).toMatchObject({
      status: 'manual-coded',
      tooltip: 'Diese Bündelvariable ist manuell kodiert.',
      progress: { coded: 1, total: 1, percentage: 100 }
    });
    coded.set(false);
    expect(component.bundleVariableNavigationItems[0]).toMatchObject({
      status: 'manual-open', tooltip: 'Offene Variable', disabled: false
    });
    fixture.componentRef.setInput('isNavigationDisabled', true);
    expect(component.bundleVariableNavigationItems[0].disabled).toBe(true);
  });
});
