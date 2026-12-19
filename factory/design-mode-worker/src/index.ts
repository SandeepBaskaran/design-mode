import { Worker, WebhookVerificationError } from "@notionhq/workers";
import * as Builder from "@notionhq/workers/builder";
import * as Schema from "@notionhq/workers/schema";
import { j } from "@notionhq/workers/schema-builder";
import {
  DEFAULT_GITHUB_REPO,
  fetchGitHubOpsSignals,
  fetchGitHubReleaseSnapshot,
  triggerGitHubWorkflow,
  verifyGitHubSignature,
} from "./github.ts";
import { fetchPostHogSignals } from "./posthog.ts";
import { recommendRelease, type BumpType } from "./semver.ts";
import {
  fetchAmoReviews,
  fetchChromeStoreReviews,
  postAmoReply,
} from "./stores.ts";

const worker = new Worker();
export default worker;

// ============================================================================
// 1. Managed Notion Databases (provisioned under one worker: `design-mode`)
// ============================================================================

const storeReviewsDb = worker.database("storeReviews", {
  type: "managed",
  initialTitle: "Store Reviews",
  primaryKeyProperty: "Review ID",
  schema: {
    databaseIcon: Builder.emojiIcon("⭐"),
    properties: {
      Review: Schema.title(),
      "Review ID": Schema.richText(),
      Platform: Schema.select([
        { name: "Chrome Web Store", color: "blue" },
        { name: "Firefox AMO", color: "orange" },
      ]),
      Source: Schema.select([
        { name: "Live API", color: "green" },
        { name: "Mock Seed", color: "purple" },
      ]),
      Rating: Schema.number("number"),
      "User Comment": Schema.richText(),
      Theme: Schema.select([
        { name: "Bug", color: "red" },
        { name: "UX / Discoverability", color: "orange" },
        { name: "Feature Request", color: "purple" },
        { name: "MCP / Agent", color: "blue" },
        { name: "Praise", color: "green" },
      ]),
      "Recommended Reply": Schema.richText(),
      Status: Schema.select([
        { name: "New", color: "default" },
        { name: "Drafted", color: "yellow" },
        { name: "Approved (Ready to Post)", color: "green" },
        { name: "Posted", color: "blue" },
        { name: "Skipped", color: "gray" },
      ]),
      Approved: Schema.checkbox(),
      "Extension Version": Schema.richText(),
      "Reviewed At": Schema.date(),
      "Store URL": Schema.url(),
    },
  },
});

const opsTelemetryDb = worker.database("opsTelemetry", {
  type: "managed",
  initialTitle: "Ops & Telemetry",
  primaryKeyProperty: "Signal ID",
  schema: {
    databaseIcon: Builder.emojiIcon("🛰️"),
    properties: {
      Signal: Schema.title(),
      "Signal ID": Schema.richText(),
      Kind: Schema.select([
        { name: "PostHog Error", color: "red" },
        { name: "Missing Capability", color: "purple" },
        { name: "CI / Smoke Failure", color: "orange" },
        { name: "GitHub Issue", color: "blue" },
      ]),
      Priority: Schema.select([
        { name: "P0", color: "red" },
        { name: "P1", color: "orange" },
        { name: "P2", color: "gray" },
      ]),
      Occurrences: Schema.number("number"),
      "Recommended Action": Schema.richText(),
      Status: Schema.select([
        { name: "Open", color: "default" },
        { name: "Approved (agent:fix)", color: "yellow" },
        { name: "Draft PR Opened", color: "blue" },
        { name: "Resolved", color: "green" },
        { name: "Ignored", color: "gray" },
      ]),
      "Source URL": Schema.url(),
      "Detected At": Schema.date(),
    },
  },
});

const releaseTrainDb = worker.database("releaseTrain", {
  type: "managed",
  initialTitle: "Release Train",
  primaryKeyProperty: "Candidate Key",
  schema: {
    databaseIcon: Builder.emojiIcon("🚀"),
    properties: {
      "Release Candidate": Schema.title(),
      "Candidate Key": Schema.richText(),
      "Current Version": Schema.richText(),
      "Recommended Bump": Schema.select([
        { name: "patch", color: "gray" },
        { name: "minor", color: "blue" },
        { name: "major", color: "red" },
      ]),
      "Patch Example": Schema.richText(),
      "Minor Example": Schema.richText(),
      "Major Example": Schema.richText(),
      "Agent Rationale": Schema.richText(),
      Status: Schema.select([
        { name: "Proposed", color: "default" },
        { name: "Approved for Release PR", color: "yellow" },
        { name: "Draft PR Open", color: "blue" },
        { name: "Released", color: "green" },
      ]),
      "Repo URL": Schema.url(),
    },
  },
});

// ============================================================================
// 2. Scheduled Syncs (all inside this single `design-mode` worker)
// ============================================================================

interface SyncSeenState {
  seenKeys?: string[];
}

worker.sync<"Review ID", typeof storeReviewsDb.config.schema, SyncSeenState>(
  "storeReviewsSync",
  {
    database: storeReviewsDb,
    mode: "incremental",
    schedule: "1h",
    execute: async (state) => {
      const seen = new Set(state?.seenKeys ?? []);
      const [chromeReviews, amoReviews] = await Promise.all([
        fetchChromeStoreReviews(process.env),
        fetchAmoReviews(process.env),
      ]);
      const all = [...chromeReviews, ...amoReviews];

      // Never overwrite rows already synced so human `Approved` / `Posted` edits stay intact.
      const fresh = all.filter((r) => !seen.has(r.reviewKey));
      for (const r of fresh) seen.add(r.reviewKey);

      return {
        changes: fresh.map((r) => ({
          type: "upsert" as const,
          key: r.reviewKey,
          properties: {
            Review: Builder.title(`${r.reviewerName} (${r.rating}★)`),
            "Review ID": Builder.richText(r.reviewKey),
            Platform: Builder.select(r.platform),
            Source: Builder.select(r.source),
            Rating: Builder.number(r.rating),
            "User Comment": Builder.richText(r.comment.slice(0, 1900)),
            Theme: Builder.select(r.theme),
            "Recommended Reply": Builder.richText(r.recommendedReply),
            Status: Builder.select(r.hasDeveloperReply ? "Posted" : "Drafted"),
            Approved: Builder.checkbox(false),
            "Extension Version": Builder.richText(r.extensionVersion),
            "Reviewed At": Builder.dateTime(r.reviewedAt),
            "Store URL": Builder.url(r.storeUrl),
          },
        })),
        hasMore: false,
        nextState: { seenKeys: Array.from(seen).slice(-500) },
      };
    },
  },
);

worker.sync<"Signal ID", typeof opsTelemetryDb.config.schema>(
  "opsTelemetrySync",
  {
    database: opsTelemetryDb,
    mode: "incremental",
    schedule: "1h",
    execute: async () => {
      const [ghSignals, phSignals] = await Promise.all([
        fetchGitHubOpsSignals(process.env),
        fetchPostHogSignals(process.env),
      ]);
      const combined = [...phSignals, ...ghSignals];

      return {
        changes: combined.map((s) => ({
          type: "upsert" as const,
          key: s.signalId,
          properties: {
            Signal: Builder.title(s.title),
            "Signal ID": Builder.richText(s.signalId),
            Kind: Builder.select(s.kind),
            Priority: Builder.select(s.priority),
            Occurrences: Builder.number(s.occurrences),
            "Recommended Action": Builder.richText(s.recommendedAction),
            Status: Builder.select("Open"),
            "Source URL": Builder.url(s.sourceUrl),
            "Detected At": Builder.dateTime(s.detectedAt),
          },
        })),
        hasMore: false,
      };
    },
  },
);

worker.sync<"Candidate Key", typeof releaseTrainDb.config.schema>(
  "releaseTrainSync",
  {
    database: releaseTrainDb,
    mode: "incremental",
    schedule: "6h",
    execute: async () => {
      const snap = await fetchGitHubReleaseSnapshot(process.env);
      const rec = recommendRelease(
        snap.currentVersion,
        snap.latestTag,
        snap.commits,
      );
      const repo = process.env.GITHUB_REPO || DEFAULT_GITHUB_REPO;
      const key = `next-from-${rec.currentVersion}`;

      return {
        changes: [
          {
            type: "upsert" as const,
            key,
            properties: {
              "Release Candidate": Builder.title(
                `v${rec.recommendedVersion} (${rec.recommendedBump} recommended from ${rec.currentVersion})`,
              ),
              "Candidate Key": Builder.richText(key),
              "Current Version": Builder.richText(rec.currentVersion),
              "Recommended Bump": Builder.select(rec.recommendedBump),
              "Patch Example": Builder.richText(rec.targets.patch),
              "Minor Example": Builder.richText(rec.targets.minor),
              "Major Example": Builder.richText(rec.targets.major),
              "Agent Rationale": Builder.richText(rec.reasons.join("\n").slice(0, 1900)),
              Status: Builder.select("Proposed"),
              "Repo URL": Builder.url(
                `https://github.com/${repo}/compare/${encodeURIComponent(rec.latestTag)}...main`,
              ),
            },
          },
        ],
        hasMore: false,
      };
    },
  },
);

// ============================================================================
// 3. Notion Query Helper for `Store Reviews`
// ============================================================================

async function findStoreReviewsDataSourceId(
  notion: { search: Function },
): Promise<string | null> {
  if (process.env.NOTION_STORE_REVIEWS_DS_ID) {
    return process.env.NOTION_STORE_REVIEWS_DS_ID;
  }
  const searchRes = (await notion.search({
    query: "Store Reviews",
    filter: { property: "object", value: "data_source" },
    page_size: 10,
  })) as {
    results?: Array<{
      id: string;
      object?: string;
      title?: Array<{ plain_text?: string }>;
    }>;
  };
  const match = (searchRes.results ?? []).find((r) => {
    const title = (r.title ?? []).map((t) => t.plain_text ?? "").join("").trim();
    return title === "Store Reviews";
  });
  return match?.id ?? searchRes.results?.[0]?.id ?? null;
}

function readPlainTextProp(prop: unknown): string {
  const p = prop as {
    rich_text?: Array<{ plain_text?: string }>;
    title?: Array<{ plain_text?: string }>;
    select?: { name?: string } | null;
    checkbox?: boolean;
    url?: string | null;
  };
  if (Array.isArray(p?.rich_text)) {
    return p.rich_text.map((x) => x.plain_text ?? "").join("").trim();
  }
  if (Array.isArray(p?.title)) {
    return p.title.map((x) => x.plain_text ?? "").join("").trim();
  }
  if (p?.select?.name) return p.select.name;
  if (typeof p?.url === "string") return p.url;
  return "";
}

// ============================================================================
// 4. Custom Agent Tools (all bundled inside `design-mode`)
// ============================================================================

worker.tool("runFactorySweep", {
  title: "Run Design Mode Factory Sweep",
  description:
    "Runs a consolidated read-only sweep across Store Reviews (Chrome + Firefox, or mock fallback), Ops/Telemetry signals, and the SemVer release recommendation (major | minor | patch with concrete version examples).",
  schema: j.object({
    includeDetails: j.boolean().describe("Set true to include sample review and commit lines."),
  }),
  hints: { readOnlyHint: true },
  execute: async ({ includeDetails }) => {
    const [chromeReviews, amoReviews, ghSignals, phSignals, snap] = await Promise.all([
      fetchChromeStoreReviews(process.env),
      fetchAmoReviews(process.env),
      fetchGitHubOpsSignals(process.env),
      fetchPostHogSignals(process.env),
      fetchGitHubReleaseSnapshot(process.env),
    ]);
    const release = recommendRelease(snap.currentVersion, snap.latestTag, snap.commits);

    return {
      storeReviews: {
        chromeCount: chromeReviews.length,
        amoCount: amoReviews.length,
        sample: includeDetails
          ? [...chromeReviews, ...amoReviews].slice(0, 5).map((r) => ({
              reviewKey: r.reviewKey,
              platform: r.platform,
              source: r.source,
              rating: r.rating,
              theme: r.theme,
              recommendedReply: r.recommendedReply,
            }))
          : [],
      },
      opsSignals: {
        githubCount: ghSignals.length,
        posthogCount: phSignals.length,
      },
      releaseRecommendation: {
        currentVersion: release.currentVersion,
        latestTag: release.latestTag,
        recommendedBump: release.recommendedBump,
        recommendedVersion: release.recommendedVersion,
        targets: release.targets,
        reasons: includeDetails ? release.reasons : release.reasons.slice(0, 3),
      },
    };
  },
});

worker.tool("analyzeReleaseCandidate", {
  title: "Analyze Release Candidate (Major / Minor / Patch)",
  description:
    "Evaluates commits since the latest v*.*.* tag, recommends major/minor/patch with concrete target versions, and optionally dispatches GitHub's release-prep.yml workflow.",
  schema: j.object({
    dispatchWorkflow: j
      .boolean()
      .describe("Only true when maintainer wants to trigger GitHub release-prep.yml."),
    bumpOverride: j
      .enum("auto-recommended", "patch", "minor", "major")
      .describe("Use auto-recommended unless overriding the SemVer choice."),
  }),
  execute: async ({ dispatchWorkflow, bumpOverride }) => {
    const snap = await fetchGitHubReleaseSnapshot(process.env);
    const rec = recommendRelease(snap.currentVersion, snap.latestTag, snap.commits);
    const chosen: BumpType =
      bumpOverride === "auto-recommended" ? rec.recommendedBump : bumpOverride;

    let dispatchResult: { ok: boolean; status: number; message: string } | null = null;
    if (dispatchWorkflow) {
      dispatchResult = await triggerGitHubWorkflow(
        "release-prep.yml",
        { bump: bumpOverride },
        process.env,
      );
    }

    return {
      currentVersion: rec.currentVersion,
      latestTag: rec.latestTag,
      recommendedBump: rec.recommendedBump,
      recommendedVersion: rec.recommendedVersion,
      selectedBump: chosen,
      selectedTargetVersion: rec.targets[chosen],
      allExamples: rec.targets,
      reasons: rec.reasons,
      workflowDispatch: dispatchResult,
    };
  },
});

worker.tool("getApprovedChromeReplies", {
  title: "Get Approved Chrome Web Store Replies Ready to Paste",
  description:
    "Lists Chrome Web Store reviews in Notion where Approved is checked or Status is 'Approved (Ready to Post)'. Because Chrome Web Store API v2 has no Reply endpoint, use this list to copy or have your browser assistant paste replies in Dev Console.",
  schema: j.object({
    limit: j.integer().describe("Max rows to return (e.g. 20)."),
  }),
  hints: { readOnlyHint: true },
  execute: async ({ limit }, { notion }) => {
    const apiLimitationNote =
      "Chrome Web Store API v2 provides no developer reply write endpoint; paste these approved replies in Dev Console or ask Antigravity + Aside to paste them.";
    const dsId = await findStoreReviewsDataSourceId(notion);
    if (!dsId) {
      return {
        apiLimitationNote,
        error: "Could not find 'Store Reviews' Notion data source.",
        count: 0,
        items: [],
      };
    }
    const queryRes = await notion.dataSources.query({
      data_source_id: dsId,
      page_size: Math.min(Math.max(limit, 1), 50),
      filter: {
        and: [
          { property: "Platform", select: { equals: "Chrome Web Store" } },
          {
            or: [
              { property: "Approved", checkbox: { equals: true } },
              { property: "Status", select: { equals: "Approved (Ready to Post)" } },
            ],
          },
        ],
      },
    });

    const items = queryRes.results
      .filter((page): page is Extract<typeof page, { properties: Record<string, unknown> }> => "properties" in page)
      .map((page) => ({
        pageId: page.id,
        reviewId: readPlainTextProp(page.properties["Review ID"]),
        reviewer: readPlainTextProp(page.properties["Review"]),
        comment: readPlainTextProp(page.properties["User Comment"]),
        reply: readPlainTextProp(page.properties["Recommended Reply"]),
        status: readPlainTextProp(page.properties["Status"]),
        storeUrl: readPlainTextProp(page.properties["Store URL"]),
      }))
      .filter((row) => row.status !== "Posted");

    return {
      apiLimitationNote,
      error: null,
      count: items.length,
      items,
    };
  },
});

worker.tool("markReviewReplied", {
  title: "Mark Store Review Reply as Posted",
  description:
    "Updates a Store Reviews page Status to Posted after a Chrome Web Store or manual reply has been pasted.",
  schema: j.object({
    pageId: j.string().describe("Notion page ID from getApprovedChromeReplies."),
  }),
  execute: async ({ pageId }, { notion }) => {
    await notion.pages.update({
      page_id: pageId,
      properties: {
        Status: { select: { name: "Posted" } },
      },
    });
    return { updated: true, pageId, status: "Posted" };
  },
});

worker.tool("publishApprovedAmoReplies", {
  title: "Publish Approved Firefox AMO Replies",
  description:
    "Finds Firefox AMO reviews marked Approved in Notion and posts their Recommended Reply via Mozilla AMO v5 API (requires AMO_JWT_ISSUER and AMO_JWT_SECRET).",
  schema: j.object({
    dryRun: j.boolean().describe("If true, preview without posting to Mozilla AMO."),
  }),
  execute: async ({ dryRun }, { notion }) => {
    const dsId = await findStoreReviewsDataSourceId(notion);
    if (!dsId) {
      return {
        error: "Could not find 'Store Reviews' Notion data source.",
        count: 0,
        results: [],
      };
    }
    const queryRes = await notion.dataSources.query({
      data_source_id: dsId,
      page_size: 25,
      filter: {
        and: [
          { property: "Platform", select: { equals: "Firefox AMO" } },
          {
            or: [
              { property: "Approved", checkbox: { equals: true } },
              { property: "Status", select: { equals: "Approved (Ready to Post)" } },
            ],
          },
        ],
      },
    });

    const results: Array<{ pageId: string; reviewId: string; status: string; detail: string }> =
      [];

    for (const page of queryRes.results) {
      if (!("properties" in page)) continue;
      const status = readPlainTextProp(page.properties["Status"]);
      if (status === "Posted") continue;
      const reviewKey = readPlainTextProp(page.properties["Review ID"]);
      const ratingId = reviewKey.replace(/^amo:/, "");
      const replyText = readPlainTextProp(page.properties["Recommended Reply"]);

      if (!replyText) {
        results.push({
          pageId: page.id,
          reviewId: reviewKey,
          status: "skipped",
          detail: "Empty Recommended Reply.",
        });
        continue;
      }

      if (dryRun) {
        results.push({
          pageId: page.id,
          reviewId: reviewKey,
          status: "dry-run",
          detail: `Would POST reply to AMO rating ${ratingId}: ${replyText.slice(0, 80)}`,
        });
        continue;
      }

      const posted = await postAmoReply(ratingId, replyText, process.env);
      if (posted.ok) {
        await notion.pages.update({
          page_id: page.id,
          properties: { Status: { select: { name: "Posted" } } },
        });
      }
      results.push({
        pageId: page.id,
        reviewId: reviewKey,
        status: posted.ok ? "posted" : "failed",
        detail: posted.message,
      });
    }

    return { error: null, count: results.length, results };
  },
});

worker.tool("dispatchAgentFix", {
  title: "Dispatch Human-Approved GitHub Fix / Workflow",
  description:
    "Applies the 'agent:fix' label to a GitHub issue after human approval in Ops & Telemetry. Never executes arbitrary external issues without explicit call.",
  schema: j.object({
    issueNumber: j.integer().describe("GitHub issue number to label with agent:fix."),
  }),
  execute: async ({ issueNumber }) => {
    const token = process.env.GITHUB_TOKEN;
    if (!token) {
      return {
        ok: false,
        message: "Missing GITHUB_TOKEN in worker env (`ntn workers env set GITHUB_TOKEN=...`).",
      };
    }
    const repo = process.env.GITHUB_REPO || DEFAULT_GITHUB_REPO;
    const res = await fetch(
      `https://api.github.com/repos/${repo}/issues/${issueNumber}/labels`,
      {
        method: "POST",
        headers: {
          accept: "application/vnd.github+json",
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
          "user-agent": "design-mode-notion-worker",
        },
        body: JSON.stringify({ labels: ["agent:fix"] }),
      },
    );
    if (!res.ok) {
      return { ok: false, message: `GitHub label request failed (${res.status}).` };
    }
    return {
      ok: true,
      message: `Applied label 'agent:fix' to ${repo}#${issueNumber}.`,
    };
  },
});

// ============================================================================
// 5. GitHub Webhook (CI / prod-smoke failures & releases -> Ops & Telemetry)
// ============================================================================

worker.webhook("githubEventsWebhook", {
  title: "GitHub Events Webhook",
  description:
    "Receives GitHub workflow_run / issues events, verifies X-Hub-Signature-256 HMAC, and triggers incremental awareness.",
  verify: (request) => {
    const secret = process.env.GITHUB_WEBHOOK_SECRET;
    if (!secret) {
      return {
        status: 401,
        body: "GITHUB_WEBHOOK_SECRET not configured",
        deliver: false,
      };
    }
    if (request.method !== "POST") {
      return { status: 200, body: "ok", deliver: false };
    }
    const sig = request.headers["x-hub-signature-256"];
    const valid = verifyGitHubSignature(request.rawBody, sig, secret);
    return valid
      ? { status: 202, body: "accepted", deliver: true }
      : { status: 401, body: "invalid signature", deliver: false };
  },
  execute: async (events) => {
    const secret = process.env.GITHUB_WEBHOOK_SECRET;
    for (const event of events) {
      const sig =
        event.headers["x-hub-signature-256"] ?? event.headers["X-Hub-Signature-256"];
      if (!verifyGitHubSignature(event.rawBody, sig, secret)) {
        throw new WebhookVerificationError("Invalid GitHub webhook signature");
      }
      const eventName = event.headers["x-github-event"] ?? "unknown";
      console.log(`Processed GitHub webhook event=${eventName} delivery=${event.deliveryId}`);
    }
  },
});
