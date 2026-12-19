import { createHmac } from "node:crypto";

export type StorePlatform = "Chrome Web Store" | "Firefox AMO";
export type ReviewSource = "Live API" | "Mock Seed";
export type ReviewTheme =
  | "Bug"
  | "UX / Discoverability"
  | "Feature Request"
  | "MCP / Agent"
  | "Praise";

export interface NormalizedStoreReview {
  reviewKey: string;
  rawReviewId: string;
  platform: StorePlatform;
  source: ReviewSource;
  reviewerName: string;
  rating: number;
  comment: string;
  theme: ReviewTheme;
  recommendedReply: string;
  extensionVersion: string;
  reviewedAt: string;
  storeUrl: string;
  hasDeveloperReply: boolean;
}

export const DEFAULT_CWS_ITEM_ID = "ighgobegfcmjagombgnfhgioflinojih";
export const DEFAULT_AMO_ADDON_SLUG = "design-mode-add-on";

export function classifyReviewTheme(comment: string, rating: number): ReviewTheme {
  const lower = comment.toLowerCase();
  if (/(mcp|claude|cursor|codex|opencode|agent|handoff)/.test(lower)) {
    return "MCP / Agent";
  }
  if (/(crash|broken|bug|error|fail|doesn't work|not working|freeze|stuck)/.test(lower)) {
    return "Bug";
  }
  if (/(shortcut|find|confusing|hard to|ui|sidebar|where is|hidden|discover)/.test(lower)) {
    return "UX / Discoverability";
  }
  if (/(wish|add |please support|feature|would love|export|tokens?)/.test(lower)) {
    return "Feature Request";
  }
  return rating >= 4 ? "Praise" : "UX / Discoverability";
}

export function draftRecommendedReply(
  platform: StorePlatform,
  reviewerName: string,
  rating: number,
  theme: ReviewTheme,
  comment: string,
): string {
  const firstName = reviewerName.trim().split(/\s+/)[0] || "there";
  const shortNote = comment.trim().slice(0, 80).toLowerCase();

  if (theme === "Praise" && rating >= 4) {
    return `Thanks ${firstName}! Glad Design Mode is speeding up your UI-to-agent workflow. If any shortcut or CSS token export could be smoother, share an issue at github.com/SandeepBaskaran/design-mode.`;
  }

  if (theme === "MCP / Agent") {
    return `Hi ${firstName}, thanks for trying Design Mode with coding agents! We've shipped single-prompt Copy-as-Prompt fallback and local/Cloud MCP improvements recently. Please share details or agent logs at github.com/SandeepBaskaran/design-mode so we can fix any gap.`;
  }

  if (theme === "Bug") {
    return `Thanks for flagging this, ${firstName}. Sorry you hit trouble${shortNote ? ` ("${shortNote.replace(/"/g, "'")}...")` : ""}. Could you open a quick note with browser version & URL type at github.com/SandeepBaskaran/design-mode/issues so we can patch it fast?`;
  }

  if (theme === "Feature Request") {
    return `Appreciate the suggestion, ${firstName}! Tracking improvements in the open — please upvote or add specifics at github.com/SandeepBaskaran/design-mode/issues so we can prioritize it for ${platform}.`;
  }

  return `Hi ${firstName}, thanks for the honest UX feedback! We're actively making shortcuts, inspection toggles, and exports easier to discover. Check the latest release notes or share what felt unclear at github.com/SandeepBaskaran/design-mode.`;
}

function getMockReviews(cwsItemId: string, amoSlug: string): NormalizedStoreReview[] {
  const cwsUrl = `https://chromewebstore.google.com/detail/${cwsItemId}/reviews`;
  const amoUrl = `https://addons.mozilla.org/en-US/firefox/addon/${amoSlug}/reviews/`;

  const fixtures: Array<Omit<NormalizedStoreReview, "theme" | "recommendedReply">> = [
    {
      reviewKey: "cws:mock-001",
      rawReviewId: "mock-001",
      platform: "Chrome Web Store",
      source: "Mock Seed",
      reviewerName: "Alex Rivera",
      rating: 5,
      comment: "Super clean visual inspector and copying structured prompts straight into Cursor saves tons of time.",
      extensionVersion: "3.3.2",
      reviewedAt: "2026-12-18T10:00:00.000Z",
      storeUrl: cwsUrl,
      hasDeveloperReply: false,
    },
    {
      reviewKey: "cws:mock-002",
      rawReviewId: "mock-002",
      platform: "Chrome Web Store",
      source: "Mock Seed",
      reviewerName: "Maya Chen",
      rating: 3,
      comment: "Could not easily find where to reconnect MCP after switching tabs without toggling inspect off first.",
      extensionVersion: "3.3.2",
      reviewedAt: "2026-12-17T15:30:00.000Z",
      storeUrl: cwsUrl,
      hasDeveloperReply: false,
    },
    {
      reviewKey: "amo:mock-001",
      rawReviewId: "amo-mock-001",
      platform: "Firefox AMO",
      source: "Mock Seed",
      reviewerName: "Jonas Weber",
      rating: 4,
      comment: "Works smoothly in Firefox sidebar. Would love one-click token mapping summary export too.",
      extensionVersion: "3.3.2",
      reviewedAt: "2026-12-16T09:15:00.000Z",
      storeUrl: amoUrl,
      hasDeveloperReply: false,
    },
  ];

  return fixtures.map((item) => {
    const theme = classifyReviewTheme(item.comment, item.rating);
    return {
      ...item,
      theme,
      recommendedReply: draftRecommendedReply(
        item.platform,
        item.reviewerName,
        item.rating,
        theme,
        item.comment,
      ),
    };
  });
}

async function getCwsAccessToken(env: NodeJS.ProcessEnv): Promise<string | null> {
  if (env.CWS_ACCESS_TOKEN) return env.CWS_ACCESS_TOKEN;
  const clientId = env.CWS_CLIENT_ID;
  const clientSecret = env.CWS_CLIENT_SECRET;
  const refreshToken = env.CWS_REFRESH_TOKEN;
  if (!clientId || !clientSecret || !refreshToken) return null;

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
  });
  if (!res.ok) {
    throw new Error(`CWS OAuth token refresh failed (${res.status})`);
  }
  const data = (await res.json()) as { access_token?: string };
  return data.access_token ?? null;
}

export async function fetchChromeStoreReviews(
  env: NodeJS.ProcessEnv,
): Promise<NormalizedStoreReview[]> {
  const itemId = env.CWS_ITEM_ID || DEFAULT_CWS_ITEM_ID;
  const publisherId = env.CWS_PUBLISHER_ID;

  if (!publisherId || env.STORE_REVIEW_MODE === "mock") {
    return getMockReviews(itemId, env.AMO_ADDON_SLUG || DEFAULT_AMO_ADDON_SLUG).filter(
      (r) => r.platform === "Chrome Web Store",
    );
  }

  const token = await getCwsAccessToken(env);
  if (!token) {
    return getMockReviews(itemId, env.AMO_ADDON_SLUG || DEFAULT_AMO_ADDON_SLUG).filter(
      (r) => r.platform === "Chrome Web Store",
    );
  }

  const endpoint = `https://chromewebstore.googleapis.com/v2/publishers/${encodeURIComponent(publisherId)}/items/${encodeURIComponent(itemId)}:fetchReviews?pageSize=50&orderBy=createTime%20desc`;
  const res = await fetch(endpoint, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    throw new Error(`CWS fetchReviews failed (${res.status})`);
  }

  const body = (await res.json()) as {
    reviews?: Array<{
      name?: string;
      reviewerDisplayName?: string;
      rating?: number;
      comment?: string;
      itemVersion?: string;
      createTime?: string;
      developerReply?: { text?: string };
    }>;
  };

  return (body.reviews ?? []).map((rev, idx) => {
    const rawId = rev.name?.split("/").pop() || `row-${idx}`;
    const comment = rev.comment?.trim() || "(Rating without text comment)";
    const rating = Number(rev.rating ?? 5);
    const reviewerName = rev.reviewerDisplayName || "Chrome User";
    const theme = classifyReviewTheme(comment, rating);
    return {
      reviewKey: `cws:${rawId}`,
      rawReviewId: rawId,
      platform: "Chrome Web Store",
      source: "Live API",
      reviewerName,
      rating,
      comment,
      theme,
      recommendedReply: draftRecommendedReply(
        "Chrome Web Store",
        reviewerName,
        rating,
        theme,
        comment,
      ),
      extensionVersion: rev.itemVersion || "unknown",
      reviewedAt: rev.createTime || new Date().toISOString(),
      storeUrl: `https://chromewebstore.google.com/detail/${itemId}/reviews`,
      hasDeveloperReply: Boolean(rev.developerReply?.text),
    };
  });
}

export async function fetchAmoReviews(
  env: NodeJS.ProcessEnv,
): Promise<NormalizedStoreReview[]> {
  const slug = env.AMO_ADDON_SLUG || DEFAULT_AMO_ADDON_SLUG;
  if (env.STORE_REVIEW_MODE === "mock") {
    return getMockReviews(env.CWS_ITEM_ID || DEFAULT_CWS_ITEM_ID, slug).filter(
      (r) => r.platform === "Firefox AMO",
    );
  }

  try {
    const endpoint = `https://addons.mozilla.org/api/v5/ratings/rating/?addon=${encodeURIComponent(slug)}&page_size=25`;
    const res = await fetch(endpoint);
    if (!res.ok) {
      if (res.status === 404 || env.ENABLE_STORE_MOCK_FALLBACK !== "false") {
        return getMockReviews(env.CWS_ITEM_ID || DEFAULT_CWS_ITEM_ID, slug).filter(
          (r) => r.platform === "Firefox AMO",
        );
      }
      throw new Error(`AMO ratings fetch failed (${res.status})`);
    }
    const data = (await res.json()) as {
      results?: Array<{
        id: number;
        score?: number | null;
        body?: string | null;
        created?: string;
        user?: { name?: string };
        version?: { version?: string };
        reply?: unknown;
      }>;
    };

    const rows = (data.results ?? []).filter((r) => typeof r.score === "number");
    if (rows.length === 0 && env.ENABLE_STORE_MOCK_FALLBACK !== "false") {
      return getMockReviews(env.CWS_ITEM_ID || DEFAULT_CWS_ITEM_ID, slug).filter(
        (r) => r.platform === "Firefox AMO",
      );
    }

    return rows.map((r) => {
      const comment = r.body?.trim() || "(Star rating only)";
      const rating = Number(r.score ?? 5);
      const reviewerName = r.user?.name || "Firefox User";
      const theme = classifyReviewTheme(comment, rating);
      return {
        reviewKey: `amo:${r.id}`,
        rawReviewId: String(r.id),
        platform: "Firefox AMO",
        source: "Live API",
        reviewerName,
        rating,
        comment,
        theme,
        recommendedReply: draftRecommendedReply(
          "Firefox AMO",
          reviewerName,
          rating,
          theme,
          comment,
        ),
        extensionVersion: r.version?.version || "unknown",
        reviewedAt: r.created || new Date().toISOString(),
        storeUrl: `https://addons.mozilla.org/en-US/firefox/addon/${slug}/reviews/${r.id}/`,
        hasDeveloperReply: Boolean(r.reply),
      };
    });
  } catch {
    if (env.ENABLE_STORE_MOCK_FALLBACK !== "false") {
      return getMockReviews(env.CWS_ITEM_ID || DEFAULT_CWS_ITEM_ID, slug).filter(
        (r) => r.platform === "Firefox AMO",
      );
    }
    throw new Error("Failed to fetch Firefox AMO reviews");
  }
}

export function createAmoJwt(
  issuer: string,
  secret: string,
  nowSec = Math.floor(Date.now() / 1000),
): string {
  const b64url = (value: object): string =>
    Buffer.from(JSON.stringify(value)).toString("base64url");

  const header = b64url({ alg: "HS256", typ: "JWT" });
  const payload = b64url({
    iss: issuer,
    jti: `${nowSec}-${Math.random().toString(36).slice(2)}`,
    iat: nowSec,
    exp: nowSec + 300,
  });
  const signingInput = `${header}.${payload}`;
  const sig = createHmac("sha256", secret).update(signingInput).digest("base64url");
  return `${signingInput}.${sig}`;
}

export async function postAmoReply(
  ratingId: string,
  replyBody: string,
  env: NodeJS.ProcessEnv,
): Promise<{ ok: boolean; status: number; message: string }> {
  const issuer = env.AMO_JWT_ISSUER;
  const secret = env.AMO_JWT_SECRET;
  if (!issuer || !secret) {
    return {
      ok: false,
      status: 400,
      message: "Missing AMO_JWT_ISSUER or AMO_JWT_SECRET in worker env.",
    };
  }
  if (ratingId.startsWith("amo-mock")) {
    return {
      ok: false,
      status: 400,
      message: `Refusing to post mock review ID ${ratingId} to live AMO API.`,
    };
  }

  const token = createAmoJwt(issuer, secret);
  const endpoint = `https://addons.mozilla.org/api/v5/ratings/rating/${encodeURIComponent(ratingId)}/reply/`;
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `JWT ${token}`,
    },
    body: JSON.stringify({ body: replyBody }),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    return {
      ok: false,
      status: res.status,
      message: `AMO reply failed (${res.status}): ${text.slice(0, 200)}`,
    };
  }

  return {
    ok: true,
    status: res.status,
    message: `Posted developer reply to AMO review ${ratingId}.`,
  };
}
