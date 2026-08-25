import type { ProblemDetails } from "./models.js";

export type PipSyncErrorCode =
  | "configuration_error"
  | "authentication_error"
  | "permission_error"
  | "validation_error"
  | "rate_limited"
  | "api_error"
  | "transport_error"
  | "response_error";

export interface APIErrorOptions {
  code: PipSyncErrorCode;
  statusCode?: number | undefined;
  problem?: ProblemDetails | null | undefined;
  requestId?: string | null | undefined;
  retryAfterSeconds?: number | null | undefined;
  cause?: unknown | undefined;
}

export class PipSyncError extends Error {
  readonly code: PipSyncErrorCode;
  readonly statusCode: number | null;
  readonly problem: ProblemDetails | null;
  readonly requestId: string | null;
  readonly retryAfterSeconds: number | null;

  constructor(message: string, options: APIErrorOptions) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "PipSyncError";
    this.code = options.code;
    this.statusCode = options.statusCode ?? null;
    this.problem = options.problem ?? null;
    this.requestId = options.requestId ?? null;
    this.retryAfterSeconds = options.retryAfterSeconds ?? null;
  }
}

export class PipSyncConfigurationError extends PipSyncError {
  constructor(message: string) {
    super(message, { code: "configuration_error" });
    this.name = "PipSyncConfigurationError";
  }
}

export class PipSyncAPIError extends PipSyncError {
  constructor(message: string, options: Omit<APIErrorOptions, "code"> & { code?: PipSyncErrorCode }) {
    super(message, { ...options, code: options.code ?? "api_error" });
    this.name = "PipSyncAPIError";
  }
}

export class PipSyncAuthenticationError extends PipSyncAPIError {
  constructor(message: string, options: Omit<APIErrorOptions, "code">) {
    super(message, { ...options, code: "authentication_error" });
    this.name = "PipSyncAuthenticationError";
  }
}

export class PipSyncPermissionError extends PipSyncAPIError {
  constructor(message: string, options: Omit<APIErrorOptions, "code">) {
    super(message, { ...options, code: "permission_error" });
    this.name = "PipSyncPermissionError";
  }
}

export class PipSyncValidationError extends PipSyncAPIError {
  constructor(message: string, options: Omit<APIErrorOptions, "code">) {
    super(message, { ...options, code: "validation_error" });
    this.name = "PipSyncValidationError";
  }
}

export class PipSyncRateLimitError extends PipSyncAPIError {
  constructor(message: string, options: Omit<APIErrorOptions, "code">) {
    super(message, { ...options, code: "rate_limited" });
    this.name = "PipSyncRateLimitError";
  }
}

export class PipSyncTransportError extends PipSyncError {
  constructor(message: string, cause?: unknown) {
    super(message, { code: "transport_error", cause });
    this.name = "PipSyncTransportError";
  }
}

export class PipSyncResponseError extends PipSyncError {
  constructor(message: string, options: Omit<APIErrorOptions, "code">) {
    super(message, { ...options, code: "response_error" });
    this.name = "PipSyncResponseError";
  }
}
