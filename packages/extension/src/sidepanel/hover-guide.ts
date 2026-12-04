// ============================================================
// Design Mode — Visual "Hover is off in responsive mode" guide
// ============================================================
//
// Shown full-panel when the inspected tab reports `(hover: none)` (touch
// emulation in the browser's responsive/device toolbar). Renders:
//   1. A visual status comparison (Hover preview OFF vs Tap to select ON).
//   2. A browser-aware visual DevTools toolbar diagram + compact 1-2-3 steps
//      so users see the exact setting to flip without wading through prose.
//   3. An explicit consent checkbox gating "Continue anyway — tap to select"
//      so users don't accidentally bypass the setting without noticing.
//
// Pure function (state in, HTML string out) for direct unit testing.

export type HoverGuideBrowser = 'chrome' | 'firefox' | 'safari';

export interface HoverGuideModel {
  browser: HoverGuideBrowser;
  consentChecked: boolean;
}

export interface HoverGuideDeps {
  icon: (name: any, size?: number) => string;
}

const SLASHED_CURSOR_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M5 4l13 5.3-5.2 1.4-1.5 5.3L5 4z" opacity="0.45"/>' +
  '<line x1="3" y1="3" x2="21" y2="21"/>' +
  '</svg>';

const TAP_RIPPLE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
  '<circle cx="12" cy="11" r="7" opacity="0.35"/>' +
  '<circle cx="12" cy="11" r="3"/>' +
  '<path d="M12 14v6"/>' +
  '</svg>';

function renderStatusCompare(): string {
  const tile = 'background:var(--dm-bg-secondary);border-radius:8px;padding:10px;display:flex;flex-direction:column;gap:6px;';
  const offTile = tile + 'border:1px dashed var(--dm-separator-strong);';
  const onTile = tile + 'border:1px solid var(--dm-separator);';
  const badgeBase = 'font-size:9px;font-weight:700;letter-spacing:0.4px;padding:2px 6px;border-radius:999px;text-transform:uppercase;line-height:1.2;';
  const offBadge = badgeBase + 'color:var(--dm-danger);background:var(--dm-danger-bg);border:1px solid var(--dm-danger-border);';
  const onBadge = badgeBase + 'color:var(--dm-success);background:var(--dm-success-bg);';

  return '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:12px;">' +
    '<div style="' + offTile + '">' +
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">' +
        '<span style="display:flex;color:var(--dm-text-dim);">' + SLASHED_CURSOR_SVG + '</span>' +
        '<span style="' + offBadge + '">Off</span>' +
      '</div>' +
      '<span style="font-size:11px;font-weight:600;color:var(--dm-text-secondary);">Hover preview</span>' +
    '</div>' +
    '<div style="' + onTile + '">' +
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">' +
        '<span style="display:flex;color:var(--dm-success);">' + TAP_RIPPLE_SVG + '</span>' +
        '<span style="' + onBadge + '">On</span>' +
      '</div>' +
      '<span style="font-size:11px;font-weight:600;color:var(--dm-text);">Tap to select</span>' +
    '</div>' +
  '</div>';
}

function renderChromeToolbarVisual(icon: HoverGuideDeps['icon']): string {
  const num = (n: number) =>
    '<span style="display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;border-radius:999px;background:var(--dm-accent);color:#fff;font-size:9px;font-weight:700;flex-shrink:0;">' + n + '</span>';
  const toolbarChip =
    'display:inline-flex;align-items:center;gap:4px;padding:3px 6px;border-radius:4px;font-size:10px;line-height:1.2;white-space:nowrap;';
  const menuBox =
    'background:var(--dm-bg);border:1px solid var(--dm-separator-strong);border-radius:6px;padding:4px;display:flex;flex-direction:column;gap:2px;font-size:10px;';

  return '<div style="display:flex;flex-direction:column;gap:6px;margin-bottom:10px;" aria-hidden="true">' +
    '<div style="background:var(--dm-bg);border:1px solid var(--dm-separator-strong);border-radius:7px;padding:6px 8px;display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">' +
      '<div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">' +
        '<span style="' + toolbarChip + 'background:var(--dm-bg-tertiary);border:1px solid var(--dm-separator-strong);color:var(--dm-text-secondary);">' +
          num(3) + ' Responsive ' + icon('chevronDown', 9) +
        '</span>' +
        '<span style="font-size:10px;color:var(--dm-text-dim);font-variant-numeric:tabular-nums;">390 × 844</span>' +
      '</div>' +
      '<div style="display:flex;align-items:center;gap:5px;">' +
        '<span style="' + toolbarChip + 'background:var(--dm-accent-bg);border:1px solid var(--dm-accent-border);color:var(--dm-accent);font-weight:600;">' +
          num(2) + ' Mobile (no touch) ' + icon('chevronDown', 9) +
        '</span>' +
        '<span style="display:inline-flex;align-items:center;gap:2px;padding:3px 5px;border-radius:4px;border:1px solid var(--dm-accent);background:var(--dm-accent-bg);color:var(--dm-accent);font-size:11px;font-weight:700;line-height:1;">' +
          num(1) + ' ⋮' +
        '</span>' +
      '</div>' +
    '</div>' +
    '<div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;">' +
      '<div style="' + menuBox + '">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;padding:3px 6px;border-radius:4px;color:var(--dm-text-dim);text-decoration:line-through;"><span>Mobile</span><span>×</span></div>' +
        '<div style="display:flex;align-items:center;justify-content:space-between;padding:3px 6px;border-radius:4px;background:var(--dm-success-bg);color:var(--dm-success);font-weight:600;"><span>Mobile (no touch)</span><span>✓</span></div>' +
        '<div style="display:flex;align-items:center;justify-content:space-between;padding:3px 6px;border-radius:4px;color:var(--dm-text-secondary);"><span>Desktop</span><span>✓</span></div>' +
      '</div>' +
      '<div style="' + menuBox + 'justify-content:center;">' +
        '<div style="font-size:9px;color:var(--dm-text-dim);padding:0 6px 2px;">⋮ Menu</div>' +
        '<div style="display:flex;align-items:center;gap:5px;padding:4px 6px;border-radius:4px;background:var(--dm-accent-bg);border:1px solid var(--dm-accent-border);color:var(--dm-accent);font-weight:600;">' +
          '<span style="display:flex;">' + icon('check', 10) + '</span>' +
          '<span>Add device type</span>' +
        '</div>' +
      '</div>' +
    '</div>' +
  '</div>';
}

function renderFirefoxToolbarVisual(): string {
  return '<div style="background:var(--dm-bg);border:1px solid var(--dm-separator-strong);border-radius:7px;padding:7px 8px;display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:10px;flex-wrap:wrap;" aria-hidden="true">' +
    '<span style="font-size:10px;color:var(--dm-text-dim);font-variant-numeric:tabular-nums;">Responsive · 390 × 844</span>' +
    '<span style="display:inline-flex;align-items:center;gap:5px;padding:3px 8px;border-radius:4px;background:var(--dm-accent-bg);border:1px solid var(--dm-accent-border);color:var(--dm-accent);font-size:10px;font-weight:600;">' +
      TAP_RIPPLE_SVG.replace('width="16" height="16"', 'width="12" height="12"') +
      ' Touch simulation: OFF' +
    '</span>' +
  '</div>';
}

function renderSafariVisual(icon: HoverGuideDeps['icon']): string {
  const pill = 'display:inline-flex;align-items:center;gap:5px;padding:4px 8px;border-radius:5px;background:var(--dm-bg);border:1px solid var(--dm-separator-strong);font-size:10px;color:var(--dm-text-secondary);';
  return '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:10px;" aria-hidden="true">' +
    '<span style="' + pill + '">' + icon('mousePointer2', 11) + ' Desktop Safari tab</span>' +
    '<span style="color:var(--dm-text-dim);font-size:11px;">+</span>' +
    '<span style="' + pill + 'border-color:var(--dm-accent-border);color:var(--dm-accent);background:var(--dm-accent-bg);">' + icon('panelRight', 11) + ' Docked Web Inspector</span>' +
  '</div>';
}

export function renderHoverGuideView(model: HoverGuideModel, deps: HoverGuideDeps): string {
  const { icon } = deps;
  const card = 'background:var(--dm-bg-secondary);border:1px solid var(--dm-separator);border-radius:8px;padding:12px;';
  const kbd = (t: string) =>
    '<span style="display:inline-block;padding:1px 5px;border-radius:4px;background:var(--dm-bg-tertiary);border:1px solid var(--dm-separator-strong);color:var(--dm-text);font-size:10px;font-weight:600;vertical-align:baseline;">' + t + '</span>';
  const stepBadge = (n: number) =>
    '<span style="display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;border-radius:999px;background:var(--dm-accent-bg);border:1px solid var(--dm-accent-border);color:var(--dm-accent);font-size:10px;font-weight:700;flex-shrink:0;margin-top:1px;">' + n + '</span>';
  const stepRow = (n: number, html: string) =>
    '<li style="display:flex;align-items:flex-start;gap:8px;margin:0;font-size:11px;line-height:1.45;color:var(--dm-text-secondary);">' +
      stepBadge(n) +
      '<span style="flex:1;min-width:0;overflow-wrap:anywhere;">' + html + '</span>' +
    '</li>';

  const browserVisual = model.browser === 'safari'
    ? renderSafariVisual(icon)
    : model.browser === 'firefox'
    ? renderFirefoxToolbarVisual()
    : renderChromeToolbarVisual(icon);

  const steps = model.browser === 'safari'
    ? stepRow(1, 'Use a normal Safari tab (desktop pointer) for hover preview') +
      stepRow(2, 'Open ' + kbd('Docked Web Inspector') + ' to pick elements')
    : model.browser === 'firefox'
    ? stepRow(1, kbd('Touch simulation') + ' → ' + kbd('OFF')) +
      stepRow(2, 'Resize viewport freely — hover works at any width')
    : stepRow(1, kbd('⋮') + ' → ' + kbd('Add device type') + ' <span style="color:var(--dm-text-dim);">(if hidden)</span>') +
      stepRow(2, 'Pick ' + kbd('Mobile (no touch)') + ' or ' + kbd('Desktop')) +
      stepRow(3, 'Keep ' + kbd('Responsive') + ' · drag to any width');

  const consentBoxStyle =
    'display:flex;align-items:center;gap:9px;padding:10px;border-radius:6px;cursor:pointer;margin-bottom:10px;' +
    (model.consentChecked
      ? 'background:var(--dm-accent-bg);border:1.5px solid var(--dm-accent-border);'
      : 'background:var(--dm-bg);border:1.5px dashed var(--dm-separator-strong);');

  const proceedBtnStyle =
    'display:flex;align-items:center;justify-content:center;gap:6px;width:100%;padding:9px 12px;border-radius:6px;font-size:12px;font-weight:600;font-family:inherit;' +
    (model.consentChecked
      ? 'background:var(--dm-text);border:1px solid var(--dm-text);color:var(--dm-bg);cursor:pointer;'
      : 'background:var(--dm-btn-bg-disabled);border:1px solid var(--dm-btn-border-disabled);color:var(--dm-text-dim);cursor:not-allowed;opacity:0.75;');

  return '<div style="padding:14px;">' +
    '<div style="display:flex;align-items:center;gap:8px;margin-bottom:12px;">' +
      '<span style="display:flex;color:var(--dm-text-secondary);">' + icon('mousePointer2', 14) + '</span>' +
      '<span style="font-size:14px;font-weight:600;color:var(--dm-text);">Hover is off in responsive mode</span>' +
    '</div>' +

    renderStatusCompare() +

    '<div style="' + card + 'margin-bottom:12px;">' +
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;">' +
        '<span style="font-size:11px;font-weight:600;color:var(--dm-text);">Browser toolbar setup</span>' +
        '<span style="font-size:9px;font-weight:700;letter-spacing:0.4px;text-transform:uppercase;padding:2px 6px;border-radius:999px;background:var(--dm-accent-bg);border:1px solid var(--dm-accent-border);color:var(--dm-accent);">Recommended</span>' +
      '</div>' +
      browserVisual +
      '<ol style="margin:0 0 10px 0;padding:0;list-style:none;display:flex;flex-direction:column;gap:7px;">' + steps + '</ol>' +
      '<div style="display:flex;align-items:center;gap:6px;padding-top:8px;border-top:1px solid var(--dm-separator);font-size:10px;color:var(--dm-text-secondary);">' +
        '<span style="width:6px;height:6px;border-radius:999px;background:var(--dm-success);flex-shrink:0;"></span>' +
        '<span>Returns to normal on its own when hover is available again.</span>' +
      '</div>' +
    '</div>' +

    '<div style="' + card + '">' +
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:8px;">' +
        '<div style="display:flex;align-items:center;gap:6px;">' +
          '<span style="display:flex;color:var(--dm-yellow);">' + icon('alertTriangle', 12) + '</span>' +
          '<span style="font-size:10px;font-weight:700;letter-spacing:0.4px;text-transform:uppercase;color:var(--dm-text-secondary);">Tap-only mode</span>' +
        '</div>' +
        '<span style="font-size:9px;font-weight:700;letter-spacing:0.3px;padding:2px 6px;border-radius:999px;' +
          (model.consentChecked
            ? 'color:var(--dm-success);background:var(--dm-success-bg);'
            : 'color:var(--dm-yellow);background:rgba(251,191,36,0.12);border:1px solid rgba(251,191,36,0.3);') +
        '">' + (model.consentChecked ? 'Confirmed' : 'Tick to unlock') + '</span>' +
      '</div>' +
      '<label style="' + consentBoxStyle + '">' +
        '<input type="checkbox" data-dm-action="hover-guide-consent"' + (model.consentChecked ? ' checked' : '') + ' style="width:15px;height:15px;accent-color:var(--dm-accent);margin:0;cursor:pointer;flex-shrink:0;"/>' +
        '<span style="font-size:11px;line-height:1.35;color:var(--dm-text);font-weight:500;">Hover preview stays off — <span style="color:var(--dm-text-secondary);font-weight:400;">tap elements to select</span></span>' +
      '</label>' +
      '<button type="button" data-dm-action="hover-guide-proceed"' + (model.consentChecked ? '' : ' disabled aria-disabled="true"') + ' style="' + proceedBtnStyle + '">Continue anyway — tap to select</button>' +
    '</div>' +
  '</div>';
}
