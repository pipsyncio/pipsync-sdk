import type {
  AccountUsage, AccountUsageLimit, CreatedReportSchedule, Health, JsonObject, JsonValue,
  MeResponse, Page, PageMeta, ReportCatalog, ReportCatalogEntry, ReportFormat,
  ReportScheduleEntry, ReportSchedules, Signal, SignalDirection, Trade, TradeReport,
  TradeReportMeta, TradeReportRow,
} from "./models.js";

type UnknownObject = Record<string, unknown>;

const RFC3339_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[Zz]|([+-])(\d{2}):(\d{2}))$/u;
const AJV_EMAIL = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/iu;
const UNSAFE_JSON_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export class ResponseModelValidationError extends Error {
  readonly path: string;

  constructor(path: string, expectation: string) {
    super(`${path}: ${expectation}`);
    this.name = "ResponseModelValidationError";
    this.path = path;
  }
}

function invalid(path: string, expectation: string): never {
  throw new ResponseModelValidationError(path, expectation);
}

function objectValue(value: unknown, path: string): UnknownObject {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return invalid(path, "expected an object");
  }
  return value as UnknownObject;
}

function has(value: UnknownObject, key: string): boolean {
  return Object.hasOwn(value, key);
}

function stringValue(value: unknown, path: string): string {
  if (typeof value !== "string") return invalid(path, "expected a string");
  return value;
}

function nullableString(value: unknown, path: string): string | null {
  return value === null ? null : stringValue(value, path);
}

function uuidValue(value: unknown, path: string): string {
  const result = stringValue(value, path);
  if (!/^(?:urn:uuid:)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(result)) {
    return invalid(path, "expected a UUID");
  }
  return result;
}

function nullableUuid(value: unknown, path: string): string | null {
  return value === null ? null : uuidValue(value, path);
}

export function isRfc3339DateTime(value: string): boolean {
  const match = RFC3339_DATE_TIME.exec(value);
  if (match === null) return false;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const offsetSign = match[7] === "-" ? -1 : 1;
  const offsetHour = match[8] === undefined ? 0 : Number(match[8]);
  const offsetMinute = match[9] === undefined ? 0 : Number(match[9]);
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = month === 2
    ? (leapYear ? 29 : 28)
    : ([4, 6, 9, 11].includes(month) ? 30 : 31);

  const validDateAndClock = month >= 1 && month <= 12
    && day >= 1 && day <= daysInMonth
    && hour <= 23 && minute <= 59 && second <= 60
    && offsetHour <= 23 && offsetMinute <= 59;
  if (!validDateAndClock) return false;
  if (second < 60) return true;

  const utcMinute = minute - offsetMinute * offsetSign;
  const utcHour = hour - offsetHour * offsetSign - (utcMinute < 0 ? 1 : 0);
  return (utcHour === 23 || utcHour === -1) && (utcMinute === 59 || utcMinute === -1);
}

function dateTimeValue(value: unknown, path: string): string {
  const result = stringValue(value, path);
  if (!isRfc3339DateTime(result)) {
    return invalid(path, "expected an RFC 3339 date-time");
  }
  return result;
}

function nullableDateTime(value: unknown, path: string): string | null {
  return value === null ? null : dateTimeValue(value, path);
}

export function isEmail(value: string): boolean {
  return AJV_EMAIL.test(value);
}

function emailValue(value: unknown, path: string): string {
  const result = stringValue(value, path);
  if (!isEmail(result)) return invalid(path, "expected an email address");
  return result;
}

function booleanValue(value: unknown, path: string): boolean {
  if (typeof value !== "boolean") return invalid(path, "expected a boolean");
  return value;
}

function finiteNumber(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return invalid(path, "expected a finite number");
  }
  return value;
}

function integerValue(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    return invalid(path, "expected a safe integer");
  }
  return value as number;
}

function nullableInteger(value: unknown, path: string): number | null {
  return value === null ? null : integerValue(value, path);
}

function arrayValue(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) return invalid(path, "expected an array");
  return value;
}

function stringArray(value: unknown, path: string): string[] {
  return arrayValue(value, path).map((item, index) => stringValue(item, `${path}[${index}]`));
}

function enumValue<const T extends string>(value: unknown, allowed: readonly T[], path: string): T {
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    return invalid(path, `expected one of ${allowed.join(", ")}`);
  }
  return value as T;
}

function rejectEnumerableInheritedProperties(value: object, path: string): void {
  for (const key in value) {
    if (!Object.hasOwn(value, key)) {
      return invalid(`${path}.${key}`, "expected JSON properties to be own properties");
    }
  }
}

function jsonValue(value: unknown, path: string, ancestors: Set<object> = new Set()): JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return finiteNumber(value, path);

  if (typeof value !== "object") return invalid(path, "expected a JSON value");
  if (ancestors.has(value)) return invalid(path, "expected an acyclic JSON value");

  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      rejectEnumerableInheritedProperties(value, path);
      const result: JsonValue[] = [];
      for (let index = 0; index < value.length; index += 1) {
        if (!Object.hasOwn(value, index)) {
          return invalid(`${path}[${index}]`, "expected a JSON array element");
        }
        const descriptor = Object.getOwnPropertyDescriptor(value, index);
        if (descriptor === undefined || !("value" in descriptor)) {
          return invalid(`${path}[${index}]`, "expected a JSON data property");
        }
        result.push(jsonValue(descriptor.value, `${path}[${index}]`, ancestors));
      }
      for (const key of Object.keys(value)) {
        if (!/^(?:0|[1-9]\d*)$/u.test(key) || Number(key) >= value.length) {
          return invalid(`${path}.${key}`, "expected only JSON array elements");
        }
      }
      return result;
    }

    const object = objectValue(value, path);
    const prototype = Object.getPrototypeOf(object) as object | null;
    if (prototype !== Object.prototype && prototype !== null) {
      return invalid(path, "expected a plain JSON object");
    }
    rejectEnumerableInheritedProperties(object, path);

    const result: JsonObject = {};
    for (const key of Object.keys(object)) {
      if (UNSAFE_JSON_KEYS.has(key)) {
        return invalid(`${path}.${key}`, "expected a safe JSON object key");
      }
      const descriptor = Object.getOwnPropertyDescriptor(object, key);
      if (descriptor === undefined || !("value" in descriptor)) {
        return invalid(`${path}.${key}`, "expected a JSON data property");
      }
      Object.defineProperty(result, key, {
        configurable: true,
        enumerable: true,
        value: jsonValue(descriptor.value, `${path}.${key}`, ancestors),
        writable: true,
      });
    }
    return result;
  } finally {
    ancestors.delete(value);
  }
}

function jsonObject(value: unknown, path: string): JsonObject {
  const result = jsonValue(value, path);
  if (typeof result !== "object" || result === null || Array.isArray(result)) {
    return invalid(path, "expected a JSON object");
  }
  return result;
}

function decodePageMeta(value: unknown, path: string): PageMeta {
  const object = objectValue(value, path);
  const result: PageMeta = {};
  if (has(object, "count")) result.count = integerValue(object.count, `${path}.count`);
  if (has(object, "limit")) result.limit = integerValue(object.limit, `${path}.limit`);
  return result;
}

export function decodeHealth(value: unknown, path = "$"): Health {
  const object = objectValue(value, path);
  const result: Health = {};
  if (has(object, "status")) result.status = stringValue(object.status, `${path}.status`);
  if (has(object, "version")) result.version = stringValue(object.version, `${path}.version`);
  if (has(object, "time")) result.time = dateTimeValue(object.time, `${path}.time`);
  return result;
}

export function decodeMeResponse(value: unknown, path = "$"): MeResponse {
  const object = objectValue(value, path);
  const result: MeResponse = {};
  if (has(object, "user")) result.user = objectValue(object.user, `${path}.user`);
  if (has(object, "subscription")) result.subscription = objectValue(object.subscription, `${path}.subscription`);
  if (has(object, "apiKey")) result.apiKey = objectValue(object.apiKey, `${path}.apiKey`);
  return result;
}

export function decodeSignal(value: unknown, path = "$"): Signal {
  const object = objectValue(value, path);
  const result: Signal = {};
  if (has(object, "id")) result.id = uuidValue(object.id, `${path}.id`);
  if (has(object, "instrument")) result.instrument = stringValue(object.instrument, `${path}.instrument`);
  if (has(object, "direction")) result.direction = enumValue(object.direction, ["BUY", "SELL"] as const, `${path}.direction`) as SignalDirection;
  if (has(object, "entryPrice")) result.entryPrice = stringValue(object.entryPrice, `${path}.entryPrice`);
  if (has(object, "stopLoss")) result.stopLoss = nullableString(object.stopLoss, `${path}.stopLoss`);
  if (has(object, "takeProfits")) result.takeProfits = stringArray(object.takeProfits, `${path}.takeProfits`);
  if (has(object, "channelName")) result.channelName = stringValue(object.channelName, `${path}.channelName`);
  if (has(object, "providerName")) result.providerName = nullableString(object.providerName, `${path}.providerName`);
  if (has(object, "status")) result.status = nullableString(object.status, `${path}.status`);
  if (has(object, "receivedAt")) result.receivedAt = nullableDateTime(object.receivedAt, `${path}.receivedAt`);
  return result;
}

export function decodeTrade(value: unknown, path = "$"): Trade {
  const object = objectValue(value, path);
  const result: Trade = {};
  if (has(object, "id")) result.id = uuidValue(object.id, `${path}.id`);
  if (has(object, "instrument")) result.instrument = stringValue(object.instrument, `${path}.instrument`);
  if (has(object, "direction")) result.direction = stringValue(object.direction, `${path}.direction`);
  if (has(object, "entryPrice")) result.entryPrice = stringValue(object.entryPrice, `${path}.entryPrice`);
  if (has(object, "stopLoss")) result.stopLoss = nullableString(object.stopLoss, `${path}.stopLoss`);
  if (has(object, "status")) result.status = nullableString(object.status, `${path}.status`);
  if (has(object, "signalId")) result.signalId = nullableUuid(object.signalId, `${path}.signalId`);
  if (has(object, "openedAt")) result.openedAt = nullableDateTime(object.openedAt, `${path}.openedAt`);
  return result;
}

function decodePage<T>(value: unknown, itemDecoder: (item: unknown, path: string) => T, path: string): Page<T> {
  const object = objectValue(value, path);
  const result: Page<T> = {};
  if (has(object, "data")) {
    result.data = arrayValue(object.data, `${path}.data`).map((item, index) => itemDecoder(item, `${path}.data[${index}]`));
  }
  if (has(object, "meta")) result.meta = decodePageMeta(object.meta, `${path}.meta`);
  return result;
}

export function decodeSignalPage(value: unknown, path = "$"): Page<Signal> {
  return decodePage(value, decodeSignal, path);
}

export function decodeTradePage(value: unknown, path = "$"): Page<Trade> {
  return decodePage(value, decodeTrade, path);
}

function decodeReportCatalogEntry(value: unknown, path: string): ReportCatalogEntry {
  const object = objectValue(value, path);
  const result: ReportCatalogEntry = {};
  if (has(object, "id")) result.id = stringValue(object.id, `${path}.id`);
  if (has(object, "title")) result.title = stringValue(object.title, `${path}.title`);
  if (has(object, "description")) result.description = stringValue(object.description, `${path}.description`);
  if (has(object, "status")) result.status = enumValue(object.status, ["available", "planned"] as const, `${path}.status`);
  if (has(object, "permission")) result.permission = stringValue(object.permission, `${path}.permission`);
  if (has(object, "href")) result.href = nullableString(object.href, `${path}.href`);
  if (has(object, "formats")) result.formats = arrayValue(object.formats, `${path}.formats`).map((item, index) => enumValue(item, ["json", "csv", "pdf"] as const, `${path}.formats[${index}]`));
  if (has(object, "filters")) result.filters = stringArray(object.filters, `${path}.filters`);
  return result;
}

export function decodeReportCatalog(value: unknown, path = "$"): ReportCatalog {
  const object = objectValue(value, path);
  const result: ReportCatalog = {};
  if (has(object, "format")) result.format = stringValue(object.format, `${path}.format`);
  if (has(object, "generatedAt")) result.generatedAt = dateTimeValue(object.generatedAt, `${path}.generatedAt`);
  if (has(object, "data")) result.data = arrayValue(object.data, `${path}.data`).map((item, index) => decodeReportCatalogEntry(item, `${path}.data[${index}]`));
  if (has(object, "meta")) {
    const meta = objectValue(object.meta, `${path}.meta`);
    result.meta = {};
    if (has(meta, "count")) result.meta.count = integerValue(meta.count, `${path}.meta.count`);
    if (has(meta, "available")) result.meta.available = integerValue(meta.available, `${path}.meta.available`);
    if (has(meta, "planned")) result.meta.planned = integerValue(meta.planned, `${path}.meta.planned`);
  }
  return result;
}

function decodeTradeReportRow(value: unknown, path: string): TradeReportRow {
  const object = objectValue(value, path);
  const result: TradeReportRow = {};
  if (has(object, "id")) result.id = uuidValue(object.id, `${path}.id`);
  for (const key of ["instrument", "direction", "entryPrice", "lotSize"] as const) {
    if (has(object, key)) result[key] = stringValue(object[key], `${path}.${key}`);
  }
  if (has(object, "stopLoss")) result.stopLoss = stringValue(object.stopLoss, `${path}.stopLoss`);
  for (const key of ["status", "realizedPnl", "unrealizedPnl"] as const) {
    if (has(object, key)) result[key] = nullableString(object[key], `${path}.${key}`);
  }
  if (has(object, "openedAt")) result.openedAt = nullableDateTime(object.openedAt, `${path}.openedAt`);
  if (has(object, "closedAt")) result.closedAt = nullableDateTime(object.closedAt, `${path}.closedAt`);
  if (has(object, "signalId")) result.signalId = nullableUuid(object.signalId, `${path}.signalId`);
  return result;
}

function decodeTradeReportMeta(value: unknown, path: string): TradeReportMeta {
  const object = objectValue(value, path);
  const result: TradeReportMeta = {};
  for (const key of ["count", "limit", "closedTrades"] as const) {
    if (has(object, key)) result[key] = integerValue(object[key], `${path}.${key}`);
  }
  for (const key of ["realizedPnl", "unrealizedPnl"] as const) {
    if (has(object, key)) result[key] = finiteNumber(object[key], `${path}.${key}`);
  }
  if (has(object, "winRate")) result.winRate = object.winRate === null ? null : finiteNumber(object.winRate, `${path}.winRate`);
  return result;
}

export function decodeTradeReport(value: unknown, path = "$"): TradeReport {
  const object = objectValue(value, path);
  const result: TradeReport = {};
  if (has(object, "format")) result.format = stringValue(object.format, `${path}.format`);
  if (has(object, "exportedAt")) result.exportedAt = dateTimeValue(object.exportedAt, `${path}.exportedAt`);
  if (has(object, "range")) {
    const range = objectValue(object.range, `${path}.range`);
    result.range = {};
    if (has(range, "from")) result.range.from = nullableDateTime(range.from, `${path}.range.from`);
    if (has(range, "to")) result.range.to = nullableDateTime(range.to, `${path}.range.to`);
  }
  if (has(object, "data")) result.data = arrayValue(object.data, `${path}.data`).map((item, index) => decodeTradeReportRow(item, `${path}.data[${index}]`));
  if (has(object, "meta")) result.meta = decodeTradeReportMeta(object.meta, `${path}.meta`);
  return result;
}

function decodeReportScheduleEntry(value: unknown, path: string): ReportScheduleEntry {
  const object = objectValue(value, path);
  const result: ReportScheduleEntry = {};
  if (has(object, "id")) result.id = uuidValue(object.id, `${path}.id`);
  for (const key of ["reportType", "timezone"] as const) {
    if (has(object, key)) result[key] = stringValue(object[key], `${path}.${key}`);
  }
  if (has(object, "targetEmail")) result.targetEmail = emailValue(object.targetEmail, `${path}.targetEmail`);
  if (has(object, "nextRunAt")) result.nextRunAt = dateTimeValue(object.nextRunAt, `${path}.nextRunAt`);
  if (has(object, "frequency")) result.frequency = enumValue(object.frequency, ["daily", "weekly", "monthly"] as const, `${path}.frequency`);
  if (has(object, "format")) result.format = enumValue(object.format, ["json", "csv", "pdf"] as const, `${path}.format`) as ReportFormat;
  if (has(object, "filters")) result.filters = jsonObject(object.filters, `${path}.filters`);
  if (has(object, "lastRunAt")) result.lastRunAt = nullableDateTime(object.lastRunAt, `${path}.lastRunAt`);
  if (has(object, "isActive")) result.isActive = booleanValue(object.isActive, `${path}.isActive`);
  return result;
}

export function decodeReportSchedules(value: unknown, path = "$"): ReportSchedules {
  const object = objectValue(value, path);
  const result: ReportSchedules = {};
  if (has(object, "format")) result.format = stringValue(object.format, `${path}.format`);
  if (has(object, "data")) result.data = arrayValue(object.data, `${path}.data`).map((item, index) => decodeReportScheduleEntry(item, `${path}.data[${index}]`));
  if (has(object, "meta")) {
    const meta = objectValue(object.meta, `${path}.meta`);
    result.meta = {};
    if (has(meta, "count")) result.meta.count = integerValue(meta.count, `${path}.meta.count`);
  }
  return result;
}

export function decodeCreatedReportSchedule(value: unknown, path = "$"): CreatedReportSchedule {
  const object = objectValue(value, path);
  const result: CreatedReportSchedule = {};
  if (has(object, "format")) result.format = stringValue(object.format, `${path}.format`);
  if (has(object, "data")) result.data = decodeReportScheduleEntry(object.data, `${path}.data`);
  return result;
}

function decodeAccountUsageLimit(value: unknown, path: string): AccountUsageLimit {
  const object = objectValue(value, path);
  const result: AccountUsageLimit = {};
  if (has(object, "key")) result.key = stringValue(object.key, `${path}.key`);
  if (has(object, "max")) result.max = nullableInteger(object.max, `${path}.max`);
  if (has(object, "used")) result.used = integerValue(object.used, `${path}.used`);
  if (has(object, "period")) result.period = enumValue(object.period, ["forever", "monthly", "daily"] as const, `${path}.period`);
  return result;
}

export function decodeAccountUsage(value: unknown, path = "$"): AccountUsage {
  const object = objectValue(value, path);
  const result: AccountUsage = {};
  if (has(object, "tier")) result.tier = enumValue(object.tier, ["free", "starter", "basic", "pro", "advanced", "enterprise"] as const, `${path}.tier`);
  if (has(object, "status")) result.status = stringValue(object.status, `${path}.status`);
  if (has(object, "periodEnd")) result.periodEnd = nullableDateTime(object.periodEnd, `${path}.periodEnd`);
  if (has(object, "limits")) result.limits = arrayValue(object.limits, `${path}.limits`).map((item, index) => decodeAccountUsageLimit(item, `${path}.limits[${index}]`));
  return result;
}
