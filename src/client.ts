import {
  PipSyncAPIError,
  PipSyncAuthenticationError,
  PipSyncConfigurationError,
  PipSyncPermissionError,
  PipSyncRateLimitError,
  PipSyncResponseError,
  PipSyncTransportError,
  PipSyncValidationError,
} from "./errors.js";
import type {
  AccountUsage,
  CreateReportScheduleInput,
  CreatedReportSchedule,
  Health,
  JsonValue,
  ListSignalsParams,
  ListTradesParams,
  MeResponse,
  Page,
  ProblemDetails,
  RateLimitSnapshot,
  ReportCatalog,
  ReportFile,
  ReportFormat,
  ReportSchedules,
  Signal,
  Trade,
  TradeReport,
  TradeReportParams,
} from "./models.js";
import {
  decodeAccountUsage,
  decodeCreatedReportSchedule,
  decodeHealth,
  decodeMeResponse,
  decodeReportCatalog,
  decodeReportSchedules,
  decodeSignalPage,
  decodeTradePage,
  decodeTradeReport,
  isEmail,
  isRfc3339DateTime,
  ResponseModelValidationError,
} from "./validation.js";

export const DEFAULT_BASE_URL = "http://127.0.0.1:4010/api/v1";
const DEFAULT_MAX_RETRY_AFTER_MS = 300_000;

export interface PipSyncClientOptions {
  apiKey?: string;
  baseUrl?: string;
  timeoutMs?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  retryMaxDelayMs?: number;
  /** Do not retry when Retry-After exceeds this duration. Defaults to five minutes. */
  maxRetryAfterMs?: number;
  /** Advanced test/transport override. */
  fetch?: typeof globalThis.fetch;
  /** Advanced test/scheduler override. */
  sleep?: (milliseconds: number) => Promise<void>;
}

type QueryValue = string | number | boolean | Date | null | undefined;

interface RequestOptions<T> {
  method?: "GET" | "POST";
  query?: Record<string, QueryValue>;
  body?: unknown;
  authenticated?: boolean;
  retryable?: boolean;
  response?: "json" | "bytes";
  decode?: ((value: unknown) => T) | undefined;
}

interface ByteResponse {
  data: Uint8Array;
  headers: Headers;
}

function defaultSleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function requireNonNegativeInteger(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new PipSyncConfigurationError(`${name} must be a non-negative safe integer`);
  }
}

function normalizeBaseUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new PipSyncConfigurationError("baseUrl must be an absolute URL");
  }

  const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new PipSyncConfigurationError("baseUrl must use HTTPS, except for loopback development servers");
  }
  if (url.username !== "" || url.password !== "") {
    throw new PipSyncConfigurationError("baseUrl must not contain credentials");
  }
  url.search = "";
  url.hash = "";
  return url.toString().replace(/\/$/u, "");
}

function normalizeApiKey(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const normalized = value.trim();
  if (normalized === "") throw new PipSyncConfigurationError("apiKey must not be empty");
  if (/[\r\n]/u.test(normalized)) {
    throw new PipSyncConfigurationError("apiKey must not contain line breaks");
  }
  return normalized;
}

function parseIntegerHeader(value: string | null): number | null {
  if (value === null || !/^\d+$/u.test(value.trim())) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

interface ParsedRetryAfter {
  milliseconds: number | null;
  permitsRetry: boolean;
}

function parseRetryAfter(value: string | null, nowMs = Date.now()): ParsedRetryAfter {
  if (value === null) return { milliseconds: null, permitsRetry: true };
  const trimmed = value.trim();
  if (/^\d+$/u.test(trimmed)) {
    const seconds = Number(trimmed);
    const milliseconds = seconds * 1_000;
    return Number.isSafeInteger(seconds) && Number.isSafeInteger(milliseconds)
      ? { milliseconds, permitsRetry: true }
      : { milliseconds: null, permitsRetry: false };
  }
  const isHttpDate = /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/u.test(trimmed)
    || /^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), \d{2}-(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)-\d{2} \d{2}:\d{2}:\d{2} GMT$/u.test(trimmed)
    || /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (?: [1-9]|[12]\d|3[01]) \d{2}:\d{2}:\d{2} \d{4}$/u.test(trimmed);
  if (!isHttpDate) {
    return { milliseconds: null, permitsRetry: false };
  }
  const date = Date.parse(trimmed);
  return Number.isFinite(date)
    ? { milliseconds: Math.max(0, date - nowMs), permitsRetry: true }
    : { milliseconds: null, permitsRetry: false };
}

function responseMessage(status: number, problem: ProblemDetails | null): string {
  return problem?.detail ?? problem?.title ?? `PipSync API returned HTTP ${status}`;
}

function problemFromText(text: string): ProblemDetails | null {
  if (text === "") return null;
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null ? (value as ProblemDetails) : { detail: text };
  } catch {
    return { detail: text.slice(0, 1_000) };
  }
}

function filenameFromDisposition(value: string | null): string | null {
  if (value === null) return null;
  const utf8 = /filename\*=UTF-8''([^;]+)/iu.exec(value)?.[1];
  if (utf8 !== undefined) {
    try {
      return decodeURIComponent(utf8).replace(/[\\/]/gu, "_");
    } catch {
      return null;
    }
  }
  return /filename="?([^";]+)"?/iu.exec(value)?.[1]?.replace(/[\\/]/gu, "_") ?? null;
}

function dateValue(value: string | Date | undefined, name: string): string | undefined {
  if (value === undefined) return undefined;
  const result = value instanceof Date
    ? (Number.isFinite(value.getTime()) ? value.toISOString() : "")
    : value;
  if (!isRfc3339DateTime(result)) {
    throw new PipSyncConfigurationError(`${name} must be a valid RFC 3339 date-time`);
  }
  return result;
}

function requestJsonValue(value: unknown, path = "$", ancestors: Set<object> = new Set()): JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new PipSyncConfigurationError(`${path} must contain only finite JSON numbers`);
    }
    return value;
  }
  if (typeof value !== "object") {
    throw new PipSyncConfigurationError(`${path} must contain only JSON values`);
  }
  if (ancestors.has(value)) {
    throw new PipSyncConfigurationError(`${path} must contain an acyclic JSON value`);
  }

  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const result: JsonValue[] = [];
      for (let index = 0; index < value.length; index += 1) {
        if (!Object.hasOwn(value, index)) {
          throw new PipSyncConfigurationError(`${path}[${index}] must be a JSON array element`);
        }
        const descriptor = Object.getOwnPropertyDescriptor(value, index);
        if (descriptor === undefined || !("value" in descriptor)) {
          throw new PipSyncConfigurationError(`${path}[${index}] must be a JSON data property`);
        }
        result.push(requestJsonValue(descriptor.value, `${path}[${index}]`, ancestors));
      }
      for (const key of Object.keys(value)) {
        if (!/^(?:0|[1-9]\d*)$/u.test(key) || Number(key) >= value.length) {
          throw new PipSyncConfigurationError(`${path}.${key} must be a JSON array element`);
        }
      }
      return result;
    }

    const prototype = Object.getPrototypeOf(value) as object | null;
    if (prototype !== Object.prototype && prototype !== null) {
      throw new PipSyncConfigurationError(`${path} must be a plain JSON object`);
    }
    const result = Object.create(null) as Record<string, JsonValue>;
    for (const key of Object.keys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor === undefined || !("value" in descriptor)) {
        throw new PipSyncConfigurationError(`${path}.${key} must be a JSON data property`);
      }
      Object.defineProperty(result, key, {
        configurable: true,
        enumerable: true,
        value: requestJsonValue(descriptor.value, `${path}.${key}`, ancestors),
        writable: true,
      });
    }
    return result;
  } finally {
    ancestors.delete(value);
  }
}

export class PipSyncClient {
  readonly baseUrl: string;
  readonly timeoutMs: number;
  readonly maxRetries: number;

  #apiKey: string | undefined;
  #retryBaseDelayMs: number;
  #retryMaxDelayMs: number;
  #maxRetryAfterMs: number;
  #fetch: typeof globalThis.fetch;
  #sleep: (milliseconds: number) => Promise<void>;
  #lastRateLimit: RateLimitSnapshot | null = null;

  constructor(options: PipSyncClientOptions = {}) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl ?? DEFAULT_BASE_URL);
    this.#apiKey = normalizeApiKey(options.apiKey);
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.maxRetries = options.maxRetries ?? 2;
    this.#retryBaseDelayMs = options.retryBaseDelayMs ?? 250;
    this.#retryMaxDelayMs = options.retryMaxDelayMs ?? 10_000;
    this.#maxRetryAfterMs = options.maxRetryAfterMs ?? DEFAULT_MAX_RETRY_AFTER_MS;
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#sleep = options.sleep ?? defaultSleep;

    requireNonNegativeInteger(this.timeoutMs, "timeoutMs");
    if (this.timeoutMs === 0) throw new PipSyncConfigurationError("timeoutMs must be greater than zero");
    requireNonNegativeInteger(this.maxRetries, "maxRetries");
    requireNonNegativeInteger(this.#retryBaseDelayMs, "retryBaseDelayMs");
    requireNonNegativeInteger(this.#retryMaxDelayMs, "retryMaxDelayMs");
    requireNonNegativeInteger(this.#maxRetryAfterMs, "maxRetryAfterMs");
  }

  get lastRateLimit(): Readonly<RateLimitSnapshot> | null {
    return this.#lastRateLimit;
  }

  async health(): Promise<Health> {
    return this.#request<Health>("health", { authenticated: false, decode: decodeHealth });
  }

  async getMe(): Promise<MeResponse> {
    return this.#request<MeResponse>("me", { decode: decodeMeResponse });
  }

  async listSignals(params: ListSignalsParams = {}): Promise<Page<Signal>> {
    return this.#request<Page<Signal>>("signals", {
      query: { limit: params.limit, since: dateValue(params.since, "since") },
      decode: decodeSignalPage,
    });
  }

  async listTrades(params: ListTradesParams = {}): Promise<Page<Trade>> {
    return this.#request<Page<Trade>>("trades", {
      query: { limit: params.limit, status: params.status },
      decode: decodeTradePage,
    });
  }

  async listReports(): Promise<ReportCatalog> {
    return this.#request<ReportCatalog>("reports", { decode: decodeReportCatalog });
  }

  async getTradeReport(params: TradeReportParams = {}): Promise<TradeReport> {
    return this.#request<TradeReport>("reports/trades", {
      query: {
        format: "json",
        limit: params.limit,
        status: params.status,
        from: dateValue(params.from, "from"),
        to: dateValue(params.to, "to"),
      },
      decode: decodeTradeReport,
    });
  }

  async downloadTradeReport(
    format: Exclude<ReportFormat, "json">,
    params: TradeReportParams = {},
  ): Promise<ReportFile> {
    const response = await this.#request<ByteResponse>("reports/trades", {
      query: {
        format,
        limit: params.limit,
        status: params.status,
        from: dateValue(params.from, "from"),
        to: dateValue(params.to, "to"),
      },
      response: "bytes",
    });
    return {
      data: response.data,
      contentType: response.headers.get("content-type") ?? "application/octet-stream",
      filename: filenameFromDisposition(response.headers.get("content-disposition")),
      requestId: response.headers.get("x-request-id"),
    };
  }

  async listReportSchedules(): Promise<ReportSchedules> {
    return this.#request<ReportSchedules>("reports/schedules", { decode: decodeReportSchedules });
  }

  async createReportSchedule(input: CreateReportScheduleInput): Promise<CreatedReportSchedule> {
    if (!isEmail(input.targetEmail)) {
      throw new PipSyncConfigurationError("targetEmail must be a valid email address");
    }
    return this.#request<CreatedReportSchedule>("reports/schedules", {
      method: "POST",
      retryable: false,
      decode: decodeCreatedReportSchedule,
      body: {
        frequency: input.frequency,
        targetEmail: input.targetEmail,
        ...(input.format === undefined ? {} : { format: input.format }),
        ...(input.timezone === undefined ? {} : { timezone: input.timezone }),
        ...(input.filters === undefined ? {} : { filters: input.filters }),
        ...(input.nextRunAt === undefined ? {} : { nextRunAt: dateValue(input.nextRunAt, "nextRunAt") }),
      },
    });
  }

  async getAccountUsage(): Promise<AccountUsage> {
    return this.#request<AccountUsage>("account/usage", { decode: decodeAccountUsage });
  }

  async #request<T>(path: string, options: RequestOptions<T> = {}): Promise<T> {
    const authenticated = options.authenticated ?? true;
    if (authenticated && this.#apiKey === undefined) {
      throw new PipSyncConfigurationError(
        "This endpoint requires apiKey. Pass it explicitly; the SDK never reads credentials from the environment.",
      );
    }

    const url = new URL(`${this.baseUrl}/${path.replace(/^\//u, "")}`);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined && value !== null) {
        url.searchParams.set(key, value instanceof Date ? value.toISOString() : String(value));
      }
    }

    const method = options.method ?? "GET";
    const retryable = options.retryable ?? method === "GET";
    const headers: Record<string, string> = {
      Accept: options.response === "bytes" ? "application/octet-stream, text/csv, application/pdf" : "application/json",
      "User-Agent": "pipsync-node/0.1.0",
    };
    if (authenticated) headers.Authorization = `Bearer ${this.#apiKey!}`;
    let body: string | undefined;
    if (options.body !== undefined) {
      try {
        body = JSON.stringify(requestJsonValue(options.body));
      } catch (cause) {
        if (cause instanceof PipSyncConfigurationError) throw cause;
        throw new PipSyncConfigurationError(
          "request body must contain only finite, acyclic JSON values",
        );
      }
      headers["Content-Type"] = "application/json";
    }

    for (let attempt = 0; ; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      let response: Response;
      let responseBody: string | Uint8Array;
      try {
        response = await this.#fetch(url, {
          method,
          headers,
          redirect: "error",
          signal: controller.signal,
          ...(body === undefined ? {} : { body }),
        });
        this.#captureRateLimit(response.headers);
        responseBody = options.response === "bytes" && response.ok
          ? new Uint8Array(await response.arrayBuffer())
          : await response.text();
      } catch (cause) {
        if (retryable && attempt < this.maxRetries) {
          await this.#sleep(this.#retryDelay(attempt, null));
          continue;
        }
        throw new PipSyncTransportError(
          controller.signal.aborted ? `Request timed out after ${this.timeoutMs} ms` : "PipSync API request failed",
          cause,
        );
      } finally {
        clearTimeout(timer);
      }

      if (response.ok) {
        if (options.response === "bytes") {
          return { data: responseBody as Uint8Array, headers: response.headers } as T;
        }
        if (responseBody === "") {
          throw new PipSyncResponseError("PipSync API returned an empty JSON response", {
            statusCode: response.status,
            requestId: response.headers.get("x-request-id"),
          });
        }
        let decoded: unknown;
        try {
          decoded = JSON.parse(responseBody as string) as unknown;
        } catch (cause) {
          throw new PipSyncResponseError("PipSync API returned invalid JSON", {
            statusCode: response.status,
            requestId: response.headers.get("x-request-id"),
            cause,
          });
        }
        if (options.decode === undefined) {
          throw new PipSyncResponseError("PipSync SDK has no decoder for this JSON response", {
            statusCode: response.status,
            requestId: response.headers.get("x-request-id"),
          });
        }
        try {
          return options.decode(decoded);
        } catch (cause) {
          if (cause instanceof ResponseModelValidationError) {
            throw new PipSyncResponseError(`PipSync API response validation failed: ${cause.message}`, {
              statusCode: response.status,
              requestId: response.headers.get("x-request-id"),
              cause,
            });
          }
          throw cause;
        }
      }

      const retryAfter = parseRetryAfter(response.headers.get("retry-after"));
      const retryAfterMs = retryAfter.milliseconds;
      const retryStatus = response.status === 429 || [500, 502, 503, 504].includes(response.status);
      const retryAfterAcceptable = retryAfterMs === null || retryAfterMs <= this.#maxRetryAfterMs;
      if (retryable && retryStatus && retryAfter.permitsRetry && retryAfterAcceptable && attempt < this.maxRetries) {
        await this.#sleep(this.#retryDelay(attempt, retryAfterMs));
        continue;
      }

      const problem = problemFromText(responseBody as string);
      throw this.#apiError(response, problem, retryAfterMs);
    }
  }

  #retryDelay(attempt: number, retryAfterMs: number | null): number {
    const exponential = Math.min(this.#retryMaxDelayMs, this.#retryBaseDelayMs * 2 ** attempt);
    return retryAfterMs === null ? exponential : retryAfterMs;
  }

  #captureRateLimit(headers: Headers): void {
    const retryAfterMs = parseRetryAfter(headers.get("retry-after")).milliseconds;
    this.#lastRateLimit = {
      limit: parseIntegerHeader(headers.get("x-ratelimit-limit")),
      remaining: parseIntegerHeader(headers.get("x-ratelimit-remaining")),
      resetAt: headers.get("x-ratelimit-reset"),
      retryAfterSeconds: retryAfterMs === null ? null : retryAfterMs / 1_000,
    };
  }

  #apiError(response: Response, problem: ProblemDetails | null, retryAfterMs: number | null): PipSyncAPIError {
    const options = {
      statusCode: response.status,
      problem: problem ?? undefined,
      requestId: response.headers.get("x-request-id"),
      retryAfterSeconds: retryAfterMs === null ? null : retryAfterMs / 1_000,
    };
    const message = responseMessage(response.status, problem);
    if (response.status === 400 || response.status === 422) return new PipSyncValidationError(message, options);
    if (response.status === 401) return new PipSyncAuthenticationError(message, options);
    if (response.status === 403) return new PipSyncPermissionError(message, options);
    if (response.status === 429) return new PipSyncRateLimitError(message, options);
    return new PipSyncAPIError(message, options);
  }
}
