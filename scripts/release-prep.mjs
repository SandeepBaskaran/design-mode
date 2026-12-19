#!/usr/bin/env node
/**
 * Release Prep Advisor for Design Mode.
 *
 * Scans commits since the latest v*.*.* tag, evaluates major | minor | patch
 * options, picks an agent recommendation with reasoning, and prints concrete
 * target versions (without tagging or mutating the tree).
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compareSemver, parseSemver } from './release-preflight.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUMP_RANK = { patch: 1, minor: 2, major: 3 };

export function bumpSemver(version, bump) {
  const parsed = parseSemver(version);
  if (!parsed) throw new Error(`Invalid SemVer version: ${version}`);
  const [major, minor, patch] = parsed.parts;
  if (bump === 'major') return `${major + 1}.0.0`;
  if (bump === 'minor') return `${major}.${minor + 1}.0`;
  if (bump === 'patch') return `${major}.${minor}.${patch + 1}`;
  throw new Error(`Unsupported bump type: ${bump}`);
}

export function classifyCommit(message) {
  const subject = String(message || '').split(/\r?\n/, 1)[0].trim();
  const isBreaking =
    /\bBREAKING CHANGE\b/i.test(String(message || '')) ||
    /^[a-z]+(?:\([^)]*\))?!:/.test(subject);

  if (isBreaking) {
    return { bump: 'major', reason: `Breaking change: ${subject}` };
  }
  if (/^feat(?:\([^)]*\))?:/i.test(subject)) {
    return { bump: 'minor', reason: `New capability: ${subject}` };
  }
  return { bump: 'patch', reason: `Fix / maintenance: ${subject}` };
}

export function buildReleasePlan({ currentVersion, latestTag, commits, override = 'auto-recommended' }) {
  const targets = {
    patch: bumpSemver(currentVersion, 'patch'),
    minor: bumpSemver(currentVersion, 'minor'),
    major: bumpSemver(currentVersion, 'major'),
  };

  let recommendedBump = 'patch';
  const rationale = [];

  for (const commit of commits) {
    const classified = classifyCommit(commit.message);
    if (BUMP_RANK[classified.bump] > BUMP_RANK[recommendedBump]) {
      recommendedBump = classified.bump;
    }
    const prefix = commit.sha ? `\`${commit.sha.slice(0, 7)}\` ` : '';
    rationale.push(`${prefix}${classified.reason}`);
  }

  if (rationale.length === 0) {
    rationale.push(`No commits landed after \`${latestTag}\`; patch option shown as baseline.`);
  }

  const chosenBump =
    override === 'patch' || override === 'minor' || override === 'major'
      ? override
      : recommendedBump;

  return {
    currentVersion,
    latestTag,
    recommendedBump,
    recommendedVersion: targets[recommendedBump],
    chosenBump,
    chosenVersion: targets[chosenBump],
    targets,
    commitsCount: commits.length,
    rationale,
  };
}

export function renderMarkdownReport(plan) {
  const badge = (type) => (plan.recommendedBump === type ? '**Recommended**' : 'Option');
  const lines = [
    `## Release Prep Recommendation (from \`${plan.currentVersion}\`)`,
    '',
    `- **Latest git tag:** \`${plan.latestTag}\``,
    `- **Commits since tag:** ${plan.commitsCount}`,
    `- **Recommended bump:** \`${plan.recommendedBump}\` → **\`${plan.recommendedVersion}\`**`,
    ...(plan.chosenBump !== plan.recommendedBump
      ? [`- **Requested override:** \`${plan.chosenBump}\` → **\`${plan.chosenVersion}\`**`]
      : []),
    '',
    '| Bump | Target Version Example | Status | When to choose |',
    '| :--- | :--- | :--- | :--- |',
    `| \`patch\` | \`${plan.targets.patch}\` | ${badge('patch')} | Bug fixes, E2E reliability, dependency bumps, docs only |`,
    `| \`minor\` | \`${plan.targets.minor}\` | ${badge('minor')} | New backwards-compatible extension, MCP, CLI, or UI capability |`,
    `| \`major\` | \`${plan.targets.major}\` | ${badge('major')} | Breaking MCP tool changes, storage migrations, or new manifest permissions |`,
    '',
    '### Commits evaluated',
    ...plan.rationale.slice(0, 20).map((item) => `- ${item}`),
    '',
    '### Next steps to cut a release',
    '1. Confirm the bump (`major` / `minor` / `patch`).',
    '2. Update versions across `VERSION_JSON_FILES` & `VERSION_TEXT_FILES` (see `RELEASING.md`) and prepend `CHANGELOG.md` + `website/src/content/changelog.ts`.',
    '3. Run `npm run release:preflight && npm run verify`, then merge to `main` (GitHub `release.yml` tags & publishes automatically).',
  ];
  return `${lines.join('\n')}\n`;
}

function readGitSnapshot() {
  const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
  const tagLines = execFileSync('git', ['tag', '--list', 'v*'], { cwd: root, encoding: 'utf8' })
    .split(/\r?\n/)
    .map((t) => t.trim())
    .filter((t) => parseSemver(t) !== null)
    .sort((a, b) => compareSemver(parseSemver(a), parseSemver(b)));

  const latestTag = tagLines.length ? tagLines[tagLines.length - 1] : `v${pkg.version}`;
  const rawLog = execFileSync(
    'git',
    ['log', `${latestTag}..HEAD`, '--format=%H%x1f%s%x1e'],
    { cwd: root, encoding: 'utf8' },
  );
  const commits = rawLog
    .split('\x1e')
    .map((rec) => rec.trim())
    .filter(Boolean)
    .map((rec) => {
      const [sha, message] = rec.split('\x1f');
      return { sha, message };
    });

  return { currentVersion: pkg.version, latestTag, commits };
}

function parseArgs(argv) {
  let format = 'markdown';
  let override = 'auto-recommended';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--format' && argv[i + 1]) {
      format = argv[++i];
    } else if (argv[i] === '--override' && argv[i + 1]) {
      override = argv[++i];
    }
  }
  return { format, override };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { format, override } = parseArgs(process.argv.slice(2));
  const snapshot = readGitSnapshot();
  const plan = buildReleasePlan({ ...snapshot, override });
  if (format === 'json') {
    console.log(JSON.stringify(plan, null, 2));
  } else {
    process.stdout.write(renderMarkdownReport(plan));
  }
}
