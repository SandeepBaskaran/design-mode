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
  selectStoreReviewsToSync,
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
  postedKeys?: string[];
}

worker.sync<"Review ID", typeof storeReviewsDb.config.schema, SyncSeenState>(
  "storeReviewsSync",
  {
    database: storeReviewsDb,
    mode: "incremental",
    schedule: "1d",
    execute: async (state) => {
      const [chromeReviews, amoReviews] = await Promise.all([
        fetchChromeStoreReviews(process.env),
        fetchAmoReviews(process.env),
      ]);
      const all = [...chromeReviews, ...amoReviews];
      const selection = selectStoreReviewsToSync(
        all,
        state,
        process.env.POSTED_REVIEW_KEYS,
      );

      return {
        changes: selection.items.map(({ review: r, replied }) => ({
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
            Status: Builder.select(replied ? "Posted" : "Drafted"),
            Approved: Builder.checkbox(false),
            "Extension Version": Builder.richText(r.extensionVersion),
            "Reviewed At": Builder.dateTime(r.reviewedAt),
            "Store URL": Builder.url(r.storeUrl),
          },
        })),
        hasMore: false,
        nextState: {
          seenKeys: selection.nextSeenKeys,
          postedKeys: selection.nextPostedKeys,
        },
      };
    },
  },
);

worker.sync<"Signal ID", typeof opsTelemetryDb.config.schema>(
  "opsTelemetrySync",
  {
    database: opsTelemetryDb,
    mode: "replace",
    schedule: "1d",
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
    schedule: "1d",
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
  if (process.env.STORE_REVIEWS_DS_ID) {
    return process.env.STORE_REVIEWS_DS_ID;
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

worker.tool("getApprovedStoreReplies", {
  title: "Get Approved Store Replies Ready to Copy-Paste",
  description:
    "Lists Chrome Web Store and Firefox AMO reviews in Notion where Approved is checked or Status is 'Approved (Ready to Post)'. The Notion Worker is strictly Read + Draft Only so you can copy-paste replies into either store dashboard safely.",
  schema: j.object({
    platform: j
      .enum("All", "Chrome Web Store", "Firefox AMO")
      .describe("Filter by store platform or All."),
    limit: j.integer().describe("Max rows to return (e.g. 20)."),
  }),
  hints: { readOnlyHint: true },
  execute: async ({ platform, limit }, { notion }) => {
    const readOnlyNote =
      "Store Reviews sync is Read + Draft Only across Chrome Web Store and Firefox AMO. Copy these approved replies into the store UI (or ask your local browser assistant to paste them), then mark Posted.";
    const dsId = await findStoreReviewsDataSourceId(notion);
    if (!dsId) {
      return {
        readOnlyNote,
        error: "Could not find 'Store Reviews' Notion data source.",
        count: 0,
        items: [],
      };
    }

    const approvalFilter = {
      or: [
        { property: "Approved", checkbox: { equals: true } },
        { property: "Status", select: { equals: "Approved (Ready to Post)" } },
      ],
    };

    const queryRes = await notion.dataSources.query({
      data_source_id: dsId,
      page_size: Math.min(Math.max(limit, 1), 50),
      filter:
        platform === "All"
          ? approvalFilter
          : {
              and: [
                { property: "Platform", select: { equals: platform } },
                approvalFilter,
              ],
            },
    });

    const items = queryRes.results
      .filter((page): page is Extract<typeof page, { properties: Record<string, unknown> }> => "properties" in page)
      .map((page) => ({
        pageId: page.id,
        reviewId: readPlainTextProp(page.properties["Review ID"]),
        platform: readPlainTextProp(page.properties["Platform"]),
        reviewer: readPlainTextProp(page.properties["Review"]),
        comment: readPlainTextProp(page.properties["User Comment"]),
        reply: readPlainTextProp(page.properties["Recommended Reply"]),
        status: readPlainTextProp(page.properties["Status"]),
        storeUrl: readPlainTextProp(page.properties["Store URL"]),
      }))
      .filter((row) => row.status !== "Posted");

    return {
      readOnlyNote,
      error: null,
      count: items.length,
      items,
    };
  },
});

worker.tool("markReviewReplied", {
  title: "Mark Store Review Reply as Posted",
  description:
    "Updates a Store Reviews page Status to Posted after you copy-paste or paste a reply in Chrome Web Store or Firefox AMO.",
  schema: j.object({
    pageId: j.string().describe("Notion page ID from getApprovedStoreReplies."),
  }),
  execute: async ({ pageId }, { notion }) => {
    try {
      await notion.pages.update({
        page_id: pageId,
        properties: {
          Status: { select: { name: "Posted" } },
        },
      });
      return {
        updated: true,
        pageId,
        status: "Posted",
        message: "Updated Store Reviews page status to Posted.",
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("read-only property")) {
        return {
          updated: false,
          pageId,
          status: "Drafted",
          message:
            "Synced Status is read-only in Notion API; add Review ID to POSTED_REVIEW_KEYS worker env (AMO auto-detects replies) and trigger storeReviewsSync.",
        };
      }
      throw err;
    }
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
