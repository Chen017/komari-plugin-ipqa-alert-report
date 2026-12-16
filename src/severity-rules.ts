import type { IpqaAlert, Severity } from './types.ts';
import type { IpqaSemanticChange } from './ipqa/types.ts';
import { classifyMediaUnlock } from './ipqa/media-status.ts';

export type RuleSeverity = 'CRITICAL' | 'WARNING' | 'INFO' | 'IGNORE';

export type SeverityRuleKey =
  | 'sev_netflix_limited'
  | 'sev_netflix_blocked'
  | 'sev_disneyplus'
  | 'sev_youtube'
  | 'sev_tiktok'
  | 'sev_amazonpv'
  | 'sev_reddit'
  | 'sev_chatgpt'
  | 'sev_media_region'
  | 'sev_media_improved'
  | 'sev_identity_ip'
  | 'sev_score_critical'
  | 'sev_identity_meta'
  | 'sev_type_change'
  | 'sev_score_increase'
  | 'sev_factor_added'
  | 'sev_dnsbl_increase'
  | 'sev_expected_region'
  | 'sev_score_decrease'
  | 'sev_factor_cleared'
  | 'sev_dnsbl_decrease'
  | 'sev_other';

export type SeverityRulesConfig = Record<SeverityRuleKey, RuleSeverity>;

export type MediaEventKind = 'blocked' | 'limited' | 'region' | 'improved';

export interface RuleClassification {
  ruleKey: SeverityRuleKey;
  serviceKey?: string;
  mediaEventKind?: MediaEventKind;
}

export interface ResolvedRule {
  ruleKey: SeverityRuleKey;
  severity: RuleSeverity;
}

export const DEFAULT_SEVERITY_RULES: SeverityRulesConfig = {
  sev_netflix_limited: 'CRITICAL',
  sev_netflix_blocked: 'CRITICAL',
  sev_disneyplus: 'CRITICAL',
  sev_youtube: 'CRITICAL',
  sev_tiktok: 'CRITICAL',
  sev_amazonpv: 'CRITICAL',
  sev_reddit: 'CRITICAL',
  sev_chatgpt: 'CRITICAL',
  sev_media_region: 'WARNING',
  sev_media_improved: 'INFO',
  sev_identity_ip: 'CRITICAL',
  sev_score_critical: 'CRITICAL',
  sev_identity_meta: 'WARNING',
  sev_type_change: 'WARNING',
  sev_score_increase: 'WARNING',
  sev_factor_added: 'WARNING',
  sev_dnsbl_increase: 'WARNING',
  sev_expected_region: 'WARNING',
  sev_score_decrease: 'INFO',
  sev_factor_cleared: 'INFO',
  sev_dnsbl_decrease: 'INFO',
  sev_other: 'INFO',
};

export const SEVERITY_RULE_KEYS = Object.keys(
  DEFAULT_SEVERITY_RULES
) as readonly SeverityRuleKey[];

export function createDefaultSeverityRules(): SeverityRulesConfig {
  return { ...DEFAULT_SEVERITY_RULES };
}

export function normalizeRuleSeverity(
  val: unknown,
  fallback: RuleSeverity
): RuleSeverity {
  if (typeof val === 'string') {
    const upper = val.trim().toUpperCase();
    if (
      upper === 'CRITICAL' ||
      upper === 'WARNING' ||
      upper === 'INFO' ||
      upper === 'IGNORE'
    ) {
      return upper;
    }
  }
  return fallback;
}

/**
 * Builds a complete, validated SeverityRulesConfig from Komari's native
 * Managed Configuration object (returned by `server.getConfig()`).
 */
export function buildSeverityRulesFromConfig(
  rawConfig?: Record<string, unknown> | null
): SeverityRulesConfig {
  const result = createDefaultSeverityRules();
  if (!rawConfig || typeof rawConfig !== 'object') {
    return result;
  }

  const nested =
    rawConfig.severity_rules && typeof rawConfig.severity_rules === 'object'
      ? (rawConfig.severity_rules as Record<string, unknown>)
      : null;

  for (const key of SEVERITY_RULE_KEYS) {
    const candidate =
      rawConfig[key] !== undefined ? rawConfig[key] : nested?.[key];
    result[key] = normalizeRuleSeverity(candidate, DEFAULT_SEVERITY_RULES[key]);
  }

  return result;
}

export function normalizeSeverityRules(raw: unknown): SeverityRulesConfig {
  if (!raw || typeof raw !== 'object') {
    return createDefaultSeverityRules();
  }
  return buildSeverityRulesFromConfig(raw as Record<string, unknown>);
}

export function isDefaultSeverityRules(rules: SeverityRulesConfig): boolean {
  for (const key of SEVERITY_RULE_KEYS) {
    if (rules[key] !== DEFAULT_SEVERITY_RULES[key]) {
      return false;
    }
  }
  return true;
}

/**
 * Canonicalizes service names to match IPQA's 7 checked services:
 * TikTok, DisneyPlus, Netflix, Youtube, AmazonPrimeVideo, Reddit, ChatGPT.
 */
export function normalizeServiceKey(raw: string): string {
  const trimmed = (raw || '').trim().toLowerCase();
  const normalized = trimmed.replace(/[\s\-_+.]/g, '');
  const ALIAS_MAP: Record<string, string> = {
    netflix: 'netflix',
    nf: 'netflix',
    'disney+': 'disneyplus',
    disneyplus: 'disneyplus',
    youtube: 'youtube',
    yt: 'youtube',
    tiktok: 'tiktok',
    amazonpv: 'amazonprimevideo',
    amazonprimevideo: 'amazonprimevideo',
    primevideo: 'amazonprimevideo',
    reddit: 'reddit',
    chatgpt: 'chatgpt',
  };
  return ALIAS_MAP[trimmed] || ALIAS_MAP[normalized] || normalized;
}

const SERVICE_DOWNGRADE_KEY_MAP: Record<string, SeverityRuleKey> = {
  disneyplus: 'sev_disneyplus',
  youtube: 'sev_youtube',
  tiktok: 'sev_tiktok',
  amazonprimevideo: 'sev_amazonpv',
  reddit: 'sev_reddit',
  chatgpt: 'sev_chatgpt',
};

const MEDIA_STATE_RANKS: Record<string, number> = {
  unknown: 0,
  blocked: 1,
  limited: 2,
  dns: 3,
  unlocked: 4,
};

function resolveDowngradeRuleKey(
  serviceKey: string,
  kind: 'blocked' | 'limited'
): SeverityRuleKey {
  if (serviceKey === 'netflix') {
    return kind === 'limited' ? 'sev_netflix_limited' : 'sev_netflix_blocked';
  }
  return SERVICE_DOWNGRADE_KEY_MAP[serviceKey] ?? 'sev_other';
}

function classifyMediaStatusTransition(
  serviceName: string,
  beforeStatus: string,
  afterStatus: string
): RuleClassification {
  const serviceKey = normalizeServiceKey(serviceName);
  const beforeState = classifyMediaUnlock({ status: beforeStatus }).state;
  const afterState = classifyMediaUnlock({ status: afterStatus }).state;

  const isDowngrade =
    afterState !== 'unknown' &&
    beforeState !== 'unknown' &&
    MEDIA_STATE_RANKS[afterState] < MEDIA_STATE_RANKS[beforeState];

  if (isDowngrade) {
    const kind: 'blocked' | 'limited' =
      afterState === 'blocked' ? 'blocked' : 'limited';
    return {
      ruleKey: resolveDowngradeRuleKey(serviceKey, kind),
      serviceKey,
      mediaEventKind: kind,
    };
  }

  if (beforeState === 'unknown' && afterState === 'blocked') {
    return {
      ruleKey: resolveDowngradeRuleKey(serviceKey, 'blocked'),
      serviceKey,
      mediaEventKind: 'blocked',
    };
  }

  if (beforeState === 'unknown' && afterState === 'limited') {
    return {
      ruleKey: resolveDowngradeRuleKey(serviceKey, 'limited'),
      serviceKey,
      mediaEventKind: 'limited',
    };
  }

  return {
    ruleKey: 'sev_media_improved',
    serviceKey,
    mediaEventKind: 'improved',
  };
}

/**
 * Classifies an IpqaSemanticChange into its native config rule key.
 */
export function classifySemanticChangeRule(
  change: IpqaSemanticChange
): RuleClassification {
  const category = change.category;
  const field = change.field || '';

  if (category === 'identity') {
    return {
      ruleKey: field === 'info.ip' ? 'sev_identity_ip' : 'sev_identity_meta',
    };
  }

  if (category === 'type') {
    return { ruleKey: 'sev_type_change' };
  }

  if (category === 'score') {
    if (typeof change.beforeRank === 'number' && typeof change.afterRank === 'number') {
      const rankDiff = change.afterRank - change.beforeRank;
      if ((change.afterRank >= 4 && rankDiff > 0) || rankDiff >= 2) {
        return { ruleKey: 'sev_score_critical' };
      }
      if (rankDiff > 0) {
        return { ruleKey: 'sev_score_increase' };
      }
      if (rankDiff < 0) {
        return { ruleKey: 'sev_score_decrease' };
      }
    }
    const sev = String(change.severity || '').toUpperCase();
    if (sev === 'CRITICAL') return { ruleKey: 'sev_score_critical' };
    if (sev === 'WARNING') return { ruleKey: 'sev_score_increase' };
    return { ruleKey: 'sev_score_decrease' };
  }

  if (category === 'factor') {
    if (
      change.after === true ||
      change.after === 'true' ||
      change.description?.includes('新增风险标记')
    ) {
      return { ruleKey: 'sev_factor_added' };
    }
    return { ruleKey: 'sev_factor_cleared' };
  }

  if (category === 'media') {
    if (field.startsWith('media.') && field.endsWith('.status')) {
      const serviceName = field.slice(6, -7);
      return classifyMediaStatusTransition(
        serviceName,
        change.before !== undefined && change.before !== null
          ? String(change.before)
          : '',
        change.after !== undefined && change.after !== null
          ? String(change.after)
          : ''
      );
    }
    if (field.startsWith('media.') && field.endsWith('.region')) {
      const serviceName = field.slice(6, -7);
      return {
        ruleKey: 'sev_media_region',
        serviceKey: normalizeServiceKey(serviceName),
        mediaEventKind: 'region',
      };
    }
  }

  if (category === 'dnsbl') {
    const b = Number(change.before);
    const a = Number(change.after);
    if (Number.isFinite(b) && Number.isFinite(a)) {
      return { ruleKey: a > b ? 'sev_dnsbl_increase' : 'sev_dnsbl_decrease' };
    }
    if (change.description?.includes('增加')) {
      return { ruleKey: 'sev_dnsbl_increase' };
    }
    return { ruleKey: 'sev_dnsbl_decrease' };
  }

  return { ruleKey: 'sev_other' };
}

/**
 * Classifies an IpqaAlert (either from archive_diff or alerts_log) into its native config rule key.
 */
export function classifyAlertRule(alert: IpqaAlert): RuleClassification {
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

  const msg = alert.message || '';
  const lvl = String(alert.level || '').toUpperCase().trim();

  if (msg.includes('不符合预期')) {
    return { ruleKey: 'sev_expected_region' };
  }

  if (msg.includes('DNS 黑名单') || msg.includes('DNSBL')) {
    if (msg.includes('下降') || msg.includes('减少')) {
      return { ruleKey: 'sev_dnsbl_decrease' };
    }
    return { ruleKey: 'sev_dnsbl_increase' };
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
    if (lvl === 'INFO') {
      return {
        ruleKey: 'sev_media_improved',
        serviceKey: serviceKey || undefined,
        mediaEventKind: 'improved',
      };
    }
    return {
      ruleKey: resolveDowngradeRuleKey(serviceKey, 'blocked'),
      serviceKey: serviceKey || undefined,
      mediaEventKind: 'blocked',
    };
  }

  if (msg.includes('地区变动')) {
    const regMatch = msg.match(/^(.*?)\s*(?:解锁)?地区变动/);
    const serviceName = regMatch ? regMatch[1].trim() : '';
    const serviceKey = normalizeServiceKey(serviceName);
    return {
      ruleKey: 'sev_media_region',
      serviceKey: serviceKey || undefined,
      mediaEventKind: 'region',
    };
  }

  if (msg.includes('风险等级') || msg.includes('风险评分') || msg.includes('高风险检出')) {
    if (lvl === 'CRITICAL' || msg.includes('跃升至严重') || msg.includes('大幅恶化')) {
      return { ruleKey: 'sev_score_critical' };
    }
    if (msg.includes('下降') || lvl === 'INFO') {
      return { ruleKey: 'sev_score_decrease' };
    }
    return { ruleKey: 'sev_score_increase' };
  }

  if (
    msg.includes('原生/广播类型') ||
    msg.includes('使用类型') ||
    msg.includes('公司类型') ||
    msg.includes('IP 类型变更')
  ) {
    return { ruleKey: 'sev_type_change' };
  }

  if (msg.includes('检出') && msg.includes('因子')) {
    if (msg.includes('不再检出') || msg.includes('解除')) {
      return { ruleKey: 'sev_factor_cleared' };
    }
    return { ruleKey: 'sev_factor_added' };
  }

  if (/^IP\s*发生变更/i.test(msg)) {
    return { ruleKey: 'sev_identity_ip' };
  }

  if (/^(?:COUNTRY|REGION|CITY|ASN|ISP|ORGANIZATION)\s*发生变更/i.test(msg)) {
    return { ruleKey: 'sev_identity_meta' };
  }

  return { ruleKey: 'sev_other' };
}

export function resolveSemanticChangeRule(
  change: IpqaSemanticChange,
  rules: SeverityRulesConfig
): ResolvedRule {
  const { ruleKey } = classifySemanticChangeRule(change);
  return {
    ruleKey,
    severity: rules[ruleKey] ?? DEFAULT_SEVERITY_RULES[ruleKey],
  };
}

export function resolveAlertRule(
  alert: IpqaAlert,
  rules: SeverityRulesConfig
): ResolvedRule {
  const { ruleKey } = classifyAlertRule(alert);
  return {
    ruleKey,
    severity: rules[ruleKey] ?? DEFAULT_SEVERITY_RULES[ruleKey],
  };
}

const SEVERITY_RANK_MAP: Record<string, number> = {
  CRITICAL: 3,
  WARNING: 2,
  INFO: 1,
  IGNORE: 0,
};

/**
 * Applies severity rules and minimum severity threshold to an array of semantic
 * changes without mutating the source array or objects.
 * When rules are customized, sorts by tier DESC (CRITICAL -> WARNING -> INFO)
 * and keeps default relative order within each tier.
 */
export function applyRulesToChanges(
  changes: IpqaSemanticChange[],
  rules: SeverityRulesConfig,
  minSeverity: Severity = 'INFO'
): IpqaSemanticChange[] {
  if (!Array.isArray(changes) || changes.length === 0) return [];
  const minRank = SEVERITY_RANK_MAP[minSeverity] ?? 1;
  const customized = !isDefaultSeverityRules(rules);

  const enriched: Array<{
    change: IpqaSemanticChange;
    rank: number;
    idx: number;
  }> = [];

  for (let i = 0; i < changes.length; i++) {
    const change = changes[i];
    const resolved = resolveSemanticChangeRule(change, rules);
    if (resolved.severity === 'IGNORE') continue;
    const rank = SEVERITY_RANK_MAP[resolved.severity] ?? 0;
    if (rank < minRank) continue;

    enriched.push({
      change:
        change.severity === resolved.severity
          ? change
          : { ...change, severity: resolved.severity },
      rank,
      idx: i,
    });
  }

  if (customized) {
    enriched.sort((a, b) => {
      if (b.rank !== a.rank) return b.rank - a.rank;
      return a.idx - b.idx;
    });
  }

  return enriched.map(item => item.change);
}
