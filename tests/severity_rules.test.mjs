import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  DEFAULT_SEVERITY_RULES,
  applyRulesToChanges,
  buildServiceRuleId,
  createDefaultSeverityRules,
  isDefaultSeverityRules,
  loadSeverityRules,
  normalizeSeverityRules,
  resetSeverityRules,
  resolveAlertRule,
  resolveSemanticChangeRule,
  saveSeverityRules,
} from '../src/severity-rules.ts';
import { filterAlerts, mergeAlerts, parseAlertLine } from '../src/ipqa.ts';
import { DEFAULT_CONFIG } from '../src/config.ts';
import { semanticChangesToAlerts } from '../src/ipqa/archive-alerts.ts';
import {
  handleGetNodeArchive,
  handleGetNodeChanges,
  handleGetNodeLatest,
  handleGetOverview,
  registerApiRoutes,
} from '../src/api/routes.ts';
import { saveDailyReport, saveFleetOverview } from '../src/storage/archive-store.ts';
import { formatBeijingDateKey, getBeijingParts } from '../src/time.ts';

async function withTempStorage(fn) {
  const prev = globalThis.__storageDir__;
  const dir = fs.mkdtempSync(path.join(process.cwd(), '.test-sev-rules-'));
  globalThis.__storageDir__ = dir;
  try {
    return await fn(dir);
  } finally {
    globalThis.__storageDir__ = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('differentiates media limited vs blocked and AI vs streaming services', () => {
  const rules = createDefaultSeverityRules();
  assert.equal(isDefaultSeverityRules(rules), true);

  const nfLimited = {
    date: '2026-12-16',
    nodeUuid: 'n1',
    ipVersion: 'IPv6',
    category: 'media',
    severity: 'CRITICAL',
    field: 'media.Netflix.status',
    before: '解锁',
    after: '仅自制',
    description: 'Netflix 解锁状态变动: [解锁] -> [仅自制]',
  };
  const nfBlocked = {
    ...nfLimited,
    ipVersion: 'IPv4',
    after: '失败',
    description: 'Netflix 解锁状态变动: [解锁] -> [失败]',
  };
  const gptBlocked = {
    ...nfBlocked,
    field: 'media.ChatGPT.status',
    description: 'ChatGPT 解锁状态变动: [解锁] -> [失败]',
  };

  assert.equal(resolveSemanticChangeRule(nfLimited, rules).baseRuleId, 'media.limited');
  assert.equal(resolveSemanticChangeRule(nfBlocked, rules).baseRuleId, 'media.blocked');
  assert.equal(resolveSemanticChangeRule(gptBlocked, rules).baseRuleId, 'ai.blocked');
});

test('per-service overrides and IGNORE tier work with exact precedence', () => {
  const rules = createDefaultSeverityRules();
  const nfLimitedId = buildServiceRuleId('Netflix', 'limited');
  const nfBlockedId = buildServiceRuleId('Netflix', 'blocked');

  // Move Netflix limited -> INFO, Netflix blocked -> WARNING, while ChatGPT stays CRITICAL
  rules.tiers.WARNING.unshift(nfBlockedId);
  rules.tiers.INFO.unshift(nfLimitedId);
  // Move media.region -> IGNORE
  rules.tiers.WARNING = rules.tiers.WARNING.filter(id => id !== 'media.region');
  rules.tiers.IGNORE.push('media.region');

  const normalized = normalizeSeverityRules(rules);
  assert.equal(isDefaultSeverityRules(normalized), false);

  const changes = [
    {
      date: '2026-12-16',
      nodeUuid: 'n1',
      ipVersion: 'IPv6',
      category: 'media',
      severity: 'CRITICAL',
      field: 'media.Netflix.status',
      before: '解锁',
      after: '仅自制',
      description: 'Netflix 解锁状态变动: [解锁] -> [仅自制]',
    },
    {
      date: '2026-12-16',
      nodeUuid: 'n1',
      ipVersion: 'IPv4',
      category: 'media',
      severity: 'CRITICAL',
      field: 'media.Netflix.status',
      before: '解锁',
      after: '失败',
      description: 'Netflix 解锁状态变动: [解锁] -> [失败]',
    },
    {
      date: '2026-12-16',
      nodeUuid: 'n1',
      ipVersion: 'IPv4',
      category: 'media',
      severity: 'CRITICAL',
      field: 'media.ChatGPT.status',
      before: '解锁',
      after: '失败',
      description: 'ChatGPT 解锁状态变动: [解锁] -> [失败]',
    },
    {
      date: '2026-12-16',
      nodeUuid: 'n1',
      ipVersion: 'IPv4',
      category: 'media',
      severity: 'WARNING',
      field: 'media.YouTube.region',
      before: 'US',
      after: 'JP',
      description: 'YouTube 解锁地区变动: [US] -> [JP]',
    },
  ];

  const applied = applyRulesToChanges(changes, normalized, 'INFO');
  // media.region ignored -> 3 remain, sorted CRITICAL (ChatGPT) -> WARNING (Netflix blocked) -> INFO (Netflix limited)
  assert.equal(applied.length, 3);
  assert.deepEqual(
    applied.map(c => [c.field, c.after, c.severity]),
    [
      ['media.ChatGPT.status', '失败', 'CRITICAL'],
      ['media.Netflix.status', '失败', 'WARNING'],
      ['media.Netflix.status', '仅自制', 'INFO'],
    ]
  );

  // Original objects are not mutated
  assert.equal(changes[0].severity, 'CRITICAL');
});

test('custom ordering within the same tier governs notification and API sort order', () => {
  const rules = createDefaultSeverityRules();
  // Put media.region BEFORE identity.meta in WARNING
  rules.tiers.WARNING = [
    'media.region',
    ...rules.tiers.WARNING.filter(id => id !== 'media.region'),
  ];
  const normalized = normalizeSeverityRules(rules);

  const report = {
    schemaVersion: 1,
    nodeUuid: 'n1',
    date: '2026-12-16',
    updatedAt: '2026-12-16T04:00:00Z',
    v4: { timestamp: '2026-12-16T04:00:00Z' },
    v6: null,
    summary: { hasV4: true, hasV6: false, highestRiskCategory: 'Low', highestRiskSource: 'None', mediaSummary: {}, aiSummary: {} },
    changesFromPrevious: [
      {
        date: '2026-12-16',
        nodeUuid: 'n1',
        ipVersion: 'IPv4',
        category: 'identity',
        severity: 'WARNING',
        field: 'info.isp',
        before: 'ISP-A',
        after: 'ISP-B',
        description: 'ISP 发生变更: [ISP-A] -> [ISP-B]',
      },
      {
        date: '2026-12-16',
        nodeUuid: 'n1',
        ipVersion: 'IPv4',
        category: 'media',
        severity: 'WARNING',
        field: 'media.Netflix.region',
        before: 'US',
        after: 'HK',
        description: 'Netflix 解锁地区变动: [US] -> [HK]',
      },
    ],
  };

  const alerts = semanticChangesToAlerts('n1', report);
  const filtered = filterAlerts(alerts, {
    ...DEFAULT_CONFIG,
    severity_rules: normalized,
  });

  assert.deepEqual(
    filtered.alerts.map(a => a.changeField),
    ['media.Netflix.region', 'info.isp']
  );
});

test('custom rules take precedence over raw alerts.log CRITICAL in both merge and fallback modes', () => {
  const rules = createDefaultSeverityRules();
  rules.tiers.WARNING.unshift(buildServiceRuleId('Netflix', 'any_downgrade'));
  const normalized = normalizeSeverityRules(rules);

  const semanticAlerts = semanticChangesToAlerts('n1', {
    schemaVersion: 1,
    nodeUuid: 'n1',
    date: '2026-12-16',
    updatedAt: '2026-12-16T04:00:00Z',
    v4: { timestamp: '2026-12-16T04:00:00Z' },
    v6: null,
    summary: { hasV4: true, hasV6: false, highestRiskCategory: 'Low', highestRiskSource: 'None', mediaSummary: {}, aiSummary: {} },
    changesFromPrevious: [
      {
        date: '2026-12-16',
        nodeUuid: 'n1',
        ipVersion: 'IPv4',
        category: 'media',
        severity: 'CRITICAL',
        field: 'media.Netflix.status',
        before: '解锁',
        after: '失败',
        description: 'Netflix 解锁状态变动: [解锁] -> [失败]',
      },
    ],
  });

  const legacyLine = parseAlertLine(
    '2026-12-16 04:00:01|CRITICAL|Netflix 解锁状态变动: [解锁] -> [失败]|IPv4'
  );
  assert.ok(legacyLine);
  legacyLine.source = 'alerts_log';

  // 1. Merged mode: legacy CRITICAL must NOT override custom WARNING
  const merged = mergeAlerts('n1', semanticAlerts, [legacyLine], normalized);
  const filteredMerged = filterAlerts(merged.merged, {
    ...DEFAULT_CONFIG,
    severity_rules: normalized,
  });
  assert.equal(filteredMerged.alerts.length, 1);
  assert.equal(filteredMerged.alerts[0].level, 'WARNING');

  // 2. Fallback alerts.log-only mode: legacy CRITICAL is still downgraded to WARNING
  const resolvedLegacy = resolveAlertRule(legacyLine, normalized);
  assert.equal(resolvedLegacy.severity, 'WARNING');
  const filteredFallback = filterAlerts([legacyLine], {
    ...DEFAULT_CONFIG,
    severity_rules: normalized,
  });
  assert.equal(filteredFallback.alerts.length, 1);
  assert.equal(filteredFallback.alerts[0].level, 'WARNING');
});

test('saved severity rules apply in real time to historical archives and overview API', async () => {
  await withTempStorage(async () => {
    const today = formatBeijingDateKey(getBeijingParts(new Date()));
    saveDailyReport('node-rt', {
      schemaVersion: 1,
      nodeUuid: 'node-rt',
      date: today,
      updatedAt: new Date().toISOString(),
      v4: null,
      v6: null,
      summary: {
        hasV4: true,
        hasV6: false,
        highestRiskCategory: 'Low',
        highestRiskSource: 'None',
        mediaSummary: { Netflix: { unlocked: false } },
        aiSummary: { ChatGPT: { unlocked: true } },
      },
      changesFromPrevious: [
        {
          date: today,
          nodeUuid: 'node-rt',
          ipVersion: 'IPv6',
          category: 'media',
          severity: 'CRITICAL',
          field: 'media.Netflix.status',
          before: '解锁',
          after: '仅自制',
          description: 'Netflix 解锁状态变动: [解锁] -> [仅自制]',
        },
      ],
    });
    saveFleetOverview({
      schema_version: 1,
      updated_at: new Date().toISOString(),
      total_nodes: 1,
      ipqa_nodes: 1,
      nodes_with_risk: 0,
      nodes_with_changes_today: 1,
      latest_archive_date: today,
      nodes: [
        {
          uuid: 'node-rt',
          name: 'Vmiss',
          status: 'ok',
          latest_date: today,
          has_ipv4: true,
          has_ipv6: true,
          highest_risk: { category: 'Low', source: 'None' },
          media_summary: { Netflix: { unlocked: false } },
          ai_summary: { ChatGPT: { unlocked: true } },
          changes_today: 1,
        },
      ],
    });

    // Before customization: Netflix limited is CRITICAL
    assert.equal(handleGetNodeChanges('node-rt', 'INFO').changes[0].severity, 'CRITICAL');
    assert.equal(handleGetNodeLatest('node-rt').changesFromPrevious[0].severity, 'CRITICAL');
    assert.equal(handleGetNodeArchive('node-rt', today).changesFromPrevious[0].severity, 'CRITICAL');

    // Save custom rule: move Netflix limited -> WARNING
    const custom = createDefaultSeverityRules();
    custom.tiers.WARNING.unshift(buildServiceRuleId('Netflix', 'limited'));
    saveSeverityRules(custom);
    assert.equal(isDefaultSeverityRules(loadSeverityRules()), false);

    // Immediately reflected on /changes, /latest, /archives/:date without re-syncing
    assert.equal(handleGetNodeChanges('node-rt', 'INFO').changes[0].severity, 'WARNING');
    assert.equal(handleGetNodeChanges('node-rt', 'CRITICAL').changes.length, 0);
    assert.equal(handleGetNodeLatest('node-rt').changesFromPrevious[0].severity, 'WARNING');
    assert.equal(handleGetNodeArchive('node-rt', today).changesFromPrevious[0].severity, 'WARNING');
    assert.equal(handleGetOverview(undefined, undefined, 'CRITICAL').nodes[0].changes_today, 0);

    // Reset back to default
    resetSeverityRules();
    assert.equal(isDefaultSeverityRules(loadSeverityRules()), true);
    assert.equal(handleGetNodeChanges('node-rt', 'INFO').changes[0].severity, 'CRITICAL');

    // Check API route integration
    const routes = new Map();
    registerApiRoutes({
      getConfig: async () => ({ min_severity: 'INFO' }),
      route: (method, route, handler) => routes.set(`${method}:${route}`, handler),
      registerRPC: () => {},
    });
    saveSeverityRules(custom);
    const handler = routes.get('GET:/api/plugin/ipqa-alert-report/v1/nodes/*action');
    const res = { statusCode: 0, headers: {}, body: '', setHeader(k, v) { this.headers[k] = v; }, end(b) { this.body = b; } };
    await handler(
      { context: { principal: { type: 'user', roles: ['admin'] } }, url: '/api/plugin/ipqa-alert-report/v1/nodes/node-rt/changes' },
      res
    );
    assert.equal(res.statusCode, 200);
    assert.equal(JSON.parse(res.body).changes[0].severity, 'WARNING');
  });
});
