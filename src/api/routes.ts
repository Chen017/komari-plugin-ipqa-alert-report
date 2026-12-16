import { formatBeijingDateKey, getBeijingParts } from '../time.ts';
import { publicAccess, redactPublic } from './public-access.ts';
import type { ServerContext } from '../scheduler.ts';
import type { Severity } from '../types.ts';
import type { IpqaDailyPairedReport } from '../ipqa/types.ts';
import { DEFAULT_CONFIG, normalizeSeverity } from '../config.ts';
import {
  applyRulesToChanges,
  buildSeverityRulesFromConfig,
  createDefaultSeverityRules,
  isDefaultSeverityRules,
  normalizeSeverityRules,
  type SeverityRulesConfig,
} from '../severity-rules.ts';
import {
  getDailyReport,
  getFleetOverview,
  getLatestDailyReport,
  listDailyDates,
  isValidNodeId,
  isValidArchiveDate,
  saveFleetOverview,
} from '../storage/archive-store.ts';
import { fetchAllNodes } from '../nodes.ts';
import { PLUGIN_VERSION } from '../version.ts';

const API_PREFIX = '/api/plugin/ipqa-alert-report/v1';

function parseUrl(urlStr: string): { pathname: string; query: Record<string, string> } {
  const [pathname = '', search = ''] = urlStr.split('?');
  const query: Record<string, string> = {};
  if (search) {
    const pairs = search.split('&');
    for (const pair of pairs) {
      if (!pair) continue;
      const idx = pair.indexOf('=');
      if (idx !== -1) {
        try {
          const k = decodeURIComponent(pair.slice(0, idx));
          const v = decodeURIComponent(pair.slice(idx + 1));
          query[k] = v;
        } catch {
          query[pair.slice(0, idx)] = pair.slice(idx + 1);
        }
      } else {
        try {
          query[decodeURIComponent(pair)] = '';
        } catch {
          query[pair] = '';
        }
      }
    }
  }
  return { pathname, query };
}

function getRequestAndResponse(req: any, res: any): {
  pathname: string;
  query: Record<string, string>;
  sendJson: (status: number, data: any, maxAgeSeconds?: number) => void;
} {
  const { pathname, query } = parseUrl(
    typeof req?.url === 'string' ? req.url : ''
  );

  const sendJson = (status: number, data: any, _maxAgeSeconds = 60) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'private, no-store');
    res.end(JSON.stringify(data));
  };

  return { pathname, query, sendJson };
}

function applyRulesToDailyReport(
  report: IpqaDailyPairedReport | null,
  rules: SeverityRulesConfig,
  minSeverity: Severity = 'INFO'
): IpqaDailyPairedReport | null {
  if (!report || !Array.isArray(report.changesFromPrevious)) {
    return report;
  }
  const recomputed = applyRulesToChanges(
    report.changesFromPrevious,
    rules,
    minSeverity
  );
  return {
    ...report,
    changesFromPrevious: recomputed,
  };
}

// Data query handlers
export function handleGetCapabilities() {
  return {
    schema_version: 1,
    plugin_version: PLUGIN_VERSION,
    archive_api: true,
    change_api: true,
    severity_rules: true,
    ipv4: true,
    ipv6: true,
  };
}

export function filterFleetOverview(
  overview: any,
  filterUuids?: string[],
  severityRules?: SeverityRulesConfig,
  minSeverity: Severity = 'INFO'
): any {
  if (!overview || !Array.isArray(overview.nodes)) {
    return overview;
  }
  const set = Array.isArray(filterUuids) ? new Set(filterUuids) : null;
  const today = formatBeijingDateKey(getBeijingParts(new Date()));
  const rules = severityRules
    ? normalizeSeverityRules(severityRules)
    : createDefaultSeverityRules();
  const shouldRecomputeChanges =
    !isDefaultSeverityRules(rules) || minSeverity !== 'INFO';

  const filteredNodes = overview.nodes
    .filter((n: any) => !set || set.has(n.uuid))
    .map((n: any) => {
      if (n.latest_date !== today) {
        return { ...n, changes_today: 0 };
      }
      if (shouldRecomputeChanges && isValidNodeId(n.uuid)) {
        const todayReport = getDailyReport(n.uuid, today);
        if (todayReport && Array.isArray(todayReport.changesFromPrevious)) {
          const count = applyRulesToChanges(
            todayReport.changesFromPrevious,
            rules,
            minSeverity
          ).length;
          return { ...n, changes_today: count };
        }
      }
      return { ...n, changes_today: n.changes_today };
    });

  return {
    ...overview,
    total_nodes: set ? filteredNodes.length : overview.total_nodes,
    ipqa_nodes: filteredNodes.filter((n: any) => n.status !== 'no_archive').length,
    nodes_with_risk: filteredNodes.filter((n: any) => n.highest_risk && ['Medium', 'High', 'Critical'].includes(n.highest_risk.category)).length,
    nodes_with_changes_today: filteredNodes.filter((n: any) => (n.changes_today ?? 0) > 0).length,
    nodes: filteredNodes,
  };
}

export function handleGetOverview(
  filterUuids?: string[],
  severityRules?: SeverityRulesConfig,
  minSeverity: Severity = 'INFO'
) {
  const overview = getFleetOverview();
  if (!overview) {
    return {
      schema_version: 1,
      updated_at: new Date().toISOString(),
      total_nodes: 0,
      ipqa_nodes: 0,
      nodes_with_risk: 0,
      nodes_with_changes_today: 0,
      latest_archive_date: null,
      nodes: [],
    };
  }
  return filterFleetOverview(overview, filterUuids, severityRules, minSeverity);
}

export async function handleGetOverviewAsync(
  server?: ServerContext,
  filterUuids?: string[],
  severityRules?: SeverityRulesConfig,
  minSeverity: Severity = 'INFO'
) {
  let overview = getFleetOverview();
  if (!overview) {
    return {
      schema_version: 1,
      updated_at: new Date().toISOString(),
      total_nodes: 0,
      ipqa_nodes: 0,
      nodes_with_risk: 0,
      nodes_with_changes_today: 0,
      latest_archive_date: null,
      nodes: [],
    };
  }

  // Prune any deleted nodes from the persisted fleet overview if Komari server context is provided
  if (server && typeof server.call === 'function') {
    try {
      const liveNodes = await fetchAllNodes(server);
      if (Array.isArray(liveNodes)) {
        const liveSet = new Set(liveNodes.map(n => n.uuid));
        const initialCount = overview.nodes.length;
        const prunedNodes = overview.nodes.filter((n: any) => liveSet.has(n.uuid));
        if (prunedNodes.length !== initialCount) {
          overview = {
            ...overview,
            updated_at: new Date().toISOString(),
            total_nodes: prunedNodes.length,
            ipqa_nodes: prunedNodes.filter((n: any) => n.status !== 'no_archive').length,
            nodes_with_risk: prunedNodes.filter((n: any) => n.highest_risk && ['Medium', 'High', 'Critical'].includes(n.highest_risk.category)).length,
            nodes_with_changes_today: prunedNodes.filter((n: any) => (n.changes_today ?? 0) > 0).length,
            nodes: prunedNodes,
          };
          saveFleetOverview(overview);
        }
      }
    } catch {
      // Graceful fallback to cached overview if RPC fails
    }
  }

  return filterFleetOverview(overview, filterUuids, severityRules, minSeverity);
}

export function handleGetNodes(
  filterUuids?: string[],
  severityRules?: SeverityRulesConfig,
  minSeverity: Severity = 'INFO'
) {
  const overview = handleGetOverview(filterUuids, severityRules, minSeverity);
  return overview.nodes ?? [];
}

export async function handleGetNodesAsync(
  server?: ServerContext,
  filterUuids?: string[],
  severityRules?: SeverityRulesConfig,
  minSeverity: Severity = 'INFO'
) {
  const overview = await handleGetOverviewAsync(
    server,
    filterUuids,
    severityRules,
    minSeverity
  );
  return overview.nodes ?? [];
}

export function handleGetNodeLatest(
  uuid: string,
  severityRules?: SeverityRulesConfig,
  minSeverity: Severity = 'INFO'
) {
  if (!isValidNodeId(uuid)) return null;
  const rep = getLatestDailyReport(uuid);
  const rules = severityRules
    ? normalizeSeverityRules(severityRules)
    : createDefaultSeverityRules();
  return applyRulesToDailyReport(rep, rules, minSeverity);
}

export function handleGetNodeArchives(uuid: string, limit = 30, before?: string) {
  if (!isValidNodeId(uuid) || (before !== undefined && !isValidArchiveDate(before)))
    return { uuid, dates: [], total: 0, hasMore: false };
  let dates = listDailyDates(uuid);
  if (before) {
    dates = dates.filter(d => d < before);
  }
  const total = dates.length;
  const lim = Number.isFinite(Number(limit)) ? Math.min(100, Math.max(1, Math.floor(Number(limit) || 30))) : 30;
  dates = dates.slice(0, lim);
  return { uuid, dates, total, hasMore: total > dates.length };
}

export function handleGetNodeArchive(
  uuid: string,
  date: string,
  severityRules?: SeverityRulesConfig,
  minSeverity: Severity = 'INFO'
) {
  if (!isValidNodeId(uuid) || !isValidArchiveDate(date)) return null;
  const rep = getDailyReport(uuid, date);
  const rules = severityRules
    ? normalizeSeverityRules(severityRules)
    : createDefaultSeverityRules();
  return applyRulesToDailyReport(rep, rules, minSeverity);
}

export function handleGetNodeChanges(
  uuid: string,
  minSeverity: Severity = 'INFO',
  severityRules?: SeverityRulesConfig
) {
  if (!uuid) return { uuid, changes: [] };
  const dates = listDailyDates(uuid).slice(0, 30);
  const rules = severityRules
    ? normalizeSeverityRules(severityRules)
    : createDefaultSeverityRules();
  const changes = [];
  for (const d of dates) {
    const rep = getDailyReport(uuid, d);
    if (rep?.changesFromPrevious?.length) {
      changes.push(
        ...applyRulesToChanges(rep.changesFromPrevious, rules, minSeverity)
      );
    }
  }
  return { uuid, changes };
}

export function handleGetNodeScoreHistory(uuid: string) {
  if (!uuid) return { uuid, history: [] };
  const dates = listDailyDates(uuid).slice(0, 30);
  const history = [];
  for (const d of dates) {
    const rep = getDailyReport(uuid, d);
    if (rep) {
      history.push({
        date: rep.date,
        v4: rep.v4?.scores ?? null,
        v6: rep.v6?.scores ?? null,
        highestRisk: rep.summary.highestRiskCategory,
      });
    }
  }
  return { uuid, history };
}

export function handleGetNodeMediaHistory(uuid: string) {
  if (!uuid) return { uuid, history: [] };
  const dates = listDailyDates(uuid).slice(0, 30);
  const history = [];
  for (const d of dates) {
    const rep = getDailyReport(uuid, d);
    if (rep) {
      history.push({
        date: rep.date,
        mediaSummary: rep.summary.mediaSummary,
        aiSummary: rep.summary.aiSummary,
      });
    }
  }
  return { uuid, history };
}

/**
 * Registers all versioned public read API endpoints (Section 25).
 * Registers both HTTP endpoints and RPC methods for maximum compatibility with all Komari environments.
 */
export function registerApiRoutes(
  server: ServerContext,
  initialSeverity: Severity = 'INFO',
  initialRules?: SeverityRulesConfig
): void {
  let cachedSeverity = initialSeverity;
  let cachedRules: SeverityRulesConfig = initialRules
    ? normalizeSeverityRules(initialRules)
    : createDefaultSeverityRules();

  const getSeverityPolicy = async (): Promise<{
    minSeverity: Severity;
    severityRules: SeverityRulesConfig;
  }> => {
    if (typeof server.getConfig !== 'function') {
      return {
        minSeverity: DEFAULT_CONFIG.min_severity,
        severityRules: cachedRules,
      };
    }
    const config = await server.getConfig();
    if (!config || typeof config !== 'object') {
      throw new Error('Unable to read plugin severity configuration');
    }
    cachedSeverity = normalizeSeverity(config.min_severity);
    cachedRules = buildSeverityRulesFromConfig(config);
    return { minSeverity: cachedSeverity, severityRules: cachedRules };
  };

  const getSafeSeverityPolicy = async (): Promise<{
    minSeverity: Severity;
    severityRules: SeverityRulesConfig;
  }> => {
    try {
      return await getSeverityPolicy();
    } catch {
      return {
        minSeverity: cachedSeverity,
        severityRules: cachedRules,
      };
    }
  };

  // 1. Register RPC methods (Komari native RPC)
  // @ts-expect-error server.registerRPC
  if (typeof server.registerRPC === 'function') {
    try {
      // @ts-expect-error server.registerRPC
      server.registerRPC('plugin:ipqaGetCapabilities', () => handleGetCapabilities());
      // @ts-expect-error server.registerRPC
      server.registerRPC('plugin:ipqaGetOverview', (p: any) =>
        handleGetOverview(p?.uuids, cachedRules, cachedSeverity)
      );
      // @ts-expect-error server.registerRPC
      server.registerRPC('plugin:ipqaGetNodes', (p: any) =>
        handleGetNodes(p?.uuids, cachedRules, cachedSeverity)
      );
      // @ts-expect-error server.registerRPC
      server.registerRPC('plugin:ipqaGetNodeLatest', (p: any) =>
        handleGetNodeLatest(p?.uuid, cachedRules)
      );
      // @ts-expect-error server.registerRPC
      server.registerRPC('plugin:ipqaGetNodeArchives', (p: any) => handleGetNodeArchives(p?.uuid, p?.limit, p?.before));
      // @ts-expect-error server.registerRPC
      server.registerRPC('plugin:ipqaGetNodeArchive', (p: any) =>
        handleGetNodeArchive(p?.uuid, p?.date, cachedRules)
      );
      // @ts-expect-error server.registerRPC
      server.registerRPC('plugin:ipqaGetNodeChanges', (p: any) =>
        handleGetNodeChanges(p?.uuid, cachedSeverity, cachedRules)
      );
      // @ts-expect-error server.registerRPC
      server.registerRPC('plugin:ipqaGetNodeScoreHistory', (p: any) => handleGetNodeScoreHistory(p?.uuid));
      // @ts-expect-error server.registerRPC
      server.registerRPC('plugin:ipqaGetNodeMediaHistory', (p: any) => handleGetNodeMediaHistory(p?.uuid));
      console.log('[IPQA] Read-only RPC methods registered under plugin:ipqa*');
    } catch (rpcErr) {
      console.warn('[IPQA] Failed to register RPC methods:', rpcErr);
    }
  }

  // 2. Register HTTP route handler
  // @ts-expect-error server.route
  if (typeof server.route !== 'function') return;

  const handler = async (arg1: any, arg2: any) => {
    let sendJsonFn: (status: number, data: any, maxAgeSeconds?: number) => void = () => {};
    try {
      const { pathname, query, sendJson: rawSendJson } = getRequestAndResponse(arg1, arg2);
      sendJsonFn = rawSendJson;
      const visible = pathname.endsWith('/capabilities') ? null : await publicAccess(server, arg1);
      const sendJson = (status: number, data: any, age = 0) => rawSendJson(status, visible === null ? data : redactPublic(data), age);

      const uuidsParam = query.uuids
        ? query.uuids.split(',').map((s: string) => s.trim()).filter(Boolean)
        : undefined;

      // 1. /capabilities
      if (pathname.endsWith('/capabilities')) {
        sendJson(200, handleGetCapabilities(), 300);
        return;
      }

      // 2. /overview
      if (pathname.endsWith('/overview')) {
        const policy = await getSafeSeverityPolicy();
        const overview = await handleGetOverviewAsync(
          server,
          uuidsParam,
          policy.severityRules,
          policy.minSeverity
        );
        sendJson(
          200,
          visible === null
            ? overview
            : filterFleetOverview(
                overview,
                [...visible],
                policy.severityRules,
                policy.minSeverity
              ),
          10
        );
        return;
      }

      // 3. /nodes
      if (pathname.endsWith('/nodes')) {
        const policy = await getSafeSeverityPolicy();
        const nodes = await handleGetNodesAsync(
          server,
          uuidsParam,
          policy.severityRules,
          policy.minSeverity
        );
        sendJson(200, visible === null ? nodes : nodes.filter((node: any) => visible.has(node.uuid)), 10);
        return;
      }

      // 4. /nodes/:uuid/...
      const nodeMarker = '/nodes/';
      const idx = pathname.indexOf(nodeMarker);
      if (idx !== -1) {
        const sub = pathname.slice(idx + nodeMarker.length);
        const parts = sub.split('/');
        const uuid = parts[0];
        const action = parts[1];
        if (visible !== null && !visible.has(uuid)) { sendJson(404, { error: 'Node not found' }); return; }

        if (!uuid) {
          sendJson(400, { error: 'Missing node uuid' });
          return;
        }

        // 4a. /nodes/:uuid/latest
        if (action === 'latest') {
          const policy = await getSafeSeverityPolicy();
          const latest = handleGetNodeLatest(uuid, policy.severityRules);
          if (!latest) {
            sendJson(404, { error: 'No archive found for node' });
            return;
          }
          sendJson(200, latest, 60);
          return;
        }

        // 4b. /nodes/:uuid/archives
        if (action === 'archives') {
          const dateParam = parts[2];
          if (dateParam) {
            const policy = await getSafeSeverityPolicy();
            const report = handleGetNodeArchive(uuid, dateParam, policy.severityRules);
            if (!report) {
              sendJson(404, { error: `No archive found for date ${dateParam}` });
              return;
            }
            sendJson(200, report, 3600);
            return;
          }

          const result = handleGetNodeArchives(uuid, Number(query.limit || 30), query.before);
          sendJson(200, result, 60);
          return;
        }

        // 4c. /nodes/:uuid/changes
        if (action === 'changes') {
          const policy = await getSeverityPolicy();
          const result = handleGetNodeChanges(
            uuid,
            policy.minSeverity,
            policy.severityRules
          );
          sendJson(200, result, 0);
          return;
        }

        // 4d. /nodes/:uuid/history/scores
        if (action === 'history' && parts[2] === 'scores') {
          const result = handleGetNodeScoreHistory(uuid);
          sendJson(200, result, 60);
          return;
        }

        // 4e. /nodes/:uuid/history/media
        if (action === 'history' && parts[2] === 'media') {
          const result = handleGetNodeMediaHistory(uuid);
          sendJson(200, result, 60);
          return;
        }
      }

      sendJson(404, { error: 'Not found' });
    } catch (err: any) {
      console.error('[IPQA API] Error handling request:', err?.message || String(err), err?.stack);
      sendJsonFn(500, { error: err instanceof Error ? err.message : String(err) });
    }
  };

  const safeRoute = (method: string, path: string) => {
    try {
      // @ts-expect-error server.route
      server.route(method, path, handler);
    } catch (err) {
      console.warn(`[IPQA] Notice: route ${method} ${path} not accepted by server router:`, err);
    }
  };

  safeRoute('GET', `${API_PREFIX}/capabilities`);
  safeRoute('GET', `${API_PREFIX}/overview`);
  safeRoute('GET', `${API_PREFIX}/nodes`);
  safeRoute('GET', `${API_PREFIX}/nodes/*action`);

  console.log(`[IPQA] Versioned read API routes registered under ${API_PREFIX}`);
}
