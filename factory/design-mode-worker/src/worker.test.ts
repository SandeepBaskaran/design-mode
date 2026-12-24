import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { describe, it } from "node:test";
import {
  buildMoveDatabaseArgs,
  extractDatabaseIdsFromSearch,
  extractDataSourceIdsFromOutput,
} from "../scripts/deploy-and-organize.mjs";
import worker from "./index.ts";
import { verifyGitHubSignature } from "./github.ts";
import { bumpSemver, classifyCommit, recommendRelease } from "./semver.ts";
import {
  classifyReviewTheme,
  draftRecommendedReply,
  fetchAmoReviews,
  fetchChromeStoreReviews,
  selectStoreReviewsToSync,
} from "./stores.ts";

describe("SemVer release prep advisor", () => {
  it("computes patch, minor, and major targets without rolling at 9", () => {
    assert.equal(bumpSemver("3.3.2", "patch"), "3.3.3");
    assert.equal(bumpSemver("3.3.2", "minor"), "3.4.0");
    assert.equal(bumpSemver("3.3.2", "major"), "4.0.0");
    assert.equal(bumpSemver("3.9.4", "minor"), "3.10.0");
  });

  it("recommends minor when non-breaking feat commits landed", () => {
    const rec = recommendRelease("3.3.2", "v3.3.2", [
      { sha: "1fd1563", message: "fix(e2e): await async aria-pressed update" },
      { sha: "d778377", message: "feat(mcp-cloud): enable reportMissing (get_more_tools)" },
    ]);
    assert.equal(rec.recommendedBump, "minor");
    assert.equal(rec.recommendedVersion, "3.4.0");
    assert.deepEqual(rec.targets, {
      patch: "3.3.3",
      minor: "3.4.0",
      major: "4.0.0",
    });
  });

  it("recommends major on BREAKING CHANGE or ! commit", () => {
    const classified = classifyCommit("feat(mcp)!: remove legacy endpoint");
    assert.equal(classified.bump, "major");
    const rec = recommendRelease("3.3.2", "v3.3.2", [
      { sha: "abc1234", message: "feat(mcp)!: drop v1 routing" },
    ]);
    assert.equal(rec.recommendedBump, "major");
    assert.equal(rec.recommendedVersion, "4.0.0");
  });
});

describe("Store review mock fallback, classification, and drafting", () => {
  it("returns Chrome Web Store mock reviews when CWS_PUBLISHER_ID is unset", async () => {
    const reviews = await fetchChromeStoreReviews({});
    assert.ok(reviews.length >= 2);
    assert.equal(reviews[0].platform, "Chrome Web Store");
    assert.equal(reviews[0].source, "Mock Seed");
    assert.ok(reviews[0].recommendedReply.length > 20);
  });

  it("returns Firefox AMO mock reviews in mock mode", async () => {
    const reviews = await fetchAmoReviews({ STORE_REVIEW_MODE: "mock" });
    assert.ok(reviews.length >= 1);
    assert.equal(reviews[0].platform, "Firefox AMO");
    assert.equal(reviews[0].source, "Mock Seed");
  });

  it("classifies MCP feedback and drafts actionable reply", () => {
    const theme = classifyReviewTheme("MCP server handoff fails on Cursor", 3);
    assert.equal(theme, "MCP / Agent");
    const reply = draftRecommendedReply(
      "Chrome Web Store",
      "Taylor Dev",
      3,
      theme,
      "MCP handoff",
    );
    assert.match(reply, /Hi Taylor/);
  });

  it("requests CWS v2 fetchReviews with create_time desc and reads authorInfo.displayName", async (t) => {
    const originalFetch = globalThis.fetch;
    let requestedUrl = "";
    t.after(() => {
      globalThis.fetch = originalFetch;
    });
    globalThis.fetch = (async (input: string | URL | Request) => {
      requestedUrl = typeof input === "string" ? input : input.toString();
      return new Response(
        JSON.stringify({
          reviews: [
            {
              name: "reviews/rev-1",
              authorInfo: { displayName: "Ada Lovelace" },
              rating: 5,
              comment: "Super useful UI inspector",
              createTime: "2026-10-27T14:00:41Z",
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;

    const reviews = await fetchChromeStoreReviews({
      CWS_PUBLISHER_ID: "pub-1",
      CWS_ITEM_ID: "item-1",
      CWS_ACCESS_TOKEN: "test-access-token",
    });

    assert.match(requestedUrl, /orderBy=create_time%20desc/);
    assert.equal(reviews.length, 1);
    assert.equal(reviews[0].source, "Live API");
    assert.equal(reviews[0].reviewerName, "Ada Lovelace");
    assert.equal(reviews[0].rating, 5);
  });
});

describe("GitHub webhook HMAC verification", () => {
  it("accepts valid signature and rejects missing secret or tampered payload", () => {
    const body = JSON.stringify({ action: "completed" });
    const secret = "test-webhook-secret";
    const sig = "sha256=" + createHmac("sha256", secret).update(body).digest("hex");

    assert.equal(verifyGitHubSignature(body, sig, secret), true);
    assert.equal(verifyGitHubSignature(body, sig, undefined), false);
    assert.equal(verifyGitHubSignature(body + " ", sig, secret), false);
  });
});

describe("Managed DB discovery and auto-move", () => {
  it("extracts database IDs from both database and data_source search results", () => {
    const ids = extractDatabaseIdsFromSearch({
      results: [
        {
          object: "database",
          id: "db-1",
          title: [{ plain_text: "Store Reviews" }],
        },
        {
          object: "data_source",
          id: "ds-2",
          parent: { database_id: "db-2" },
          title: [{ plain_text: "Ops & Telemetry" }],
        },
        {
          object: "database",
          id: "db-3",
          title: [{ plain_text: "Release Train" }],
        },
      ],
    });
    assert.equal(ids.get("Store Reviews"), "db-1");
    assert.equal(ids.get("Ops & Telemetry"), "db-2");
    assert.equal(ids.get("Release Train"), "db-3");

    const samplePageId = "11111111-1111-4111-8111-111111111111";
    const args = buildMoveDatabaseArgs("db-1", samplePageId);
    assert.equal(args[3], "/v1/databases/db-1");
    assert.match(args[5], new RegExp(samplePageId));

    const dsIds = extractDataSourceIdsFromOutput(
      "Databases:\n  + https://app.notion.com/ds/22222222-2222-4222-8222-222222222222\n  + https://app.notion.com/ds/33333333-3333-4333-8333-333333333333",
    );
    assert.deepEqual(dsIds, [
      "22222222-2222-4222-8222-222222222222",
      "33333333-3333-4333-8333-333333333333",
    ]);
  });
});

describe("Worker sync modes and review reply transition", () => {
  it("configures opsTelemetrySync with replace mode so closed issues auto-clear", () => {
    const syncCap = worker.capabilities.find(
      (cap) => cap._tag === "sync" && cap.key === "opsTelemetrySync",
    );
    assert.ok(syncCap);
    assert.equal(
      (syncCap.config as { mode?: string }).mode,
      "replace",
    );
  });

  it("re-upserts already-seen reviews as Posted when replied via AMO or POSTED_REVIEW_KEYS", async () => {
    const [sample] = await fetchAmoReviews({ STORE_REVIEW_MODE: "mock" });
    const draft = { ...sample, reviewKey: "cws:rev-1", hasDeveloperReply: false };
    const first = selectStoreReviewsToSync([draft], undefined, "");
    assert.equal(first.items.length, 1);
    assert.equal(first.items[0].replied, false);

    // Unchanged run skips already-seen draft.
    const unchanged = selectStoreReviewsToSync(
      [draft],
      { seenKeys: first.nextSeenKeys, postedKeys: first.nextPostedKeys },
      "",
    );
    assert.equal(unchanged.items.length, 0);

    // Marking key in POSTED_REVIEW_KEYS triggers one-time upsert to Posted.
    const markedPosted = selectStoreReviewsToSync(
      [draft],
      { seenKeys: first.nextSeenKeys, postedKeys: first.nextPostedKeys },
      "cws:rev-1",
    );
    assert.equal(markedPosted.items.length, 1);
    assert.equal(markedPosted.items[0].replied, true);

    // Subsequent runs skip already-posted key cleanly.
    const settled = selectStoreReviewsToSync(
      [draft],
      {
        seenKeys: markedPosted.nextSeenKeys,
        postedKeys: markedPosted.nextPostedKeys,
      },
      "cws:rev-1",
    );
    assert.equal(settled.items.length, 0);
  });
});
