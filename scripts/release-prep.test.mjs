import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildReleasePlan, bumpSemver, classifyCommit, renderMarkdownReport } from './release-prep.mjs';

describe('release-prep SemVer advisor', () => {
  it('computes patch, minor, and major targets without rolling over at 9', () => {
    assert.equal(bumpSemver('3.3.2', 'patch'), '3.3.3');
    assert.equal(bumpSemver('3.3.2', 'minor'), '3.4.0');
    assert.equal(bumpSemver('3.3.2', 'major'), '4.0.0');
    assert.equal(bumpSemver('3.9.4', 'minor'), '3.10.0');
  });

  it('recommends minor when a feat commit lands after tag', () => {
    const plan = buildReleasePlan({
      currentVersion: '3.3.2',
      latestTag: 'v3.3.2',
      commits: [
        { sha: '1fd1563abc', message: 'fix(e2e): stabilize click' },
        { sha: 'd778377def', message: 'feat(mcp-cloud): add get_more_tools' },
      ],
    });
    assert.equal(plan.recommendedBump, 'minor');
    assert.equal(plan.recommendedVersion, '3.4.0');
    assert.deepEqual(plan.targets, { patch: '3.3.3', minor: '3.4.0', major: '4.0.0' });
  });

  it('recommends major when a breaking commit lands', () => {
    assert.equal(classifyCommit('refactor(mcp)!: drop v1 route').bump, 'major');
    const plan = buildReleasePlan({
      currentVersion: '3.3.2',
      latestTag: 'v3.3.2',
      commits: [{ sha: '9999999', message: 'feat(ext)!: require new permission' }],
    });
    assert.equal(plan.recommendedBump, 'major');
    assert.equal(plan.recommendedVersion, '4.0.0');
  });

  it('renders recommendation and target examples into markdown', () => {
    const plan = buildReleasePlan({
      currentVersion: '3.3.2',
      latestTag: 'v3.3.2',
      commits: [{ sha: 'd778377def', message: 'feat(mcp-cloud): enable reportMissing' }],
    });
    const md = renderMarkdownReport(plan);
    assert.match(md, /\| `minor` \| `3\.4\.0` \| \*\*Recommended\*\* \|/);
    assert.match(md, /\| `patch` \| `3\.3\.3` \|/);
    assert.match(md, /\| `major` \| `4\.0\.0` \|/);
  });
});
