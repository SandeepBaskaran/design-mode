import { createHmac, timingSafeEqual } from "node:crypto";

export const DEFAULT_GITHUB_REPO = "SandeepBaskaran/design-mode";

export interface GitHubSignal {
  signalId: string;
  title: string;
  kind: "CI / Smoke Failure" | "GitHub Issue";
  priority: "P0" | "P1" | "P2";
  occurrences: number;
  recommendedAction: string;
  sourceUrl: string;
  detectedAt: string;
}

export function verifyGitHubSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  secret: string | undefined,
): boolean {
  if (!secret || !signatureHeader) return false;
  const expected =
    "sha256=" + createHmac("sha256", secret).update(rawBody).digest("hex");
  const actualBuf = Buffer.from(signatureHeader, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (actualBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(actualBuf, expectedBuf);
}

function ghHeaders(env: NodeJS.ProcessEnv): Record<string, string> {
  const headers: Record<string, string> = {
    accept: "application/vnd.github+json",
    "user-agent": "design-mode-notion-worker",
  };
  if (env.GITHUB_TOKEN) {
    headers.authorization = `Bearer ${env.GITHUB_TOKEN}`;
  }
  return headers;
}

export async function fetchGitHubOpsSignals(
  env: NodeJS.ProcessEnv,
): Promise<GitHubSignal[]> {
  const repo = env.GITHUB_REPO || DEFAULT_GITHUB_REPO;
  const headers = ghHeaders(env);
  const signals: GitHubSignal[] = [];

  const runsRes = await fetch(
    `https://api.github.com/repos/${repo}/actions/runs?branch=main&per_page=15`,
    { headers },
  );
  if (runsRes.ok) {
    const runsBody = (await runsRes.json()) as {
      workflow_runs?: Array<{
        id: number;
        name: string;
        conclusion: string | null;
        html_url: string;
        created_at: string;
      }>;
    };
    const seenWorkflows = new Set<string>();
    for (const run of runsBody.workflow_runs ?? []) {
      if (seenWorkflows.has(run.name)) continue;
      seenWorkflows.add(run.name);
      if (run.conclusion === "failure" || run.conclusion === "timed_out") {
        signals.push({
          signalId: `gh-run:${run.id}`,
          title: `${run.name} failed on main`,
          kind: "CI / Smoke Failure",
          priority: run.name.toLowerCase().includes("smoke") ? "P0" : "P1",
          occurrences: 1,
          recommendedAction:
            "Inspect failing job logs and dispatch `agent:fix` if reproducible on main.",
          sourceUrl: run.html_url,
          detectedAt: run.created_at,
        });
      }
    }
  }

  const issuesRes = await fetch(
    `https://api.github.com/repos/${repo}/issues?state=open&per_page=20`,
    { headers },
  );
  if (issuesRes.ok) {
    const issues = (await issuesRes.json()) as Array<{
      number: number;
      title: string;
      html_url: string;
      created_at: string;
      pull_request?: unknown;
      labels: Array<{ name: string }>;
    }>;
    for (const issue of issues) {
      if (issue.pull_request) continue;
      const hasBug = issue.labels.some((l) => /bug/i.test(l.name));
      signals.push({
        signalId: `gh-issue:${issue.number}`,
        title: `#${issue.number}: ${issue.title}`,
        kind: "GitHub Issue",
        priority: hasBug ? "P1" : "P2",
        occurrences: 1,
        recommendedAction:
          "Review scope and apply `agent:fix` label to open a Draft PR.",
        sourceUrl: issue.html_url,
        detectedAt: issue.created_at,
      });
    }
  }

  return signals;
}
