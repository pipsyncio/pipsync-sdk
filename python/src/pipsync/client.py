"""Synchronous, dependency-free client for the public PipSync v1 API."""

from __future__ import annotations

import json
import math
import re
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from typing import Any, Protocol, TypeVar
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, unquote, urlsplit, urlunsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from .errors import (
    PipSyncAPIError,
    PipSyncAuthenticationError,
    PipSyncConfigurationError,
    PipSyncPermissionError,
    PipSyncRateLimitError,
    PipSyncResponseError,
    PipSyncTransportError,
    PipSyncValidationError,
)
from .models import (
    AccountUsage,
    CreateReportSchedule,
    CreatedReportSchedule,
    DownloadReportFormat,
    Health,
    MeResponse,
    Page,
    PageMeta,
    RateLimitSnapshot,
    ReportCatalog,
    ReportFile,
    ReportSchedules,
    ResponseModelValidationError,
    Signal,
    Trade,
    TradeListStatus,
    TradeReport,
    TradeReportStatus,
    _is_email,
    _is_rfc3339_date_time,
    decode_signal_page,
    decode_trade_page,
)

DEFAULT_BASE_URL = "http://127.0.0.1:4010/api/v1"
DEFAULT_MAX_RETRY_AFTER = 300.0
Decoded = TypeVar("Decoded")


@dataclass(frozen=True, slots=True)
class TransportResponse:
    status: int
    headers: Mapping[str, str]
    body: bytes


class Transport(Protocol):
    def request(
        self,
        method: str,
        url: str,
        headers: Mapping[str, str],
        body: bytes | None,
        timeout: float,
    ) -> TransportResponse: ...


class _NoRedirectHandler(HTTPRedirectHandler):
    def redirect_request(
        self,
        req: Request,
        fp: Any,
        code: int,
        msg: str,
        headers: Any,
        newurl: str,
    ) -> None:
        return None


class UrllibTransport:
    def __init__(self) -> None:
        self._opener = build_opener(_NoRedirectHandler())

    def request(
        self,
        method: str,
        url: str,
        headers: Mapping[str, str],
        body: bytes | None,
        timeout: float,
    ) -> TransportResponse:
        request = Request(url, data=body, headers=dict(headers), method=method)
        try:
            with self._opener.open(request, timeout=timeout) as response:
                return TransportResponse(
                    status=response.status,
                    headers=dict(response.headers.items()),
                    body=response.read(),
                )
        except HTTPError as error:
            return TransportResponse(
                status=error.code,
                headers=dict(error.headers.items()) if error.headers is not None else {},
                body=error.read(),
            )


def _normalize_base_url(value: str) -> str:
    parsed = urlsplit(value)
    if not parsed.scheme or not parsed.netloc or parsed.hostname is None:
        raise PipSyncConfigurationError("base_url must be an absolute URL")
    loopback = parsed.hostname in {"localhost", "127.0.0.1", "::1"}
    if parsed.scheme != "https" and not (parsed.scheme == "http" and loopback):
        raise PipSyncConfigurationError(
            "base_url must use HTTPS, except for loopback development servers"
        )
    if parsed.username is not None or parsed.password is not None:
        raise PipSyncConfigurationError("base_url must not contain credentials")
    return urlunsplit((parsed.scheme, parsed.netloc, parsed.path.rstrip("/"), "", ""))


def _normalize_api_key(value: str | None) -> str | None:
    if value is None:
        return None
    normalized = value.strip()
    if not normalized:
        raise PipSyncConfigurationError("api_key must not be empty")
    if "\r" in normalized or "\n" in normalized:
        raise PipSyncConfigurationError("api_key must not contain line breaks")
    return normalized


def _non_negative_integer(value: int, name: str) -> None:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise PipSyncConfigurationError(f"{name} must be a non-negative integer")


def _header_map(headers: Mapping[str, str]) -> dict[str, str]:
    return {key.lower(): value for key, value in headers.items()}


def _integer_header(value: str | None) -> int | None:
    if value is None or not value.strip().isdigit():
        return None
    return int(value)


def _retry_after(value: str | None) -> tuple[float | None, bool]:
    if value is None:
        return None, True
    stripped = value.strip()
    if re.fullmatch(r"[0-9]+", stripped):
        try:
            seconds = float(int(stripped))
        except OverflowError:
            return None, False
        return (seconds, True) if math.isfinite(seconds) else (None, False)
    try:
        parsed = parsedate_to_datetime(stripped)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        seconds = max(0.0, (parsed - datetime.now(timezone.utc)).total_seconds())
        return (seconds, True) if math.isfinite(seconds) else (None, False)
    except (TypeError, ValueError, OverflowError):
        return None, False


def _reject_json_constant(value: str) -> None:
    raise ValueError(f"invalid JSON numeric constant: {value}")


def _date_value(value: str | datetime | None, name: str) -> str | None:
    if value is None:
        return None
    if isinstance(value, datetime):
        try:
            if value.utcoffset() is None:
                raise PipSyncConfigurationError(
                    f"{name} must include an RFC 3339 UTC offset"
                )
            result = value.isoformat()
        except (TypeError, ValueError, OverflowError) as error:
            raise PipSyncConfigurationError(
                f"{name} must be a valid RFC 3339 date-time"
            ) from error
        if result.endswith("+00:00"):
            result = f"{result[:-6]}Z"
    elif isinstance(value, str):
        result = value
    else:
        raise PipSyncConfigurationError(
            f"{name} must be a valid RFC 3339 date-time"
        )

    if not _is_rfc3339_date_time(result):
        raise PipSyncConfigurationError(
            f"{name} must be a valid RFC 3339 date-time"
        )
    return result


def _filename(disposition: str | None) -> str | None:
    if disposition is None:
        return None
    utf8 = re.search(r"filename\*=UTF-8''([^;]+)", disposition, re.IGNORECASE)
    value = unquote(utf8.group(1)) if utf8 else None
    if value is None:
        basic = re.search(r'filename="?([^";]+)"?', disposition, re.IGNORECASE)
        value = basic.group(1) if basic else None
    return None if value is None else value.replace("/", "_").replace("\\", "_")


class PipSyncClient:
    """Client for documented read operations and report schedule creation only."""

    def __init__(
        self,
        *,
        api_key: str | None = None,
        base_url: str = DEFAULT_BASE_URL,
        timeout: float = 10.0,
        max_retries: int = 2,
        retry_base_delay: float = 0.25,
        retry_max_delay: float = 10.0,
        max_retry_after: float = DEFAULT_MAX_RETRY_AFTER,
        transport: Transport | None = None,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self.base_url = _normalize_base_url(base_url)
        self._api_key = _normalize_api_key(api_key)
        if not math.isfinite(timeout) or timeout <= 0:
            raise PipSyncConfigurationError("timeout must be greater than zero")
        _non_negative_integer(max_retries, "max_retries")
        if (
            not math.isfinite(retry_base_delay)
            or not math.isfinite(retry_max_delay)
            or retry_base_delay < 0
            or retry_max_delay < 0
            or not math.isfinite(max_retry_after)
            or max_retry_after < 0
        ):
            raise PipSyncConfigurationError("retry delays must be non-negative")
        self.timeout = timeout
        self.max_retries = max_retries
        self._retry_base_delay = retry_base_delay
        self._retry_max_delay = retry_max_delay
        self._max_retry_after = max_retry_after
        self._transport = transport or UrllibTransport()
        self._sleep = sleep
        self.last_rate_limit: RateLimitSnapshot | None = None

    def health(self) -> Health:
        return self._request_json("health", Health.from_dict, authenticated=False)

    def get_me(self) -> MeResponse:
        return self._request_json("me", MeResponse.from_dict)

    def list_signals(
        self,
        *,
        limit: int | None = None,
        since: str | datetime | None = None,
    ) -> Page[Signal]:
        return self._request_json(
            "signals",
            decode_signal_page,
            query={"limit": limit, "since": _date_value(since, "since")},
        )

    def list_trades(
        self,
        *,
        limit: int | None = None,
        status: TradeListStatus | None = None,
    ) -> Page[Trade]:
        return self._request_json(
            "trades", decode_trade_page, query={"limit": limit, "status": status}
        )

    def list_reports(self) -> ReportCatalog:
        return self._request_json("reports", ReportCatalog.from_dict)

    def get_trade_report(
        self,
        *,
        limit: int | None = None,
        status: TradeReportStatus | None = None,
        from_time: str | datetime | None = None,
        to_time: str | datetime | None = None,
    ) -> TradeReport:
        return self._request_json(
                "reports/trades",
                TradeReport.from_dict,
                query={
                    "format": "json",
                    "limit": limit,
                    "status": status,
                    "from": _date_value(from_time, "from_time"),
                    "to": _date_value(to_time, "to_time"),
                },
        )

    def download_trade_report(
        self,
        format: DownloadReportFormat,
        *,
        limit: int | None = None,
        status: TradeReportStatus | None = None,
        from_time: str | datetime | None = None,
        to_time: str | datetime | None = None,
    ) -> ReportFile:
        if format not in {"csv", "pdf"}:
            raise PipSyncConfigurationError("download format must be 'csv' or 'pdf'")
        response = self._request(
            "reports/trades",
            query={
                "format": format,
                "limit": limit,
                "status": status,
                "from": _date_value(from_time, "from_time"),
                "to": _date_value(to_time, "to_time"),
            },
            accept="application/octet-stream, text/csv, application/pdf",
        )
        headers = _header_map(response.headers)
        return ReportFile(
            data=response.body,
            content_type=headers.get("content-type", "application/octet-stream"),
            filename=_filename(headers.get("content-disposition")),
            request_id=headers.get("x-request-id"),
        )

    def list_report_schedules(self) -> ReportSchedules:
        return self._request_json("reports/schedules", ReportSchedules.from_dict)

    def create_report_schedule(self, schedule: CreateReportSchedule) -> CreatedReportSchedule:
        if not _is_email(schedule.target_email):
            raise PipSyncConfigurationError(
                "target_email must be a valid email address"
            )
        body = schedule.to_dict()
        if schedule.next_run_at is not None:
            body["nextRunAt"] = _date_value(schedule.next_run_at, "next_run_at")
        return self._request_json(
                "reports/schedules",
                CreatedReportSchedule.from_dict,
                method="POST",
                body=body,
                retryable=False,
        )

    def get_account_usage(self) -> AccountUsage:
        return self._request_json("account/usage", AccountUsage.from_dict)

    def _request_json(
        self, path: str, decoder: Callable[[Any], Decoded], **kwargs: Any
    ) -> Decoded:
        response = self._request(path, **kwargs)
        headers = _header_map(response.headers)
        try:
            value = json.loads(
                response.body.decode("utf-8"), parse_constant=_reject_json_constant
            )
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as error:
            raise PipSyncResponseError(
                "PipSync API returned invalid JSON",
                status_code=response.status,
                request_id=headers.get("x-request-id"),
            ) from error
        try:
            return decoder(value)
        except ResponseModelValidationError as error:
            raise PipSyncResponseError(
                f"PipSync API response validation failed: {error}",
                status_code=response.status,
                request_id=headers.get("x-request-id"),
            ) from error

    def _request(
        self,
        path: str,
        *,
        method: str = "GET",
        query: Mapping[str, Any] | None = None,
        body: Mapping[str, Any] | None = None,
        authenticated: bool = True,
        retryable: bool | None = None,
        accept: str = "application/json",
    ) -> TransportResponse:
        if authenticated and self._api_key is None:
            raise PipSyncConfigurationError(
                "This endpoint requires api_key. Pass it explicitly; the SDK never reads credentials from the environment."
            )
        url = f"{self.base_url}/{path.lstrip('/')}"
        encoded_query = urlencode(
            {key: value for key, value in (query or {}).items() if value is not None}
        )
        if encoded_query:
            url = f"{url}?{encoded_query}"
        headers = {"Accept": accept, "User-Agent": "pipsync-python/0.1.0"}
        if authenticated:
            headers["Authorization"] = f"Bearer {self._api_key}"
        raw_body = None
        if body is not None:
            try:
                raw_body = json.dumps(
                    body, separators=(",", ":"), allow_nan=False
                ).encode("utf-8")
            except (TypeError, ValueError, OverflowError, RecursionError) as error:
                raise PipSyncConfigurationError(
                    "request body must contain only finite, acyclic JSON values"
                ) from error
            headers["Content-Type"] = "application/json"

        may_retry = method == "GET" if retryable is None else retryable
        attempt = 0
        while True:
            try:
                response = self._transport.request(
                    method, url, headers, raw_body, self.timeout
                )
            except (OSError, URLError) as error:
                if may_retry and attempt < self.max_retries:
                    self._sleep(self._retry_delay(attempt, None))
                    attempt += 1
                    continue
                raise PipSyncTransportError("PipSync API request failed") from error

            response_headers = _header_map(response.headers)
            retry_after, retry_permitted = _retry_after(response_headers.get("retry-after"))
            self.last_rate_limit = RateLimitSnapshot(
                limit=_integer_header(response_headers.get("x-ratelimit-limit")),
                remaining=_integer_header(response_headers.get("x-ratelimit-remaining")),
                reset_at=response_headers.get("x-ratelimit-reset"),
                retry_after_seconds=retry_after,
            )
            if 200 <= response.status < 300:
                return response

            retry_status = response.status == 429 or response.status in {500, 502, 503, 504}
            retry_after_acceptable = (
                retry_after is None or retry_after <= self._max_retry_after
            )
            if (
                may_retry
                and retry_status
                and retry_permitted
                and retry_after_acceptable
                and attempt < self.max_retries
            ):
                self._sleep(self._retry_delay(attempt, retry_after))
                attempt += 1
                continue
            self._raise_api_error(response, response_headers, retry_after)

    def _retry_delay(self, attempt: int, retry_after: float | None) -> float:
        exponential = min(self._retry_max_delay, self._retry_base_delay * (2**attempt))
        return exponential if retry_after is None else retry_after

    @staticmethod
    def _raise_api_error(
        response: TransportResponse,
        headers: Mapping[str, str],
        retry_after: float | None,
    ) -> None:
        problem: dict[str, Any] | None
        try:
            decoded = json.loads(response.body.decode("utf-8"))
            problem = decoded if isinstance(decoded, dict) else None
        except (UnicodeDecodeError, json.JSONDecodeError):
            text = response.body.decode("utf-8", errors="replace")[:1000]
            problem = {"detail": text} if text else None
        message = (
            str(problem.get("detail") or problem.get("title"))
            if problem
            else f"PipSync API returned HTTP {response.status}"
        )
        common = {
            "status_code": response.status,
            "problem": problem,
            "request_id": headers.get("x-request-id"),
            "retry_after_seconds": retry_after,
        }
        if response.status in {400, 422}:
            raise PipSyncValidationError(message, code="validation_error", **common)
        if response.status == 401:
            raise PipSyncAuthenticationError(message, code="authentication_error", **common)
        if response.status == 403:
            raise PipSyncPermissionError(message, code="permission_error", **common)
        if response.status == 429:
            raise PipSyncRateLimitError(message, code="rate_limited", **common)
        raise PipSyncAPIError(message, **common)
