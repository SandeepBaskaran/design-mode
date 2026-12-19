#!/usr/bin/env node
/**
 * Deploys the single `design-mode` Notion Worker, automatically moves the
 * 3 managed databases (Store Reviews, Ops & Telemetry, Release Train) under
 * the Design Mode Notion project page, and triggers an initial sync.
 */

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const MANAGED_DB_TITLES = [
  "Store Reviews",
  "Ops & Telemetry",
  "Release Train",
];

const workerRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function extractDataSourceIdsFromOutput(output) {
  const matches = String(output || "").matchAll(
    /https:\/\/app\.notion\.com\/ds\/([0-9a-f-]{32,36})/gi,
  );
  return Array.from(new Set(Array.from(matches, (m) => m[1])));
}

export function extractDatabaseIdsFromSearch(searchResponse, titles = MANAGED_DB_TITLES) {
  const want = new Set(titles);
  const found = new Map();

  for (const item of searchResponse?.results ?? []) {
    const title = (item?.title ?? [])
      .map((part) => part?.plain_text ?? "")
      .join("")
      .trim();
    if (!want.has(title)) continue;

    if (item.object === "database" && item.id) {
      found.set(title, item.id);
    } else if (item.object === "data_source" && item.parent?.database_id) {
      found.set(title, item.parent.database_id);
    }
  }

  return found;
}

export function buildMoveDatabaseArgs(databaseId, parentPageId) {
  if (!parentPageId) {
    throw new Error("NOTION_PARENT_PAGE_ID is required to move a database under a page.");
  }
  return [
    "api",
    "-X",
    "PATCH",
    `/v1/databases/${databaseId}`,
    "-d",
    JSON.stringify({
      parent: {
        type: "page_id",
        page_id: parentPageId,
      },
    }),
  ];
}

function runNtn(args, opts = {}) {
  return execFileSync("ntn", args, {
    cwd: workerRoot,
    encoding: "utf8",
    stdio: opts.stdio ?? ["ignore", "pipe", "pipe"],
  });
}

function checkDoctor() {
  const result = spawnSync("ntn", ["doctor"], {
    cwd: workerRoot,
    encoding: "utf8",
  });
  const combined = `${result.stdout || ""}\n${result.stderr || ""}`;
  if (
    result.status !== 0 ||
    /API token is invalid|no token found|no Workers access|No workspace selected/i.test(
      combined,
    )
  ) {
    console.error(combined.trim());
    if (/API token is invalid|run `ntn login`/i.test(combined)) {
      console.error(
        "\nAuth blocked: cached CLI token is invalid or stale. Clear it first with:\n  ntn logout && ntn login\nThen verify access with `ntn doctor` before re-running deploy.",
      );
    } else if (/no Workers access/i.test(combined)) {
      console.error(
        "\nWorkers access is disabled on this workspace/token. Confirm Notion Business/Enterprise + Workers enablement in Workspace Settings, then retry.",
      );
    }
    process.exit(result.status ?? 1);
  }
}

function deployWorker() {
  const hasConfig = existsSync(resolve(workerRoot, "workers.json"));
  const args = hasConfig
    ? ["workers", "deploy"]
    : ["workers", "deploy", "--name", "design-mode"];
  console.log(`Running: ntn ${args.join(" ")}`);
  const out = runNtn(args);
  if (out) process.stdout.write(out);
  return extractDataSourceIdsFromOutput(out);
}

function readWorkerDatabaseIdsFromGet() {
  const ids = new Set();
  try {
    const raw = runNtn(["workers", "get", "--json"]);
    const info = JSON.parse(raw);
    for (const db of info?.databases ?? []) {
      const id = db?.databaseId || db?.database_id || db?.id;
      if (id) ids.add(id);
    }
    if (ids.size === 0 && existsSync(resolve(workerRoot, "workers.json"))) {
      const cfg = JSON.parse(readFileSync(resolve(workerRoot, "workers.json"), "utf8"));
      for (const id of Object.values(cfg?.databases ?? {})) {
        if (typeof id === "string" && id) ids.add(id);
      }
    }
  } catch {
    // Fallback to `/v1/search` below.
  }
  return Array.from(ids);
}

function resolveDatabaseIdsFromDataSources(dataSourceIds) {
  const ids = new Set();
  for (const dsId of dataSourceIds ?? []) {
    try {
      const raw = runNtn(["api", `/v1/data_sources/${dsId}`]);
      const ds = JSON.parse(raw);
      if (ds?.parent?.database_id) ids.add(ds.parent.database_id);
    } catch {
      // Ignore transient lookup failures; search fallback covers it.
    }
  }
  return Array.from(ids);
}

function moveManagedDatabases(parentPageId, deployedDataSourceIds = []) {
  if (!parentPageId) {
    console.log(
      "Skipping automatic database move (set NOTION_PARENT_PAGE_ID=<page-id> to move provisioned DBs under a Notion page).",
    );
    return;
  }
  let dbIds = Array.from(
    new Set([
      ...readWorkerDatabaseIdsFromGet(),
      ...resolveDatabaseIdsFromDataSources(deployedDataSourceIds),
    ]),
  );

  if (dbIds.length < MANAGED_DB_TITLES.length) {
    const searchRaw = runNtn([
      "api",
      "-X",
      "POST",
      "/v1/search",
      "-d",
      JSON.stringify({ query: "" }),
    ]);
    const searchJson = JSON.parse(searchRaw);
    const byTitle = extractDatabaseIdsFromSearch(searchJson, MANAGED_DB_TITLES);
    dbIds = Array.from(new Set([...dbIds, ...byTitle.values()]));
  }

  if (dbIds.length === 0) {
    console.warn("No provisioned database IDs discovered yet; trigger sync or inspect `ntn workers get --json`.");
    return;
  }

  for (const dbId of dbIds) {
    runNtn(buildMoveDatabaseArgs(dbId, parentPageId), { stdio: "inherit" });
    console.log(`Moved database ${dbId} under page ${parentPageId}`);
  }
}

function triggerInitialSyncs() {
  for (const syncKey of ["storeReviewsSync", "opsTelemetrySync", "releaseTrainSync"]) {
    try {
      runNtn(["workers", "sync", "trigger", syncKey], { stdio: "inherit" });
    } catch (err) {
      console.warn(`Sync trigger skipped for ${syncKey}: ${err?.message ?? err}`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const parentPageId = process.env.NOTION_PARENT_PAGE_ID?.trim() || "";
  checkDoctor();
  const dsIds = deployWorker();
  moveManagedDatabases(parentPageId, dsIds);
  triggerInitialSyncs();
}
