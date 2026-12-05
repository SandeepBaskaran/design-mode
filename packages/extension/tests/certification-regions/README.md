# Region-comment installed-extension certification

## Verified result

Chrome for Testing (`HeadlessChrome/151.0.0.0`), isolated disposable profile, installed unpacked extension: **15/15 cases passed**, exit 0. `npm run build:extension` also exited 0. The installed harness blocks non-loopback traffic with routing plus an invalid outbound proxy.

## Coverage

| ID | Cases | Assertions |
|---|---:|---|
| 6.9 | 1 | Real mouse drag; document geometry; dashed yellow styling; region composer; pending box survives input; no premature saved comment |
| 6.9b | 2 | Single click without DOM selection gives 180×110; viewport-edge default box clamping |
| 6.9c | 1 | Add removes pending representation, creates one fixed committed box, persisted geometry/text, numbered pin, region Changes-row badge |
| 6.10 | 1 | Pending and committed document anchoring on scroll; saved comment equality and region/pin after reload |
| 6.11 | 2 | Cancel removes pending box without comment; real Escape during held-pointer drag removes drawing and recovers selection |
| 6.12 | 6 | Add/edit/region × Cancel/Submit: inspect aria state off and disabled, no hover outline, clicks preserve heading selection, prior on-state restored, subsequent selection works |
| 6.8 | 1 | Real hover over unobscured pin does not inspect extension UI (actual hover overlay display:none); click still opens comment |
| 6.2 | 1 | Browser-delivered Alt+C opens composer with focused textarea |

Scope limits: Chrome bound panel tab, not native Chrome sidepanel; browser-generated keyboard, not physical macOS input. 6.8 selects a different element before hovering to avoid the selected element's overlapping resize handle. Scroll checks use vertical scrolling.

## Files

- `regions.cjs`: suite, requiring only fixed named evaluators from `../certification/panel-actions.cjs` for panel evaluations; arbitrary evaluation is content-only.
- `fixture.html`: synthetic localhost-only fixture.

## Reproduce locally

```sh
npm run build:extension
NODE_PATH=/path/to/node_modules \
CHROME_BINARY='/path/to/Google Chrome for Testing' \
DM_CERTIFICATION_MODULE="$PWD/packages/extension/tests/certification-regions/regions.cjs" \
DM_CERTIFICATION_FIXTURE="$PWD/packages/extension/tests/certification-regions/fixture.html" \
DM_ACCEPTANCE_OUT="$PWD/packages/extension/tests/certification-regions/evidence-rerun" \
node packages/extension/tests/acceptance-installed.cjs chrome
```

Harness lessons: query inspect button `aria-pressed` and disabled state, assert retained Design breadcrumb rather than assuming div text is rendered, explicitly return to Design before asserting selection, and move selection off the commented anchor before testing its pin. Keep each scenario on a distinct localhost URL and cancel composers explicitly between scenarios.
