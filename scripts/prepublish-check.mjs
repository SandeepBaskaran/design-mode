#!/usr/bin/env node
/**
 * Pre-publish gate for Design Mode.
 *
 * Runs every check that doesn't need a real Chrome browser, then prints a clear
 * pass/fail report and a pointer to docs/e2e-testcases.md for the manual phase.
 *
 *   npm run prepublish:check
 *
 * Exits 0 only if every automated step passes.
 */

import { execSync } from 'node:child_process';
import { existsSync, readFileSync, statSync, realpathSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');

const RED = '\x1b[31m';
const GREEN = '\x1b[32m';
const YELLOW = '\x1b[33m';
const DIM = '\x1b[2m';
const BOLD = '\x1b[1m';
const RESET = '\x1b[0m';

let failed = 0;
const results = [];

function step(name, fn) {
  process.stdout.write(`${DIM}…${RESET} ${name}`);
  try {
    fn();
    process.stdout.write(`\r${GREEN}✓${RESET} ${name}\n`);
    results.push({ name, ok: true });
  } catch (err) {
    process.stdout.write(`\r${RED}✗${RESET} ${name}\n`);
    if (err.stdout) process.stdout.write(String(err.stdout));
    if (err.stderr) process.stdout.write(String(err.stderr));
    process.stdout.write(`   ${RED}${err.message}${RESET}\n`);
    results.push({ name, ok: false, err: err.message });
    failed++;
  }
}

function run(cmd, opts = {}) {
  return execSync(cmd, { cwd: root, stdio: 'pipe', encoding: 'utf8', ...opts });
}

function assertFile(path, label = path) {
  const full = resolve(root, path);
  if (!existsSync(full) || !statSync(full).isFile()) {
    throw new Error(`Expected file: ${label}`);
  }
}

console.log(`\n${BOLD}◆ Design Mode — pre-publish check${RESET}\n`);

step('Release workflow tag input', () => {
  run('node --test scripts/release-workflow.test.mjs', { stdio: 'pipe' });
});

step('Release preflight unit tests', () => {
  run('npm run test:release-preflight', { stdio: 'pipe' });
});

step('Typecheck extension and shared project references', () => {
  run('npm run typecheck:extension', { stdio: 'pipe' });
});

step('Analytics build configuration tests', () => {
  run('npm run test:analytics-build', { stdio: 'pipe' });
});

step('CLI typecheck', () => {
  run('npm run typecheck --workspace @designmode-app/cli', { stdio: 'pipe' });
});

step('CLI build and regression tests', () => {
  run('npm test --workspace @designmode-app/cli', { stdio: 'pipe' });
});

// ── 1. Build the extension ────────────────────────────────────────────────
step('Build extension', () => {
  run('npm run build:extension', { stdio: 'pipe' });
});

// ── 2. Verify extension dist has required files ────────────────────────────
step('Extension bundle integrity', () => {
  const expected = [
    'packages/extension/dist/manifest.json',
    'packages/extension/dist/content.js',
    'packages/extension/dist/background.js',
    'packages/extension/dist/sidepanel.js',
    'packages/extension/dist/sidepanel/index.html',
    'packages/extension/dist/icons/icon16.png',
    'packages/extension/dist/icons/icon48.png',
    'packages/extension/dist/icons/icon128.png',
  ];
  for (const f of expected) assertFile(f);
});

// ── 3. Validate the shared manifest.json (Chrome + Firefox keys) ──────────
// One manifest serves both browsers: each reads its own keys and ignores the
// other's. Assert BOTH sets are present so a target never loses its wiring.
step('Manifest sanity (Chrome + Firefox)', () => {
  const manifest = JSON.parse(
    readFileSync(resolve(root, 'packages/extension/dist/manifest.json'), 'utf8')
  );
  if (manifest.manifest_version !== 3) throw new Error('manifest_version must be 3');
  if (!manifest.content_scripts?.[0]?.js?.includes('content.js')) {
    throw new Error('content_scripts must reference content.js');
  }
  if (!manifest.icons?.['16'] || !manifest.icons?.['48'] || !manifest.icons?.['128']) {
    throw new Error('icons 16 / 48 / 128 must be declared');
  }
  if (!manifest.permissions?.includes('storage')) {
    throw new Error('storage permission missing (needed for session persistence)');
  }
  // Chrome keys
  if (!manifest.side_panel?.default_path) throw new Error('side_panel.default_path missing (Chrome)');
  if (!manifest.background?.service_worker) throw new Error('background.service_worker missing (Chrome)');
  if (!manifest.permissions?.includes('sidePanel')) throw new Error('sidePanel permission missing (Chrome)');
  // Firefox keys
  if (!manifest.sidebar_action?.default_panel) throw new Error('sidebar_action.default_panel missing (Firefox)');
  if (!manifest.background?.scripts?.includes('background.js')) {
    throw new Error('background.scripts must reference background.js (Firefox event page)');
  }
  if (!manifest.browser_specific_settings?.gecko?.id) {
    throw new Error('browser_specific_settings.gecko.id missing (required for AMO signing)');
  }
});

// ── 3b. web-ext lint the shared build (0 errors required; warnings ok) ────
// Resolve the real dist path — in a linked worktree dist/ is a symlink and
// web-ext's file walker doesn't follow it. web-ext exits non-zero only on
// errors; the ~29 warnings (innerHTML, Chrome-only APIs, ignored sidePanel
// permission, service-worker-ignored) are expected and pass.
step('web-ext lint (0 errors)', () => {
  const distReal = realpathSync(resolve(root, 'packages/extension/dist'));
  run(`npx web-ext lint -s "${distReal}" --output text`, { stdio: 'pipe' });
});

step('Build Safari extension', () => {
  run('npm run build:extension:safari', { stdio: 'pipe' });
});

step('Safari bundle and manifest sanity', () => {
  const expected = [
    'packages/extension/dist-safari/manifest.json',
    'packages/extension/dist-safari/content.js',
    'packages/extension/dist-safari/background.js',
    'packages/extension/dist-safari/sidepanel.js',
    'packages/extension/dist-safari/devtools.js',
    'packages/extension/dist-safari/devtools.html',
    'packages/extension/dist-safari/safari-help.html',
    'packages/extension/dist-safari/sidepanel/index.html',
  ];
  for (const f of expected) assertFile(f);
  const manifest = JSON.parse(
    readFileSync(resolve(root, 'packages/extension/dist-safari/manifest.json'), 'utf8'),
  );
  if (manifest.devtools_page !== 'devtools.html') {
    throw new Error('Safari devtools_page missing');
  }
  if (!manifest.permissions?.includes('devtools') || manifest.permissions?.includes('sidePanel')) {
    throw new Error('Safari manifest must replace sidePanel permission with devtools');
  }
  if (manifest.side_panel || manifest.sidebar_action || manifest.browser_specific_settings) {
    throw new Error('Safari manifest must omit Chrome/Firefox specific keys');
  }
});

step('Focused extension logic tests', () => {
  run('npm run test:extension', { stdio: 'pipe' });
});

step('Cloud MCP security regression tests', () => {
  run('npm test --workspace @design-mode/mcp-cloud', { stdio: 'pipe' });
});

step('Cloud MCP typecheck', () => {
  run('npm run typecheck --workspace @design-mode/mcp-cloud', { stdio: 'pipe' });
});

// ── 4. MCP tool count check (catch accidental tool deletions) ─────────────
step('Local MCP server retains core tools and live feedback', () => {
  const mcp = readFileSync(resolve(root, 'packages/mcp-local/src/mcp-server.ts'), 'utf8');
  const matches = mcp.match(/server\.tool\(/g) || [];
  if (matches.length < 9 || !/server\.tool\(\s*'wait_for_handoff'/.test(mcp)) {
    throw new Error(`Expected ≥9 tools including wait_for_handoff, found ${matches.length}`);
  }
});

// ── 4b. Agent workflow file in sync with the website download ─────────────
// website/public/design-mode.md is the file users download from /mcp to hand
// their agent. It must stay byte-identical to AGENT_COMMAND_MARKDOWN (the
// extension's source of truth), or the download would drift from what the
// extension installs.
step('design-mode.md matches AGENT_COMMAND_MARKDOWN', () => {
  const src = readFileSync(resolve(root, 'packages/extension/src/sidepanel/agent-workflow.ts'), 'utf8');
  // Match the template literal, treating `\`` as an escaped char so the
  // capture stops only at the real unescaped closing backtick (the body
  // itself contains escaped backticks like `\`text\``).
  const m = src.match(/AGENT_COMMAND_MARKDOWN = `((?:[^`\\]|\\.)*)`;/);
  if (!m) throw new Error('Could not find AGENT_COMMAND_MARKDOWN in agent-workflow.ts');
  const expected = m[1].replace(/\\`/g, '`').replace(/\\\$/g, '$').trim();
  const setupWorkflow = readFileSync(resolve(root, 'packages/mcp-local/src/setup-workflow.ts'), 'utf8');
  if (!setupWorkflow.includes('export const SETUP_WORKFLOW_MARKDOWN = `' + m[1] + '`;')) {
    throw new Error('Local setup workflow is out of sync with AGENT_COMMAND_MARKDOWN');
  }
  const actual = readFileSync(resolve(root, 'website/public/design-mode.md'), 'utf8').trim();
  if (expected !== actual) {
    throw new Error('website/public/design-mode.md is out of sync with AGENT_COMMAND_MARKDOWN — regenerate it from agent-workflow.ts');
  }
});

// ── 4c. Website changelog in sync with CHANGELOG.md ───────────────────────
// CHANGELOG.md is the source of truth. website/src/content/changelog.ts is a
// designer-facing summary, so its wording is free — but every released
// version and date must match, and the newest entry must be the package
// version. This catches a release landing in one file but not the other.
step('Website changelog matches CHANGELOG.md versions', () => {
  const md = readFileSync(resolve(root, 'CHANGELOG.md'), 'utf8');
  const released = [...md.matchAll(/^## \[(\d+\.\d+\.\d+)\] — (\d{4}-\d{2}-\d{2})$/gm)]
    .map((m) => ({ version: m[1], date: m[2] }));
  if (released.length === 0) throw new Error('No released versions found in CHANGELOG.md');

  const ts = readFileSync(resolve(root, 'website/src/content/changelog.ts'), 'utf8');
  const site = [...ts.matchAll(/version:\s*"(\d+\.\d+\.\d+)",\s*\n\s*date:\s*"(\d{4}-\d{2}-\d{2})"/g)]
    .map((m) => ({ version: m[1], date: m[2] }));
  const siteByVersion = new Map(site.map((r) => [r.version, r.date]));

  const missing = released.filter((r) => !siteByVersion.has(r.version)).map((r) => r.version);
  if (missing.length) {
    throw new Error(`website/src/content/changelog.ts is missing release(s): ${missing.join(', ')}`);
  }
  const dateMismatch = released.filter((r) => siteByVersion.get(r.version) !== r.date);
  if (dateMismatch.length) {
    throw new Error(
      `Release date mismatch between CHANGELOG.md and changelog.ts: ${dateMismatch
        .map((r) => `${r.version} (md ${r.date}, site ${siteByVersion.get(r.version)})`)
        .join('; ')}`,
    );
  }
  const extra = site.filter((r) => !released.some((m) => m.version === r.version)).map((r) => r.version);
  if (extra.length) {
    throw new Error(`changelog.ts lists version(s) absent from CHANGELOG.md: ${extra.join(', ')}`);
  }
  if (site[0].version !== released[0].version) {
    throw new Error(`changelog.ts newest entry is ${site[0].version}, CHANGELOG.md newest is ${released[0].version}`);
  }
  const pkgVersion = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).version;
  if (released[0].version !== pkgVersion) {
    throw new Error(`CHANGELOG.md newest release is ${released[0].version} but package.json is ${pkgVersion}`);
  }
});

// ── 5. Local MCP build (uses extra heap; package.json sets NODE_OPTIONS) ──
step('Build local MCP server', () => {
  run('npm --workspace @designmode-app/mcp-local run build', { stdio: 'pipe' });
});

step('Local MCP bundle integrity', () => {
  assertFile('packages/mcp-local/dist/bin/cli.cjs');
  assertFile('packages/mcp-local/dist/THIRD-PARTY-NOTICES.txt');
  assertFile('packages/mcp-local/dist/bin/cli.js');
  assertFile('packages/mcp-local/dist/index.js');
  assertFile('packages/mcp-local/dist/mcp-server.js');
  assertFile('packages/mcp-local/dist/owner-bridge.js');
  assertFile('packages/mcp-local/dist/tools.js');
});

step('Local MCP owner/attach tests', () => {
  run('npm --workspace @designmode-app/mcp-local test', { stdio: 'pipe' });
});

// ── 6. Build the website ──────────────────────────────────────────────────
step('Build website', () => {
  run('npm run build:website', { stdio: 'pipe' });
});

step('Website export integrity', () => {
  // Next.js produces .next/server/app/page.* files; static export goes to out/ if configured.
  // Either way the build manifests must exist.
  if (!existsSync(resolve(root, 'website/.next/BUILD_ID'))) {
    throw new Error('website/.next/BUILD_ID missing — did Next.js build complete?');
  }
});

step('Website routes, images and comparison discovery', () => {
  run('npm --workspace design-mode-website run check:built', { stdio: 'pipe' });
});

step('Website ESLint check', () => {
  run('npm --workspace design-mode-website run lint:check', { stdio: 'pipe' });
});

// ── Report ────────────────────────────────────────────────────────────────
console.log();
if (failed === 0) {
  console.log(`${GREEN}${BOLD}✓ All ${results.length} automated checks passed.${RESET}\n`);
  console.log(`${YELLOW}Now walk the manual phase:${RESET}`);
  console.log(`  ${DIM}1.${RESET} Load ${BOLD}packages/extension/dist/${RESET} into chrome://extensions`);
  console.log(`  ${DIM}2.${RESET} Open ${BOLD}docs/e2e-testcases.md${RESET} and run every phase`);
  console.log(`  ${DIM}3.${RESET} Tag the run in your release notes\n`);
  process.exit(0);
} else {
  console.log(`${RED}${BOLD}✗ ${failed} of ${results.length} checks failed.${RESET}`);
  console.log(`${RED}Do not publish until every step passes.${RESET}\n`);
  process.exit(1);
}
