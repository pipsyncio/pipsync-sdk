import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export type WebhookVerificationCode =
  | "invalid_header"
  | "invalid_timestamp"
  | "timestamp_outside_tolerance"
  | "invalid_signature"
  | "replayed_delivery";

export class WebhookVerificationError extends Error {
  readonly code: WebhookVerificationCode;

  constructor(message: string, code: WebhookVerificationCode) {
    super(message);
    this.name = "WebhookVerificationError";
    this.code = code;
  }
}

export interface VerifiedWebhook {
  timestamp: number;
  signature: string;
  replayKey: string;
}

export interface VerifyWebhookOptions {
  toleranceSeconds?: number;
  now?: number | Date;
  /**
   * Atomically claim a verified replay key. Return false when it was already
   * claimed. Production callers should back this hook with durable storage.
   */
  claimReplayKey?: (replayKey: string, timestamp: number) => boolean | Promise<boolean>;
}

interface ParsedSignatureHeader {
  timestamp: string;
  signatures: string[];
}

function parseSignatureHeader(header: string): ParsedSignatureHeader {
  const timestamps: string[] = [];
  const signatures: string[] = [];

  for (const component of header.split(",")) {
    const separator = component.indexOf("=");
    if (separator < 1) continue;
    const key = component.slice(0, separator).trim();
    const value = component.slice(separator + 1).trim();
    if (key === "t" && value !== "") timestamps.push(value);
    if (key === "v1" && value !== "") signatures.push(value.toLowerCase());
  }

  if (timestamps.length !== 1 || signatures.length === 0) {
    throw new WebhookVerificationError(
      "X-PipSync-Signature must contain one t value and at least one v1 value",
      "invalid_header",
    );
  }

  return { timestamp: timestamps[0]!, signatures };
}

function toSeconds(value: number | Date | undefined): number {
  const seconds = value instanceof Date
    ? Math.floor(value.getTime() / 1_000)
    : Math.floor(value ?? Date.now() / 1_000);
  if (!Number.isSafeInteger(seconds)) throw new RangeError("now must be a valid timestamp");
  return seconds;
}

function constantTimeHexMatch(expected: Buffer, candidate: string): boolean {
  if (!/^[0-9a-f]{64}$/u.test(candidate)) return false;
  const actual = Buffer.from(candidate, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export async function verifyWebhook(
  rawBody: string | Uint8Array,
  signatureHeader: string,
  secret: string,
  options: VerifyWebhookOptions = {},
): Promise<VerifiedWebhook> {
  if (secret.length === 0) {
    throw new WebhookVerificationError("Webhook secret must not be empty", "invalid_signature");
  }

  const toleranceSeconds = options.toleranceSeconds ?? 300;
  if (!Number.isSafeInteger(toleranceSeconds) || toleranceSeconds < 0) {
    throw new RangeError("toleranceSeconds must be a non-negative safe integer");
  }

  const parsed = parseSignatureHeader(signatureHeader);
  if (!/^\d+$/u.test(parsed.timestamp)) {
    throw new WebhookVerificationError("Webhook timestamp is invalid", "invalid_timestamp");
  }
  const timestamp = Number(parsed.timestamp);
  if (!Number.isSafeInteger(timestamp)) {
    throw new WebhookVerificationError("Webhook timestamp is invalid", "invalid_timestamp");
  }
  if (Math.abs(toSeconds(options.now) - timestamp) > toleranceSeconds) {
    throw new WebhookVerificationError(
      "Webhook timestamp is outside the allowed tolerance",
      "timestamp_outside_tolerance",
    );
  }

  const body = typeof rawBody === "string" ? Buffer.from(rawBody, "utf8") : Buffer.from(rawBody);
  const signedPayload = Buffer.concat([Buffer.from(`${parsed.timestamp}.`, "utf8"), body]);
  const expected = createHmac("sha256", secret).update(signedPayload).digest();
  const signature = parsed.signatures.find((candidate) => constantTimeHexMatch(expected, candidate));
  if (signature === undefined) {
    throw new WebhookVerificationError("Webhook signature does not match", "invalid_signature");
  }

  const replayKey = createHash("sha256")
    .update(`${parsed.timestamp}:${signature}`, "utf8")
    .digest("hex");
  if (options.claimReplayKey !== undefined) {
    const claimed = await options.claimReplayKey(replayKey, timestamp);
    if (!claimed) {
      throw new WebhookVerificationError("Webhook delivery was already processed", "replayed_delivery");
    }
  }

  return { timestamp, signature, replayKey };
}
