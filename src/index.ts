import { createRpcJobs } from './rpc-jobs.ts';
import { registerScheduler, type ServerContext } from './scheduler.ts';
import { runTestReport } from './test.ts';
import { registerApiRoutes } from './api/routes.ts';
import { loadConfig } from './config.ts';
import {
  BUILTIN_RULE_DEFINITIONS,
  DEFAULT_SEVERITY_RULES,
  discoverKnownServices,
  isDefaultSeverityRules,
  loadSeverityRules,
  resetSeverityRules,
  saveSeverityRules,
} from './severity-rules.ts';
import { SEVERITY_RULES_UI_SCRIPT } from './severity-rules-ui.ts';
import { PLUGIN_VERSION } from './version.ts';

// Komari plugin runtime injects 'server' module or global definePlugin
let serverInstance: ServerContext;

try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  serverInstance = require('server');
} catch {
  // If running in an environment where server is injected globally
  // @ts-expect-error global server
  serverInstance = typeof server !== 'undefined' ? server : null;
}

export function isAdminPrincipal(principal: any): boolean {
  return Boolean(
    principal &&
      ((principal.type === 'user' && principal.roles?.includes('admin')) ||
        principal.type === 'api_key' ||
        principal.is_api_key === true)
  );
}

function parseJsonBody(body: unknown): Record<string, any> {
  if (typeof body === 'string' && body.trim()) {
    try {
      const parsed = JSON.parse(body);
      if (parsed && typeof parsed === 'object') return parsed as Record<string, any>;
    } catch {
      return {};
    }
  } else if (body && typeof body === 'object') {
    return body as Record<string, any>;
  }
  return {};
}

/**
 * Plugin lifecycle: load()
 */
export async function load(): Promise<void> {
  console.log(`[IPQA] Loading IPQA Alert Report plugin v${PLUGIN_VERSION}...`);

  if (!serverInstance) {
    try {
      serverInstance = require('server');
    } catch (e) {
      throw new Error(
        `Failed to acquire Komari server module: ${e instanceof Error ? e.message : String(e)}`
      );
    }
  }

  // Register admin endpoints
  // @ts-expect-error server.route
  if (typeof serverInstance.route === 'function') {
    const testRouteHandler = async (req: any, res: any) => {
      try {
        const p = req?.context?.principal;
        const isAdmin = isAdminPrincipal(p);
        if (!isAdmin) {
          res.statusCode = 403;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ success: false, error: 'Forbidden: Admin access required' }));
          return;
        }

        const options = parseJsonBody(req.body);

        const result = await runTestReport(serverInstance, options);
        res.statusCode = result.success ? 200 : 400;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify(result));
      } catch (err: any) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(
          JSON.stringify({
            success: false,
            error: err instanceof Error ? err.message : String(err),
          })
        );
      }
    };

    // @ts-expect-error server.route
    serverInstance.route('POST', '/api/plugin/ipqa-alert-report/test', testRouteHandler);
    // @ts-expect-error server.route
    serverInstance.route('POST', '/api/ipqa-alert-report/test', testRouteHandler);
    console.log('[IPQA] Test endpoints registered at /api/plugin/ipqa-alert-report/test');

    const syncRouteHandler = async (req: any, res: any) => {
      try {
        const p = req?.context?.principal;
        const isAdmin = isAdminPrincipal(p);
        if (!isAdmin) {
          res.statusCode = 403;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ success: false, error: 'Forbidden: Admin access required' }));
          return;
        }

        const { syncIpqaArchives } = await import('./ipqa/archive-sync.ts');
        const result = await syncIpqaArchives(serverInstance, { reason: 'manual' });
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ success: true, result }));
      } catch (err: any) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(
          JSON.stringify({
            success: false,
            error: err instanceof Error ? err.message : String(err),
          })
        );
      }
    };

    // @ts-expect-error server.route
    serverInstance.route('POST', '/api/plugin/ipqa-alert-report/sync', syncRouteHandler);
    // @ts-expect-error server.route
    serverInstance.route('POST', '/api/ipqa-alert-report/sync', syncRouteHandler);
    console.log('[IPQA] Admin sync endpoints registered at /api/plugin/ipqa-alert-report/sync');

    const getSeverityRulesHandler = async (req: any, res: any) => {
      try {
        const p = req?.context?.principal;
        if (!isAdminPrincipal(p)) {
          res.statusCode = 403;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ success: false, error: 'Forbidden: Admin access required' }));
          return;
        }
        const rules = loadSeverityRules();
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'private, no-store');
        res.end(
          JSON.stringify({
            success: true,
            rules,
            defaults: DEFAULT_SEVERITY_RULES,
            catalog: BUILTIN_RULE_DEFINITIONS,
            knownServices: discoverKnownServices(),
            isDefault: isDefaultSeverityRules(rules),
          })
        );
      } catch (err: any) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(
          JSON.stringify({
            success: false,
            error: err instanceof Error ? err.message : String(err),
          })
        );
      }
    };

    const saveSeverityRulesHandler = async (req: any, res: any) => {
      try {
        const p = req?.context?.principal;
        if (!isAdminPrincipal(p)) {
          res.statusCode = 403;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ success: false, error: 'Forbidden: Admin access required' }));
          return;
        }

        const payload = parseJsonBody(req.body);
        const saved = payload.reset === true
          ? resetSeverityRules()
          : saveSeverityRules(payload.rules ?? payload);

        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'private, no-store');
        res.end(
          JSON.stringify({
            success: true,
            rules: saved,
            isDefault: isDefaultSeverityRules(saved),
            message:
              payload.reset === true
                ? '已恢复默认等级与排序规则，并立即生效。'
                : '自定义告警等级与排序已保存，并立即对通知和前端生效。',
          })
        );
      } catch (err: any) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(
          JSON.stringify({
            success: false,
            error: err instanceof Error ? err.message : String(err),
          })
        );
      }
    };

    // @ts-expect-error server.route
    serverInstance.route('GET', '/api/plugin/ipqa-alert-report/severity-rules', getSeverityRulesHandler);
    // @ts-expect-error server.route
    serverInstance.route('GET', '/api/ipqa-alert-report/severity-rules', getSeverityRulesHandler);
    // @ts-expect-error server.route
    serverInstance.route('POST', '/api/plugin/ipqa-alert-report/severity-rules', saveSeverityRulesHandler);
    // @ts-expect-error server.route
    serverInstance.route('POST', '/api/ipqa-alert-report/severity-rules', saveSeverityRulesHandler);
    const severityUiHandler = (_req: any, res: any) => {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'private, no-cache');
      res.end(SEVERITY_RULES_UI_SCRIPT);
    };

    // @ts-expect-error server.route
    serverInstance.route('GET', '/api/plugin/ipqa-alert-report/severity-rules-ui.js', severityUiHandler);
    // @ts-expect-error server.route
    serverInstance.route('GET', '/api/ipqa-alert-report/severity-rules-ui.js', severityUiHandler);
    console.log('[IPQA] Severity rules endpoints registered at /api/plugin/ipqa-alert-report/severity-rules');
  }

  const rpcJobs = createRpcJobs();
  // Register manual test RPC
  // @ts-expect-error server.registerRPC
  if (typeof serverInstance.registerRPC === 'function') {
    // @ts-expect-error server.registerRPC
    serverInstance.registerRPC('plugin:ipqaTestRun', (params: any) => rpcJobs.submit(() => runTestReport(serverInstance, params || {})));
    // @ts-expect-error server.registerRPC
    serverInstance.registerRPC('plugin:ipqaSyncNow', (params: any) => rpcJobs.submit(async () => {
      const { syncIpqaArchives } = await import('./ipqa/archive-sync.ts');
      return syncIpqaArchives(serverInstance, { reason: 'manual', selectedNodeUuids: params?.selectedNodeUuids });
    }));
    // @ts-expect-error server.registerRPC
    serverInstance.registerRPC('plugin:ipqaGetJob', (params: any) => rpcJobs.get(String(params?.id || '')));
    // @ts-expect-error server.registerRPC
    serverInstance.registerRPC('plugin:ipqaGetSeverityRules', () => ({
      rules: loadSeverityRules(),
      defaults: DEFAULT_SEVERITY_RULES,
      catalog: BUILTIN_RULE_DEFINITIONS,
      knownServices: discoverKnownServices(),
    }));
    // @ts-expect-error server.registerRPC
    serverInstance.registerRPC('plugin:ipqaSaveSeverityRules', (params: any) => {
      if (params?.reset === true) {
        return { rules: resetSeverityRules() };
      }
      return { rules: saveSeverityRules(params?.rules ?? params) };
    });
  }

  registerScheduler(serverInstance);

  const initialConfig = await loadConfig(serverInstance);
  console.log(
    `[IPQA] Archive sync ${initialConfig.sync_archives ? 'enabled: true' : 'disabled by configuration'}`
  );

  // Register IPQA Versioned Public Read API (Section 25)
  try {
    registerApiRoutes(serverInstance, (await loadConfig(serverInstance)).min_severity);
  } catch (apiErr) {
    console.warn('[IPQA] Failed to register API routes:', apiErr);
  }

  // Initial history backfill in background after 30s (Section 4 & 20)
  setTimeout(async () => {
    try {
      const config = await loadConfig(serverInstance);
      if (config.enabled && config.sync_archives) {
        console.log('[IPQA] Triggering initial background archive backfill...');
        const { syncIpqaArchives } = await import('./ipqa/archive-sync.ts');
        await syncIpqaArchives(serverInstance, { reason: 'startup' });
      }
    } catch (backfillErr) {
      console.warn('[IPQA] Initial background backfill encountered error:', backfillErr);
    }
  }, 30_000);

  console.log('[IPQA] IPQA Alert Report plugin loaded successfully.');
}

/**
 * Plugin lifecycle: unload()
 */
export async function unload(): Promise<void> {
  console.log('[IPQA] Unloading IPQA Alert Report plugin...');
}

// Ensure global functions for Goja runtime
if (typeof globalThis !== 'undefined') {
  // @ts-expect-error global scope
  globalThis.load = load;
  // @ts-expect-error global scope
  globalThis.unload = unload;
}

// In case Komari SDK's definePlugin is used
declare const definePlugin:
  | ((plugin: { load?: () => Promise<void> | void; unload?: () => Promise<void> | void }) => void)
  | undefined;

if (typeof definePlugin === 'function') {
  definePlugin({ load, unload });
}
