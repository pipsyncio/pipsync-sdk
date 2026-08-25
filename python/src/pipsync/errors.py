"""Typed errors returned by the PipSync Python SDK."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any


class PipSyncError(Exception):
    """Base class for all SDK errors."""

    def __init__(
        self,
        message: str,
        *,
        code: str,
        status_code: int | None = None,
        problem: Mapping[str, Any] | None = None,
        request_id: str | None = None,
        retry_after_seconds: float | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.status_code = status_code
        self.problem = dict(problem) if problem is not None else None
        self.request_id = request_id
        self.retry_after_seconds = retry_after_seconds


class PipSyncConfigurationError(PipSyncError):
    def __init__(self, message: str) -> None:
        super().__init__(message, code="configuration_error")


class PipSyncAPIError(PipSyncError):
    def __init__(
        self,
        message: str,
        *,
        code: str = "api_error",
        status_code: int,
        problem: Mapping[str, Any] | None,
        request_id: str | None,
        retry_after_seconds: float | None,
    ) -> None:
        super().__init__(
            message,
            code=code,
            status_code=status_code,
            problem=problem,
            request_id=request_id,
            retry_after_seconds=retry_after_seconds,
        )


class PipSyncAuthenticationError(PipSyncAPIError):
    pass


class PipSyncPermissionError(PipSyncAPIError):
    pass


class PipSyncValidationError(PipSyncAPIError):
    pass


class PipSyncRateLimitError(PipSyncAPIError):
    pass


class PipSyncTransportError(PipSyncError):
    def __init__(self, message: str) -> None:
        super().__init__(message, code="transport_error")


class PipSyncResponseError(PipSyncError):
    def __init__(
        self,
        message: str,
        *,
        status_code: int,
        request_id: str | None,
    ) -> None:
        super().__init__(
            message,
            code="response_error",
            status_code=status_code,
            request_id=request_id,
        )
