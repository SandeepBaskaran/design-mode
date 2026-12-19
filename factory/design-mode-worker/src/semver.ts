export type BumpType = "patch" | "minor" | "major";

export interface SemverRecommendation {
  currentVersion: string;
  latestTag: string;
  recommendedBump: BumpType;
  recommendedVersion: string;
  targets: Record<BumpType, string>;
  reasons: string[];
  commitsScanned: number;
}

export interface CommitInput {
  sha?: string;
  message: string;
}

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)$/;

export function parseSemver(value: string): [number, number, number] | null {
  const match = value.trim().match(SEMVER_RE);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function bumpSemver(currentVersion: string, bump: BumpType): string {
  const parts = parseSemver(currentVersion);
  if (!parts) {
    throw new Error(`Invalid SemVer version: ${currentVersion}`);
  }
  const [major, minor, patch] = parts;
  if (bump === "major") return `${major + 1}.0.0`;
  if (bump === "minor") return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

export function classifyCommit(message: string): { bump: BumpType; reason: string } {
  const firstLine = message.split(/\r?\n/, 1)[0].trim();
  const isBreaking =
    /\bBREAKING CHANGE\b/i.test(message) ||
    /^[a-z]+(?:\([^)]*\))?!:/.test(firstLine);

  if (isBreaking) {
    return {
      bump: "major",
      reason: `Breaking change detected: ${firstLine}`,
    };
  }

  if (/^feat(?:\([^)]*\))?:/i.test(firstLine)) {
    return {
      bump: "minor",
      reason: `New non-breaking capability: ${firstLine}`,
    };
  }

  return {
    bump: "patch",
    reason: `Fix / maintenance / chore: ${firstLine}`,
  };
}

const BUMP_RANK: Record<BumpType, number> = {
  patch: 1,
  minor: 2,
  major: 3,
};

export function recommendRelease(
  currentVersion: string,
  latestTag: string,
  commits: CommitInput[],
): SemverRecommendation {
  const targets: Record<BumpType, string> = {
    patch: bumpSemver(currentVersion, "patch"),
    minor: bumpSemver(currentVersion, "minor"),
    major: bumpSemver(currentVersion, "major"),
  };

  let recommendedBump: BumpType = "patch";
  const reasons: string[] = [];

  for (const commit of commits) {
    const classified = classifyCommit(commit.message);
    if (BUMP_RANK[classified.bump] > BUMP_RANK[recommendedBump]) {
      recommendedBump = classified.bump;
    }
    const shortSha = commit.sha ? `${commit.sha.slice(0, 7)} ` : "";
    reasons.push(`${shortSha}${classified.reason}`);
  }

  if (reasons.length === 0) {
    reasons.push(`No commits landed after ${latestTag}; patch example shown.`);
  }

  return {
    currentVersion,
    latestTag,
    recommendedBump,
    recommendedVersion: targets[recommendedBump],
    targets,
    reasons: reasons.slice(0, 12),
    commitsScanned: commits.length,
  };
}
