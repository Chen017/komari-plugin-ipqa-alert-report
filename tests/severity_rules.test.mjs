import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  DEFAULT_SEVERITY_RULES,
  applyRulesToChanges,
  buildSeverityRulesFromConfig,
  createDefaultSeverityRules,
  isDefaultSeverityRules,
  resolveAlertRule,
  resolveSemanticChangeRule,
} from '../src/severity-rules.ts';
import { filterAlerts, mergeAlerts, parseAlertLine } from '../src/ipqa.ts';
import { DEFAULT_CONFIG, loadConfig } from '../src/config.ts';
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

test('maps the 7 IPQA services (including Netflix limited vs blocked) and general categories', () => {
  const rules = createDefaultSeverityRules();
  assert.equal(isDefaultSeverityRules(rules), true);

  const cases = [
    ['media.Netflix.status', '解锁', '仅自制', 'sev_netflix_limited'],
    ['media.Netflix.status', '解锁', '失败', 'sev_netflix_blocked'],
    ['media.Disney+.status', '解锁', '失败', 'sev_disneyplus'],
    ['media.YouTube.status', '解锁', '失败', 'sev_youtube'],
    ['media.TikTok.status', '解锁', '仅自制', 'sev_tiktok'],
    ['media.AmazonPV.status', '解锁', '失败', 'sev_amazonpv'],
    ['media.Reddit.status', '解锁', '失败', 'sev_reddit'],
    ['media.ChatGPT.status', '解锁', '失败', 'sev_chatgpt'],
    ['media.YouTube.region', 'US', 'JP', 'sev_media_region'],
    ['media.Netflix.status', '仅自制', '解锁', 'sev_media_improved'],
  ];

  for (const [field, before, after, expectedKey] of cases) {
    const resolved = resolveSemanticChangeRule(
      {
        date: '2026-12-16',
        nodeUuid: 'n1',
        ipVersion: 'IPv4',
        category: 'media',
        severity: 'CRITICAL',
        field,
        before,
        after,
        description: `${field}: [${before}] -> [${after}]`,
      },
      rules
    );
    assert.equal(resolved.ruleKey, expectedKey, `Expected ${field} (${before}->${after}) to map to ${expectedKey}`);
  }
});

test('buildSeverityRulesFromConfig applies native Komari select fields and IGNORE tier', async () => {
  const cfg = await loadConfig({
    getConfig: async () => ({
      sev_netflix_limited: 'INFO',
      sev_netflix_blocked: 'WARNING',
      sev_media_region: 'IGNORE',
      sev_chatgpt: 'CRITICAL',
    }),
  });

  assert.ok(cfg.severity_rules);
  assert.equal(isDefaultSeverityRules(cfg.severity_rules), false);
  assert.equal(cfg.severity_rules.sev_netflix_limited, 'INFO');
  assert.equal(cfg.severity_rules.sev_netflix_blocked, 'WARNING');
  assert.equal(cfg.severity_rules.sev_media_region, 'IGNORE');
  assert.equal(cfg.severity_rules.sev_chatgpt, 'CRITICAL');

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

  const applied = applyRulesToChanges(changes, cfg.severity_rules, 'INFO');
  assert.equal(applied.length, 3);
  assert.deepEqual(
    applied.map(c => [c.field, c.after, c.severity]),
    [
      ['media.ChatGPT.status', '失败', 'CRITICAL'],
      ['media.Netflix.status', '失败', 'WARNING'],
      ['media.Netflix.status', '仅自制', 'INFO'],
    ]
  );

  // Original objects are never mutated
  assert.equal(changes[0].severity, 'CRITICAL');
});

test('custom rules take precedence over raw alerts.log CRITICAL in both merge and fallback modes', () => {
  const rules = buildSeverityRulesFromConfig({
    sev_netflix_limited: 'WARNING',
    sev_netflix_blocked: 'WARNING',
  });

  const semanticAlerts = semanticChangesToAlerts('n1', {
    schemaVersion: 1,
    nodeUuid: 'n1',
    date: '2026-12-16',
    updatedAt: '2026-12-16T04:00:00Z',
    v4: { timestamp: '2026-12-16T04:00:00Z' },
    v6: null,
    summary: {
      hasV4: true,
      hasV6: false,
      highestRiskCategory: 'Low',
      highestRiskSource: 'None',
      mediaSummary: {},
      aiSummary: {},
    },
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
  const merged = mergeAlerts('n1', semanticAlerts, [legacyLine], rules);
  const filteredMerged = filterAlerts(merged.merged, {
    ...DEFAULT_CONFIG,
    severity_rules: rules,
  });
  assert.equal(filteredMerged.alerts.length, 1);
  assert.equal(filteredMerged.alerts[0].level, 'WARNING');

  // 2. Fallback alerts.log-only mode: legacy CRITICAL is still downgraded to WARNING
  const resolvedLegacy = resolveAlertRule(legacyLine, rules);
  assert.equal(resolvedLegacy.severity, 'WARNING');
  const filteredFallback = filterAlerts([legacyLine], {
    ...DEFAULT_CONFIG,
    severity_rules: rules,
  });
  assert.equal(filteredFallback.alerts.length, 1);
  assert.equal(filteredFallback.alerts[0].level, 'WARNING');
});

test('native server.getConfig severity rules apply in real time to historical archives and API routes', async () => {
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

    const defaultRules = DEFAULT_SEVERITY_RULES;
    assert.equal(handleGetNodeChanges('node-rt', 'INFO', defaultRules).changes[0].severity, 'CRITICAL');

    const customRules = buildSeverityRulesFromConfig({ sev_netflix_limited: 'WARNING' });
    assert.equal(handleGetNodeChanges('node-rt', 'INFO', customRules).changes[0].severity, 'WARNING');
    assert.equal(handleGetNodeChanges('node-rt', 'CRITICAL', customRules).changes.length, 0);
    assert.equal(handleGetNodeLatest('node-rt', customRules).changesFromPrevious[0].severity, 'WARNING');
    assert.equal(handleGetNodeArchive('node-rt', today, customRules).changesFromPrevious[0].severity, 'WARNING');
    assert.equal(handleGetOverview(undefined, customRules, 'CRITICAL').nodes[0].changes_today, 0);

    // Check API route integration with live server.getConfig()
    let liveConfig = { min_severity: 'INFO', sev_netflix_limited: 'WARNING' };
    const routes = new Map();
    registerApiRoutes({
      getConfig: async () => liveConfig,
      route: (method, route, handler) => routes.set(`${method}:${route}`, handler),
      registerRPC: () => {},
    });
    const handler = routes.get('GET:/api/plugin/ipqa-alert-report/v1/nodes/*action');
    const callChanges = async () => {
      const res = {
        statusCode: 0,
        headers: {},
        body: '',
        setHeader(k, v) { this.headers[k] = v; },
        end(b) { this.body = b; },
      };
      await handler(
        { context: { principal: { type: 'user', roles: ['admin'] } }, url: '/api/plugin/ipqa-alert-report/v1/nodes/node-rt/changes' },
        res
      );
      assert.equal(res.statusCode, 200);
      return JSON.parse(res.body).changes;
    };

    assert.equal((await callChanges())[0].severity, 'WARNING');

    liveConfig = { min_severity: 'INFO', sev_netflix_limited: 'IGNORE' };
    assert.equal((await callChanges()).length, 0);
  });
});
