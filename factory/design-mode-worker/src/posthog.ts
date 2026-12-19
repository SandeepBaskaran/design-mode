export interface TelemetrySignal {
  signalId: string;
  title: string;
  kind: "PostHog Error" | "Missing Capability";
  priority: "P0" | "P1" | "P2";
  occurrences: number;
  recommendedAction: string;
  sourceUrl: string;
  detectedAt: string;
}

export async function fetchPostHogSignals(
  env: NodeJS.ProcessEnv,
): Promise<TelemetrySignal[]> {
  const apiKey = env.POSTHOG_PERSONAL_API_KEY;
  const projectId = env.POSTHOG_PROJECT_ID;
  const host = (env.POSTHOG_HOST || "https://us.posthog.com").replace(/\/$/, "");

  if (!apiKey || !projectId) {
    return [];
  }

  const signals: TelemetrySignal[] = [];
  const queryUrl = `${host}/api/projects/${encodeURIComponent(projectId)}/query/`;

  const mcpErrorsQuery = `
    SELECT
      properties.tool_name AS tool_name,
      properties.error_code AS error_code,
      count() AS total,
      max(timestamp) AS last_seen
    FROM events
    WHERE event = '$mcp_tool_call'
      AND timestamp >= now() - interval 7 day
      AND properties.status = 'error'
    GROUP BY tool_name, error_code
    ORDER BY total DESC
    LIMIT 10
  `;

  const errRes = await fetch(queryUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({ query: { kind: "HogQLQuery", query: mcpErrorsQuery } }),
  });

  if (errRes.ok) {
    const body = (await errRes.json()) as {
      results?: Array<[string | null, string | null, number, string]>;
    };
    for (const row of body.results ?? []) {
      const toolName = row[0] || "unknown_tool";
      const errCode = row[1] || "unknown_error";
      const count = Number(row[2] ?? 1);
      const lastSeen = row[3] || new Date().toISOString();
      signals.push({
        signalId: `ph-err:${toolName}:${errCode}`,
        title: `MCP error ${toolName} (${errCode})`,
        kind: "PostHog Error",
        priority: count >= 20 ? "P0" : count >= 5 ? "P1" : "P2",
        occurrences: count,
        recommendedAction: `Audit ${toolName} input/error path for '${errCode}'.`,
        sourceUrl: `${host}/project/${projectId}/activity/explore`,
        detectedAt: lastSeen,
      });
    }
  }

  const missingCapQuery = `
    SELECT
      properties.missing_capability AS capability,
      properties.client_name AS client_name,
      count() AS total,
      max(timestamp) AS last_seen
    FROM events
    WHERE event IN ('$mcp_missing_capability', 'mcp_missing_capability')
      AND timestamp >= now() - interval 7 day
    GROUP BY capability, client_name
    ORDER BY total DESC
    LIMIT 10
  `;

  const missRes = await fetch(queryUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({ query: { kind: "HogQLQuery", query: missingCapQuery } }),
  });

  if (missRes.ok) {
    const body = (await missRes.json()) as {
      results?: Array<[string | null, string | null, number, string]>;
    };
    for (const row of body.results ?? []) {
      const capability = row[0] || "Unspecified capability";
      const client = row[1] || "unknown client";
      const count = Number(row[2] ?? 1);
      const lastSeen = row[3] || new Date().toISOString();
      signals.push({
        signalId: `ph-miss:${capability}:${client}`,
        title: `Missing capability (${client}): ${capability.slice(0, 80)}`,
        kind: "Missing Capability",
        priority: count >= 5 ? "P1" : "P2",
        occurrences: count,
        recommendedAction: `Evaluate adding MCP tool or schema update for "${capability.slice(0, 100)}".`,
        sourceUrl: `${host}/project/${projectId}/activity/explore`,
        detectedAt: lastSeen,
      });
    }
  }

  return signals;
}
