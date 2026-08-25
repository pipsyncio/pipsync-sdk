"""Public models and strict response decoders for the PipSync v1 API."""

from __future__ import annotations

import math
import re
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Callable, Generic, Literal, TypeVar, cast

SignalDirection = Literal["BUY", "SELL"]
TradeListStatus = Literal["open", "closed", "cancelled"]
TradeReportStatus = Literal["open", "closed", "partial", "rejected", "all"]
ReportFormat = Literal["json", "csv", "pdf"]
DownloadReportFormat = Literal["csv", "pdf"]
ReportFrequency = Literal["daily", "weekly", "monthly"]
JsonObject = dict[str, Any]

T = TypeVar("T")
R = TypeVar("R")
_RFC3339_DATE_TIME = re.compile(
    r"(?P<year>\d{4})-(?P<month>\d{2})-(?P<day>\d{2})[Tt]"
    r"(?P<hour>\d{2}):(?P<minute>\d{2}):(?P<second>\d{2})(?:\.\d+)?"
    r"(?:[Zz]|(?P<sign>[+-])(?P<offset_hour>\d{2}):(?P<offset_minute>\d{2}))"
)
_AJV_EMAIL = re.compile(
    r"^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*"
    r"@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+"
    r"[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$",
    re.IGNORECASE,
)


class ResponseModelValidationError(ValueError):
    """A successful response did not match the published response schema."""

    def __init__(self, path: str, expectation: str) -> None:
        super().__init__(f"{path}: {expectation}")
        self.path = path


def _object(value: Any, path: str) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise ResponseModelValidationError(path, "expected an object")
    return value


def _string(value: Any, path: str) -> str:
    if not isinstance(value, str):
        raise ResponseModelValidationError(path, "expected a string")
    return value


def _nullable_string(value: Any, path: str) -> str | None:
    return None if value is None else _string(value, path)


def _uuid(value: Any, path: str) -> str:
    result = _string(value, path)
    if re.fullmatch(
        r"(?:urn:uuid:)?[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}",
        result,
        re.IGNORECASE,
    ) is None:
        raise ResponseModelValidationError(path, "expected a UUID")
    return result


def _nullable_uuid(value: Any, path: str) -> str | None:
    return None if value is None else _uuid(value, path)


def _is_rfc3339_date_time(value: str) -> bool:
    match = _RFC3339_DATE_TIME.fullmatch(value)
    if match is None:
        return False
    year = int(match.group("year"))
    month = int(match.group("month"))
    day = int(match.group("day"))
    hour = int(match.group("hour"))
    minute = int(match.group("minute"))
    second = int(match.group("second"))
    offset_sign = -1 if match.group("sign") == "-" else 1
    offset_hour = int(match.group("offset_hour") or 0)
    offset_minute = int(match.group("offset_minute") or 0)
    leap_year = year % 4 == 0 and (year % 100 != 0 or year % 400 == 0)
    days_in_month = (
        29 if month == 2 and leap_year
        else 28 if month == 2
        else 30 if month in {4, 6, 9, 11}
        else 31
    )
    if not (
        1 <= month <= 12
        and 1 <= day <= days_in_month
        and hour <= 23
        and minute <= 59
        and second <= 60
        and offset_hour <= 23
        and offset_minute <= 59
    ):
        return False
    if second < 60:
        return True

    utc_minute = minute - offset_minute * offset_sign
    utc_hour = hour - offset_hour * offset_sign - (1 if utc_minute < 0 else 0)
    return utc_hour in {23, -1} and utc_minute in {59, -1}


def _date_time(value: Any, path: str) -> str:
    result = _string(value, path)
    if not _is_rfc3339_date_time(result):
        raise ResponseModelValidationError(path, "expected an RFC 3339 date-time")
    return result


def _nullable_date_time(value: Any, path: str) -> str | None:
    return None if value is None else _date_time(value, path)


def _email(value: Any, path: str) -> str:
    result = _string(value, path)
    if not _is_email(result):
        raise ResponseModelValidationError(path, "expected an email address")
    return result


def _is_email(value: str) -> bool:
    return _AJV_EMAIL.fullmatch(value) is not None


def _boolean(value: Any, path: str) -> bool:
    if not isinstance(value, bool):
        raise ResponseModelValidationError(path, "expected a boolean")
    return value


def _integer(value: Any, path: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise ResponseModelValidationError(path, "expected an integer")
    return value


def _is_finite_number(value: int | float) -> bool:
    try:
        return math.isfinite(value)
    except (TypeError, ValueError, OverflowError):
        return False


def _nullable_integer(value: Any, path: str) -> int | None:
    return None if value is None else _integer(value, path)


def _number(value: Any, path: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not _is_finite_number(value):
        raise ResponseModelValidationError(path, "expected a finite number")
    return float(value)


def _nullable_number(value: Any, path: str) -> float | None:
    return None if value is None else _number(value, path)


def _array(value: Any, path: str) -> list[Any]:
    if not isinstance(value, list):
        raise ResponseModelValidationError(path, "expected an array")
    return value


def _enum(value: Any, allowed: tuple[str, ...], path: str) -> str:
    if not isinstance(value, str) or value not in allowed:
        raise ResponseModelValidationError(path, f"expected one of {', '.join(allowed)}")
    return value


def _json_value(value: Any, path: str) -> Any:
    if value is None or isinstance(value, (str, bool)):
        return value
    if isinstance(value, (int, float)):
        if isinstance(value, bool) or not _is_finite_number(value):
            raise ResponseModelValidationError(path, "expected a finite JSON number")
        return value
    if isinstance(value, list):
        return [_json_value(item, f"{path}[{index}]") for index, item in enumerate(value)]
    if isinstance(value, dict):
        return {key: _json_value(item, f"{path}.{key}") for key, item in value.items()}
    raise ResponseModelValidationError(path, "expected a JSON value")


def _json_object(value: Any, path: str) -> JsonObject:
    result = _object(value, path)
    return cast(JsonObject, _json_value(result, path))


def _optional(
    value: dict[str, Any], key: str, path: str, decoder: Callable[[Any, str], R]
) -> R | None:
    if key not in value:
        return None
    return decoder(value[key], f"{path}.{key}")


def _string_tuple(value: Any, path: str) -> tuple[str, ...]:
    return tuple(_string(item, f"{path}[{index}]") for index, item in enumerate(_array(value, path)))


def _format_tuple(value: Any, path: str) -> tuple[ReportFormat, ...]:
    return tuple(
        cast(ReportFormat, _enum(item, ("json", "csv", "pdf"), f"{path}[{index}]"))
        for index, item in enumerate(_array(value, path))
    )


@dataclass(frozen=True, slots=True)
class Health:
    status: str | None = None
    version: str | None = None
    time: str | None = None

    @classmethod
    def from_dict(cls, value: Any, path: str = "$") -> Health:
        obj = _object(value, path)
        return cls(_optional(obj, "status", path, _string), _optional(obj, "version", path, _string), _optional(obj, "time", path, _date_time))


@dataclass(frozen=True, slots=True)
class MeResponse:
    user: JsonObject | None = None
    subscription: JsonObject | None = None
    api_key: JsonObject | None = None

    @classmethod
    def from_dict(cls, value: Any, path: str = "$") -> MeResponse:
        obj = _object(value, path)
        return cls(_optional(obj, "user", path, _json_object), _optional(obj, "subscription", path, _json_object), _optional(obj, "apiKey", path, _json_object))


@dataclass(frozen=True, slots=True)
class Signal:
    id: str | None = None
    instrument: str | None = None
    direction: SignalDirection | None = None
    entry_price: str | None = None
    stop_loss: str | None = None
    take_profits: tuple[str, ...] | None = None
    channel_name: str | None = None
    provider_name: str | None = None
    status: str | None = None
    received_at: str | None = None

    @classmethod
    def from_dict(cls, value: Any, path: str = "$") -> Signal:
        obj = _object(value, path)
        direction = _optional(obj, "direction", path, lambda item, item_path: _enum(item, ("BUY", "SELL"), item_path))
        return cls(
            id=_optional(obj, "id", path, _uuid), instrument=_optional(obj, "instrument", path, _string),
            direction=cast(SignalDirection | None, direction), entry_price=_optional(obj, "entryPrice", path, _string),
            stop_loss=_optional(obj, "stopLoss", path, _nullable_string), take_profits=_optional(obj, "takeProfits", path, _string_tuple),
            channel_name=_optional(obj, "channelName", path, _string), provider_name=_optional(obj, "providerName", path, _nullable_string),
            status=_optional(obj, "status", path, _nullable_string), received_at=_optional(obj, "receivedAt", path, _nullable_date_time),
        )


@dataclass(frozen=True, slots=True)
class Trade:
    id: str | None = None
    instrument: str | None = None
    direction: str | None = None
    entry_price: str | None = None
    stop_loss: str | None = None
    status: str | None = None
    signal_id: str | None = None
    opened_at: str | None = None

    @classmethod
    def from_dict(cls, value: Any, path: str = "$") -> Trade:
        obj = _object(value, path)
        return cls(
            _optional(obj, "id", path, _uuid), _optional(obj, "instrument", path, _string),
            _optional(obj, "direction", path, _string), _optional(obj, "entryPrice", path, _string),
            _optional(obj, "stopLoss", path, _nullable_string), _optional(obj, "status", path, _nullable_string),
            _optional(obj, "signalId", path, _nullable_uuid), _optional(obj, "openedAt", path, _nullable_date_time),
        )


@dataclass(frozen=True, slots=True)
class PageMeta:
    count: int | None = None
    limit: int | None = None

    @classmethod
    def from_dict(cls, value: Any, path: str = "$") -> PageMeta:
        obj = _object(value, path)
        return cls(_optional(obj, "count", path, _integer), _optional(obj, "limit", path, _integer))


@dataclass(frozen=True, slots=True)
class Page(Generic[T]):
    data: tuple[T, ...] | None = None
    meta: PageMeta | None = None


def _decode_page(value: Any, decoder: Callable[[Any, str], T], path: str) -> Page[T]:
    obj = _object(value, path)
    data = None
    if "data" in obj:
        data = tuple(decoder(item, f"{path}.data[{index}]") for index, item in enumerate(_array(obj["data"], f"{path}.data")))
    meta = _optional(obj, "meta", path, PageMeta.from_dict)
    return Page(data, meta)


def decode_signal_page(value: Any, path: str = "$") -> Page[Signal]:
    return _decode_page(value, Signal.from_dict, path)


def decode_trade_page(value: Any, path: str = "$") -> Page[Trade]:
    return _decode_page(value, Trade.from_dict, path)


@dataclass(frozen=True, slots=True)
class ReportCatalogEntry:
    id: str | None = None
    title: str | None = None
    description: str | None = None
    status: Literal["available", "planned"] | None = None
    permission: str | None = None
    href: str | None = None
    formats: tuple[ReportFormat, ...] | None = None
    filters: tuple[str, ...] | None = None

    @classmethod
    def from_dict(cls, value: Any, path: str = "$") -> ReportCatalogEntry:
        obj = _object(value, path)
        status = _optional(obj, "status", path, lambda item, item_path: _enum(item, ("available", "planned"), item_path))
        return cls(
            _optional(obj, "id", path, _string), _optional(obj, "title", path, _string),
            _optional(obj, "description", path, _string), cast(Any, status), _optional(obj, "permission", path, _string),
            _optional(obj, "href", path, _nullable_string), _optional(obj, "formats", path, _format_tuple),
            _optional(obj, "filters", path, _string_tuple),
        )


@dataclass(frozen=True, slots=True)
class ReportCatalog:
    format: str | None = None
    generated_at: str | None = None
    data: tuple[ReportCatalogEntry, ...] | None = None
    count: int | None = None
    available: int | None = None
    planned: int | None = None

    @classmethod
    def from_dict(cls, value: Any, path: str = "$") -> ReportCatalog:
        obj = _object(value, path)
        data = None
        if "data" in obj:
            data = tuple(ReportCatalogEntry.from_dict(item, f"{path}.data[{index}]") for index, item in enumerate(_array(obj["data"], f"{path}.data")))
        meta = _optional(obj, "meta", path, _object)
        return cls(
            _optional(obj, "format", path, _string), _optional(obj, "generatedAt", path, _date_time), data,
            None if meta is None else _optional(meta, "count", f"{path}.meta", _integer),
            None if meta is None else _optional(meta, "available", f"{path}.meta", _integer),
            None if meta is None else _optional(meta, "planned", f"{path}.meta", _integer),
        )


@dataclass(frozen=True, slots=True)
class TradeReportRow:
    id: str | None = None
    instrument: str | None = None
    direction: str | None = None
    entry_price: str | None = None
    lot_size: str | None = None
    stop_loss: str | None = None
    status: str | None = None
    realized_pnl: str | None = None
    unrealized_pnl: str | None = None
    opened_at: str | None = None
    closed_at: str | None = None
    signal_id: str | None = None

    @classmethod
    def from_dict(cls, value: Any, path: str = "$") -> TradeReportRow:
        obj = _object(value, path)
        return cls(
            _optional(obj, "id", path, _uuid),
            *(_optional(obj, key, path, _string) for key in ("instrument", "direction", "entryPrice", "lotSize")),
            _optional(obj, "stopLoss", path, _string),
            *(_optional(obj, key, path, _nullable_string) for key in ("status", "realizedPnl", "unrealizedPnl")),
            _optional(obj, "openedAt", path, _nullable_date_time),
            _optional(obj, "closedAt", path, _nullable_date_time),
            _optional(obj, "signalId", path, _nullable_uuid),
        )


@dataclass(frozen=True, slots=True)
class TradeReportMeta:
    count: int | None = None
    limit: int | None = None
    realized_pnl: float | None = None
    unrealized_pnl: float | None = None
    closed_trades: int | None = None
    win_rate: float | None = None

    @classmethod
    def from_dict(cls, value: Any, path: str = "$") -> TradeReportMeta:
        obj = _object(value, path)
        return cls(
            _optional(obj, "count", path, _integer), _optional(obj, "limit", path, _integer),
            _optional(obj, "realizedPnl", path, _number), _optional(obj, "unrealizedPnl", path, _number),
            _optional(obj, "closedTrades", path, _integer), _optional(obj, "winRate", path, _nullable_number),
        )


@dataclass(frozen=True, slots=True)
class TradeReport:
    format: str | None = None
    exported_at: str | None = None
    range_from: str | None = None
    range_to: str | None = None
    data: tuple[TradeReportRow, ...] | None = None
    meta: TradeReportMeta | None = None

    @classmethod
    def from_dict(cls, value: Any, path: str = "$") -> TradeReport:
        obj = _object(value, path)
        report_range = _optional(obj, "range", path, _object)
        data = None
        if "data" in obj:
            data = tuple(TradeReportRow.from_dict(item, f"{path}.data[{index}]") for index, item in enumerate(_array(obj["data"], f"{path}.data")))
        return cls(
            _optional(obj, "format", path, _string), _optional(obj, "exportedAt", path, _date_time),
            None if report_range is None else _optional(report_range, "from", f"{path}.range", _nullable_date_time),
            None if report_range is None else _optional(report_range, "to", f"{path}.range", _nullable_date_time),
            data, _optional(obj, "meta", path, TradeReportMeta.from_dict),
        )


@dataclass(frozen=True, slots=True)
class ReportFile:
    data: bytes
    content_type: str
    filename: str | None
    request_id: str | None


@dataclass(frozen=True, slots=True)
class ReportScheduleEntry:
    id: str | None = None
    report_type: str | None = None
    frequency: ReportFrequency | None = None
    format: ReportFormat | None = None
    target_email: str | None = None
    timezone: str | None = None
    filters: JsonObject | None = None
    next_run_at: str | None = None
    last_run_at: str | None = None
    is_active: bool | None = None

    @classmethod
    def from_dict(cls, value: Any, path: str = "$") -> ReportScheduleEntry:
        obj = _object(value, path)
        frequency = _optional(obj, "frequency", path, lambda item, item_path: _enum(item, ("daily", "weekly", "monthly"), item_path))
        report_format = _optional(obj, "format", path, lambda item, item_path: _enum(item, ("json", "csv", "pdf"), item_path))
        return cls(
            _optional(obj, "id", path, _uuid), _optional(obj, "reportType", path, _string), cast(Any, frequency), cast(Any, report_format),
            _optional(obj, "targetEmail", path, _email), _optional(obj, "timezone", path, _string),
            _optional(obj, "filters", path, _json_object), _optional(obj, "nextRunAt", path, _date_time),
            _optional(obj, "lastRunAt", path, _nullable_date_time), _optional(obj, "isActive", path, _boolean),
        )


@dataclass(frozen=True, slots=True)
class ReportSchedules:
    format: str | None = None
    data: tuple[ReportScheduleEntry, ...] | None = None
    count: int | None = None

    @classmethod
    def from_dict(cls, value: Any, path: str = "$") -> ReportSchedules:
        obj = _object(value, path)
        data = None
        if "data" in obj:
            data = tuple(ReportScheduleEntry.from_dict(item, f"{path}.data[{index}]") for index, item in enumerate(_array(obj["data"], f"{path}.data")))
        meta = _optional(obj, "meta", path, _object)
        return cls(_optional(obj, "format", path, _string), data, None if meta is None else _optional(meta, "count", f"{path}.meta", _integer))


@dataclass(frozen=True, slots=True)
class CreateReportSchedule:
    frequency: ReportFrequency
    target_email: str
    format: ReportFormat | None = None
    timezone: str | None = None
    filters: JsonObject | None = None
    next_run_at: str | datetime | None = None

    def to_dict(self) -> JsonObject:
        value: JsonObject = {"frequency": self.frequency, "targetEmail": self.target_email}
        if self.format is not None: value["format"] = self.format
        if self.timezone is not None: value["timezone"] = self.timezone
        if self.filters is not None: value["filters"] = self.filters
        if self.next_run_at is not None: value["nextRunAt"] = self.next_run_at
        return value


@dataclass(frozen=True, slots=True)
class CreatedReportSchedule:
    format: str | None = None
    data: ReportScheduleEntry | None = None

    @classmethod
    def from_dict(cls, value: Any, path: str = "$") -> CreatedReportSchedule:
        obj = _object(value, path)
        return cls(_optional(obj, "format", path, _string), _optional(obj, "data", path, ReportScheduleEntry.from_dict))


@dataclass(frozen=True, slots=True)
class AccountUsageLimit:
    key: str | None = None
    max: int | None = None
    used: int | None = None
    period: Literal["forever", "monthly", "daily"] | None = None

    @classmethod
    def from_dict(cls, value: Any, path: str = "$") -> AccountUsageLimit:
        obj = _object(value, path)
        period = _optional(obj, "period", path, lambda item, item_path: _enum(item, ("forever", "monthly", "daily"), item_path))
        return cls(_optional(obj, "key", path, _string), _optional(obj, "max", path, _nullable_integer), _optional(obj, "used", path, _integer), cast(Any, period))


@dataclass(frozen=True, slots=True)
class AccountUsage:
    tier: Literal["free", "starter", "basic", "pro", "advanced", "enterprise"] | None = None
    status: str | None = None
    period_end: str | None = None
    limits: tuple[AccountUsageLimit, ...] | None = None

    @classmethod
    def from_dict(cls, value: Any, path: str = "$") -> AccountUsage:
        obj = _object(value, path)
        tier = _optional(obj, "tier", path, lambda item, item_path: _enum(item, ("free", "starter", "basic", "pro", "advanced", "enterprise"), item_path))
        limits = None
        if "limits" in obj:
            limits = tuple(AccountUsageLimit.from_dict(item, f"{path}.limits[{index}]") for index, item in enumerate(_array(obj["limits"], f"{path}.limits")))
        return cls(cast(Any, tier), _optional(obj, "status", path, _string), _optional(obj, "periodEnd", path, _nullable_date_time), limits)


@dataclass(frozen=True, slots=True)
class RateLimitSnapshot:
    limit: int | None
    remaining: int | None
    reset_at: str | None
    retry_after_seconds: float | None
