export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

export type SignalDirection = "BUY" | "SELL";
export type TradeListStatus = "open" | "closed" | "cancelled";
export type TradeReportStatus = "open" | "closed" | "partial" | "rejected" | "all";
export type ReportFormat = "json" | "csv" | "pdf";
export type ReportFrequency = "daily" | "weekly" | "monthly";

export interface Health {
  status?: string;
  version?: string;
  time?: string;
}

export interface MeResponse {
  user?: Record<string, unknown>;
  subscription?: Record<string, unknown>;
  apiKey?: Record<string, unknown>;
}

export interface Signal {
  id?: string;
  instrument?: string;
  direction?: SignalDirection;
  entryPrice?: string;
  stopLoss?: string | null;
  takeProfits?: string[];
  channelName?: string;
  providerName?: string | null;
  status?: string | null;
  receivedAt?: string | null;
}

export interface Trade {
  id?: string;
  instrument?: string;
  direction?: string;
  entryPrice?: string;
  stopLoss?: string | null;
  status?: string | null;
  signalId?: string | null;
  openedAt?: string | null;
}

export interface PageMeta {
  count?: number;
  limit?: number;
}

export interface Page<T, M = PageMeta> {
  data?: T[];
  meta?: M;
}

export interface ListSignalsParams {
  limit?: number;
  since?: string | Date;
}

export interface ListTradesParams {
  limit?: number;
  status?: TradeListStatus;
}

export interface ReportCatalogEntry {
  id?: string;
  title?: string;
  description?: string;
  status?: "available" | "planned";
  permission?: string;
  href?: string | null;
  formats?: ReportFormat[];
  filters?: string[];
}

export interface ReportCatalogMeta {
  count?: number;
  available?: number;
  planned?: number;
}

export interface ReportCatalog {
  format?: string;
  generatedAt?: string;
  data?: ReportCatalogEntry[];
  meta?: ReportCatalogMeta;
}

export interface TradeReportRow {
  id?: string;
  instrument?: string;
  direction?: string;
  entryPrice?: string;
  lotSize?: string;
  stopLoss?: string;
  status?: string | null;
  realizedPnl?: string | null;
  unrealizedPnl?: string | null;
  openedAt?: string | null;
  closedAt?: string | null;
  signalId?: string | null;
}

export interface TradeReportMeta {
  count?: number;
  limit?: number;
  realizedPnl?: number;
  unrealizedPnl?: number;
  closedTrades?: number;
  winRate?: number | null;
}

export interface TradeReport {
  format?: string;
  exportedAt?: string;
  range?: {
    from?: string | null;
    to?: string | null;
  };
  data?: TradeReportRow[];
  meta?: TradeReportMeta;
}

export interface TradeReportParams {
  limit?: number;
  status?: TradeReportStatus;
  from?: string | Date;
  to?: string | Date;
}

export interface ReportFile {
  data: Uint8Array;
  contentType: string;
  filename: string | null;
  requestId: string | null;
}

export interface ReportScheduleEntry {
  id?: string;
  reportType?: string;
  frequency?: ReportFrequency;
  format?: ReportFormat;
  targetEmail?: string;
  timezone?: string;
  filters?: JsonObject;
  nextRunAt?: string;
  lastRunAt?: string | null;
  isActive?: boolean;
}

export interface ReportSchedules {
  format?: string;
  data?: ReportScheduleEntry[];
  meta?: { count?: number };
}

export interface CreateReportScheduleInput {
  frequency: ReportFrequency;
  targetEmail: string;
  format?: ReportFormat;
  timezone?: string;
  filters?: JsonObject;
  nextRunAt?: string | Date;
}

export interface CreatedReportSchedule {
  format?: string;
  data?: ReportScheduleEntry;
}

export interface AccountUsageLimit {
  key?: string;
  max?: number | null;
  used?: number;
  period?: "forever" | "monthly" | "daily";
}

export interface AccountUsage {
  tier?: "free" | "starter" | "basic" | "pro" | "advanced" | "enterprise";
  status?: string;
  periodEnd?: string | null;
  limits?: AccountUsageLimit[];
}

export interface RateLimitSnapshot {
  limit: number | null;
  remaining: number | null;
  resetAt: string | null;
  retryAfterSeconds: number | null;
}

export interface ProblemDetails {
  type?: string;
  title?: string;
  status?: number;
  detail?: string;
  [key: string]: unknown;
}
