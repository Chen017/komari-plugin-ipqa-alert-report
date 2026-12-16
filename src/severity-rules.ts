import * as fs from 'node:fs';
import * as path from 'node:path';
import type { IpqaAlert, Severity } from './types.ts';
import type { IpqaSemanticChange } from './ipqa/types.ts';
import { classifyMediaUnlock } from './ipqa/media-status.ts';
import { getStorageDir } from './state.ts';
import { writeJsonFile } from './storage/json.ts';
import { getFleetOverview } from './storage/archive-store.ts';

export type RuleSeverity = 'CRITICAL' | 'WARNING' | 'INFO' | 'IGNORE';

export type MediaEventKind =
  | 'blocked'
  | 'limited'
  | 'any_downgrade'
  | 'region'
  | 'improved';

export interface SeverityRuleDefinition {
  id: string;
  label: string;
  labelEn: string;
  group: 'media' | 'ai' | 'risk' | 'identity' | 'network' | 'other';
  defaultTier: RuleSeverity;
  isBuiltin: boolean;
  service?: string;
  eventKind?: MediaEventKind;
}

export interface SeverityRulesConfig {
  version: 1;
  tiers: {
    CRITICAL: string[];
    WARNING: string[];
    INFO: string[];
    IGNORE: string[];
  };
  labels?: Record<string, string>;
}

export interface RuleClassification {
  baseRuleId: string;
  serviceKey?: string;
  mediaEventKind?: MediaEventKind;
}

export interface ResolvedRule {
  baseRuleId: string;
  matchedRuleId: string;
  severity: RuleSeverity;
  order: number;
  isServiceOverride: boolean;
}

export const RULE_TIERS: readonly RuleSeverity[] = [
  'CRITICAL',
  'WARNING',
  'INFO',
  'IGNORE',
] as const;

export const MEDIA_EVENT_KINDS: readonly MediaEventKind[] = [
  'blocked',
  'limited',
  'any_downgrade',
  'region',
  'improved',
] as const;

export const AI_SERVICE_KEYS = new Set<string>([
  'chatgpt',
  'claude',
  'openai',
  'gemini',
  'copilot',
  'sora',
  'perplexity',
  'metaai',
  'grok',
]);

export const DEFAULT_KNOWN_SERVICES: readonly string[] = [
  'Netflix',
  'Disney+',
  'YouTube',
  'TikTok',
  'Amazon Prime Video',
  'Spotify',
  'HBO Max',
  'Bahamut',
  'Bilibili',
  'ChatGPT',
  'Claude',
  'Gemini',
];

export const BUILTIN_RULE_DEFINITIONS: readonly SeverityRuleDefinition[] = [
  // CRITICAL defaults
  {
    id: 'identity.ip',
    label: 'IP 地址变更',
    labelEn: 'IP address changed',
    group: 'identity',
    defaultTier: 'CRITICAL',
    isBuiltin: true,
  },
  {
    id: 'score.critical',
    label: '风控等级跃升至严重 / 大幅恶化',
    labelEn: 'Risk score jumped to critical / major deterioration',
    group: 'risk',
    defaultTier: 'CRITICAL',
    isBuiltin: true,
  },
  {
    id: 'ai.blocked',
    label: 'AI 服务解锁失败 / 屏蔽',
    labelEn: 'AI service unlock failed / blocked',
    group: 'ai',
    defaultTier: 'CRITICAL',
    isBuiltin: true,
  },
  {
    id: 'ai.limited',
    label: 'AI 服务解锁降级 / 受限',
    labelEn: 'AI service unlock downgraded / limited',
    group: 'ai',
    defaultTier: 'CRITICAL',
    isBuiltin: true,
  },
  {
    id: 'media.blocked',
    label: '流媒体解锁失败 / 屏蔽',
    labelEn: 'Streaming unlock failed / blocked',
    group: 'media',
    defaultTier: 'CRITICAL',
    isBuiltin: true,
  },
  {
    id: 'media.limited',
    label: '流媒体解锁降级（如解锁 → 仅自制/受限）',
    labelEn: 'Streaming unlock downgraded (e.g. unlocked -> originals only)',
    group: 'media',
    defaultTier: 'CRITICAL',
    isBuiltin: true,
  },

  // WARNING defaults
  {
    id: 'identity.meta',
    label: 'ASN / 地区 / ISP 等身份变更',
    labelEn: 'ASN / region / ISP metadata changed',
    group: 'identity',
    defaultTier: 'WARNING',
    isBuiltin: true,
  },
  {
    id: 'type.change',
    label: 'IP 类型变更（原生/广播/使用类型）',
    labelEn: 'IP type changed',
    group: 'identity',
    defaultTier: 'WARNING',
    isBuiltin: true,
  },
  {
    id: 'score.increase',
    label: '风控评分 / 等级上升',
    labelEn: 'Risk score / level increased',
    group: 'risk',
    defaultTier: 'WARNING',
    isBuiltin: true,
  },
  {
    id: 'factor.added',
    label: '新增风险因子标记',
    labelEn: 'Risk factor flag added',
    group: 'risk',
    defaultTier: 'WARNING',
    isBuiltin: true,
  },
  {
    id: 'media.region',
    label: '流媒体 / AI 解锁地区变动',
    labelEn: 'Streaming / AI unlock region changed',
    group: 'media',
    defaultTier: 'WARNING',
    isBuiltin: true,
  },
  {
    id: 'dnsbl.increase',
    label: 'DNS 黑名单拦截数增加',
    labelEn: 'DNSBL blacklist count increased',
    group: 'network',
    defaultTier: 'WARNING',
    isBuiltin: true,
  },
  {
    id: 'expected_region',
    label: '预期地区不符（alerts.log）',
    labelEn: 'Expected region mismatch (alerts.log)',
    group: 'identity',
    defaultTier: 'WARNING',
    isBuiltin: true,
  },

  // INFO defaults
  {
    id: 'media.improved',
    label: '流媒体 / AI 解锁恢复或提升',
    labelEn: 'Streaming / AI unlock improved',
    group: 'media',
    defaultTier: 'INFO',
    isBuiltin: true,
  },
  {
    id: 'score.decrease',
    label: '风控评分 / 等级下降（改善）',
    labelEn: 'Risk score / level decreased',
    group: 'risk',
    defaultTier: 'INFO',
    isBuiltin: true,
  },
  {
    id: 'factor.cleared',
    label: '风险因子标记解除',
    labelEn: 'Risk factor flag cleared',
    group: 'risk',
    defaultTier: 'INFO',
    isBuiltin: true,
  },
  {
    id: 'dnsbl.decrease',
    label: 'DNS 黑名单拦截数下降',
    labelEn: 'DNSBL blacklist count decreased',
    group: 'network',
    defaultTier: 'INFO',
    isBuiltin: true,
  },
  {
    id: 'other',
    label: '其他动态字段变动',
    labelEn: 'Other dynamic field changes',
    group: 'other',
    defaultTier: 'INFO',
    isBuiltin: true,
  },
];

const BUILTIN_RULE_MAP = new Map<string, SeverityRuleDefinition>(
  BUILTIN_RULE_DEFINITIONS.map(def => [def.id, def])
);

export function createDefaultSeverityRules(): SeverityRulesConfig {
  const tiers: SeverityRulesConfig['tiers'] = {
    CRITICAL: [],
    WARNING: [],
    INFO: [],
    IGNORE: [],
  };
  for (const def of BUILTIN_RULE_DEFINITIONS) {
    tiers[def.defaultTier].push(def.id);
  }
  return {
    version: 1,
    tiers,
    labels: {},
  };
}

export const DEFAULT_SEVERITY_RULES: SeverityRulesConfig = createDefaultSeverityRules();

/**
 * Local canonical entity normalizer (kept in sync with src/ipqa.ts).
 */
export function normalizeServiceKey(raw: string): string {
  const trimmed = (raw || '').trim().toLowerCase();
  const normalized = trimmed.replace(/[\s\-_+.]/g, '');
  const ALIAS_MAP: Record<string, string> = {
    dbip: 'dbip',
    'db-ip': 'dbip',
    ipqs: 'ipqs',
    ipqualityscore: 'ipqs',
    amazonpv: 'amazonprimevideo',
    amazonprimevideo: 'amazonprimevideo',
    'disney+': 'disneyplus',
    disneyplus: 'disneyplus',
    youtube: 'youtube',
    ip2location: 'ip2location',
    netflix: 'netflix',
    nf: 'netflix',
  };
  return ALIAS_MAP[trimmed] || ALIAS_MAP[normalized] || normalized;
}

export function isAiService(serviceNameOrKey: string): boolean {
  const key = normalizeServiceKey(serviceNameOrKey);
  if (!key) return false;
  if (AI_SERVICE_KEYS.has(key)) return true;
  for (const ai of AI_SERVICE_KEYS) {
    if (key.includes(ai)) return true;
  }
  return false;
}

export function buildServiceRuleId(
  serviceName: string,
  kind: MediaEventKind
): string {
  const key = normalizeServiceKey(serviceName);
  if (!key) {
    throw new Error('Invalid service name');
  }
  return `service:${key}:${kind}`;
}

export function parseServiceRuleId(
  ruleId: string
): { serviceKey: string; kind: MediaEventKind } | null {
  if (typeof ruleId !== 'string') return null;
  const match = /^service:([a-z0-9]+):(blocked|limited|any_downgrade|region|improved)$/.exec(
    ruleId.trim().toLowerCase()
  );
  if (!match) return null;
  return {
    serviceKey: match[1],
    kind: match[2] as MediaEventKind,
  };
}

export function isValidRuleId(ruleId: string): boolean {
  return BUILTIN_RULE_MAP.has(ruleId) || parseServiceRuleId(ruleId) !== null;
}

export function getMediaEventKindLabel(kind: MediaEventKind, en = false): string {
  if (en) {
    switch (kind) {
      case 'blocked':
        return 'unlock failed / blocked';
      case 'limited':
        return 'unlock downgraded (originals/limited)';
      case 'any_downgrade':
        return 'any unlock downgrade';
      case 'region':
        return 'unlock region changed';
      case 'improved':
        return 'unlock improved';
    }
  }
  switch (kind) {
    case 'blocked':
      return '解锁失败 / 屏蔽';
    case 'limited':
      return '解锁降级（仅自制 / 受限）';
    case 'any_downgrade':
      return '解锁降级（全部）';
    case 'region':
      return '解锁地区变动';
    case 'improved':
      return '解锁恢复 / 提升';
  }
}

export function formatServiceRuleLabel(
  serviceDisplay: string,
  kind: MediaEventKind,
  en = false
): string {
  const name = serviceDisplay.trim();
  return en
    ? `${name}: ${getMediaEventKindLabel(kind, true)}`
    : `${name} ${getMediaEventKindLabel(kind, false)}`;
}

/**
 * Validates and normalizes any raw severity rules object into a clean SeverityRulesConfig.
 * Ensures every built-in rule exists in exactly one tier, deduplicates across tiers,
 * and drops unknown/malformed rule IDs.
 */
export function normalizeSeverityRules(raw: unknown): SeverityRulesConfig {
  if (!raw || typeof raw !== 'object') {
    return createDefaultSeverityRules();
  }

  let obj: Record<string, unknown> = raw as Record<string, unknown>;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        obj = parsed as Record<string, unknown>;
      } else {
        return createDefaultSeverityRules();
      }
    } catch {
      return createDefaultSeverityRules();
    }
  }

  const rawTiers =
    obj.tiers && typeof obj.tiers === 'object'
      ? (obj.tiers as Record<string, unknown>)
      : null;

  if (!rawTiers) {
    return createDefaultSeverityRules();
  }

  const tiers: SeverityRulesConfig['tiers'] = {
    CRITICAL: [],
    WARNING: [],
    INFO: [],
    IGNORE: [],
  };
  const seen = new Set<string>();

  for (const tier of RULE_TIERS) {
    const list = rawTiers[tier];
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (typeof item !== 'string') continue;
      const trimmed = item.trim();
      const canonical = BUILTIN_RULE_MAP.has(trimmed)
        ? trimmed
        : trimmed.toLowerCase();
      if (!isValidRuleId(canonical) || seen.has(canonical)) continue;
      seen.add(canonical);
      tiers[tier].push(canonical);
    }
  }

  // Ensure every built-in rule is present in some tier
  for (const def of BUILTIN_RULE_DEFINITIONS) {
    if (!seen.has(def.id)) {
      seen.add(def.id);
      tiers[def.defaultTier].push(def.id);
    }
  }

  const labels: Record<string, string> = {};
  if (obj.labels && typeof obj.labels === 'object') {
    for (const [k, v] of Object.entries(obj.labels as Record<string, unknown>)) {
      const canonical = BUILTIN_RULE_MAP.has(k) ? k : k.trim().toLowerCase();
      if (seen.has(canonical) && typeof v === 'string' && v.trim()) {
        labels[canonical] = v.trim().slice(0, 80);
      }
    }
  }

  return {
    version: 1,
    tiers,
    labels,
  };
}

/**
 * Checks whether the given rules match the built-in default tiers and ordering exactly.
 */
export function isDefaultSeverityRules(rules: SeverityRulesConfig): boolean {
  for (const tier of RULE_TIERS) {
    const a = rules.tiers[tier];
    const b = DEFAULT_SEVERITY_RULES.tiers[tier];
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false;
    }
  }
  return true;
}

export function getSeverityRulesFilePath(): string {
  return path.join(getStorageDir(), 'severity-rules.json');
}

export function loadSeverityRules(): SeverityRulesConfig {
  const filePath = getSeverityRulesFilePath();
  try {
    if (fs.existsSync(filePath)) {
      const content = fs.readFileSync(filePath, 'utf-8').trim();
      if (content) {
        const parsed = JSON.parse(content);
        return normalizeSeverityRules(parsed);
      }
    }
  } catch (err) {
    console.warn('[IPQA] Failed to load severity-rules.json, using defaults', err);
  }
  return createDefaultSeverityRules();
}

export function saveSeverityRules(raw: unknown): SeverityRulesConfig {
  const normalized = normalizeSeverityRules(raw);
  writeJsonFile(getSeverityRulesFilePath(), normalized, true);
  return normalized;
}

export function resetSeverityRules(): SeverityRulesConfig {
  const filePath = getSeverityRulesFilePath();
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch (err) {
    console.warn('[IPQA] Failed to remove severity-rules.json during reset', err);
  }
  return createDefaultSeverityRules();
}

/**
 * Discovers streaming & AI service names from synced fleet overview, merged with defaults.
 */
export function discoverKnownServices(): string[] {
  const byKey = new Map<string, string>();
  const add = (name: string) => {
    const trimmed = (name || '').trim();
    if (!trimmed) return;
    const key = normalizeServiceKey(trimmed);
    if (!key) return;
    if (!byKey.has(key)) {
      byKey.set(key, trimmed);
    }
  };

  const overview = getFleetOverview();
  if (overview && Array.isArray(overview.nodes)) {
    for (const node of overview.nodes) {
      if (node.media_summary) {
        for (const s of Object.keys(node.media_summary)) add(s);
      }
      if (node.ai_summary) {
        for (const s of Object.keys(node.ai_summary)) add(s);
      }
      if (node.v4?.media) {
        for (const s of Object.keys(node.v4.media)) add(s);
      }
      if (node.v4?.ai) {
        for (const s of Object.keys(node.v4.ai)) add(s);
      }
      if (node.v6?.media) {
        for (const s of Object.keys(node.v6.media)) add(s);
      }
      if (node.v6?.ai) {
        for (const s of Object.keys(node.v6.ai)) add(s);
      }
    }
  }

  for (const s of DEFAULT_KNOWN_SERVICES) {
    add(s);
  }

  return Array.from(byKey.values());
}

const MEDIA_STATE_RANKS: Record<string, number> = {
  unknown: 0,
  blocked: 1,
  limited: 2,
  dns: 3,
  unlocked: 4,
};

function classifyMediaStatusTransition(
  serviceName: string,
  beforeStatus: string,
  afterStatus: string
): RuleClassification {
  const serviceKey = normalizeServiceKey(serviceName);
  const ai = isAiService(serviceKey);
  const beforeState = classifyMediaUnlock({ status: beforeStatus }).state;
  const afterState = classifyMediaUnlock({ status: afterStatus }).state;

  const isDowngrade =
    afterState !== 'unknown' &&
    beforeState !== 'unknown' &&
    MEDIA_STATE_RANKS[afterState] < MEDIA_STATE_RANKS[beforeState];

  if (isDowngrade) {
    if (afterState === 'blocked') {
      return {
        baseRuleId: ai ? 'ai.blocked' : 'media.blocked',
        serviceKey,
        mediaEventKind: 'blocked',
      };
    }
    return {
      baseRuleId: ai ? 'ai.limited' : 'media.limited',
      serviceKey,
      mediaEventKind: 'limited',
    };
  }

  // Handle cases where beforeState is unknown but afterState is blocked/limited
  if (beforeState === 'unknown' && afterState === 'blocked') {
    return {
      baseRuleId: ai ? 'ai.blocked' : 'media.blocked',
      serviceKey,
      mediaEventKind: 'blocked',
    };
  }
  if (beforeState === 'unknown' && afterState === 'limited') {
    return {
      baseRuleId: ai ? 'ai.limited' : 'media.limited',
      serviceKey,
      mediaEventKind: 'limited',
    };
  }

  return {
    baseRuleId: 'media.improved',
    serviceKey,
    mediaEventKind: 'improved',
  };
}

/**
 * Classifies an IpqaSemanticChange into its base rule ID and optional service/kind metadata.
 */
export function classifySemanticChangeRule(
  change: IpqaSemanticChange
): RuleClassification {
  const category = change.category;
  const field = change.field || '';

  if (category === 'identity') {
    return { baseRuleId: field === 'info.ip' ? 'identity.ip' : 'identity.meta' };
  }

  if (category === 'type') {
    return { baseRuleId: 'type.change' };
  }

  if (category === 'score') {
    if (typeof change.beforeRank === 'number' && typeof change.afterRank === 'number') {
      const rankDiff = change.afterRank - change.beforeRank;
      if ((change.afterRank >= 4 && rankDiff > 0) || rankDiff >= 2) {
        return { baseRuleId: 'score.critical' };
      }
      if (rankDiff > 0) {
        return { baseRuleId: 'score.increase' };
      }
      if (rankDiff < 0) {
        return { baseRuleId: 'score.decrease' };
      }
    }
    const sev = String(change.severity || '').toUpperCase();
    if (sev === 'CRITICAL') return { baseRuleId: 'score.critical' };
    if (sev === 'WARNING') return { baseRuleId: 'score.increase' };
    return { baseRuleId: 'score.decrease' };
  }

  if (category === 'factor') {
    if (change.after === true || change.after === 'true' || change.description?.includes('新增风险标记')) {
      return { baseRuleId: 'factor.added' };
    }
    return { baseRuleId: 'factor.cleared' };
  }

  if (category === 'media') {
    if (field.startsWith('media.') && field.endsWith('.status')) {
      const serviceName = field.slice(6, -7);
      return classifyMediaStatusTransition(
        serviceName,
        change.before !== undefined && change.before !== null ? String(change.before) : '',
        change.after !== undefined && change.after !== null ? String(change.after) : ''
      );
    }
    if (field.startsWith('media.') && field.endsWith('.region')) {
      const serviceName = field.slice(6, -7);
      return {
        baseRuleId: 'media.region',
        serviceKey: normalizeServiceKey(serviceName),
        mediaEventKind: 'region',
      };
    }
  }

  if (category === 'dnsbl') {
    const b = Number(change.before);
    const a = Number(change.after);
    if (Number.isFinite(b) && Number.isFinite(a)) {
      return { baseRuleId: a > b ? 'dnsbl.increase' : 'dnsbl.decrease' };
    }
    if (change.description?.includes('增加')) {
      return { baseRuleId: 'dnsbl.increase' };
    }
    return { baseRuleId: 'dnsbl.decrease' };
  }

  return { baseRuleId: 'other' };
}

/**
 * Classifies an IpqaAlert (either from archive_diff or alerts_log) into its rule classification.
 */
export function classifyAlertRule(alert: IpqaAlert): RuleClassification {
  // 1. Prefer structured metadata attached from archive_diff
  if (alert.changeCategory && alert.changeField !== undefined) {
    return classifySemanticChangeRule({
      date: '',
      nodeUuid: '',
      ipVersion: alert.ipVersion === 'IPv6' ? 'IPv6' : 'IPv4',
      category: alert.changeCategory,
      severity: (String(alert.level || 'INFO').toUpperCase() as Severity) || 'INFO',
      field: alert.changeField,
      before: alert.beforeValue,
      after: alert.afterValue,
      description: alert.message,
    });
  }

  // 2. Parse dedupeKey if present (format: nodeUuid|ipVersion|category|field|before|after)
  if (alert.dedupeKey) {
    const parts = alert.dedupeKey.split('|');
    if (parts.length >= 6) {
      const category = parts[2] as IpqaSemanticChange['category'];
      const field = parts[3];
      const before = parts[4];
      const after = parts.slice(5).join('|');
      return classifySemanticChangeRule({
        date: '',
        nodeUuid: parts[0],
        ipVersion: parts[1] === 'IPv6' ? 'IPv6' : 'IPv4',
        category,
        severity: (String(alert.level || 'INFO').toUpperCase() as Severity) || 'INFO',
        field,
        before,
        after,
        description: alert.message,
      });
    }
  }

  // 3. Classify legacy alerts.log message text
  const msg = alert.message || '';
  const lvl = String(alert.level || '').toUpperCase().trim();

  if (msg.includes('不符合预期')) {
    return { baseRuleId: 'expected_region' };
  }

  if (msg.includes('DNS 黑名单') || msg.includes('DNSBL')) {
    if (msg.includes('下降') || msg.includes('减少')) {
      return { baseRuleId: 'dnsbl.decrease' };
    }
    return { baseRuleId: 'dnsbl.increase' };
  }

  if (msg.includes('解锁状态')) {
    const serviceMatch = msg.match(/^(.*?)\s*解锁状态/);
    const serviceName = serviceMatch ? serviceMatch[1].trim() : '';
    const transitionMatch = msg.match(/\[([^\]]+)\]\s*(?:->|→)\s*\[([^\]]+)\]/);
    if (transitionMatch) {
      return classifyMediaStatusTransition(
        serviceName,
        transitionMatch[1],
        transitionMatch[2]
      );
    }
    const serviceKey = normalizeServiceKey(serviceName);
    const ai = isAiService(serviceKey);
    if (lvl === 'INFO') {
      return {
        baseRuleId: 'media.improved',
        serviceKey: serviceKey || undefined,
        mediaEventKind: 'improved',
      };
    }
    return {
      baseRuleId: ai ? 'ai.blocked' : 'media.blocked',
      serviceKey: serviceKey || undefined,
      mediaEventKind: 'blocked',
    };
  }

  if (msg.includes('地区变动')) {
    const regMatch = msg.match(/^(.*?)\s*(?:解锁)?地区变动/);
    const serviceName = regMatch ? regMatch[1].trim() : '';
    const serviceKey = normalizeServiceKey(serviceName);
    return {
      baseRuleId: 'media.region',
      serviceKey: serviceKey || undefined,
      mediaEventKind: 'region',
    };
  }

  if (msg.includes('风险等级') || msg.includes('风险评分') || msg.includes('高风险检出')) {
    if (lvl === 'CRITICAL' || msg.includes('跃升至严重') || msg.includes('大幅恶化')) {
      return { baseRuleId: 'score.critical' };
    }
    if (msg.includes('下降') || lvl === 'INFO') {
      return { baseRuleId: 'score.decrease' };
    }
    return { baseRuleId: 'score.increase' };
  }

  if (msg.includes('原生/广播类型') || msg.includes('使用类型') || msg.includes('公司类型') || msg.includes('IP 类型变更')) {
    return { baseRuleId: 'type.change' };
  }

  if (msg.includes('检出') && msg.includes('因子')) {
    if (msg.includes('不再检出') || msg.includes('解除')) {
      return { baseRuleId: 'factor.cleared' };
    }
    return { baseRuleId: 'factor.added' };
  }

  if (/^IP\s*发生变更/i.test(msg)) {
    return { baseRuleId: 'identity.ip' };
  }

  if (/^(?:COUNTRY|REGION|CITY|ASN|ISP|ORGANIZATION)\s*发生变更/i.test(msg)) {
    return { baseRuleId: 'identity.meta' };
  }

  return { baseRuleId: 'other' };
}

interface TierLookupEntry {
  tier: RuleSeverity;
  order: number;
}

function buildRuleLookup(rules: SeverityRulesConfig): Map<string, TierLookupEntry> {
  const map = new Map<string, TierLookupEntry>();
  for (const tier of RULE_TIERS) {
    const list = rules.tiers[tier] || [];
    for (let i = 0; i < list.length; i++) {
      map.set(list[i], { tier, order: i });
    }
  }
  return map;
}

export function resolveRuleForClassification(
  classification: RuleClassification,
  rules: SeverityRulesConfig,
  fallbackSeverity: Severity = 'INFO',
  lookup?: Map<string, TierLookupEntry>
): ResolvedRule {
  const map = lookup ?? buildRuleLookup(rules);

  // 1. Exact service + kind override (e.g. service:netflix:limited or service:netflix:blocked)
  if (classification.serviceKey && classification.mediaEventKind) {
    const exactId = `service:${classification.serviceKey}:${classification.mediaEventKind}`;
    const exactHit = map.get(exactId);
    if (exactHit) {
      return {
        baseRuleId: classification.baseRuleId,
        matchedRuleId: exactId,
        severity: exactHit.tier,
        order: exactHit.order,
        isServiceOverride: true,
      };
    }

    // 2. Service any_downgrade override (applies to both blocked & limited)
    if (
      classification.mediaEventKind === 'blocked' ||
      classification.mediaEventKind === 'limited'
    ) {
      const anyDowngradeId = `service:${classification.serviceKey}:any_downgrade`;
      const anyHit = map.get(anyDowngradeId);
      if (anyHit) {
        return {
          baseRuleId: classification.baseRuleId,
          matchedRuleId: anyDowngradeId,
          severity: anyHit.tier,
          order: anyHit.order,
          isServiceOverride: true,
        };
      }
    }
  }

  // 3. Base rule ID
  const baseHit = map.get(classification.baseRuleId);
  if (baseHit) {
    return {
      baseRuleId: classification.baseRuleId,
      matchedRuleId: classification.baseRuleId,
      severity: baseHit.tier,
      order: baseHit.order,
      isServiceOverride: false,
    };
  }

  // 4. Fallback
  return {
    baseRuleId: classification.baseRuleId,
    matchedRuleId: classification.baseRuleId,
    severity: fallbackSeverity,
    order: Number.MAX_SAFE_INTEGER,
    isServiceOverride: false,
  };
}

export function resolveSemanticChangeRule(
  change: IpqaSemanticChange,
  rules: SeverityRulesConfig
): ResolvedRule {
  const classification = classifySemanticChangeRule(change);
  const fallback = (['CRITICAL', 'WARNING', 'INFO'].includes(
    String(change.severity || '').toUpperCase()
  )
    ? String(change.severity).toUpperCase()
    : 'INFO') as Severity;
  return resolveRuleForClassification(classification, rules, fallback);
}

export function resolveAlertRule(
  alert: IpqaAlert,
  rules: SeverityRulesConfig
): ResolvedRule {
  const classification = classifyAlertRule(alert);
  const upper = String(alert.level || '').toUpperCase().trim();
  const fallback: Severity =
    upper === 'CRITICAL' || upper === 'WARNING' || upper === 'INFO'
      ? (upper as Severity)
      : 'INFO';
  return resolveRuleForClassification(classification, rules, fallback);
}

const SEVERITY_RANK_MAP: Record<string, number> = {
  CRITICAL: 3,
  WARNING: 2,
  INFO: 1,
  IGNORE: 0,
};

/**
 * Applies custom severity rules and optional minimum severity threshold to an array
 * of semantic changes without mutating the source array or objects.
 *
 * When rules are customized, results are sorted by (tier DESC, rule order ASC).
 */
export function applyRulesToChanges(
  changes: IpqaSemanticChange[],
  rules: SeverityRulesConfig,
  minSeverity: Severity = 'INFO'
): IpqaSemanticChange[] {
  if (!Array.isArray(changes) || changes.length === 0) return [];
  const lookup = buildRuleLookup(rules);
  const minRank = SEVERITY_RANK_MAP[minSeverity] ?? 1;
  const customized = !isDefaultSeverityRules(rules);

  const enriched: Array<{
    change: IpqaSemanticChange;
    rank: number;
    order: number;
    idx: number;
  }> = [];

  for (let i = 0; i < changes.length; i++) {
    const change = changes[i];
    const classification = classifySemanticChangeRule(change);
    const fallback = (['CRITICAL', 'WARNING', 'INFO'].includes(
      String(change.severity || '').toUpperCase()
    )
      ? String(change.severity).toUpperCase()
      : 'INFO') as Severity;
    const resolved = resolveRuleForClassification(
      classification,
      rules,
      fallback,
      lookup
    );
    if (resolved.severity === 'IGNORE') continue;
    const rank = SEVERITY_RANK_MAP[resolved.severity] ?? 0;
    if (rank < minRank) continue;

    enriched.push({
      change:
        change.severity === resolved.severity
          ? change
          : { ...change, severity: resolved.severity },
      rank,
      order: resolved.order,
      idx: i,
    });
  }

  if (customized) {
    enriched.sort((a, b) => {
      if (b.rank !== a.rank) return b.rank - a.rank;
      if (a.order !== b.order) return a.order - b.order;
      return a.idx - b.idx;
    });
  }

  return enriched.map(item => item.change);
}
