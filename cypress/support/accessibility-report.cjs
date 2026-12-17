const fs = require('node:fs');
const path = require('node:path');
const states = require('./accessibility-states.json');

function renderMarkdown({ scans, missing, durationMs }) {
  const lines = [
    '## Barrierefreiheit der Kodierbox',
    '',
    'Die Befunde ändern das Cypress-Testergebnis nicht. Geprüft wird die Kodierbox ohne die Inhalte eingebetteter Player.',
    'Die Prüfung umfasst auch Empfehlungen von axe-core und ist kein Nachweis der WCAG-Konformität.',
    '',
    `**${scans.length} von ${Object.keys(states).length} Ansichten geprüft** · ${durationMs} ms reine Scanzeit`,
    ''
  ];
  if (missing.length) lines.push(`Ohne Messergebnis – ${missing.map(id => states[id]).join(', ')}`, '');
  if (!scans.length) return lines.join('\n');

  lines.push(
    '| Ansicht | Befunde | Regeln zur manuellen Prüfung | Scanzeit |',
    '| --- | ---: | ---: | ---: |'
  );
  for (const scan of scans) {
    lines.push(`| ${states[scan.state]} | ${scan.violations.length} | ${scan.incomplete.length} | ${scan.durationMs} ms |`);
  }
  lines.push('', `axe-core ${scans[0].axeVersion} · Jede Regel zählt pro Ansicht einmal. Die Details nennen die Anzahl betroffener Elemente und jeweils ein Beispiel. Alle Positionen stehen in der JSON-Datei.`, '');
  for (const scan of scans) {
    if (!scan.violations.length && !scan.incomplete.length) continue;
    lines.push(`### ${states[scan.state]}`, '');
    for (const [label, rules] of [['Befund', scan.violations], ['Manuell prüfen', scan.incomplete]]) {
      for (const rule of rules) {
        const category = rule.tags.includes('best-practice') ? ' · Best Practice' : '';
        const help = rule.help.replaceAll('<', '&lt;').replaceAll('>', '&gt;');
        lines.push(`- **${label}** (${rule.impact || '–'}${category}) [${rule.id}](${rule.helpUrl}) · ${help} (${rule.targets.length})`);
        if (rule.targets[0]) lines.push(`  - \`${rule.targets[0]}\``);
      }
    }
    lines.push('');
  }
  return lines.join('\n');
}

function writeAccessibilityReport(directory, { revision, sourceDirty, pipelineId, browser, generatedAt }, recorded) {
  const scans = Array.from(recorded.values());
  const report = {
    schemaVersion: 1, revision, sourceDirty, pipelineId, browser, generatedAt,
    durationMs: scans.reduce((total, scan) => total + scan.durationMs, 0),
    missing: Object.keys(states).filter(id => !recorded.has(id)),
    scans
  };
  fs.writeFileSync(path.join(directory, 'accessibility.json'), JSON.stringify(report, null, 2) + '\n');
  fs.writeFileSync(path.join(directory, 'accessibility.md'), renderMarkdown(report));
}

module.exports = { writeAccessibilityReport };
