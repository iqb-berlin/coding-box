import type { VariableCoverageOverviewDto } from '../../api-dto/coding/coding-coverage.dto';

const variables = [
  { unitName: 'UNIT_A', variableId: 'VAR_1' },
  { unitName: 'UNIT_A', variableId: 'VAR_2' },
  { unitName: 'UNIT_B', variableId: 'VAR_1' }
].map(variable => ({
  ...variable, responseCount: 10, availableCases: 10, uniqueCasesAfterAggregation: 10,
  deriveErrorResponseCount: 0, casesInJobs: 0, isDerived: false
}));
const coders = [{ userId: 11, username: 'Coder A' }, { userId: 12, username: 'Coder B' }];
const training = { id: 7, workspace_id: 5, label: 'Reference training', assigned_coders: [11], jobsCount: 1 };
const definition = {
  id: 99, name: 'Browser definition', status: 'approved', createdJobsCount: 0,
  assigned_coders: [11, 12], assigned_variables: [variables[0]], assigned_variable_bundles: []
};
const preview = {
  selectedVariables: [variables[0]], selectedVariableBundles: [],
  selectedCoders: [{ id: 11, name: 'Coder A' }, { id: 12, name: 'Coder B' }],
  distribution: { 'UNIT_A::VAR_1': { 'Coder A': 5, 'Coder B': 5 } },
  distributionByCoderId: { 'UNIT_A::VAR_1': { '11': 5, '12': 5 } },
  doubleCodingInfo: {}, warnings: []
};

describe('Zoneless manual preparation workflows', () => {
  let unexpectedRequests: string[];
  let releases: Array<() => void>;

  beforeEach(() => {
    unexpectedRequests = [];
    releases = [];
    cy.viewport(1400, 1000);
    cy.intercept('**/api/**', request => {
      unexpectedRequests.push(`${request.method} ${request.url}`);
      request.reply({ statusCode: 501, body: { message: 'Missing test fixture' } });
    });
  });

  afterEach(() => {
    releases.splice(0).forEach(release => release());
    cy.task('deferred:reset');
    cy.window().should('not.have.property', 'Zone');
    cy.then(() => { expect(unexpectedRequests, 'explicit API fixtures').to.deep.equal([]); });
  });

  function gate(): { wait: Promise<void>; release: () => void } {
    let release!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    releases.push(release);
    return { wait, release };
  }

  function setup(isAdmin = true, accessLevel = 3, workspaceName?: string): void {
    cy.mockKeycloakAuthentication('e2e-user', isAdmin ? ['admin'] : []);
    cy.stubWorkspace({ workspaceId: 5, isAdmin, accessLevel, workspaceName });
    cy.intercept('GET', '**/api/workspace/5/settings/*', { body: { value: '{"enabled":false}' } });
    cy.intercept('GET', '**/api/admin/workspace/5/coding/reset-version/active', { body: { hasActiveJob: false } });
    cy.intercept('GET', '**/api/admin/workspace/5/coding/readiness?*', { body: null });
    cy.intercept('GET', '**/api/admin/workspace/5/coding/statistics?*', { body: { totalResponses: 0, statusCounts: {} } });
    cy.intercept('GET', '**/api/admin/workspace/5/coding/aggregation-settings', { body: { flags: [], threshold: 2 } });
    cy.intercept('GET', '**/api/admin/workspace/5/missings-profiles/IQB-Standard', { body: null });
    cy.intercept('GET', '**/api/admin/workspace/5/coders', { delay: 300, body: { data: coders, total: 2 } });
    cy.intercept('GET', '**/api/admin/workspace/5/coding/incomplete-variables?*', { delay: 300, body: variables }).as('variables');
    cy.intercept('GET', '**/api/admin/workspace/5/variable-bundle?*', { delay: 300, body: [] });
    cy.intercept('GET', '**/api/admin/workspace/5/coding/coder-trainings', { body: [] });
    cy.intercept('GET', '**/api/admin/workspace/5/coding/job-definitions', { delay: 300, body: [definition] });
    cy.intercept('POST', '**/api/admin/workspace/5/coding/coder-training-packages', { body: [] });
    cy.intercept('GET', '**/api/admin/workspace/5/coding/progress-overview', { body: null });
    cy.intercept('GET', '**/api/admin/workspace/5/coding/variable-coverage-overview', { body: null });
    cy.intercept('GET', '**/api/admin/workspace/5/coding/case-coverage-overview', { body: null });
    cy.intercept('GET', '**/api/admin/workspace/5/coding/cohens-kappa/workspace-summary?*', { body: null });
    cy.intercept('GET', '**/api/admin/workspace/5/coding/incomplete-variables/scope-summary?*', { body: null });
    cy.intercept('GET', '**/api/admin/workspace/5/coding/incomplete-variables/code-availability?*', {
      body: { checkedVariables: 3, warningCount: 0, warnings: [] }
    });
    cy.intercept('GET', '**/api/admin/workspace/5/coding/response-analysis?*', { body: {
      emptyResponses: { total: 0, totalUncoded: 0, items: [] },
      duplicateValues: { total: 0, totalResponses: 0, groups: [], isAggregationApplied: false },
      aggregationSummary: { duplicateGroups: 0, duplicateResponses: 0, collapsedCases: 0, rawCases: 30,
        effectiveCases: 30, threshold: 2, aggregationActive: false },
      matchingFlags: [], analysisTimestamp: '2026-10-03T10:00:00Z'
    } }).as('preparationAnalysis');
    cy.intercept('GET', '**/api/admin/workspace/5/coding/double-coded-review?*', {
      body: { data: [], total: 0, page: 1, limit: 1 }
    });
    cy.intercept('GET', '**/api/admin/workspace/5/coding/applied-results-overview', { body: null });
  }

  function openManual(options: { reducedMotion?: boolean } = {}): void {
    cy.visit('/', {
      onBeforeLoad(window) {
        if (!options.reducedMotion) return;
        // Material reads this before opening its first dialog. Avoid depending on
        // requestAnimationFrame delivery when verifying workspace ownership.
        const reducedMotion = window.matchMedia('(prefers-reduced-motion)');
        Object.defineProperty(reducedMotion, 'matches', { value: true });
        cy.stub(window, 'matchMedia').callThrough()
          .withArgs('(prefers-reduced-motion)').returns(reducedMotion);
      }
    });
    cy.wait('@authData');
    cy.get('coding-box-home').should('be.visible');
    cy.window().then(win => { win.location.hash = '/workspace-admin/5/coding/manual'; });
    cy.get('coding-box-coding-management-manual > .coding-container')
      .then(manual => settleFiniteAncestorAnimations(manual[0]))
      .should('be.visible');
  }

  function openTraining(options: { holdEntrance?: boolean } = {}): void {
    cy.contains('.manual-coding-tabs [role="tab"]', 'Schulung').click();
    cy.contains('#manual-support button', 'Kodierschulung erstellen').click();
    cy.get('coding-box-coder-training').as('training').then(training => {
      if (options.holdEntrance) {
        for (const selector of ['.coding-container', '.coder-training-overlay', '.coder-training-modal']) {
          const ancestor = training[0].closest(selector)!;
          const held = ancestor.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300 });
          held.pause();
          held.currentTime = 0;
          expect(ancestor.ownerDocument.defaultView!.getComputedStyle(ancestor).opacity,
            `${selector} entrance was held at its invisible first frame`).to.equal('0');
        }
      }
      settleFiniteAncestorAnimations(training[0]);
    });
  }

  it('keeps import reachable below wrapped tabs and a system notice in landscape', () => {
    cy.viewport(568, 320);
    setup(true, 3, 'Vergleichsarbeiten Mathematik und Deutsch – Jahrgang 3 – Schuljahr 2025/26');
    cy.intercept('GET', '**/api/system-notifications/active', { body: [{
      id: 1, type: 'maintenance', severity: 'critical', title: 'Wartungsfenster',
      message: 'Auswertung wird aktuell neu berechnet. Die Eingabe von Kodierungen ist weiterhin möglich.',
      dismissible: false, updatedAt: '2026-12-01T10:00:00Z'
    }] });
    openManual();
    cy.get('.notification-list').should('be.visible');
    cy.get('.manual-coding-tabs [role="tab"]').should('have.length', 5);
    cy.contains('.header-actions button', 'Kodierungen importieren')
      .then(button => button[0].scrollIntoView({ block: 'center' }));
    cy.contains('.header-actions button', 'Kodierungen importieren').should(([button]) => {
      const rect = button.getBoundingClientRect();
      const hit = button.ownerDocument.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      expect(button.contains(hit), 'import button receives pointer events').to.equal(true);
    });
  });

  it('keeps keyboard focus below wrapped tabs with a long system notice', () => {
    cy.viewport(320, 660);
    setup(true, 3, 'Vergleichsarbeiten Mathematik und Deutsch – Jahrgang 3 – Schuljahr 2025/26');
    cy.intercept('GET', '**/api/system-notifications/active', { body: [{
      id: 1, type: 'maintenance', severity: 'critical', title: 'Wartungsfenster',
      message: 'Auswertung wird aktuell neu berechnet. Die Eingabe von Kodierungen ist weiterhin möglich. '.repeat(4),
      dismissible: false, updatedAt: '2026-12-01T10:00:00Z'
    }] });
    openManual();
    cy.get('.notification-list').should('be.visible');
    cy.get('.threshold-control input').should('be.enabled');
    cy.document().then(doc => doc.fonts.ready);
    const checkFocus = (selector: string) => cy.focused().should(([control]) => {
      expect(control.matches(selector), selector).to.equal(true);
      const rect = control.getBoundingClientRect();
      const hit = control.ownerDocument.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      expect(control.contains(hit), 'focused control is not covered').to.equal(true);
    });
    cy.get('.manual-coding-tabs [role=tab][aria-selected=true]').focus();
    cy.press(Cypress.Keyboard.Keys.TAB);
    checkFocus('.header-actions button').should('contain.text', 'Kodierungen importieren');
    cy.press(Cypress.Keyboard.Keys.TAB);
    cy.focused().should('contain.text', 'Aktualisieren');
    cy.press(Cypress.Keyboard.Keys.TAB);
    checkFocus('.threshold-control input');
  });

  it('shows the full duplicate count with five occurrence previews', () => {
    setup();
    let started = false;
    cy.intercept('POST', '**/api/admin/workspace/5/coding/response-analysis', request => {
      started = true;
      request.reply({ statusCode: 201 });
    }).as('startDuplicateAnalysis');
    cy.intercept('GET', '**/api/admin/workspace/5/coding/response-analysis?*', request => {
      expect(request.query.occurrencesLimit).to.equal('5');
      if (!started) {
        request.reply({ body: {
          needsCalculation: true,
          isCalculating: false,
          emptyResponses: { total: 0, totalUncoded: 0, items: [] },
          duplicateValues: { total: 0, totalResponses: 0, isAggregationApplied: false, groups: [] },
          aggregationSummary: {
            duplicateGroups: 0, duplicateResponses: 0, rawCases: 0,
            collapsedCases: 0, effectiveCases: 0, threshold: 2, aggregationActive: true
          },
          matchingFlags: []
        } });
        return;
      }
      request.reply({ body: {
        emptyResponses: { total: 0, totalUncoded: 0, items: [] },
        duplicateValues: {
          total: 1,
          totalResponses: 100000,
          isAggregationApplied: false,
          groups: [{
            unitName: 'UNIT_A',
            variableId: 'VAR_1',
            normalizedValue: 'antwort',
            occurrenceCount: 100000,
            occurrences: Array.from({ length: 5 }, (_, index) => ({
              responseId: index + 1, personLogin: `person-${index + 1}`, bookletName: 'TESTHEFT'
            }))
          }]
        },
        aggregationSummary: {
          duplicateGroups: 1, duplicateResponses: 100000, rawCases: 100000,
          collapsedCases: 99999, effectiveCases: 1, threshold: 2, aggregationActive: true
        },
        matchingFlags: [],
        analysisTimestamp: '2026-11-23T10:00:00Z'
      } });
    }).as('duplicatePreview');
    openManual();
    cy.contains('.manual-coding-tabs [role="tab"]', 'Vorbereitung').click();
    cy.contains('.response-analysis-section button', 'Analyse starten').should('be.visible');
    cy.get('.aggregation-impact').should('not.exist');
    cy.get('.analysis-stale-note').should('not.exist');
    cy.contains('.response-analysis-section button', 'Analyse starten').click();
    cy.wait(['@startDuplicateAnalysis', '@duplicatePreview']);
    cy.get('button[aria-controls="duplicate-values-details"]').click();
    cy.get('#duplicate-values-details .occurrence-count').should('contain.text', '(100000x)');
    cy.get('#duplicate-values-details .occurrence-list li:not(.more-occurrences)').should('have.length', 5);
    cy.get('#duplicate-values-details .more-occurrences').should('contain.text', '+99995');
  });

  it('keeps extracted view styles scoped and preserves the job-definition notice styling', () => {
    setup();
    openManual();
    cy.get('coding-box-manual-coding-preparation-view .aggregation-config').should('be.visible');
    cy.get('.variable-bundle-container .manual-section-title').should('have.css', 'color', 'rgb(0, 96, 100)');
    cy.get('coding-box-manual-coding-preparation-view .aggregation-config .subsection-title')
      .should('have.css', 'color', 'rgb(0, 96, 100)');
    cy.contains('.manual-coding-tabs [role="tab"]', 'Planung').click();
    cy.contains('#manual-planning button', 'Aktualisieren').click();
    cy.get('coding-box-coding-job-definitions .info-button').click();
    cy.get('coding-box-coding-job-definitions .info-alert')
      .should('be.visible').and('have.css', 'background-color', 'rgb(252, 228, 236)');
  });

  function settleFiniteAncestorAnimations(element: HTMLElement): void {
    // Electron can stall entrance motion on the workspace, modal and Material menu.
    // Settle only finite animations along this ancestor chain; loading indicators keep running.
    for (let ancestor: HTMLElement | null = element; ancestor; ancestor = ancestor.parentElement) {
      ancestor.getAnimations().forEach(animation => {
        const endTime = animation.effect?.getComputedTiming().endTime;
        if (typeof endTime === 'number' && Number.isFinite(endTime)) animation.finish();
      });
    }
  }

  it('offers a retry instead of displaying zero coverage after a failed planning request', () => {
    setup();
    const coverageUrl = '**/api/admin/workspace/5/coding/variable-coverage-overview';
    const recoveredCoverage = {
      totalVariables: 3,
      statusTotalVariables: 3,
      coveredVariables: 2,
      coveredByDraft: 1,
      coveredByPendingReview: 0,
      coveredByApproved: 1,
      conflictedVariables: 0,
      missingVariables: 1,
      partiallyAbgedeckteVariablen: 0,
      fullyAbgedeckteVariablen: 0,
      coveragePercentage: 66.67,
      variableCaseCounts: variables.map(({ unitName, variableId, responseCount }) => ({
        unitName, variableId, caseCount: responseCount
      })),
      coverageByStatus: {
        draft: ['UNIT_A:VAR_2'], pending_review: [], approved: ['UNIT_A:VAR_1'], conflicted: []
      },
      coveredSourceVariableCount: 0,
      coveredSourceResponseCount: 0
    } satisfies VariableCoverageOverviewDto;
    cy.intercept('GET', coverageUrl, { body: recoveredCoverage }).as('recoveredCoverage');
    cy.intercept({ method: 'GET', url: coverageUrl, times: 1 }, { statusCode: 503, body: {} }).as('failedCoverage');
    cy.intercept('GET', '**/api/wsg-admin/workspace/5/coding-job?*', {
      body: { data: [], total: 0, page: 1, limit: 50 }
    });

    openManual();
    cy.contains('.manual-coding-tabs [role="tab"]', 'Planung').click();
    cy.contains('#manual-planning button', 'Aktualisieren').click();
    cy.wait('@failedCoverage');
    const message = 'Abdeckung konnte nicht geladen werden';
    cy.contains('.planning-status-banner', message).should('be.visible');
    cy.get('.planning-overview-grid').should('not.exist');
    cy.window().then(win => { cy.spy(win.console, 'error').as('retryErrors'); });
    cy.contains('.planning-next-step button', 'Aktualisieren').click();
    cy.wait('@recoveredCoverage');
    cy.get('.planning-status-banner').should('not.contain.text', message);
    cy.contains('.planning-overview-grid .overview-metric', 'Variablenabdeckung').should('contain.text', '67%');
    cy.get('#manual-variable-coverage .coverage-fill').should('have.attr', 'style').and('include', '66.67%');
    cy.get('@retryErrors').should('not.have.been.called');
  });

  it('loads planning on request and restores its warnings only in the same workspace', () => {
    setup();
    stubNextWorkspace();
    cy.intercept('GET', '**/api/admin/workspace/5/coding/progress-overview', {
      body: {
        totalCasesToCode: 30, completedCases: 7, completionPercentage: 23,
        rawTotalCasesToCode: 30, rawCompletedCases: 7, rawCompletionPercentage: 23,
        aggregationActive: false, aggregationThreshold: null, aggregatedDuplicateCases: 0
      }
    }).as('planningProgress');
    cy.intercept('GET', '**/api/admin/workspace/5/coding/applied-results-overview', {
      body: {
        totalIncompleteResponses: 30, appliedResponses: 0, remainingResponses: 30, completionPercentage: 0,
        rawTotalIncompleteResponses: 30, rawAppliedResponses: 0, rawCompletionPercentage: 0,
        aggregationActive: false, aggregationThreshold: null, aggregatedDuplicateCases: 0
      }
    }).as('appliedResults');
    cy.intercept('GET', '**/api/admin/workspace/5/coding/freshness', {
      body: {
        workspaceId: 5, currentRevision: 10,
        items: [{ version: 'v2', state: 'MANUAL_REVIEW_REQUIRED', unitCount: 17, affectedResponseCount: 901 }]
      }
    }).as('planningFreshness');
    cy.intercept('GET', '**/api/wsg-admin/workspace/5/coding-job?*', {
      body: { data: [], total: 0, page: 1, limit: 50 }
    });

    const planningTab = '.manual-coding-tabs [role="tab"]';
    const refresh = '#manual-planning button[aria-label="Planungsdaten aktualisieren"]';
    const openCases = '.planning-overview-grid .overview-metric:first-child .metric-value';
    openManual();
    cy.contains(planningTab, 'Planung').click();
    cy.get(refresh).should('be.enabled');
    cy.get('.planning-overview-grid').should('not.exist');
    cy.get('@planningProgress.all').should('have.length', 0);
    cy.get(refresh).click();
    cy.wait(['@planningProgress', '@appliedResults', '@planningFreshness', '@preparationAnalysis']);
    cy.get(openCases).should('have.text', '23');
    cy.get(refresh).should('be.enabled');

    cy.window().then(win => { win.location.hash = ''; });
    cy.get('coding-box-home').should('be.visible');
    cy.window().then(win => { win.location.hash = '/workspace-admin/5/coding/manual'; });
    cy.contains(planningTab, 'Planung').click();
    cy.get(openCases).should('be.visible').and('have.text', '23');
    cy.get('@planningProgress.all').should('have.length', 1);
    cy.get('@preparationAnalysis.all').should('have.length', 1);
    cy.get('.manual-freshness-banner').should('contain.text', '901');

    cy.window().then(win => { win.location.hash = '/workspace-admin/6/coding/manual'; });
    cy.wait('@newWorkspace');
    cy.get(refresh).should('be.enabled');
    cy.get('.manual-freshness-banner').should('not.exist');
  });

  function closeTraining(): void {
    cy.get('@training').find<HTMLButtonElement>('.close-button')
      .should('be.visible')
      .should(buttons => {
        const button = buttons[0];
        const { left, top, width, height } = button.getBoundingClientRect();
        const target = button.ownerDocument.elementFromPoint(left + width / 2, top + height / 2);
        expect(button.contains(target), 'close button is reachable at its center').to.equal(true);
      })
      // The fixed modal is already in view; scrolling its ancestors moves the background.
      .click({ scrollBehavior: false });
  }

  function selectTrainingInputs(): void {
    cy.get('@training').find('[formControlName="trainingLabel"]').type('Browser training');
    cy.get('@training').contains('.coder-item', 'Coder A').click();
    cy.get('@training').find('.variable-multiselect-field mat-select').click();
    cy.contains('mat-option', 'UNIT_A - VAR_1').click();
    cy.get('mat-select').filter('[aria-expanded="true"]').type('{esc}');
    cy.get('@training').find('.start-training-button').should('be.enabled');
  }

  it('can dismiss the training editor while its deferred JavaScript download is pending', () => {
    setup();
    openManual();
    cy.contains('.manual-coding-tabs [role="tab"]', 'Schulung').click();
    const download = gate();
    cy.intercept('GET', '**/chunk-*.js', request => download.wait.then(() => { request.continue(); }))
      .as('trainingChunk');
    cy.contains('#manual-support button', 'Kodierschulung erstellen').click();
    cy.get('.coder-training-modal [role="status"]').should('contain.text', 'Ansicht wird geladen');
    cy.focused().should('match', '.coder-training-modal[role="dialog"][aria-modal="true"]');
    cy.get('.coder-training-modal').then(modal => settleFiniteAncestorAnimations(modal[0]));
    cy.contains('.coder-training-modal button', 'Schließen').click({ scrollBehavior: false });
    cy.get('.coder-training-overlay').should('not.exist');
    cy.focused().should('contain.text', 'Kodierschulung erstellen');
    cy.then(() => download.release());
    cy.wait('@trainingChunk');
    cy.get('coding-box-coder-training').should('not.exist');
  });

  it('can dismiss the training editor when its deferred JavaScript download fails', () => {
    setup();
    openManual();
    cy.contains('.manual-coding-tabs [role="tab"]', 'Schulung').click();
    cy.intercept('GET', '**/chunk-*.js', {
      statusCode: 503, body: 'Deferred download unavailable'
    }).as('trainingChunk');
    cy.contains('#manual-support button', 'Kodierschulung erstellen').click();
    cy.wait('@trainingChunk');
    cy.get('.coder-training-modal [role="alert"]').should('contain.text', 'Die Ansicht konnte nicht geladen werden.');
    cy.get('coding-box-coder-training').should('not.exist');
    cy.get('.coder-training-modal').then(modal => settleFiniteAncestorAnimations(modal[0]));
    cy.contains('.coder-training-modal button', 'Schließen').click({ scrollBehavior: false });
    cy.get('.coder-training-overlay').should('not.exist');
  });

  it('keeps the latest variable filter and scope after earlier responses arrive last', () => {
    setup();
    const old = gate();
    let oldRequests = 0;
    let oldReplies = 0;
    cy.intercept('GET', '**/api/admin/workspace/5/coding/missings-profiles', { body: [{ id: 1, label: 'IQB-Standard' }] });
    cy.intercept('GET', '**/api/admin/workspace/5/coding/job-definitions?includePlannedUsage=true', { body: [] });
    cy.intercept('GET', '**/api/admin/workspace/5/coding/incomplete-variables?*', async request => {
      const unitName = String(request.query.unitName || '');
      if (unitName === 'UNIT_A') {
        oldRequests += 1;
        await old.wait;
        request.reply({ body: variables.filter(variable => variable.unitName === unitName) });
        oldReplies += 1;
      } else {
        if (unitName === 'UNIT_B') request.alias = 'filteredVariables';
        request.reply({ body: unitName ? variables.filter(variable => variable.unitName === unitName) : variables });
      }
    });
    cy.intercept('GET', '**/api/admin/workspace/5/coding/incomplete-variables/scope-summary?*', async request => {
      const unitName = String(request.query.unitName || '');
      if (unitName === 'UNIT_A') {
        oldRequests += 1;
        await old.wait;
      }
      if (unitName === 'UNIT_B') request.alias = 'filteredScope';
      request.reply({ body: {
        manualVariableCount: 1, manualResponseCount: 10, coveredSourceVariableCount: 1,
        coveredSourceResponseCount: unitName === 'UNIT_A' ? 99 : 7, coveredSourceVariables: []
      } });
      if (unitName === 'UNIT_A') oldReplies += 1;
    });
    openManual();
    cy.contains('.manual-coding-tabs [role="tab"]', 'Planung').click();
    cy.contains('#manual-planning button', 'Aktualisieren').click();
    cy.get('coding-box-coding-job-definitions .header-actions button[mat-raised-button]').click();
    cy.get('coding-box-coding-job-definition-dialog').as('definitionDialog');
    cy.get('@definitionDialog').contains('[role="tab"]', 'Einzelne Variablen').click();
    cy.get('@definitionDialog').find('input[placeholder="Filter nach Aufgaben-ID"]').type('UNIT_A');
    cy.get('@definitionDialog').contains('button', 'Filter anwenden').click();
    cy.wrap(null).should(() => { expect(oldRequests).to.equal(2); });
    cy.get('@definitionDialog').find('input[placeholder="Filter nach Aufgaben-ID"]').clear().type('UNIT_B');
    cy.get('@definitionDialog').contains('button', 'Filter anwenden').click();
    cy.wait('@filteredVariables');
    cy.wait('@filteredScope');
    cy.get('@definitionDialog').find('.variable-card').should('have.length', 1).and('contain.text', 'UNIT_B_VAR_1');
    cy.get('@definitionDialog').find('.manual-scope-note').should('contain.text', '7');
    cy.then(() => old.release());
    cy.wrap(null).should(() => { expect(oldReplies).to.equal(2); });
    cy.get('@definitionDialog').find('.variable-card').should('have.length', 1).and('contain.text', 'UNIT_B_VAR_1');
    cy.get('@definitionDialog').find('.manual-scope-note').should('contain.text', '7').and('not.contain.text', '99');
  });

  it('updates the workload estimate from variable selection, case limit and duration without losing the form', () => {
    setup();
    cy.intercept('GET', '**/api/admin/workspace/5/coding/missings-profiles', { body: [{ id: 1, label: 'IQB-Standard' }] });
    cy.intercept('GET', '**/api/admin/workspace/5/coding/job-definitions?includePlannedUsage=true', { body: [] });
    openManual();
    cy.contains('.manual-coding-tabs [role="tab"]', 'Planung').click();
    cy.contains('#manual-planning button', 'Aktualisieren').click();
    cy.get('coding-box-coding-job-definitions .header-actions button[mat-raised-button]').click();
    cy.get('coding-box-coding-job-definition-dialog').as('definitionDialog');
    cy.get('@definitionDialog').find('[formControlName="name"]').type('Workload draft');
    cy.get('@definitionDialog').find('[formControlName="durationSeconds"]').type('{selectall}30');
    cy.get('@definitionDialog').contains('[role="tab"]', 'Einzelne Variablen').click();
    cy.get('@definitionDialog').contains('.variable-card', 'UNIT_A_VAR_2').click();
    cy.get('@definitionDialog').contains('.count-item', 'Für neue Jobs verfügbar:').find('.count-value').should('have.text', '10');
    cy.get('@definitionDialog').contains('.count-item', 'Geschätzte Zeit:').find('.count-value').should('have.text', '5:00');
    cy.get('@definitionDialog').find('[formControlName="maxCodingCases"]').type('4');
    cy.get('@definitionDialog').contains('.count-item', 'Für neue Jobs verfügbar:').find('.count-value').should('have.text', '4');
    cy.get('@definitionDialog').contains('.count-item', 'Geschätzte Zeit:').find('.count-value').should('have.text', '2:00');
    cy.get('@definitionDialog').find('[formControlName="name"]').should('have.value', 'Workload draft');
  });

  it('keeps a coder selected while changing capacity and saves the same preview context', () => {
    setup();
    cy.intercept('GET', '**/api/admin/workspace/5/coding/missings-profiles', { body: [{ id: 1, label: 'IQB-Standard' }] });
    cy.intercept('GET', '**/api/admin/workspace/5/coding/job-definitions?includePlannedUsage=true', { body: [] });
    cy.intercept('POST', '**/api/admin/workspace/5/coding/calculate-distribution', {
      delay: 150,
      body: {
        distribution: {}, aggregationInfo: {}, matchingFlags: [], warnings: [], tasksPerCoder: { 11: 8 },
        doubleCodingInfo: {
          'UNIT_A::VAR_2': {
            totalCases: 8, distinctCases: 8, doubleCodedCases: 0,
            singleCodedCasesAssigned: 8, codingTasksTotal: 8, doubleCodedCasesPerCoder: {}
          }
        }
      }
    }).as('capacityPreview');
    cy.intercept('POST', '**/api/admin/workspace/5/coding/job-definitions', request => {
      request.reply({ body: { ...request.body, id: 101 } });
    }).as('saveCapacityDefinition');
    openManual();
    cy.contains('.manual-coding-tabs [role="tab"]', 'Planung').click();
    cy.contains('#manual-planning button', 'Aktualisieren').click();
    cy.get('coding-box-coding-job-definitions .header-actions button[mat-raised-button]').click();
    cy.get('coding-box-coding-job-definition-dialog').as('definitionDialog');
    cy.get('@definitionDialog').find('[formControlName="name"]').type('Capacity workflow');
    cy.get('@definitionDialog').find('[formControlName="durationSeconds"]').type('{selectall}30');
    cy.get('@definitionDialog').contains('[role="tab"]', 'Einzelne Variablen').click();
    cy.get('@definitionDialog').contains('.variable-card', 'UNIT_A_VAR_2').click();
    cy.get('@definitionDialog').contains('[role="tab"]', 'Kodierer').click();
    cy.get('@definitionDialog').contains('.coder-card', 'Coder A').click();
    let seed: string;
    cy.wait('@capacityPreview').then(({ request }) => {
      expect(request.body.selectedCoders).to.deep.equal([{ id: 11, name: 'Coder A', username: 'Coder A', capacityPercent: 100 }]);
      seed = request.body.distributionSeed;
      expect(seed).to.match(/^job-definition:5:/);
    });
    cy.get('@definitionDialog').contains('.count-item', 'Für neue Jobs verfügbar:').find('.count-value').should('have.text', '8');
    cy.get('@definitionDialog').contains('.coder-card', 'Coder A').find('input[type="number"]').type('{selectall}150').blur();
    cy.wait('@capacityPreview').then(({ request }) => {
      expect(request.body.selectedCoders[0].capacityPercent).to.equal(150);
      expect(request.body.distributionSeed).to.equal(seed);
    });
    cy.get('@definitionDialog').find('.coder-card.selected').should('have.length', 1);
    cy.get('@definitionDialog').contains('.coder-card', 'Coder A').find('input[type="number"]').should('have.value', '150');
    cy.get('@definitionDialog').contains('.count-item', 'Geschätzte Zeit:').find('.count-value').should('have.text', '4:00');
    cy.get('@definitionDialog').contains('button', 'Definition erstellen').click();
    cy.wait('@saveCapacityDefinition').then(({ request }) => {
      expect(request.body.name).to.equal('Capacity workflow');
      expect(request.body.assignedCoders).to.deep.equal([11]);
      expect(request.body.assignedCoderConfigs).to.deep.equal([{ coderId: 11, capacityPercent: 150 }]);
      expect(request.body.assignedVariables).to.deep.equal([{ unitName: 'UNIT_A', variableId: 'VAR_2' }]);
      expect(request.body.distributionSeed).to.equal(seed);
    });
    cy.get('coding-box-coding-job-definition-dialog').should('not.exist');
  });

  it('restores a definition draft after catalog loading and preserves selection across variable reloads', () => {
    setup();
    cy.intercept('GET', '**/api/admin/workspace/5/coding/missings-profiles', { body: [] });
    cy.intercept('GET', '**/api/admin/workspace/5/coding/job-definitions?includePlannedUsage=true', { body: [] });
    cy.intercept('GET', '**/api/admin/workspace/5/coding/incomplete-variables?*', request => {
      const unitName = request.query.unitName;
      request.reply({ delay: 200, body: unitName ? variables.filter(variable => variable.unitName === unitName) : variables });
    }).as('draftVariables');
    openManual();
    cy.contains('.manual-coding-tabs [role="tab"]', 'Planung').click();
    cy.contains('#manual-planning button', 'Aktualisieren').click();
    cy.get('coding-box-coding-job-definitions .header-actions button[mat-raised-button]').should('be.visible');
    cy.window().then(win => {
      const key = 'coding-job-definition-active-state';
      win.sessionStorage.setItem(`coding-box-session-recovery:${key}`, JSON.stringify({
        key, version: 1, createdAt: Date.now(), expiresAt: Date.now() + 60_000,
        data: {
          workspaceId: 5, mode: 'definition', isEdit: false,
          formValue: { name: 'Recovered workflow draft', durationSeconds: 30, maxCodingCases: 4 },
          doubleCodingMode: 'absolute', selectedVariables: [variables[1]],
          selectedVariableBundles: [], selectedCoderConfigs: [], unitNameFilter: '', variableIdFilter: '',
          bundleNameFilter: '', availabilityFilter: 'all', trainingRequiredFilter: 'all', distributionSeed: 'stable-seed'
        }
      }));
    });
    cy.get('coding-box-coding-job-definitions .header-actions button[mat-raised-button]').click();
    cy.get('coding-box-coding-job-definition-dialog').as('definitionDialog');
    cy.get('@definitionDialog').find('[formControlName="name"]').should('have.value', 'Recovered workflow draft');
    cy.get('@definitionDialog').contains('[role="tab"]', 'Einzelne Variablen').click();
    cy.get('@definitionDialog').contains('.variable-card', 'UNIT_A_VAR_2').should('have.class', 'selected');
    cy.get('@definitionDialog').find('input[placeholder="Filter nach Aufgaben-ID"]').type('UNIT_B');
    cy.get('@definitionDialog').contains('button', 'Filter anwenden').click();
    cy.wait('@draftVariables');
    cy.get('@definitionDialog').contains('.variable-card', 'UNIT_B_VAR_1').should('be.visible');
    cy.get('@definitionDialog').contains('button', 'Filter zurücksetzen').click();
    cy.get('@definitionDialog').contains('.variable-card', 'UNIT_A_VAR_2').should('have.class', 'selected');
    cy.get('@definitionDialog').contains('.count-item', 'Geschätzte Zeit:').find('.count-value').should('have.text', '2:00');
  });

  it('estimates a scoped manual export, offers the compact format and releases startup after failure', () => {
    setup();
    let attempts = 0;
    const definitionsGate = gate();
    // Keep scope loading until the first click has exercised the readiness guard.
    // A fixed delay can expire before that click on a busy CI runner.
    cy.intercept('GET', '**/api/admin/workspace/5/coding/job-definitions', request =>
      definitionsGate.wait.then(() => { request.reply({ body: [definition] }); }))
      .as('exportDefinitions');
    cy.intercept('GET', '**/api/admin/workspace/5/coders', { body: { data: coders, total: 2 } })
      .as('exportCoders');
    cy.intercept('POST', '**/api/admin/workspace/5/coding/export/estimate', request => {
      expect(request.body.exportType).to.equal('by-variable');
      expect(request.body.jobDefinitionIds).to.deep.equal([99]);
      expect(request.body.excludeAutoCoded).to.equal(true);
      request.reply({ delay: 300, body: { exportType: 'by-variable', unitVariableCount: 1200, worksheetLimit: 1000, exceedsWorksheetLimit: true } });
    }).as('estimateManualExport');
    cy.intercept('POST', '**/api/admin/workspace/5/coding/export/start', request => {
      attempts += 1;
      expect(request.body.exportType).to.equal('by-variable-compact');
      expect(request.body.jobDefinitionIds).to.deep.equal([99]);
      expect(request.body.excludeAutoCoded).to.equal(true);
      request.reply({ delay: 300, statusCode: 503, body: { message: 'Temporarily unavailable' } });
    }).as('startManualExport');
    openManual();
    cy.contains('.manual-coding-tabs [role="tab"]', 'Durchführung').click();
    cy.wait('@exportCoders');
    cy.get('#manual-execution').contains('button', 'Export').as('exportButton').should('be.enabled').click();
    cy.get('coding-box-manual-coding-export-dialog').should('not.exist');
    cy.then(() => definitionsGate.release());
    cy.wait('@exportDefinitions');
    cy.get('@exportButton').click();
    cy.get('coding-box-manual-coding-export-dialog').as('exportDialog');
    cy.get('@exportDialog').find('mat-radio-button[value="new-row-per-variable"] input[type="radio"]').check({ force: true }).should('be.checked');
    cy.get('@exportDialog').find('mat-select').first().click();
    cy.contains('mat-option', 'Browser definition').click();
    cy.get('@exportDialog').find('mat-select').first().type('{esc}');
    cy.get('@exportDialog').find('mat-dialog-actions button').last().click();
    cy.wait('@estimateManualExport');
    cy.get('coding-box-confirm-dialog').should('contain.text', '1200');
    cy.get('coding-box-confirm-dialog').contains('button', 'kompakt', { matchCase: false }).click();
    cy.get('@exportButton').should('be.disabled');
    cy.wait('@startManualExport');
    cy.get('@exportButton').should('be.enabled');
    cy.get('mat-snack-bar-container').should('contain.text', 'Datenexport konnte nicht gestartet werden');
    cy.then(() => { expect(attempts).to.equal(1); });
  });

  it('keeps matching options when the extracted settings view is recreated', () => {
    setup();
    cy.intercept('GET', '**/api/admin/workspace/5/coding/statistics?*', { body: { totalResponses: 0, statusCounts: {} } });
    cy.intercept('POST', '**/api/admin/workspace/5/coding/aggregation-settings', request => {
      expect(request.body.threshold).to.equal(3);
      expect(request.body.flags).to.deep.equal(['IGNORE_CASE']);
      request.reply({ delay: 300, body: { success: true, threshold: 3, flags: request.body.flags, aggregationActive: true, revertedResponses: 0, message: 'saved' } });
    }).as('saveMatching');
    openManual();
    cy.get('coding-box-manual-coding-aggregation-settings').as('settings');
    cy.get('@settings').find('input[type="number"]').should('have.value', '2');
    cy.get('@settings').find('mat-checkbox').first().click();
    cy.get('@settings').should('contain.text', 'Optionen geändert');
    cy.contains('.manual-coding-tabs [role="tab"]', 'Schulung').click();
    cy.get('coding-box-manual-coding-aggregation-settings').should('not.exist');
    cy.contains('.manual-coding-tabs [role="tab"]', 'Vorbereitung').click();
    cy.get('coding-box-manual-coding-aggregation-settings mat-checkbox input').first().should('be.checked');
    cy.get('coding-box-manual-coding-aggregation-settings').should('contain.text', 'Optionen geändert');
    cy.get('coding-box-manual-coding-aggregation-settings input[type="number"]').clear().type('3');
    cy.get('coding-box-manual-coding-aggregation-settings .saving-indicator').should('be.visible');
    cy.wait('@saveMatching');
    cy.get('coding-box-manual-coding-aggregation-settings input[type="number"]').should('have.value', '3');
    cy.get('coding-box-manual-coding-aggregation-settings .saving-indicator').should('not.exist');
    cy.get('coding-box-manual-coding-aggregation-settings mat-checkbox input').first().should('be.checked');
    cy.screenshot('manual-aggregation-settings-refactor', { capture: 'viewport' });
  });

  it('interprets quoted CSV headers and permits selecting the same file again after cancelling', () => {
    setup();
    openManual();
    const file = { contents: Cypress.Buffer.from('\uFEFF"Unit Alias";"Variable-ID";"score"\nUNIT_A;VAR_1;1'), fileName: 'codes.csv', mimeType: 'text/csv' };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      cy.get('coding-box-coding-management-manual input[type="file"]').selectFile(file, { force: true });
      cy.get('coding-box-coding-import-format-dialog').should('contain.text', 'codes.csv');
      cy.get('coding-box-coding-import-format-dialog mat-dialog-content').should('be.visible');
      cy.get('coding-box-coding-import-format-dialog .header-list').should('contain.text', 'unit_alias').and('contain.text', 'variable_id');
      cy.get('coding-box-coding-import-format-dialog').contains('button', 'Abbrechen').click();
      cy.get('coding-box-coding-import-format-dialog').should('not.exist');
      cy.get('coding-box-coding-management-manual .header-actions button').first().should('be.enabled');
    }
  });

  it('preserves newer input and the saving indicator while an older threshold save finishes', () => {
    setup();
    const firstSave = gate();
    const secondSave = gate();
    const thresholds: number[] = [];
    cy.intercept('GET', '**/api/admin/workspace/5/coding/statistics?version=v2', {
      body: { totalResponses: 0, statusCounts: {} }
    });
    cy.intercept('POST', '**/api/admin/workspace/5/coding/aggregation-settings', async request => {
      thresholds.push(request.body.threshold);
      await (thresholds.length === 1 ? firstSave.wait : secondSave.wait);
      request.reply({ body: {
        success: true,
        threshold: request.body.threshold,
        flags: request.body.flags,
        aggregationActive: false,
        revertedResponses: 0,
        message: 'saved'
      } });
    }).as('saveThreshold');
    openManual();
    cy.get('.threshold-control input').scrollIntoView().as('threshold').should('be.enabled');
    cy.get('@threshold').type('{selectall}3').should('have.value', '3');
    cy.wrap(thresholds).should('deep.equal', [3]);
    cy.get('@threshold').type('{selectall}4').should('have.value', '4');
    cy.then(() => { expect(thresholds).to.deep.equal([3]); });
    cy.then(() => firstSave.release());
    cy.wait('@saveThreshold').its('request.body.threshold').should('eq', 3);
    cy.wrap(thresholds).should('deep.equal', [3, 4]);
    cy.get('@threshold').should('have.value', '4');
    cy.get('.threshold-control .saving-indicator').should('be.visible');
    cy.then(() => secondSave.release());
    cy.wait('@saveThreshold').its('request.body.threshold').should('eq', 4);
    cy.get('@threshold').should('have.value', '4');
    cy.get('.threshold-control .saving-indicator').should('not.exist');
  });

  it('renders delayed reference trainings and preserves selections through a failed save and retry', () => {
    setup();
    const trainingsGate = gate();
    cy.intercept('GET', '**/api/admin/workspace/5/coding/coder-trainings', async request => {
      await trainingsGate.wait;
      request.reply({ body: [training] });
    }).as('trainings');
    let saves = 0;
    cy.intercept('POST', '**/api/admin/workspace/5/coding/coder-training-jobs', request => {
      saves += 1;
      expect(request.body.trainingLabel).to.equal('Browser training');
      expect(request.body.selectedCoders.map((coder: { id: number }) => coder.id)).to.deep.equal([11]);
      expect(request.body.assignedVariables).to.deep.equal([{ unitName: 'UNIT_A', variableId: 'VAR_1', sampleCount: 10 }]);
      expect(request.body.referenceTrainingIds).to.deep.equal([7]);
      expect(request.body.referenceMode).to.equal('same');
      request.reply(saves === 1 ? { delay: 400, statusCode: 500, body: { message: 'Synthetic save failure' } } :
        { delay: 400, body: { success: true, jobsCreated: 1, message: '' } });
    }).as('saveTraining');
    openManual();
    openTraining();
    cy.get('@training').find('mat-select[formControlName="referenceTrainingIds"]').should('not.exist');
    cy.then(() => trainingsGate.release());
    cy.wait('@trainings');
    cy.get('@training').find('mat-select[formControlName="referenceTrainingIds"]').scrollIntoView().should('be.visible').click();
    cy.contains('mat-option', 'Reference training').click();
    cy.get('mat-select[formControlName="referenceTrainingIds"]').type('{esc}');
    cy.get('@training').find('mat-radio-button[value="same"] input').check();
    selectTrainingInputs();
    cy.get('@training').find('.start-training-button').click().should('be.disabled');
    cy.wait('@saveTraining').its('response.statusCode').should('eq', 500);
    cy.get('@training').find('.start-training-button').should('be.enabled');
    cy.get('@training').find('[formControlName="trainingLabel"]').should('have.value', 'Browser training');
    cy.get('@training').find('.coder-item.selected').should('have.length', 1);
    cy.get('@training').find('mat-select[formControlName="referenceTrainingIds"]').should('contain.text', 'Reference training');
    cy.get('@training').find('.start-training-button').click();
    cy.wait('@saveTraining').its('response.statusCode').should('eq', 200);
    cy.get('coding-box-coder-training').should('not.exist');
    cy.then(() => { expect(saves).to.equal(2); });
  });

  it('cancels the pending reference request on closing and renders fresh references on reopening', () => {
    setup();
    let reads = 0;
    let referenceAborts = 0;
    let referenceRequest: XMLHttpRequest | undefined;
    cy.task<{ id: string; url: string }>('deferred:create', { body: [{ ...training, label: 'Old reference' }] }).then(gate => {
      cy.intercept('GET', '**/api/admin/workspace/5/coding/coder-trainings', request => {
        reads += 1;
        if (reads === 1) {
          request.url = gate.url;
          request.continue();
        } else request.reply({ body: [{ ...training, id: 8, label: 'Fresh reference' }] });
      });
    });
    openManual();
    cy.window().then(win => {
      const prototype = win.XMLHttpRequest.prototype;
      const originalOpen = prototype.open;
      prototype.open = new Proxy(originalOpen, {
        apply(target, request: XMLHttpRequest, args: unknown[]) {
          if (!referenceRequest && String(args[1]).endsWith('/coding/coder-trainings')) {
            referenceRequest = request;
            request.addEventListener('abort', () => { referenceAborts += 1; });
          }
          return Reflect.apply(target, request, args);
        }
      });
      releases.push(() => { prototype.open = originalOpen; });
    });
    openTraining({ holdEntrance: true });
    cy.wrap(null).should(() => { expect(reads).to.equal(1); });
    cy.then(() => {
      // Inspect scalars only: native getters such as responseXML can throw during object formatting.
      expect(Boolean(referenceRequest), 'reference request started').to.equal(true);
      expect(referenceRequest!.readyState, 'reference response still pending').not.to.equal(XMLHttpRequest.DONE);
    });
    cy.get('.router-panel').scrollTo('bottom', { ensureScrollable: false });
    closeTraining();
    cy.get('coding-box-coder-training').should('not.exist');
    cy.wrap(null).should(() => { expect(referenceAborts, 'reference request aborted').to.equal(1); });
    openTraining();
    cy.get('@training').find('mat-select[formControlName="referenceTrainingIds"]').click();
    cy.contains('mat-option', 'Fresh reference').then(options => {
      const panel = options[0].closest('.mat-mdc-select-panel')!;
      const held = panel.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300 });
      held.pause();
      held.currentTime = 0;
      expect(panel.ownerDocument.defaultView!.getComputedStyle(panel).opacity,
        'reference menu entrance was held at its invisible first frame').to.equal('0');
      settleFiniteAncestorAnimations(options[0]);
    });
    cy.contains('mat-option', 'Fresh reference').should('be.visible');
    cy.contains('mat-option', 'Old reference').should('not.exist');
    cy.get('mat-select[formControlName="referenceTrainingIds"]').type('{esc}');
    closeTraining();
  });

  for (const role of [{ name: 'coding manager', level: 2 }, { name: 'study manager', level: 3 }]) {
    it(`saves the visible training selection as ${role.name} after delayed rights`, () => {
      setup(false, role.level);
      cy.intercept('GET', '**/api/admin/users/access/5', { delay: 400, body: [{ id: 2, accessLevel: role.level, canCode: false }] });
      cy.intercept('POST', '**/api/admin/workspace/5/coding/coder-training-jobs', request => {
        expect(request.body.selectedCoders.map((coder: { id: number }) => coder.id)).to.deep.equal([11]);
        expect(request.body.variableConfigs).to.deep.equal([{ unitId: 'UNIT_A', variableId: 'VAR_1', sampleCount: 10 }]);
        request.reply({ delay: 400, body: { success: true, jobsCreated: 1, message: '' } });
      }).as('saveTraining');
      openManual();
      openTraining();
      selectTrainingInputs();
      cy.get('@training').find('.start-training-button').click();
      cy.wait('@saveTraining').its('response.statusCode').should('eq', 200);
      cy.get('coding-box-coder-training').should('not.exist');
    });
  }

  for (const role of [{ name: 'no workspace access', level: 0 }, { name: 'coder', level: 1 }]) {
    it(`keeps training and bulk mutations unreachable for ${role.name} while rights arrive late`, () => {
      setup(false, role.level);
      cy.intercept('GET', '**/api/admin/users/access/5', {
        delay: 400, body: [{ id: 2, accessLevel: role.level, canCode: role.level === 1 }]
      }).as('roleRights');
      let mutations = 0;
      cy.intercept('POST', '**/api/admin/workspace/5/coding/**', request => {
        mutations += 1;
        request.reply({ statusCode: 403 });
      });
      cy.visit('/');
      cy.wait('@authData');
      // Finish the home redirect before testing a new, guarded navigation.
      if (role.level === 1) {
        cy.location('hash', { timeout: 15_000 }).should('equal', '#/coding');
        cy.get('coding-box-my-coding-jobs').should('be.visible');
      } else {
        cy.get('coding-box-home').should('be.visible');
      }
      cy.window().then(win => { win.location.hash = '/workspace-admin/5/coding/manual'; });
      cy.wait('@roleRights');
      cy.location('hash', { timeout: 15_000 }).should('contain', role.level === 1 ? '/coding/my-jobs' : 'auth=access-denied');
      cy.get('coding-box-coding-management-manual').should('not.exist');
      cy.get('coding-box-coder-training').should('not.exist');
      cy.get('coding-box-coding-job-bulk-creation-dialog').should('not.exist');
      cy.then(() => { expect(mutations).to.equal(0); });
    });
  }

  function typeIntoBundleField(selector: string, value: string): void {
    cy.get('@bundle').find(selector).closest('mat-form-field').find('label').click();
    cy.get('@bundle').find(selector).should('be.focused');
    // The label may cover the input's click target while the focused field accepts keys.
    for (const character of value) {
      cy.press(character === ' ' ? Cypress.Keyboard.Keys.SPACE : character);
    }
    cy.get('@bundle').find(selector).should('have.value', value);
  }

  for (const slowLabels of [false, true]) {
    it(`filters delayed variable cards after debounce and saves precisely the selected filtered variable${slowLabels ? ' with slow floating labels' : ''}`, () => {
      setup();
      cy.intercept('POST', '**/api/admin/workspace/5/variable-bundle', request => {
        request.reply({ delay: 400, body: { ...request.body, id: 9, created_at: '2026-10-03', updated_at: '2026-10-03' } });
      }).as('saveBundle');
      openManual();
      cy.contains('.manual-coding-tabs [role="tab"]', 'Vorbereitung').click();
      cy.contains('.statistics-card > .header-row > .header-actions button', 'Aktualisieren').click();
      const variablesGate = gate();
      let requested = false;
      cy.intercept('GET', '**/api/admin/workspace/5/coding/incomplete-variables?*', async request => {
        requested = true;
        await variablesGate.wait;
        request.reply({ body: variables });
      }).as('bundleVariables');
      cy.contains('coding-box-variable-bundle-manager button', 'Variablenbündel erstellen').click();
      cy.wrap(null).should(() => { expect(requested).to.equal(true); });
      cy.get('coding-box-variable-bundle-dialog').should('not.exist');
      cy.then(() => variablesGate.release());
      cy.wait('@bundleVariables');
      cy.get('coding-box-variable-bundle-dialog').as('bundle');
      // Let Material finish its initial focus before typing into another control.
      const bundleName = 'input[formControlName="name"]';
      cy.get('@bundle').find(bundleName).should('be.focused');
      cy.get('@bundle').find('.variable-card').should('have.length', 3);
      if (slowLabels) cy.get('@bundle').find('label').invoke('css', 'transition-duration', '800ms');
      typeIntoBundleField('input[placeholder="Filter nach Aufgaben-ID"]', 'UNIT_A');
      cy.get('@bundle').find('.variable-card').should('have.length', 2);
      cy.get('@bundle').find('.selection-count').should('contain.text', '0 von 2');
      const variableFilter = 'input[placeholder="Filter nach Variablen-ID"]';
      typeIntoBundleField(variableFilter, 'missing');
      cy.get('@bundle').find('.variable-card').should('not.exist');
      cy.get('@bundle').find(variableFilter).closest('mat-form-field').find('button[aria-label="Clear"]').click();
      cy.get('@bundle').find(variableFilter).should('have.value', '');
      typeIntoBundleField(variableFilter, 'VAR_2');
      cy.get('@bundle').find('.variable-card').should('have.length', 1).and('contain.text', 'UNIT_A_VAR_2')
        .focus().should('have.focus');
      cy.press(Cypress.Keyboard.Keys.ENTER);
      cy.get('@bundle').find('.selection-count').should('contain.text', '1 von 1');
      cy.press(Cypress.Keyboard.Keys.SPACE);
      cy.get('@bundle').find('.selection-count').should('contain.text', '0 von 1');
      cy.press(Cypress.Keyboard.Keys.SPACE);
      cy.get('@bundle').find('.selection-count').should('contain.text', '1 von 1');
      cy.get('@bundle').find('.variable-card input[type="checkbox"]').focus().should('have.focus');
      cy.press(Cypress.Keyboard.Keys.SPACE);
      cy.get('@bundle').find('.selection-count').should('contain.text', '0 von 1');
      cy.press(Cypress.Keyboard.Keys.SPACE);
      cy.get('@bundle').find('.selection-count').should('contain.text', '1 von 1');
      cy.get('@bundle').find(bundleName).clear();
      typeIntoBundleField(bundleName, 'Filtered bundle');
      cy.get('@bundle').contains('button', 'Filter zurücksetzen').click();
      cy.get('@bundle').find('.variable-card').should('have.length', 3);
      cy.get('@bundle').find('.variable-card.selected').should('have.length', 1);
      cy.get('@bundle').find('.dialog-actions').should('be.visible');
      cy.get('@bundle').find('.dialog-actions').contains('button', 'Erstellen').click();
      cy.wait('@saveBundle').then(({ request, response }) => {
        expect(response?.statusCode).to.equal(200);
        expect(request.body.variables.map((variable: { unitName: string; variableId: string }) => ({
          unitName: variable.unitName, variableId: variable.variableId
        }))).to.deep.equal([{ unitName: 'UNIT_A', variableId: 'VAR_2' }]);
        expect(request.body.name).to.equal('Filtered bundle');
      });
      cy.get('coding-box-variable-bundle-dialog').should('not.exist');
      cy.get('mat-snack-bar-container').should('contain.text', 'wurde erstellt');
    });
  }

  function openBulk(): void {
    cy.contains('.manual-coding-tabs [role="tab"]', 'Planung').click();
    cy.contains('#manual-planning button', 'Aktualisieren').click();
    cy.contains('coding-box-coding-job-definitions tr', 'Browser definition')
      .find('.primary-row-action').click();
  }

  it('recovers from a delayed bulk preview failure, renders the server distribution and creates only after confirmation', () => {
    cy.viewport(1440, 900);
    setup();
    let previews = 0;
    let creates = 0;
    cy.intercept('GET', '**/api/admin/workspace/5/coding/job-definitions/99/create-job-preview', request => {
      previews += 1;
      request.reply(previews === 1 ? { delay: 400, statusCode: 500, body: { message: 'Synthetic preview failure' } } :
        { delay: 400, body: preview });
    }).as('preview');
    const creationGate = gate();
    cy.intercept('POST', '**/api/admin/workspace/5/coding/job-definitions/99/create-job', async request => {
      creates += 1;
      expect(request.body).to.deep.equal({});
      await creationGate.wait;
      request.reply({ body: { success: true, jobsCreated: 2, message: '' } });
    }).as('createJobs');
    openManual();
    openBulk();
    cy.wait('@preview').its('response.statusCode').should('eq', 500);
    cy.get('coding-box-coding-job-bulk-creation-dialog').should('not.exist');
    cy.intercept('GET', '**/api/health/ready', { body: { status: 'ok' } }).as('ready');
    cy.get('coding-box-error-message-display .backend-outage').should('have.length', 1).and('be.visible');
    cy.get('.backend-outage button').click();
    cy.wait('@ready');
    cy.get('.backend-outage').should('not.exist');
    cy.contains('coding-box-coding-job-definitions tr', 'Browser definition').find('.primary-row-action').click();
    cy.wait('@preview').its('response.statusCode').should('eq', 200);
    cy.get('coding-box-coding-job-bulk-creation-dialog').as('bulk');
    cy.get('@bulk').find('.matrix-header').should('contain.text', 'Coder A').and('contain.text', 'Coder B');
    cy.get('@bulk').find('.dialog-actions').should($footer => {
      const dialogWidth = $footer.closest('mat-dialog-container')[0].clientWidth;
      expect($footer[0].offsetWidth).to.be.closeTo(dialogWidth, 1);
    });
    cy.get('@bulk').find('.matrix-row').first().find('.data-cell').each(cell => {
      cy.wrap(cell).invoke('text').should('match', /^\s*5\s*$/);
    });
    cy.get('@bulk').find('.job-preview-item').should('have.length', 2);
    cy.then(() => { expect(creates).to.equal(0); });
    cy.get('@bulk').find('.dialog-actions button[color="primary"]').click();
    cy.get('coding-box-coding-job-definitions .bulk-creation-loading-container').should('be.visible');
    cy.then(() => creationGate.release());
    cy.wait('@createJobs');
    cy.get('coding-box-coding-job-definitions .bulk-creation-loading-container').should('not.exist');
    cy.get('mat-snack-bar-container').should('contain.text', '2');
    cy.then(() => { expect(creates).to.equal(1); });
  });

  it('cancels the bulk confirmation without creating jobs', () => {
    setup();
    let creates = 0;
    cy.intercept('GET', '**/api/admin/workspace/5/coding/job-definitions/99/create-job-preview', { delay: 400, body: preview });
    cy.intercept('POST', '**/api/admin/workspace/5/coding/job-definitions/99/create-job', request => {
      creates += 1;
      request.reply({ body: { success: true } });
    });
    openManual();
    openBulk();
    cy.get('coding-box-coding-job-bulk-creation-dialog').contains('button', 'Abbrechen').click();
    cy.get('coding-box-coding-job-bulk-creation-dialog').should('not.exist');
    cy.then(() => { expect(creates).to.equal(0); });
  });

  function stubNextWorkspace(): void {
    cy.intercept('GET', '**/api/workspace/6/settings/*', { body: { value: '{"enabled":false}' } });
    cy.intercept('GET', '**/api/admin/workspace/6/coding/aggregation-settings', {
      delay: 800, body: { flags: [], threshold: 2 }
    }).as('newWorkspace');
    cy.intercept('GET', '**/api/admin/workspace/6/coding/reset-version/active', { body: { hasActiveJob: false } });
    cy.intercept('GET', '**/api/admin/workspace/6/coding/readiness?*', { body: null });
    cy.intercept('GET', '**/api/admin/workspace/6/missings-profiles/IQB-Standard', { body: null });
    cy.intercept('GET', '**/api/admin/users/access/6', { body: [] });
    cy.intercept('GET', '**/api/admin/workspace/6/coders', { body: { data: [], total: 0 } });
    cy.intercept('GET', '**/api/admin/workspace/6/coding/coder-trainings', { body: [] });
    cy.intercept('GET', '**/api/admin/workspace/6/coding/job-definitions', { body: [] });
    cy.intercept('GET', '**/api/wsg-admin/workspace/6/coding-job?*', { body: { data: [], total: 0, page: 1, limit: 1 } });
  }

  function leaveWorkspace(): void {
    cy.window().then(win => { win.location.hash = ''; });
    cy.get('coding-box-home').should('be.visible');
    cy.window().then(win => { win.location.hash = '/workspace-admin/6/coding/manual'; });
    cy.get('coding-box-coding-management-manual').should('be.visible');
  }

  function stubWorkspaceJobs(): void {
    for (const workspaceId of [5, 6]) {
      cy.intercept('GET', `**/api/wsg-admin/workspace/${workspaceId}/coding-job?*`, {
        body: { data: [{
          id: workspaceId * 10, workspace_id: workspaceId, creatorUserId: 2,
          name: `Workspace ${workspaceId} job`, status: 'completed',
          assignedCoders: [11], assignedVariables: [], totalUnits: 1, codedUnits: 1,
          openUnits: 0, progress: 100, created_at: '2026-10-27', updated_at: '2026-10-27'
        }], total: 1, page: 1, limit: 50 }
      });
    }
  }

  it('loads the open preparation with the new workspace aggregation threshold', () => {
    setup();
    stubNextWorkspace();
    cy.intercept('GET', '**/api/admin/workspace/5/coding/aggregation-settings', {
      body: { flags: [], threshold: 9 }
    }).as('aggregationA');
    cy.intercept('GET', '**/api/workspace/6/settings/auto-refresh-manual-coding-jobs', {
      body: { value: '{"enabled":true}' }
    });
    cy.intercept('GET', '**/api/admin/workspace/6/coding/aggregation-settings', {
      body: { flags: [], threshold: 3 }
    });
    cy.intercept('GET', '**/api/admin/workspace/6/variable-bundle?*', { body: [] });
    cy.intercept('GET', '**/api/admin/workspace/6/coding/freshness', {
      body: {
        workspaceId: 6, currentRevision: 3,
        items: [{ version: 'v2', state: 'MANUAL_REVIEW_REQUIRED', unitCount: 2, affectedResponseCount: 47 }]
      }
    });
    cy.intercept('GET', '**/api/admin/workspace/6/coding/response-analysis?*', {
      body: {
        emptyResponses: { total: 0, totalUncoded: 0, items: [] },
        duplicateValues: { total: 0, totalResponses: 0, groups: [], isAggregationApplied: false },
        aggregationSummary: { rawCases: 23, effectiveCases: 23, duplicateGroups: 0, duplicateResponses: 0,
          threshold: 3, aggregationActive: true, collapsedCases: 0 }, matchingFlags: []
      }
    }).as('analysisB');

    openManual();
    cy.wait('@aggregationA');
    cy.get('button[aria-label="Manuelle Kodierung aktualisieren"]').should('be.visible');
    cy.window().then(win => { win.location.hash = '/workspace-admin/6/coding/manual'; });

    cy.wait('@analysisB').its('request.query.threshold').should('equal', '3');
    cy.get('coding-box-manual-coding-preparation-view .analysis-summary').should('be.visible');
    cy.get('.manual-freshness-banner').should('contain.text', '47');
    cy.get('@analysisB.all').should('have.length', 1);
  });

  it('reloads the existing job view and closes old confirmations when only the workspace route parameter changes', () => {
    setup();
    stubNextWorkspace();
    stubWorkspaceJobs();
    let deletions = 0;
    cy.intercept('DELETE', '**/api/wsg-admin/workspace/*/coding-job/*', request => {
      deletions += 1;
      request.reply({ body: { success: true } });
    });
    openManual({ reducedMotion: true });
    cy.title().should('equal', 'Manuelle Kodierung | IQB-Kodierbox');
    cy.contains('.manual-coding-tabs [role="tab"]', 'Durchführung').click();
    cy.contains('#manual-execution button', 'Aktualisieren').click();
    cy.contains('coding-box-coding-jobs mat-row', 'Workspace 5 job')
      .find('button.more-actions-button').click();
    cy.get('button[aria-label="Kodierjob löschen: Workspace 5 job"]').click();
    cy.get('coding-box-confirm-dialog').find('mat-dialog-content').should('be.visible');
    cy.window().then(win => { win.location.hash = '/workspace-admin/6/coding/manual'; });
    cy.get('coding-box-confirm-dialog').should('not.exist');
    cy.contains('coding-box-coding-jobs mat-row', 'Workspace 6 job').should('be.visible');
    cy.get('coding-box-coding-jobs').should('not.contain.text', 'Workspace 5 job');
    cy.then(() => { expect(deletions).to.equal(0); });
  });

  it('loads the job-list chunk only when the execution tab is opened', () => {
    setup();
    let entranceHeld = false;
    cy.on('window:before:load', win => {
      const observer = new win.MutationObserver(() => {
        const container = win.document.querySelector<HTMLElement>('coding-box-coding-management-manual > .coding-container');
        if (!container) return;
        const held = container.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300 });
        held.pause();
        held.currentTime = 0;
        expect(win.getComputedStyle(container).opacity,
          'manual page entrance was held at its invisible first frame').to.equal('0');
        entranceHeld = true;
        observer.disconnect();
      });
      observer.observe(win.document, { childList: true, subtree: true });
      releases.push(() => observer.disconnect());
    });
    openManual();
    cy.then(() => { expect(entranceHeld, 'paused page entrance was exercised').to.equal(true); });
    cy.window().then(win => {
      const requests = win.performance.getEntriesByType('resource').filter(entry => entry.name.endsWith('.js')).length;
      cy.wrap(requests).as('initialScriptRequests');
    });
    cy.get('coding-box-coding-jobs').should('not.exist');
    cy.contains('.manual-coding-tabs [role="tab"]', 'Durchführung').click();
    cy.contains('#manual-execution button', 'Aktualisieren').click();
    cy.get('coding-box-coding-jobs').should('be.visible');
    cy.get<number>('@initialScriptRequests').then(initial => {
      cy.window().should(win => {
        const requests = win.performance.getEntriesByType('resource').filter(entry => entry.name.endsWith('.js')).length;
        expect(requests).to.be.greaterThan(initial);
      });
    });
  });

  it('renders focus refreshes while throttling repeated requests and keeping productive jobs idle', () => {
    setup();
    cy.intercept('GET', '**/api/workspace/5/settings/auto-refresh-manual-coding-jobs', {
      body: { value: '{"enabled":true}' }
    }).as('autoRefreshSetting');
    let progressReads = 0;
    let productiveReads = 0;
    let productiveReadsBeforeFocus = 0;
    cy.intercept('GET', '**/api/admin/workspace/5/coding/progress-overview', request => {
      progressReads += 1;
      request.reply({ body: {
        totalCasesToCode: 10, completedCases: progressReads,
        completionPercentage: progressReads * 10
      } });
    }).as('progressOverview');
    cy.intercept('GET', '**/api/wsg-admin/workspace/5/coding-job?*', request => {
      if (request.query.scope === 'productive') productiveReads += 1;
      request.reply({ body: { data: [], total: 0, page: 1, limit: 50 } });
    });
    openManual();
    cy.wait(['@autoRefreshSetting', '@preparationAnalysis']);
    cy.clock(Date.now(), ['Date']);
    cy.contains('.manual-coding-tabs [role="tab"]', 'Durchführung').click();
    cy.wait('@progressOverview');
    cy.get('coding-box-manual-coding-execution-view .stat-value.covered').should('be.visible').and('have.text', '1');
    cy.get('#manual-execution coding-box-coding-jobs .no-data-message').should('exist');
    cy.get('#manual-execution coding-box-coding-jobs mat-spinner').should('not.exist');
    cy.then(() => {
      expect(productiveReads).to.be.greaterThan(0);
      productiveReadsBeforeFocus = productiveReads;
    });

    cy.window().then(win => win.dispatchEvent(new Event('focus')));
    cy.wait('@progressOverview');
    cy.get('coding-box-manual-coding-execution-view .stat-value.covered').should('be.visible').and('have.text', '2');
    cy.window().then(win => win.dispatchEvent(new Event('focus')));
    cy.tick(29999);
    cy.window().then(win => win.dispatchEvent(new Event('focus')));
    cy.get('coding-box-manual-coding-execution-view .stat-value.covered').should('be.visible').and('have.text', '2');
    cy.then(() => { expect(progressReads).to.equal(2); expect(productiveReads).to.equal(productiveReadsBeforeFocus); });

    cy.tick(1);
    cy.window().then(win => win.dispatchEvent(new Event('focus')));
    cy.wait('@progressOverview');
    cy.get('coding-box-manual-coding-execution-view .stat-value.covered').should('be.visible').and('have.text', '3');
    cy.then(() => { expect(progressReads).to.equal(3); expect(productiveReads).to.equal(productiveReadsBeforeFocus); });
  });

  it('refreshes hidden productive jobs once after a definition change without reloading training jobs', () => {
    setup();
    cy.intercept({
      method: 'GET', url: '**/api/admin/workspace/5/coding/job-definitions', middleware: true
    }, request => {
      request.on('before:response', response => { response.setDelay(400); });
    });
    cy.intercept('GET', '**/api/workspace/5/settings/auto-refresh-manual-coding-jobs', {
      body: { value: '{"enabled":true}' }
    });
    let deleted = false;
    let definitionReadsAfterDelete = 0;
    const reloads = { productive: 0, training: 0 };
    cy.intercept('GET', '**/api/admin/workspace/5/coding/job-definitions', request => {
      if (deleted) definitionReadsAfterDelete += 1;
      request.reply({ body: deleted ? [] : [{ ...definition, blockingCreatedJobsCount: 0 }] });
    }).as('jobDefinitions');
    cy.intercept('DELETE', '**/api/admin/workspace/5/coding/job-definitions/99', request => {
      deleted = true;
      request.reply({ body: { success: true } });
    }).as('deleteDefinition');
    cy.intercept('GET', '**/api/wsg-admin/workspace/5/coding-job?*', request => {
      const scope = request.query.scope;
      if (scope !== 'productive' && scope !== 'training') {
        request.reply({ body: { data: [], total: 0, page: 1, limit: 50 } });
        return;
      }
      if (deleted) reloads[scope] += 1;
      request.reply({ body: { data: [{
        id: scope === 'productive' ? 50 : 51, workspace_id: 5, creatorUserId: 2,
        name: `${scope} ${deleted ? 'updated' : 'original'}`, status: 'completed',
        assignedCoders: [11], assignedVariables: [], totalUnits: 1, codedUnits: 1,
        openUnits: 0, progress: 100, created_at: '2026-10-27', updated_at: '2026-10-27'
      }], total: 1, page: 1, limit: 50 } });
    });
    openManual();
    cy.contains('.manual-coding-tabs [role="tab"]', 'Durchführung').click();
    cy.contains('#manual-execution mat-row', 'productive original').scrollIntoView().should('be.visible');
    cy.contains('.manual-coding-tabs [role="tab"]', 'Schulung').click();
    cy.contains('#manual-support mat-row', 'training original').scrollIntoView().should('be.visible');
    cy.contains('.manual-coding-tabs [role="tab"]', 'Planung').click();
    cy.wait('@jobDefinitions');
    cy.get('coding-box-coding-job-definitions .job-definitions-table-wrapper')
      .should('have.attr', 'aria-busy', 'false');
    cy.contains('#manual-planning button', 'Aktualisieren').click();
    // Await both export choices and the visible list before opening its row menu.
    cy.wait(['@jobDefinitions', '@jobDefinitions']);
    cy.get('coding-box-coding-job-definitions .job-definitions-table-wrapper')
      .should('have.attr', 'aria-busy', 'false');
    cy.contains('coding-box-coding-job-definitions tr', 'Browser definition')
      .find('.more-actions-button').click();
    cy.get('.danger-menu-item').click();
    cy.wait('@deleteDefinition');
    // The child refreshes immediately; the second read comes from the debounced parent workflow.
    cy.wrap(null).should(() => { expect(definitionReadsAfterDelete).to.equal(2); });
    cy.then(() => { expect(reloads).to.deep.equal({ productive: 0, training: 0 }); });

    cy.contains('.manual-coding-tabs [role="tab"]', 'Durchführung').click();
    cy.contains('#manual-execution mat-row', 'productive updated').scrollIntoView().should('be.visible');
    cy.then(() => { expect(reloads).to.deep.equal({ productive: 1, training: 0 }); });
    cy.contains('.manual-coding-tabs [role="tab"]', 'Schulung').click();
    cy.contains('#manual-support mat-row', 'training original').scrollIntoView().should('be.visible');
    cy.contains('.manual-coding-tabs [role="tab"]', 'Durchführung').click();
    cy.contains('#manual-execution mat-row', 'productive updated').scrollIntoView().should('be.visible');
    cy.then(() => { expect(reloads).to.deep.equal({ productive: 1, training: 0 }); });
  });

  it('does not open an old bulk preview after leaving its workspace', () => {
    setup();
    stubNextWorkspace();
    const previewGate = gate();
    let requested = false;
    cy.intercept('GET', '**/api/admin/workspace/5/coding/job-definitions/99/create-job-preview', async request => {
      requested = true;
      await previewGate.wait;
      request.reply({ body: preview });
    });
    openManual();
    openBulk();
    cy.wrap(null).should(() => { expect(requested).to.equal(true); });
    leaveWorkspace();
    cy.then(() => previewGate.release());
    cy.wait('@newWorkspace');
    cy.get('coding-box-coding-job-bulk-creation-dialog').should('not.exist');
  });

  it('closes the old bulk confirmation on workspace navigation without creating jobs', () => {
    setup();
    stubNextWorkspace();
    let creates = 0;
    cy.intercept('GET', '**/api/admin/workspace/5/coding/job-definitions/99/create-job-preview', { delay: 400, body: preview });
    cy.intercept('POST', '**/api/admin/workspace/5/coding/job-definitions/99/create-job', request => {
      creates += 1;
      request.reply({ body: { success: true } });
    });
    openManual();
    openBulk();
    cy.get('coding-box-coding-job-bulk-creation-dialog .dialog-actions', { timeout: 15_000 }).should('be.visible');
    leaveWorkspace();
    cy.wait('@newWorkspace');
    cy.get('coding-box-coding-job-bulk-creation-dialog').should('not.exist');
    cy.then(() => { expect(creates).to.equal(0); });
  });

  it('keeps an accepted bulk completion from updating the next workspace', { defaultCommandTimeout: 15_000 }, () => {
    setup();
    stubNextWorkspace();
    const creationGate = gate();
    let creates = 0;
    cy.intercept('GET', '**/api/admin/workspace/5/coding/job-definitions/99/create-job-preview', { body: preview });
    cy.intercept('POST', '**/api/admin/workspace/5/coding/job-definitions/99/create-job', async request => {
      creates += 1;
      await creationGate.wait;
      request.reply({ body: { success: true, jobsCreated: 2 } });
    }).as('acceptedCreation');
    openManual();
    openBulk();
    cy.get('coding-box-coding-job-bulk-creation-dialog .dialog-actions button[color="primary"]').click();
    cy.get('coding-box-coding-job-definitions .bulk-creation-loading-container').should('be.visible');
    cy.wrap(null).should(() => { expect(creates).to.equal(1); });
    leaveWorkspace();
    cy.then(() => creationGate.release());
    cy.wait('@acceptedCreation');
    cy.wait('@newWorkspace');
    cy.get('coding-box-coding-job-bulk-creation-dialog').should('not.exist');
    cy.get('mat-snack-bar-container').should('not.exist');
    cy.then(() => { expect(creates).to.equal(1); });
  });

  it('restores a training draft after another browser document expires the shared session', () => {
    setup();
    openManual();
    openTraining();
    const label = '[formControlName="trainingLabel"]';
    cy.get('@training').find(label).type('Entwurf zur Kodierschulung');
    let accessToken: string;
    cy.window().then(win => {
      accessToken = win.localStorage.getItem('auth_token')!;
      const sibling = win.document.createElement('iframe');
      win.document.body.appendChild(sibling);
      const storage = sibling.contentWindow!.localStorage;
      ['auth_token', 'id_token', 'refresh_token'].forEach(key => storage.removeItem(key));
      sibling.remove();
    });
    cy.get('.reauthentication-hint').should('be.visible');
    cy.get('coding-box-coder-training').should('not.exist');
    cy.intercept('GET', '**/api/auth/login?*', req => {
      const redirect = new URL(new URL(req.url).searchParams.get('redirect_uri')!);
      expect(redirect.hash).to.equal('#/workspace-admin/5/coding/manual');
      redirect.searchParams.set('auth_code', 'training-recovery');
      req.redirect(redirect.href);
    });
    cy.intercept('POST', '**/api/auth/exchange', req => {
      req.reply({ access_token: accessToken, refresh_token: accessToken });
    });
    cy.get('.login-button').click();
    cy.get('coding-box-coder-training').find(label).should('have.value', 'Entwurf zur Kodierschulung');
  });
});

export {};
