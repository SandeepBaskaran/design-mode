import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { renderHoverGuideView } from './hover-guide';

const stubIcon = (name: string) => `<svg data-icon="${name}"></svg>`;

describe('renderHoverGuideView', () => {
  it('renders visual status comparison, Chrome toolbar guide, and disabled consent button before consent', () => {
    const html = renderHoverGuideView(
      { browser: 'chrome', consentChecked: false },
      { icon: stubIcon },
    );

    assert.match(html, /Hover is off in responsive mode/);
    assert.match(html, /Hover preview/);
    assert.match(html, /Tap to select/);
    assert.match(html, /Add device type/);
    assert.match(html, /Mobile \(no touch\)/);
    assert.match(html, /Returns to normal on its own/);
    assert.ok((html.match(/<li\b/g) || []).length >= 2);
    assert.match(html, /data-dm-action="hover-guide-consent"/);
    assert.doesNotMatch(html, /data-dm-action="hover-guide-consent"[^>]*checked/);
    assert.match(html, /data-dm-action="hover-guide-proceed"[^>]*disabled/);
  });

  it('enables the continue button once consent is checked', () => {
    const html = renderHoverGuideView(
      { browser: 'chrome', consentChecked: true },
      { icon: stubIcon },
    );

    assert.match(html, /data-dm-action="hover-guide-consent"[^>]*checked/);
    assert.doesNotMatch(html, /data-dm-action="hover-guide-proceed"[^>]*disabled/);
  });

  it('renders Firefox and Safari responsive toolbar guides with at least two steps', () => {
    const firefoxHtml = renderHoverGuideView(
      { browser: 'firefox', consentChecked: false },
      { icon: stubIcon },
    );
    assert.match(firefoxHtml, /Touch simulation: OFF/);
    assert.ok((firefoxHtml.match(/<li\b/g) || []).length >= 2);

    const safariHtml = renderHoverGuideView(
      { browser: 'safari', consentChecked: false },
      { icon: stubIcon },
    );
    assert.match(safariHtml, /Docked Web Inspector/);
    assert.ok((safariHtml.match(/<li\b/g) || []).length >= 2);
  });
});
