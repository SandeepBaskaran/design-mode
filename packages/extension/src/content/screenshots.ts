// ============================================================
// Design Mode — Screenshots
// Captures the visible viewport via browser.tabs.captureVisibleTab and
// crops to the selected element when needed. The previous SVG-foreignObject
// approach was unreliable because it can't paint cross-origin images,
// background-image URLs, or external fonts — most real pages came out blank.
// ============================================================

import { setOverlaysHiddenForCapture } from './overlays';
import { setGuidesHiddenForCapture } from './measure-guides';
import { setPinsHiddenForCapture } from './comments';

export interface ScreenshotCaptureResult {
  dataUrl: string | null;
  error?: string;
  errorCode?: string;
}

// Wait up to `frames` animation frames, bounded by `maxWaitMs` so backgrounded
// or occluded tabs where requestAnimationFrame is throttled never stall tool calls.
function waitForNextPaint(frames = 2, maxWaitMs = 150): Promise<void> {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
    return new Promise((resolve) => setTimeout(resolve, 16));
  }
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(done, maxWaitMs);
    const step = (remaining: number) => {
      if (settled) return;
      if (remaining <= 0) { done(); return; }
      requestAnimationFrame(() => step(remaining - 1));
    };
    requestAnimationFrame(() => step(frames - 1));
  });
}

export async function captureViewportScreenshotWithStatus(): Promise<ScreenshotCaptureResult> {
  try {
    const response = await browser.runtime.sendMessage({ type: 'CAPTURE_VIEWPORT' });
    if (response?.dataUrl) return { dataUrl: response.dataUrl };
    return {
      dataUrl: null,
      error: typeof response?.error === 'string' ? response.error : undefined,
      errorCode: typeof response?.errorCode === 'string' ? response.errorCode : undefined,
    };
  } catch (err) {
    return {
      dataUrl: null,
      error: err instanceof Error ? err.message : 'Failed to capture viewport',
      errorCode: 'screenshot_capture_failed',
    };
  }
}

export async function captureViewportScreenshot(): Promise<string | null> {
  return (await captureViewportScreenshotWithStatus()).dataUrl;
}

// Hide every Design Mode overlay (selection / hover outlines, margin & padding
// bands, axis / distance / resize guides, comment pins) for the duration of a
// capture so the screenshot shows only the page, then restore them. A single
// rAF fires *before* the hidden state composites, so captureVisibleTab would
// still grab the old frame — wait TWO frames (bounded) so the hidden state is painted.
export async function withDmOverlaysHidden<T>(fn: () => Promise<T>): Promise<T> {
  setOverlaysHiddenForCapture(true);
  setGuidesHiddenForCapture(true);
  setPinsHiddenForCapture(true);
  await waitForNextPaint(2);
  try {
    return await fn();
  } finally {
    setOverlaysHiddenForCapture(false);
    setGuidesHiddenForCapture(false);
    setPinsHiddenForCapture(false);
  }
}

export async function captureViewportScreenshotCleanWithStatus(): Promise<ScreenshotCaptureResult> {
  return withDmOverlaysHidden(() => captureViewportScreenshotWithStatus());
}

export async function captureViewportScreenshotClean(): Promise<string | null> {
  return withDmOverlaysHidden(() => captureViewportScreenshot());
}

export async function captureElementScreenshotWithStatus(elementId: string): Promise<ScreenshotCaptureResult> {
  const el = document.querySelector(`[data-dm-id="${elementId}"]`) as HTMLElement | null;
  if (!el) return { dataUrl: null, error: `Element with id "${elementId}" not found`, errorCode: 'selector_not_found' };

  // Make sure the element is on screen before we capture the viewport.
  // `instant` keeps us synchronous-ish; wait briefly for paint after scroll.
  el.scrollIntoView({ block: 'center', behavior: 'instant' as ScrollBehavior });
  await waitForNextPaint(1);

  // Capture with every Design Mode overlay hidden so the crop shows only the
  // element — no selection outline, margin/padding bands, guides, or pins.
  const shot = await withDmOverlaysHidden(() => captureViewportScreenshotWithStatus());
  if (!shot.dataUrl) return shot;

  // Get the rect after scroll has settled (overlays are visible again here,
  // but they never affect the element's own box).
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    return { dataUrl: null, error: 'Element has zero visible size', errorCode: 'screenshot_capture_failed' };
  }

  const cropped = await cropDataUrl(shot.dataUrl, rect);
  if (!cropped) {
    return { dataUrl: null, error: 'Failed to crop element from viewport', errorCode: 'screenshot_capture_failed' };
  }
  return { dataUrl: cropped };
}

export async function captureElementScreenshot(elementId: string): Promise<string | null> {
  return (await captureElementScreenshotWithStatus(elementId)).dataUrl;
}

// Capture a region comment's rectangle. `region` is in document coordinates
// (scroll-independent), so translate to viewport space, capture the page with
// all DM overlays hidden, and crop. Returns null if the region isn't on screen.
export async function captureRegionScreenshots(regions: { id: string; region: { x: number; y: number; w: number; h: number } }[]): Promise<{ id: string; dataUrl: string | null }[]> {
  const scrollX = window.scrollX;
  const scrollY = window.scrollY;
  const images: { id: string; dataUrl: string | null }[] = [];
  try {
    for (const item of regions) {
      window.scrollTo({ left: Math.max(0, item.region.x - 16), top: Math.max(0, item.region.y - 16), behavior: 'instant' as ScrollBehavior });
      await waitForNextPaint(2);
      images.push({ id: item.id, dataUrl: await captureRegionScreenshot(item.region) });
    }
  } finally {
    window.scrollTo({ left: scrollX, top: scrollY, behavior: 'instant' as ScrollBehavior });
  }
  return images;
}

export async function captureRegionScreenshotWithStatus(region: { x: number; y: number; w: number; h: number }): Promise<ScreenshotCaptureResult> {
  if (!region || region.w <= 0 || region.h <= 0) {
    return { dataUrl: null, error: 'Invalid comment region dimensions', errorCode: 'screenshot_capture_failed' };
  }
  const offscreen =
    region.x < window.scrollX ||
    region.y < window.scrollY ||
    region.x + region.w > window.scrollX + window.innerWidth ||
    region.y + region.h > window.scrollY + window.innerHeight;
  if (offscreen) {
    window.scrollTo({
      left: Math.max(0, region.x - 32),
      top: Math.max(0, region.y - 32),
      behavior: 'instant' as ScrollBehavior,
    });
    await waitForNextPaint(2);
  }
  const shot = await withDmOverlaysHidden(() => captureViewportScreenshotWithStatus());
  if (!shot.dataUrl) return shot;
  const rect = new DOMRect(region.x - window.scrollX, region.y - window.scrollY, region.w, region.h);
  if (rect.left + rect.width <= 0 || rect.top + rect.height <= 0 ||
      rect.left >= window.innerWidth || rect.top >= window.innerHeight) {
    return { dataUrl: null, error: 'Region is off-screen — scroll it into view and retry', errorCode: 'screenshot_capture_failed' };
  }
  const cropped = await cropDataUrl(shot.dataUrl, rect);
  if (!cropped) {
    return { dataUrl: null, error: 'Failed to crop region from viewport', errorCode: 'screenshot_capture_failed' };
  }
  return { dataUrl: cropped };
}

export async function captureRegionScreenshot(region: { x: number; y: number; w: number; h: number }): Promise<string | null> {
  return (await captureRegionScreenshotWithStatus(region)).dataUrl;
}

// Crop the captured viewport (which is rendered at devicePixelRatio) to the
// element's rect. Anything outside the visible viewport is clamped — taller
// elements just produce the visible portion.
async function cropDataUrl(dataUrl: string, rect: DOMRect): Promise<string | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        // Map page CSS pixels onto the captured image's pixels. Chrome's
        // captureVisibleTab returns the picture at the actual rendered size,
        // so the ratio is image-width / viewport-width.
        const scaleX = img.naturalWidth / window.innerWidth;
        const scaleY = img.naturalHeight / window.innerHeight;

        const sx = Math.max(0, rect.left * scaleX);
        const sy = Math.max(0, rect.top * scaleY);
        const sw = Math.min(img.naturalWidth - sx, rect.width * scaleX);
        const sh = Math.min(img.naturalHeight - sy, rect.height * scaleY);
        if (sw <= 0 || sh <= 0) { resolve(null); return; }

        const canvas = document.createElement('canvas');
        canvas.width = Math.round(sw);
        canvas.height = Math.round(sh);
        const ctx = canvas.getContext('2d');
        if (!ctx) { resolve(null); return; }

        ctx.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/png'));
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

export function downloadDataUrl(dataUrl: string, filename: string) {
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}
