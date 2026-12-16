import type { ChangeCategory } from './ipqa/types.ts';
import type { SeverityRulesConfig } from './severity-rules.ts';

export type Severity = 'INFO' | 'WARNING' | 'CRITICAL';

export interface PluginConfig {
  enabled: boolean;
  all_nodes: boolean;
  nodes: string[];
  min_severity: Severity;
  ignore_initial_archive: boolean;
  notify_collection_failures: boolean;
  template: string;
  sync_archives?: boolean;
  severity_rules?: SeverityRulesConfig;
}

export interface KomariNode {
  uuid: string;
  name: string;
  weight: number;
  [key: string]: unknown;
}

export interface IpqaAlert {
  timestamp: string;
  level: Severity | string;
  message: string;
  ipVersion: string;
  raw: string;
  source?: 'archive_diff' | 'alerts_log';
  dedupeKey?: string;
  changeCategory?: ChangeCategory;
  changeField?: string;
  beforeValue?: unknown;
  afterValue?: unknown;
  ruleId?: string;
}

export type NodeCollectionStatus =
  | 'OK'
  | 'NOT_FOUND'
  | 'DATE_CONVERSION_FAILED'
  | 'EXEC_FAILED'
  | 'TIMEOUT'
  | 'PARSE_FAILED';

export interface NodeCollectionResult {
  uuid: string;
  name: string;
  weight: number;
  status: NodeCollectionStatus;
  alerts: IpqaAlert[];
  error?: string;
  /**
   * True when the primary semantic archive exists for the requested logical day.
   * This lets the scheduler distinguish a complete node from a legacy-only fallback
   * so a temporarily late archive can be retried without blocking other nodes.
   */
  semanticAvailable?: boolean;
}

export interface DailyReport {
  beijingDate: string;
  windowStart: string;
  windowEnd: string;
  selectedNodeCount: number;
  alertNodeCount: number;
  alertCount: number;
  criticalCount: number;
  warningCount: number;
  infoCount: number;
  alertNodes: NodeCollectionResult[];
  failedNodes: NodeCollectionResult[];
}

export interface NodeSyncState {
  status:
    | 'current'
    | 'pending_today'
    | 'stale'
    | 'failed'
    | 'not_installed'
    | 'no_archive';
  latest_date: string | null;
  attempts: number;
  last_attempt_at: string;
  last_success_at?: string;
  error?: string | null;
}

export interface ArchiveSyncState {
  beijing_date: string;
  last_attempt_at: string;
  last_success_at?: string;
  nodes: Record<string, NodeSyncState>;
}

export interface DailyDeliveryState {
  beijing_date: string;
  /**
   * Exact identities for alerts / failure notices already delivered during the
   * current logical day. Used to make catch-up retries idempotent.
   */
  sent_keys: string[];
  /**
   * Cross-source identities for legacy alerts delivered before that node's
   * semantic archive became available. They are consumed when the matching
   * semantic alert arrives, preventing a legacy -> semantic duplicate send.
   */
  pending_legacy_overlap_keys?: string[];
}

export interface PluginState {
  schema_version: number;
  last_run_beijing_date: string;
  last_success_at?: string;
  last_summary?: {
    selected_nodes: number;
    alert_nodes: number;
    alerts: number;
    collection_failures: number;
  };
  attempt_date?: string;
  attempt_count?: number;
  archive_sync?: ArchiveSyncState;
  daily_delivery?: DailyDeliveryState;
}

export interface TaskExecResult {
  task_id?: string;

  client_id?: string;
  client?: string;
  uuid?: string;

  /**
   * Native Komari command output.
   */
  result?: string;

  /**
   * Normalized aliases used internally by this plugin.
   */
  stdout?: string;
  stderr?: string;

  /**
   * Komari:
   * null   => task is still pending
   * number => task has finished
   */
  exit_code?: number | null;

  /**
   * Komari:
   * null      => task is still pending
   * timestamp => task has finished
   */
  finished_at?: string | null;

  created_at?: string;

  client_info?: unknown;

  /**
   * Compatibility / synthetic fields.
   */
  status?: string;
  success?: boolean;
  error?: string;

  [key: string]: unknown;
}
