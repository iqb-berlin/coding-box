# Automatische Kodierung mit @iqb/responses

Die Kodierbox verwendet `CodingSchemeFactory.code` direkt aus `@iqb/responses`.
Für Validierung, Abhängigkeitsgraph und Kodierung gilt dieselbe installierte
Paketversion. Die Versionen der Bibliothek und ihrer Abhängigkeiten stehen in
`package-lock.json`. Es gibt keinen zusätzlichen Generierungsschritt.

## Verhalten bei einer Neuberechnung

Ein Wechsel von Code oder Score kann weitere Ableitungen wie `SUM_SCORE`
verändern. Die Umstellung selbst schreibt keine gespeicherten Ergebnisse um.
Vor einer Neuberechnung bestehender Daten sollten die betroffenen Schemata
und ihre abhängigen Variablen mit den bisherigen Ergebnissen verglichen werden.

### SOLVER

Die frühere [Anpassung für Responses 5.2.0](codebook-solver-compatibility-2026-10-15.md)
entfällt. Für beide Autocoderläufe gelten die SOLVER-Regeln von Responses.
Die folgenden Beispiele beziehen sich auf `@iqb/responses` 5.6.0 mit mathjs 15.3.0.

| Ausdruck | Eingabe A | Frühere Kodierbox | Jetzt |
| --- | --- | --- | --- |
| `ceil(${A})` | `0.000000000000001` | 1 | 0 |
| `${A} == 0 ? 1 : 0` | `0.000000000000001` | 0 | 1 |
| `${A} > 0 ? null : ${A}` | 1 | `DERIVE_ERROR` | Eine passende `IS_NULL`-Regel kann einen Code und Score vergeben. |
| `${A} / 0` | 1 | `DERIVE_ERROR` | `DERIVE_ERROR` |

### Mehrfachantworten mit ODER-Regeln

Responses 5.6.0 prüft die ODER-Verknüpfung für jeden einzelnen Antwortwert.
Bei `ANY` muss jeder Wert mindestens eine Regel erfüllen. Bei `ANY_OPEN`
genügt ein einziger Wert, der mindestens eine Regel erfüllt. Die frühere
Kodierbox verlangte in diesen Beispielen, dass der jeweils geprüfte Wert
beide Regeln gleichzeitig erfüllt.

Im Beispiel erhält die Antwort bei einem Treffer Code 1 und Score 1,
sonst Code 0 und Score 0. Die beiden Regeln lauten „gleich A“ oder „gleich B“.

| Einstellung | Antwort | Bedingung | Score bisher | Score jetzt |
| --- | --- | --- | --- | --- |
| `ANY` | `["A", "B"]` | Jeder Wert erfüllt mindestens eine Regel. | 0 | 1 |
| `ANY` | `["A", "C"]` | C erfüllt keine Regel. | 0 | 0 |
| `ANY_OPEN` | `["A", "C"]` | Ein Treffer genügt. A erfüllt die erste Regel. | 0 | 1 |
| `ANY_OPEN` | `["C", "B"]` | Der zweite Wert B genügt ebenfalls. | 0 | 1 |
| `ANY_OPEN` | `["C", "D"]` | Kein Wert erfüllt eine Regel. | 0 | 0 |

Wenn die Antwort die einzige Quelle einer `SUM_SCORE`-Ableitung ist,
steigt in den drei geänderten Fällen auch die Summe von 0 auf 1.

## Aufgaben der Kodierbox

`AutocoderAdapterService` ordnet öffentliche Aliasse und technische IDs zu,
übersetzt Variablenverweise in SOLVER-Ausdrücken und vereinheitlicht leere
Subforms. Er prüft mehrdeutige Zuordnungen vor der Kodierung und ordnet die
Ergebnisse den gespeicherten Variablen zu.

Die bestehende Exportregel aus [#741](https://github.com/iqb-berlin/coding-box/issues/741)
bleibt erhalten. Sind bei `SUM_SCORE` alle Quellen derselben Subform vollständig
kodiert und mit negativen Missing-Codes belegt, bleibt das Ziel nach der
Kodierung auf `DERIVE_PENDING`. Der Export bestimmt die Missing-Kategorie.
Das verhindert, dass eine Summe ausschließlich fehlender Werte als reguläre
Punktzahl gespeichert wird.

## Prüfung bei Paketupdates

Mit Node gemäß `.nvmrc` und den Abhängigkeiten aus `npm ci` ausführen.

```sh
npm ls @iqb/responses mathjs
npx nx test backend --runInBand --testPathPatterns='autocoder-adapter.service|coding-process.service|responses-compatibility'
npx nx build backend --configuration=production
```

Der Adaptertest vergleicht die Kodierbox mit der öffentlichen Factory und
prüft zusätzlich konkrete Werte, Status, Codes, Scores und abhängige Summen.
Der Test des Kodierprozesses prüft die gesonderte Missing-Behandlung.
Der [lokale Integrationstest](../scripts/e2e/codebook/README.md) vergleicht
die gespeicherten Ergebnisse mit dem direkten Aufruf derselben Bibliothek.
