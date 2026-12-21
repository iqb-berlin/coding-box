// A small Verona protocol fixture exercises the real replay route, iframe and messages.
const player = `<!doctype html><html><body><main></main><script>
let session;
function show(page) {
  document.body.dataset.page = page;
  parent.postMessage({ type: 'vopStateChangedNotification', sessionId: session,
    playerState: { validPages: ['0', '1'], currentPage: page } }, '*');
}
window.addEventListener('message', event => {
  const message = event.data;
  if (message.type === 'vopStartCommand') {
    session = message.sessionId;
    document.querySelector('main').textContent = JSON.parse(message.unitState.dataParts.answer);
    show(message.playerConfig.startPage || '0');
  }
  if (message.type === 'vopPageNavigationCommand') show(message.target);
});
parent.postMessage({ type: 'vopReadyNotification', apiVersion: '3.0' }, '*');
</script></body></html>`;

function token(expired = false): string {
  const encode = (value: object) => Cypress.Buffer.from(JSON.stringify(value)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${encode({ alg: 'none' })}.${encode({ workspace: 5, exp: expired ? 1 : Math.floor(Date.now() / 1000) + 3600 })}.signature`;
}

const units = [
  { id: 0, name: 'UNIT', testPerson: 'personA@code@booklet', variableId: 'VAR1', variablePage: '0' },
  { id: 1, name: 'UNIT', testPerson: 'personA@code@booklet', variableId: 'VAR2', variablePage: '1' },
  { id: 2, name: 'UNIT', testPerson: 'personB@code@booklet', variableId: 'VAR1', variablePage: '0' }
];
const scheme = {
  version: '3.0',
  variableCodings: ['VAR1', 'VAR2'].map(id => ({
    id,
    alias: id,
    label: id,
    sourceType: 'BASE',
    codes: [
      {
        id: 1, code: '1', label: 'Correct', manualInstruction: 'Correct answer'
      },
      {
        id: 2, code: '2', label: 'Incorrect', manualInstruction: 'Incorrect answer'
      }
    ]
  }))
};

describe('Replay responsibilities without Zone.js', () => {
  let replayPlayer: string;
  let assetsRequests: number;
  let responseRequests: number;
  let unexpectedRequests: string[];

  beforeEach(() => {
    replayPlayer = player;
    unexpectedRequests = [];
    cy.intercept('**/api/**', request => {
      unexpectedRequests.push(`${request.method} ${new URL(request.url).pathname}`);
      request.reply({ statusCode: 501, body: {} });
    });
    assetsRequests = 0;
    responseRequests = 0;
    cy.mockKeycloakAuthentication();
    cy.stubWorkspace({ workspaceId: 5 });
    cy.intercept('GET', '**/api/admin/workspace/5/token/1*', request => {
      expect(new URL(request.url).searchParams.getAll('scopes')).to.include('replay:read');
      request.reply({ delay: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(token()) });
    }).as('renewToken');
    cy.intercept('POST', '**/replay-statistics', { body: {} });
    cy.intercept('POST', '**/coding-job/*/pause', { body: {} });
    cy.intercept('GET', '**/replay-assets/*', request => {
      expect(new URL(request.url).searchParams.get('replayPart')).to.equal('material');
      assetsRequests += 1;
      request.reply({ delay: 150, body: {
        unitDef: [{ data: '{}' }], playerName: 'TEST-PLAYER-1.0.0',
        vocs: [{ data: JSON.stringify(scheme) }]
      } });
    }).as('assets');
    cy.intercept('GET', '**/player/TEST-PLAYER-1.0.0?replayPart=player', request => {
      request.reply({ body: [{ data: replayPlayer }] });
    });
    cy.intercept('GET', '**/replay-response/**', request => {
      responseRequests += 1;
      const person = decodeURIComponent(new URL(request.url).pathname).includes('personB@') ? 'B' : 'A';
      request.reply({ delay: 150, body: { response: { responses: [{ id: 'answer', content: JSON.stringify(`Answer ${person}`) }] } } });
    }).as('response');
  });

  afterEach(() => {
    cy.window().should('not.have.property', 'Zone');
    cy.then(() => expect(unexpectedRequests).to.deep.equal([]));
  });

  function frame() {
    return cy.get<HTMLIFrameElement>('coding-box-unit-player iframe')
      .should('have.attr', 'title', 'Aufgabenplayer')
      .its('0.contentDocument.body').should('not.be.empty');
  }

  function visitBooklet(): void {
    const data = Cypress.Buffer.from(JSON.stringify({ id: 0, name: 'Booklet', units, currentUnitIndex: 0 })).toString('base64');
    cy.visit(`/#/replay/personA@code@booklet/UNIT/0?workspaceId=5&mode=booklet&auth=${token(true)}&unitsData=${encodeURIComponent(data)}`);
    cy.wait('@renewToken');
    cy.wait('@response');
    frame().should('contain.text', 'Answer A').and('have.attr', 'data-page', '0');
  }

  it('renews the token, navigates pages directly and replaces only responses for another person', () => {
    visitBooklet();
    cy.location('hash').should('not.include', 'auth=');
    cy.get('coding-box-units-replay .next-button').click();
    frame().should('have.attr', 'data-page', '1');
    cy.then(() => { expect(assetsRequests).to.equal(1); expect(responseRequests).to.equal(1); });
    cy.get('coding-box-units-replay .next-button').click();
    cy.wait('@response');
    frame().should('contain.text', 'Answer B').and('have.attr', 'data-page', '0');
    cy.then(() => { expect(assetsRequests).to.equal(1); expect(responseRequests).to.equal(2); });
  });

  describe('plugin-player 7.0', () => {
    beforeEach(() => {
      cy.fixture<string>('replay-player-7.html').then(html => { replayPlayer = html; });
    });

    it('restores the answer and navigates to the next page', () => {
      visitBooklet();
      frame().should('have.attr', 'data-mode', 'replay');
      cy.get('coding-box-units-replay .next-button').click();
      frame().should('have.attr', 'data-page', '1');
    });

    it('starts the player in print mode', () => {
      cy.visit(`/#/print-view/UNIT?workspaceId=5&auth=${token()}`);
      cy.wait('@assets');
      cy.wait('@response');
      frame().should('have.attr', 'data-mode', 'print');
    });
  });

  it('retains the latest route after an abandoned response and supports leaving and reopening replay', () => {
    visitBooklet();
    let release: () => void;
    let oldStarted = false;
    const gate = new Cypress.Promise<void>(resolve => { release = resolve; });
    cy.intercept('GET', '**/replay-response/**/OLD?*', request => {
      oldStarted = true;
      return gate.then(() => request.reply({ body: { response: { responses: [{ id: 'answer', content: '"obsolete"' }] } } }));
    }).as('oldResponse');
    cy.window().then(win => { win.location.hash = `/replay/personA@code@booklet/OLD/0?workspaceId=5&auth=${token()}`; });
    cy.wrap(null).should(() => expect(oldStarted).to.equal(true));
    cy.window().then(win => { win.location.hash = `/replay/personB@code@booklet/UNIT/0?workspaceId=5&auth=${token()}`; });
    cy.wait('@response');
    frame().should('contain.text', 'Answer B');
    cy.then(() => release());
    frame().should('not.contain.text', 'obsolete');
    cy.window().then(win => { win.location.hash = '/'; });
    cy.get('coding-box-replay').should('not.exist');
    cy.window().then(win => { win.location.hash = `/replay/personA@code@booklet/UNIT/0?workspaceId=5&auth=${token()}`; });
    cy.wait('@response');
    frame().should('contain.text', 'Answer A');
  });

  function stubCodingSession(cases: typeof units): void {
    cy.intercept('GET', '**/coding-job/77/replay-session*', { body: {
      units: cases.map(unit => ({ unitName: 'UNIT', unitAlias: 'Unit', variableId: unit.variableId,
        variablePage: unit.variablePage, personLogin: unit.testPerson.split('@')[0], personCode: 'code', bookletName: 'booklet' })),
      progress: {}, notes: {}, job: { status: 'active', allowComments: true }, serverTimings: {}
    } });
    cy.intercept('PUT', '**/coding-job/77/status', { body: {} });
  }

  function startPendingSave(unitCount = 1): () => void {
    stubCodingSession(units.slice(0, unitCount));
    let release: () => void;
    let saving = false;
    const gate = new Cypress.Promise<void>(resolve => { release = resolve; });
    cy.intercept('POST', '**/coding-job/77/progress', request => {
      saving = true;
      return gate.then(() => request.reply({ body: {} }));
    }).as('save');
    cy.intercept('POST', '**/coding-job/77/submit', { body: {} }).as('submit');
    cy.visit(`/#/replay/personA@code@booklet/UNIT/0?workspaceId=5&codingJobId=77&mode=coding&auth=${token(true)}`);
    cy.wait('@renewToken');
    cy.wait('@response');
    frame().should('contain.text', 'Answer A');
    cy.press('1');
    cy.wrap(null).should(() => expect(saving).to.equal(true));
    return () => release();
  }

  function openCodingJob(cases = units.slice(0, 2)): void {
    stubCodingSession(cases);
    cy.intercept('POST', '**/coding-job/77/progress', { body: {} }).as('save');
    cy.visit(`/#/replay/personA@code@booklet/UNIT/0?workspaceId=5&codingJobId=77&mode=coding&auth=${token(true)}`);
    cy.wait('@renewToken');
    frame().should('contain.text', 'Answer A');
  }

  it('uses Enter to advance after a click without coding the next person, then accepts Space', () => {
    openCodingJob([units[0], units[2]]);
    cy.get('[data-code-id="1"]').click().should('have.focus');
    cy.wait('@save').its('request.body.testPerson').should('equal', units[0].testPerson);
    cy.get('.next-button').should('be.enabled');
    cy.press(Cypress.Keyboard.Keys.ENTER);
    frame().should('contain.text', 'Answer B');
    cy.get('.current-position').should('have.text', '2');
    cy.get('[data-code-id="1"]').should('have.focus');
    cy.press(Cypress.Keyboard.Keys.ENTER);
    cy.get('.next-button').should('be.disabled');
    cy.get('[data-code-id="1"]').should('have.attr', 'aria-pressed', 'false');
    cy.get('[data-code-id="2"]').focus();
    cy.press(Cypress.Keyboard.Keys.SPACE);
    cy.wait('@save').its('request.body').then(body => {
      expect(body.testPerson).to.equal(units[2].testPerson);
      expect(body.selectedCode.id).to.equal(2);
    });
    cy.get('@save.all').should('have.length', 2);
  });

  it('advances once when ArrowRight is pressed before the initial save returns', () => {
    const release = startPendingSave(2);
    cy.press(Cypress.Keyboard.Keys.RIGHT);
    cy.get('.current-position').should('have.text', '1');
    cy.then(release);
    cy.wait('@save');
    cy.get('.current-position').should('have.text', '2');
    cy.get('@save.all').should('have.length', 1);
  });

  it('keeps player controls local and lets a passive answer forward coding and navigation', () => {
    openCodingJob();
    frame().then(body => {
      const doc = body.ownerDocument;
      const field = body.appendChild(doc.createElement('textarea'));
      field.focus();
      for (const key of ['2', 'Enter', 'ArrowRight']) {
        field.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      }
      const answer = body.querySelector('main')!;
      answer.tabIndex = 0;
      answer.focus();
      answer.dispatchEvent(new KeyboardEvent('keydown', { key: '1', code: 'Numpad1', bubbles: true }));
    });
    cy.wait('@save').its('request.body.selectedCode.id').should('equal', 1);
    cy.get('.next-button').should('be.enabled');
    frame().then(body => {
      body.querySelector('main')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    cy.get('.current-position').should('have.text', '2');
    cy.get('@save.all').should('have.length', 1);
  });

  it('keeps the active case when Enter activates pause or comment and lets Tab reach a coded case', () => {
    openCodingJob();
    cy.press('1');
    cy.wait('@save');
    cy.get('.pause-button').focus();
    cy.press('2');
    cy.get('.pause-button').trigger('keydown', { key: '-', code: 'Minus' });
    cy.focused().type('{enter}');
    cy.get('.resume-button').should('have.focus');
    cy.focused().type('{enter}');
    cy.get('.pause-dialog').should('not.exist');
    cy.get('.comment-button').focus();
    cy.focused().type('{enter}');
    cy.get('coding-box-coding-job-comment-dialog textarea').should('have.focus');
    cy.contains('coding-box-coding-job-comment-dialog button', 'Abbrechen').click();
    cy.get('coding-box-coding-job-comment-dialog').should('not.exist');
    cy.get('.comment-button').should('have.focus');
    cy.get('[data-code-id="1"]').should('have.attr', 'aria-pressed', 'true');
    cy.get('.current-position').should('have.text', '1');
    cy.get('@save.all').should('have.length', 1);

    cy.get('.deselect-container input').focus();
    cy.press(Cypress.Keyboard.Keys.SPACE);
    cy.get('.deselect-container input').should('not.be.checked');
    cy.get('[data-code-id="1"]').focus();
    cy.press('2');
    cy.press(Cypress.Keyboard.Keys.RIGHT);
    cy.get('.current-position').should('have.text', '2');
    cy.get('.navigate-button').focus();
    cy.focused().type('{enter}');
    cy.get('.navigation-table th [role="button"]').first().should('have.focus');
    cy.get('.navigation-table th [role="button"]').last().focus();
    cy.press(Cypress.Keyboard.Keys.TAB);
    cy.get('.navigation-table tbody button').should('have.focus').and('contain.text', 'UNIT_VAR1');
    cy.press(Cypress.Keyboard.Keys.SPACE);
    cy.get('.navigation-table').should('not.exist');
    cy.get('.current-position').should('have.text', '1');
    cy.get('@save.all').should('have.length', 1);
  });

  it('keeps the player and focused codes visible in short and stacked views', () => {
    openCodingJob();
    for (const [width, height] of [[1280, 520], [320, 256], [320, 800]]) {
      cy.viewport(width, height);
      cy.get('coding-box-unit-player iframe').should('be.visible').invoke('height').should('be.greaterThan', 0);
      cy.get('.pause-button').focus();
      cy.press(Cypress.Keyboard.Keys.TAB);
      cy.get('[data-code-id="1"]').should('have.focus').should(row => {
        const element = row[0];
        const rect = element.getBoundingClientRect();
        const hit = element.ownerDocument.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
        expect(element.contains(hit), 'focused code visible').to.equal(true);
      });
      cy.get('.notes-field textarea').focus().should(field => {
        const rect = field[0].getBoundingClientRect();
        const panel = field[0].closest('.selector-content')!.getBoundingClientRect();
        expect(rect.top).to.be.at.least(panel.top - 1);
        expect(rect.bottom).to.be.at.most(panel.bottom + 1);
      });
    }
  });

  it('keeps resizing separate from coding and saves each code to its own case', () => {
    cy.viewport(1366, 900);
    openCodingJob();
    cy.press('1');
    cy.wait('@save').its('request.body').then(body => {
      expect(body.variableId).to.equal('VAR1');
      expect(body.selectedCode.id).to.equal(1);
    });

    cy.get('.replay-content [role="separator"]').as('handle').focus();
    cy.get('@handle').invoke('attr', 'aria-valuenow').then(width => {
      cy.press(Cypress.Keyboard.Keys.RIGHT);
      cy.get('@handle').should('have.attr', 'aria-valuenow', String(Number(width) - 10));
    });
    cy.press('2');
    cy.get('@handle').trigger('keydown', { key: '-', code: 'Minus' });
    cy.get('.code-row[data-code-id="1"]').should('have.class', 'selected');
    cy.get('@handle').blur();
    cy.press(Cypress.Keyboard.Keys.RIGHT);
    frame().should('have.attr', 'data-page', '1');
    cy.press('2');
    cy.wait('@save').its('request.body').then(body => {
      expect(body.variableId).to.equal('VAR2');
      expect(body.selectedCode.id).to.equal(2);
    });
    cy.get('@save.all').should('have.length', 2);
  });

  it('shows a single backend warning for a failed save and checks recovery without repeating the write', () => {
    cy.viewport(1240, 700);
    stubCodingSession([units[0]]);
    cy.intercept('POST', '**/coding-job/77/progress', {
      statusCode: 500, headers: { 'X-Request-Id': 'failed-progress' }, body: {}
    }).as('failedSave');
    cy.intercept('GET', '**/api/health/ready', { body: { status: 'ok' } }).as('ready');
    cy.intercept({ method: 'GET', url: '**/api/health/ready', times: 1 }, { statusCode: 503 }).as('unavailable');
    cy.visit(`/#/replay/personA@code@booklet/UNIT/0?workspaceId=5&codingJobId=77&mode=coding&auth=${token(true)}`);
    cy.wait('@renewToken');
    cy.wait('@response');
    frame().should('contain.text', 'Answer A');
    cy.press('1');
    cy.wait('@failedSave');
    cy.get('.backend-outage[role=alert]').should('have.length', 1).and('be.visible');
    cy.get('.app-main').should(main => {
      expect(main[0].scrollHeight).to.equal(main[0].clientHeight);
    });
    cy.get('.backend-outage summary').click();
    cy.get('.backend-outage details').should('contain.text', 'failed-progress');
    cy.get('.backend-outage button').click();
    cy.wait('@unavailable');
    cy.get('.backend-outage').should('have.length', 1);
    cy.get('.other-error, mat-snack-bar-container, .completion-dialog').should('not.exist');
    cy.get('.backend-outage button').click();
    cy.wait('@ready');
    cy.get('.backend-outage').should('not.exist');
    cy.get('@failedSave.all').should('have.length', 1);
    cy.get('.completion-dialog').should('not.exist');
  });

  it('keeps focus in the pause dialog when the final save completes until the job resumes', () => {
    const release = startPendingSave();
    cy.get('.pause-button').click();
    cy.get('.pause-dialog .resume-button').should('have.focus');
    cy.then(() => release());
    cy.wait('@save');
    cy.get('.pause-button').should('not.exist');
    cy.get('.completion-dialog').should('not.exist');
    cy.get('.resume-button').trigger('keydown', { key: '-', code: 'Minus' });
    cy.get('.code-row[data-code-id="1"]').should('have.class', 'selected');
    cy.press(Cypress.Keyboard.Keys.TAB);
    cy.get('.resume-button').should('have.focus');
    cy.press(Cypress.Keyboard.Keys.SPACE);
    cy.get('.pause-dialog').should('not.exist');
    cy.get('.completion-dialog .close-button').should('have.focus');
    cy.press(Cypress.Keyboard.Keys.SPACE);
    cy.get('.completion-dialog').should('not.exist');
    cy.get('@save.all').should('have.length', 1);
    cy.get('@submit.all').should('have.length', 0);
  });

  it('keeps Tab and Enter in the comment dialog when the last code finishes saving', () => {
    const release = startPendingSave();
    cy.get('.comment-button').click();
    cy.get('coding-box-coding-job-comment-dialog textarea').type('Test');
    cy.then(release);
    cy.wait('@save');
    cy.get('.pause-button').should('not.exist');
    cy.get('.completion-dialog').should('not.exist');
    cy.get('coding-box-coding-job-comment-dialog textarea').should('have.focus');
    cy.press(Cypress.Keyboard.Keys.TAB);
    cy.contains('coding-box-coding-job-comment-dialog button', 'Abbrechen').should('have.focus');
    cy.focused().type('{enter}');
    cy.get('coding-box-coding-job-comment-dialog').should('not.exist');
    cy.get('.completion-dialog .close-button').should('have.focus');
    cy.get('@submit.all').should('have.length', 0);
  });

  it('waits for the comment to be saved and allows a retry before showing completion', () => {
    const release = startPendingSave();
    cy.intercept('GET', '**/api/health/ready', { body: { status: 'ok' } }).as('ready');
    cy.intercept('PUT', '**/coding-job/77/comment', { body: {} }).as('retry');
    cy.intercept({ method: 'PUT', url: '**/coding-job/77/comment', times: 1 }, { statusCode: 500, body: {} }).as('failure');
    cy.get('.comment-button').click();
    cy.get('coding-box-coding-job-comment-dialog').as('comment');
    cy.get('@comment').find('textarea').type('Test');
    cy.then(release);
    cy.wait('@save');
    cy.get('.pause-button').should('not.exist');
    cy.clock(Date.now(), ['setInterval', 'clearInterval']);
    cy.get('@comment').contains('button', 'Speichern').click();
    cy.wait('@failure');
    cy.get('.backend-outage').should('be.visible');
    cy.get('@comment').find('[role=alert]').should('not.exist');
    // Keep focus inside the modal while the automatic readiness check runs.
    cy.tick(10000);
    cy.wait('@ready');
    cy.clock().then(clock => clock.restore());
    cy.get('.backend-outage').should('not.exist');
    cy.get('@comment').find('textarea').should('have.value', 'Test');
    cy.get('.completion-dialog').should('not.exist');
    cy.get('@comment').contains('button', 'Speichern').click();
    cy.wait('@retry').its('request.body.comment').should('equal', 'Test');
    cy.get('.completion-dialog .close-button').should('have.focus');
    cy.get('@submit.all').should('have.length', 0);
  });

  it('waits for case navigation to close before focusing completion', () => {
    const release = startPendingSave();
    cy.get('.navigate-button').click();
    const navigation = 'coding-box-navigate-coding-cases-dialog';
    // Wait for Material to finish opening and move focus before releasing the pending save.
    cy.get(navigation).should('be.visible').should(dialog => {
      expect(dialog[0].contains(dialog[0].ownerDocument.activeElement)).to.equal(true);
    });
    cy.then(release);
    cy.wait('@save');
    cy.get('.pause-button').should('not.exist');
    cy.get('.completion-dialog').should('not.exist');
    cy.get(navigation).find('[mat-dialog-actions] button').focus().should('have.focus');
    cy.press(Cypress.Keyboard.Keys.SPACE);
    cy.get(navigation).should('not.exist');
    cy.get('.completion-dialog .close-button').should('have.focus');
    cy.get('@submit.all').should('have.length', 0);
  });

  it('restores unsaved coding notes and the selected case before loading the player', () => {
    stubCodingSession(units.slice(0, 2));
    cy.intercept('POST', '**/coding-job/77/notes', { delay: 150, body: {} }).as('recoveredNotes');
    const key = 'personA@code@booklet::booklet::UNIT::VAR2';
    cy.visit(`/#/replay/personA@code@booklet/UNIT/0?workspaceId=5&codingJobId=77&mode=coding&auth=${token(true)}`, {
      onBeforeLoad(win) {
        win.sessionStorage.setItem('coding-box-session-recovery:replay-active-coding-state', JSON.stringify({
          key: 'replay-active-coding-state', version: 1, createdAt: Date.now(), expiresAt: Date.now() + 60000,
          data: { workspaceId: 5, codingJobId: 77, mode: 'coding', currentUnitIndex: 1,
            testPerson: 'personA@code@booklet', unitId: 'UNIT', page: '1', originResponseId: null,
            coding: { codingJobId: 77, currentVariableId: 'VAR2', selectedCodes: [], pendingSelections: [],
              openUnitKeys: [], notes: [[key, 'Unsaved recovered note']], codingJobComment: '' } }
        }));
      }
    });
    cy.wait('@renewToken');
    cy.wait('@recoveredNotes').its('request.body').should('include', { variableId: 'VAR2', notes: 'Unsaved recovered note' });
    frame().should('have.attr', 'data-page', '1');
    cy.get('coding-box-code-selector .support-toggle').should('have.attr', 'aria-expanded', 'true');
    cy.get('coding-box-code-selector textarea').should('have.value', 'Unsaved recovered note');
    cy.window().then(win => expect(win.sessionStorage.getItem('coding-box-session-recovery:replay-active-coding-state')).to.equal(null));
  });
});
