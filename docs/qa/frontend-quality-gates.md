# Frontend quality gates

For frontend changes in feature branches and pull requests targeting `develop`,
the required GitLab job `test-frontend` runs the complete frontend unit suite in
one native zoneless environment, with coverage, quality-gate regression tests,
and the E2E workflow plan check. It rejects failures and publishes
JUnit and Cobertura reports even when tests fail.

`test-backend` runs every test target except the frontend, independently of the
last commit. It rejects backend test failures and empty suites; valid Nx task
results can still be reused from cache. `lint-app`
runs every project's lint target once and rejects failures, including frontend
changes preceding a final documentation or CI commit. `build-app` builds the
production frontend once and builds affected backend projects separately.
`test-browser` runs all mocked end-to-end regressions against that production
artifact using `frontend:serve-static`; it does not rebuild the frontend.
The E2E cache includes a deterministic SHA-256 fingerprint of every file path and
file content in `dist/apps/frontend`, computed by
`scripts/qa/hash-frontend-artifact.mjs`. Changed, added, removed, or renamed assets
invalidate cached results even though Nx ignores `dist`. Identical bytes retain
the fingerprint regardless of timestamps. A missing build has its own fingerprint
so dev-server E2E can still start before a disk build exists.
Each browser suite runs once; migration wrappers no longer import other spec files.
The same job runs the existing component suites with Cypress's native zoneless
mount adapter. Component screenshots and videos use separate artifact folders.
Both browser targets fail when a discovered spec executes zero tests. Component
specs compile up front (`justInTimeCompile: false`) to avoid Cypress 15's webpack
JIT startup race, and run before E2E in the same job. Test retries remain disabled.
Same-repository GitHub feature PRs targeting `develop` use the complete branch
push pipeline; the duplicate external PR pipeline is suppressed. Dependency
scanning and database checks also run in that branch pipeline. Remaining external
PR pipelines, including PRs targeting `main` and fallback cases with incomplete
metadata, pull the same official upstream base images directly because the
project bot has no group Dependency Proxy access. Regular branch pipelines retain
the proxy. Project registry images and all checks stay enabled.
Live Replay and Keycloak authentication remain separate integration jobs and
exercise the production frontend with their disposable backend environments.
All Cypress suites now publish JUnit and JSON results. The required
`test-e2e-report` job combines the three browser suites and the backend integration evidence from the workflow job before publication. The
workflow catalog, execution criteria, local commands and known gaps are described
in [E2E coverage](e2e-coverage.md).

For pull requests targeting `main`, `test-main-pr-frontend` enables the same
zoneless coverage gate inside the existing test image and copies reports from the
stopped container before artifact upload. `lint-main-pr-frontend` rejects failures.

Run the same frontend checks locally, sequentially, with `.nvmrc`'s Node version:

```sh
npx nx run frontend:test-quality-gates
npx nx lint frontend
npx nx run frontend:test --configuration=ci --maxWorkers=2
npx nx run frontend:e2e-coverage
npx nx build frontend --configuration=production
npx nx run frontend:e2e --configuration=ci --browser=electron
npx nx run frontend:component-test --browser=electron
```

Every frontend unit test asserts that Zone.js is absent. Async timer and polling
regressions use Jest's native fake timers rather than Angular's Zone.js-based
`fakeAsync` helpers. Rendering regressions await Angular stability to verify
change notifications. There is no second Jest configuration or test allowlist.

Jest recycles Angular workers exceeding 1 GB after a test file finishes, so
parallel coverage runs do not retain every component graph in memory.

The coverage thresholds remain at 60% for statements, branches, functions, and
lines, with the existing source selection unchanged. Reports are written to
`coverage/apps/frontend/` (HTML, LCOV, JSON, Cobertura and JUnit) and retained for
seven days in GitLab.

The former generic prototype smoke suite is removed because it swallowed method
and callback failures while increasing coverage. Its three concrete review
regressions now run with the actual component in Angular TestBed.
The generated migration inventory and its fingerprint checks were retired on
2026-11-09. They recorded source changes without executing behavior tests and
required updates after routine UI changes. The historical migration audit and
risk matrix remain documentation; the normal unit, component, browser and live
suites enforce the regression checks. New source changes no longer require an
inventory refresh or an individual migration approval.

`apps/frontend/.eslintrc.cjs` retains the repository's TypeScript rules and adds
Angular rules plus syntax, control flow, and accessibility checks for external and
inline templates. Warnings fail the Nx lint target. Angular classes resolve
dependencies with `inject()`, enforced by lint. Constructors retain initialization
logic, and optional dependencies use nullable `inject()` results. Ordinary model,
error, and explicitly constructed factory classes retain their constructor APIs.
Application components must explicitly use `OnPush`; inputs and queries use the
signal APIs, and outputs use `output()`. Lint also requires signal properties to
be readonly. Test hosts are exempt from these migration rules so they can exercise
legacy integrations and change detection behavior. The quality-gate fixtures
verify that legacy application declarations fail and modern declarations pass.
Application components use the `coding-box-` selector prefix, enforced by lint.
The duration editor retains `iqb-formly-duration` because the metadata library
reads its numeric inputs through that host selector. Its lint exception is limited
to the duration component. Test doubles can retain third-party selectors.
Templates use direct `class` and `style` bindings; lint rejects unnecessary `ngClass`
bindings in external and inline templates. Template-only component members are
`protected`; inputs, outputs, and
members accessed by component consumers retain their public contract. Lifecycle
hooks explicitly implement the corresponding Angular interfaces.

The frontend Jest configuration explicitly selects `ts-node` and loads after
other project configurations without setting `TS_NODE_COMPILER_OPTIONS`.

`frontend:test-quality-gates` tests invalid templates, inaccessible external and
inline controls, configuration loading, and CI wiring. An isolated Nx/Git fixture
executes the actual lint job after a frontend change followed by a docs-only
commit, and verifies that frontend lint failures reject the job. A second Nx/Git
fixture executes the actual backend job after a backend change followed by a
docs-only commit: backend tests must run, frontend tests must stay excluded, and
a backend failure must reject the job. Artifact hashing
regressions cover content changes, additions, deletions, renames, and timestamps.
It also runs an isolated
Jest fixture twice using the actual workspace thresholds: full coverage passes,
while a passing test with uncovered functions fails the coverage gate.

Custom controls use a shared keyboard activation handler that returns `void`.
It delegates their own Enter/Space events to the existing click action and leaves
native key events from nested checkboxes and buttons unchanged. Component and
browser regressions cover nested checkbox selection and export-toast collapse.
The browser regressions use `cy.press()` for native key events. In the tested
Cypress/Electron runner, Enter dispatch does not activate a plain HTML button;
the nested-button browser regression therefore uses Space. Component tests
verify that both Enter and Space remain uncanceled on the native button, and the
browser regression separately exercises Enter on the custom toast header.


## Grenzen für Komplexität und Größe

Die gemeinsamen ESLint-Regeln in `config/quality/eslint-structure.cjs` gelten für
produktiven TypeScript-Code in Frontend und Backend. Die lokalen Regeln
`structure/complexity`, `structure/max-depth`, `structure/max-lines-per-function`
und `structure/max-lines` verwenden die Messung der gleichnamigen ESLint-Regeln:
Komplexität höchstens 20, Verschachtelung höchstens 4, höchstens 100 Zeilen pro
Funktion und 800 pro Datei. Leerzeilen und reine Kommentarzeilen zählen bei den
Zeilengrenzen nicht mit. Tests, Test-Factories, Mocks und Deklarationsdateien sind
davon ausgenommen. `api-dto` und Skripte liegen außerhalb dieses bestehenden
Lint-Geltungsbereichs.

`config/quality/structure-baseline.json` enthält die am 02.11.2026 gemessenen
Überschreitungen. Funktionsgrenzen gelten ausschließlich für die dort benannte
Funktion mit ihrem Klassen-/Namensraumkontext. Neue Methoden, Funktionen und
Klassen erhalten die Standardgrenzen, auch in einer Bestandsdatei. Identische
Namen in unterschiedlichen Klassen sowie Getter, Setter, statische Methoden und
Feldinitialisierungen haben getrennte Kennungen. Anonyme Rückrufe werden außerdem
an ihren tokenisierten Quelltext gebunden: Kommentare und Leerraum verändern die
Kennung nicht; geänderte anonyme Funktionen müssen die Standardgrenzen erfüllen.
Nur die Dateigröße hat naturgemäß eine Ausnahme für die gesamte Datei.

Die Regeln melden auch nicht mehr benötigte oder zu hohe Ausnahmen als Fehler.
Nach einer Verbesserung werden vorhandene Grenzen mit diesen Befehlen automatisch
abgesenkt oder entfernt, jeweils getrennt pro Anwendung:

```sh
npx nx run backend:prune-structure-baseline
npx nx run frontend:prune-structure-baseline
```

Diese Befehle können weder neue Ausnahmen hinzufügen noch bestehende Grenzen
erhöhen. Ein vergrößerter Bestandsbereich oder neue zu große Funktionen bleiben
anschließend Lint-Fehler. Die CI verändert die Baseline nicht selbst.

Beide Nx-Lint-Ziele und ihre bestehenden CI-Jobs verwenden dieselbe Konfiguration.
Nx berücksichtigt Änderungen an Regeln und Baseline in den gemeinsamen
Cache-Eingaben. `frontend:test-quality-gates` prüft die wirksamen Regeln beider
Anwendungen sowie Funktionsidentität, neue Funktionen innerhalb von Bestandsdateien,
veraltete Ausnahmen und die ausschließlich absenkende Aktualisierung.
