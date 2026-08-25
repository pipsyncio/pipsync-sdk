from __future__ import annotations

import json
import unittest
from collections.abc import Mapping
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import parse_qs, urlsplit

from pipsync import (
    DEFAULT_BASE_URL,
    CreateReportSchedule,
    PipSyncClient,
    PipSyncConfigurationError,
    PipSyncRateLimitError,
    PipSyncResponseError,
    TransportResponse,
)


class FakeTransport:
    def __init__(self, responses: list[TransportResponse]) -> None:
        self.responses = list(responses)
        self.calls: list[dict[str, Any]] = []

    def request(
        self,
        method: str,
        url: str,
        headers: Mapping[str, str],
        body: bytes | None,
        timeout: float,
    ) -> TransportResponse:
        self.calls.append({
            "method": method,
            "url": url,
            "headers": dict(headers),
            "body": body,
            "timeout": timeout,
        })
        return self.responses.pop(0)


def json_response(
    value: Any,
    status: int = 200,
    headers: Mapping[str, str] | None = None,
) -> TransportResponse:
    return TransportResponse(
        status=status,
        headers={"Content-Type": "application/json", **dict(headers or {})},
        body=json.dumps(value).encode(),
    )


class ClientTests(unittest.TestCase):
    def test_defaults_to_local_mock_and_health_needs_no_key(self) -> None:
        transport = FakeTransport(
            [json_response({"status": "ok", "version": "v1", "time": "2026-01-01T00:00:00Z"})]
        )
        client = PipSyncClient(transport=transport)
        self.assertEqual(client.base_url, DEFAULT_BASE_URL)
        self.assertEqual(client.health().status, "ok")
        self.assertEqual(transport.calls[0]["url"], f"{DEFAULT_BASE_URL}/health")
        self.assertNotIn("Authorization", transport.calls[0]["headers"])

    def test_authenticated_calls_require_explicit_key(self) -> None:
        client = PipSyncClient(transport=FakeTransport([]))
        with self.assertRaises(PipSyncConfigurationError):
            client.get_me()

    def test_rejects_plain_http_for_remote_hosts(self) -> None:
        with self.assertRaises(PipSyncConfigurationError):
            PipSyncClient(base_url="http://api.example.test/v1")

    def test_auth_and_query_are_encoded(self) -> None:
        transport = FakeTransport([json_response({"data": [], "meta": {"count": 0, "limit": 20}})])
        client = PipSyncClient(
            api_key="synthetic_test_key",
            base_url="https://api.example.test/v1",
            transport=transport,
        )
        client.list_signals(limit=20, since="2026-02-03T04:05:06Z")
        call = transport.calls[0]
        self.assertEqual(call["headers"]["Authorization"], "Bearer synthetic_test_key")
        query = parse_qs(urlsplit(call["url"]).query)
        self.assertEqual(query, {"limit": ["20"], "since": ["2026-02-03T04:05:06Z"]})

    def test_request_date_times_reject_naive_invalid_and_garbage_values(self) -> None:
        transport = FakeTransport([])
        client = PipSyncClient(api_key="synthetic_test_key", transport=transport)
        invalid_calls = (
            ("since", lambda: client.list_signals(since=datetime(2026, 1, 1))),
            (
                "from_time",
                lambda: client.get_trade_report(from_time="2026-02-31T00:00:00Z"),
            ),
            ("to_time", lambda: client.get_trade_report(to_time="not-a-date")),
            (
                "from_time",
                lambda: client.download_trade_report(
                    "csv", from_time="2026-04-31T00:00:00Z"
                ),
            ),
            (
                "to_time",
                lambda: client.download_trade_report("pdf", to_time=datetime(2026, 1, 1)),
            ),
            (
                "next_run_at",
                lambda: client.create_report_schedule(
                    CreateReportSchedule(
                        frequency="daily",
                        target_email="reports@example.test",
                        next_run_at=datetime(2026, 1, 1),
                    )
                ),
            ),
            ("since", lambda: client.list_signals(since="2026-01-01T12:34:60Z")),
            (
                "from_time",
                lambda: client.get_trade_report(
                    from_time="2026-12-31T23:59:60+23:59"
                ),
            ),
        )

        for field, call in invalid_calls:
            with self.subTest(field=field):
                with self.assertRaises(PipSyncConfigurationError) as caught:
                    call()
                self.assertEqual(caught.exception.code, "configuration_error")
                self.assertIn(field, str(caught.exception))
        self.assertEqual(transport.calls, [])

    def test_post_body_rejects_non_finite_and_cyclic_json(self) -> None:
        transport = FakeTransport([])
        client = PipSyncClient(api_key="synthetic_test_key", transport=transport)
        cyclic: dict[str, Any] = {}
        cyclic["self"] = cyclic

        for filters in (
            {"nested": {"threshold": float("nan")}},
            {"nested": {"threshold": float("inf")}},
            cyclic,
        ):
            with self.subTest(filters=filters):
                with self.assertRaises(PipSyncConfigurationError) as caught:
                    client.create_report_schedule(
                        CreateReportSchedule(
                            frequency="daily",
                            target_email="reports@example.test",
                            filters=filters,
                        )
                    )
                self.assertEqual(caught.exception.code, "configuration_error")
        self.assertEqual(transport.calls, [])

    def test_all_request_date_times_serialize_valid_rfc3339_values(self) -> None:
        transport = FakeTransport([
            json_response({"data": [], "meta": {}}),
            json_response({}),
            TransportResponse(200, {"Content-Type": "text/csv"}, b"instrument,pnl\n"),
            json_response({}, 201),
        ])
        client = PipSyncClient(api_key="synthetic_test_key", transport=transport)
        plus_ninety_minutes = timezone(timedelta(minutes=90))

        client.list_signals(
            since=datetime(2026, 2, 3, 4, 5, 6, tzinfo=plus_ninety_minutes)
        )
        client.get_trade_report(
            from_time=datetime(2026, 2, 3, 4, 5, 6, tzinfo=timezone.utc),
            to_time="2026-03-04T05:06:07-02:00",
        )
        client.download_trade_report(
            "csv",
            from_time="2026-04-05t06:07:08z",
            to_time=datetime(2026, 5, 6, 7, 8, 9, tzinfo=timezone.utc),
        )
        client.create_report_schedule(
            CreateReportSchedule(
                frequency="weekly",
                target_email="reports@example.test",
                next_run_at=datetime(2026, 6, 7, 8, 9, 10, tzinfo=timezone.utc),
            )
        )

        signal_query = parse_qs(urlsplit(transport.calls[0]["url"]).query)
        report_query = parse_qs(urlsplit(transport.calls[1]["url"]).query)
        download_query = parse_qs(urlsplit(transport.calls[2]["url"]).query)
        schedule_body = json.loads(transport.calls[3]["body"])
        self.assertEqual(signal_query["since"], ["2026-02-03T04:05:06+01:30"])
        self.assertEqual(report_query["from"], ["2026-02-03T04:05:06Z"])
        self.assertEqual(report_query["to"], ["2026-03-04T05:06:07-02:00"])
        self.assertEqual(download_query["from"], ["2026-04-05t06:07:08z"])
        self.assertEqual(download_query["to"], ["2026-05-06T07:08:09Z"])
        self.assertEqual(schedule_body["nextRunAt"], "2026-06-07T08:09:10Z")

    def test_year_zero_matches_the_published_rfc3339_format(self) -> None:
        transport = FakeTransport([
            json_response({"data": [], "meta": {}}),
            json_response({"time": "0000-01-01T00:00:00Z"}),
        ])
        client = PipSyncClient(
            api_key="synthetic_test_key",
            transport=transport,
        )

        client.list_signals(since="0000-01-01T00:00:00Z")
        self.assertEqual(
            parse_qs(urlsplit(transport.calls[0]["url"]).query)["since"],
            ["0000-01-01T00:00:00Z"],
        )
        self.assertEqual(client.health().time, "0000-01-01T00:00:00Z")

    def test_schedule_email_matches_the_published_format_on_both_boundaries(self) -> None:
        for invalid in ("a@-b", "a..b@example.com", "a@b-"):
            with self.subTest(invalid_request=invalid):
                transport = FakeTransport([])
                client = PipSyncClient(
                    api_key="synthetic_test_key",
                    transport=transport,
                )
                with self.assertRaises(PipSyncConfigurationError):
                    client.create_report_schedule(
                        CreateReportSchedule(
                            frequency="daily",
                            target_email=invalid,
                        )
                    )
                self.assertEqual(transport.calls, [])

            with self.subTest(invalid_response=invalid):
                client = PipSyncClient(
                    api_key="synthetic_test_key",
                    transport=FakeTransport([
                        json_response({"data": [{"targetEmail": invalid}]})
                    ]),
                )
                with self.assertRaises(PipSyncResponseError):
                    client.list_report_schedules()

    def test_safe_read_retries_429_and_exposes_rate_limit(self) -> None:
        transport = FakeTransport(
            [
                json_response(
                    {"title": "Too Many Requests", "status": 429},
                    429,
                    {
                        "Retry-After": "2",
                        "X-RateLimit-Limit": "60",
                        "X-RateLimit-Remaining": "0",
                    },
                ),
                json_response({"data": [], "meta": {"count": 0, "limit": 50}}),
            ]
        )
        delays: list[float] = []
        client = PipSyncClient(
            api_key="synthetic_test_key",
            base_url="https://api.example.test/v1",
            max_retries=1,
            transport=transport,
            sleep=delays.append,
        )
        client.list_trades()
        self.assertEqual(len(transport.calls), 2)
        self.assertEqual(delays, [2.0])

    def test_schedule_create_is_never_automatically_retried(self) -> None:
        transport = FakeTransport(
            [json_response({"detail": "Try later"}, 429, {"Retry-After": "4"})]
        )
        client = PipSyncClient(
            api_key="synthetic_test_key",
            base_url="https://api.example.test/v1",
            max_retries=5,
            transport=transport,
        )
        with self.assertRaises(PipSyncRateLimitError) as caught:
            client.create_report_schedule(
                CreateReportSchedule(frequency="weekly", target_email="dev@example.test")
            )
        self.assertEqual(caught.exception.retry_after_seconds, 4.0)
        self.assertEqual(len(transport.calls), 1)

    def test_schedule_payload_uses_documented_names(self) -> None:
        transport = FakeTransport(
            [
                json_response(
                    {
                        "format": "pipsync.reports.schedule.created.v1",
                        "data": {
                            "id": "00000000-0000-4000-8000-000000000001",
                            "reportType": "trades",
                            "frequency": "monthly",
                            "format": "pdf",
                            "targetEmail": "reports@example.test",
                            "timezone": "Europe/Berlin",
                            "filters": {},
                            "nextRunAt": "2026-09-01T08:00:00Z",
                            "lastRunAt": None,
                            "isActive": True,
                        },
                    },
                    201,
                )
            ]
        )
        client = PipSyncClient(
            api_key="synthetic_test_key",
            base_url="https://api.example.test/v1",
            transport=transport,
        )
        result = client.create_report_schedule(
            CreateReportSchedule(
                frequency="monthly",
                target_email="reports@example.test",
                format="pdf",
                timezone="Europe/Berlin",
                filters={},
                next_run_at="2026-09-01T08:00:00Z",
            )
        )
        sent = json.loads(transport.calls[0]["body"])
        self.assertEqual(sent["targetEmail"], "reports@example.test")
        self.assertIsNotNone(result.data)
        self.assertEqual(result.data.report_type if result.data else None, "trades")

    def test_omitted_optional_fields_remain_none_without_business_defaults(self) -> None:
        transport = FakeTransport([
            json_response({"data": [{}], "meta": {}}),
            json_response({"data": [{}], "meta": {}}),
            json_response({}),
        ])
        client = PipSyncClient(
            api_key="synthetic_test_key",
            base_url="https://api.example.test/v1",
            transport=transport,
        )
        page = client.list_signals()
        self.assertIsNotNone(page.data)
        self.assertIsNone(page.data[0].direction if page.data else "unexpected")
        schedules = client.list_report_schedules()
        self.assertIsNone(schedules.data[0].frequency if schedules.data else "unexpected")
        self.assertIsNone(client.get_account_usage().tier)

    def test_present_invalid_enum_is_rejected_with_path(self) -> None:
        transport = FakeTransport([json_response({"data": [{"direction": "HOLD"}]})])
        client = PipSyncClient(
            api_key="synthetic_test_key",
            base_url="https://api.example.test/v1",
            transport=transport,
        )
        with self.assertRaises(PipSyncResponseError) as caught:
            client.list_signals()
        self.assertIn("$.data[0].direction", str(caught.exception))

    def test_malformed_populated_model_is_rejected_and_redacted(self) -> None:
        transport = FakeTransport([
            json_response({"data": [{"isActive": "false", "targetEmail": "sensitive@example.test"}]})
        ])
        client = PipSyncClient(
            api_key="synthetic_test_key",
            base_url="https://api.example.test/v1",
            transport=transport,
        )
        with self.assertRaises(PipSyncResponseError) as caught:
            client.list_report_schedules()
        self.assertIn("$.data[0].isActive", str(caught.exception))
        self.assertNotIn("sensitive@example.test", str(caught.exception))

    def test_retry_after_is_not_capped_by_exponential_delay(self) -> None:
        transport = FakeTransport([
            json_response({"title": "wait"}, 429, {"Retry-After": "60"}),
            json_response({"data": [], "meta": {}}),
        ])
        delays: list[float] = []
        client = PipSyncClient(
            api_key="synthetic_test_key",
            base_url="https://api.example.test/v1",
            max_retries=1,
            retry_max_delay=10.0,
            transport=transport,
            sleep=delays.append,
        )
        client.list_trades()
        self.assertEqual(len(transport.calls), 2)
        self.assertEqual(delays, [60.0])

    def test_excessive_retry_after_aborts_without_early_retry(self) -> None:
        transport = FakeTransport([
            json_response({"title": "wait"}, 429, {"Retry-After": "600"})
        ])
        delays: list[float] = []
        client = PipSyncClient(
            api_key="synthetic_test_key",
            base_url="https://api.example.test/v1",
            max_retries=2,
            max_retry_after=300.0,
            transport=transport,
            sleep=delays.append,
        )
        with self.assertRaises(PipSyncRateLimitError) as caught:
            client.list_trades()
        self.assertEqual(caught.exception.retry_after_seconds, 600.0)
        self.assertEqual(len(transport.calls), 1)
        self.assertEqual(delays, [])

    def test_malformed_retry_after_aborts_without_early_retry(self) -> None:
        transport = FakeTransport([
            json_response({"title": "wait"}, 429, {"Retry-After": "1.5"})
        ])
        client = PipSyncClient(
            api_key="synthetic_test_key",
            base_url="https://api.example.test/v1",
            max_retries=2,
            transport=transport,
        )
        with self.assertRaises(PipSyncRateLimitError) as caught:
            client.list_trades()
        self.assertIsNone(caught.exception.retry_after_seconds)
        self.assertEqual(len(transport.calls), 1)

    def test_non_finite_json_number_is_rejected(self) -> None:
        transport = FakeTransport([
            TransportResponse(200, {"Content-Type": "application/json"}, b'{"meta":{"winRate":NaN}}')
        ])
        client = PipSyncClient(
            api_key="synthetic_test_key",
            base_url="https://api.example.test/v1",
            transport=transport,
        )
        with self.assertRaises(PipSyncResponseError):
            client.get_trade_report()

    def test_invalid_openapi_format_is_rejected(self) -> None:
        client = PipSyncClient(
            transport=FakeTransport([json_response({"time": "not-a-date"})])
        )
        with self.assertRaises(PipSyncResponseError) as caught:
            client.health()
        self.assertIn("$.time", str(caught.exception))

    def test_rfc3339_leap_second_response_is_accepted(self) -> None:
        client = PipSyncClient(
            transport=FakeTransport([
                json_response({"time": "2026-06-30T23:59:60Z"})
            ])
        )
        self.assertEqual(client.health().time, "2026-06-30T23:59:60Z")

        offset_client = PipSyncClient(
            transport=FakeTransport([
                json_response({"time": "1990-12-31T15:59:60-08:00"})
            ])
        )
        self.assertEqual(
            offset_client.health().time,
            "1990-12-31T15:59:60-08:00",
        )

        for invalid in (
            "2026-01-01T12:34:60Z",
            "2026-12-31T23:59:60+23:59",
        ):
            with self.subTest(invalid=invalid):
                invalid_client = PipSyncClient(
                    transport=FakeTransport([json_response({"time": invalid})])
                )
                with self.assertRaises(PipSyncResponseError):
                    invalid_client.health()

    def test_oversized_response_numbers_fail_with_typed_validation_errors(self) -> None:
        oversized = 10**309
        client = PipSyncClient(
            api_key="synthetic_test_key",
            transport=FakeTransport([
                json_response({"meta": {"realizedPnl": oversized}}),
                json_response({"data": [{"filters": {"nested": {"amount": oversized}}}]}),
            ]),
        )

        with self.assertRaises(PipSyncResponseError) as realized:
            client.get_trade_report()
        self.assertIn("$.meta.realizedPnl", str(realized.exception))

        with self.assertRaises(PipSyncResponseError) as nested:
            client.list_report_schedules()
        self.assertIn("$.data[0].filters.nested.amount", str(nested.exception))

    def test_download_returns_bytes_and_safe_metadata(self) -> None:
        transport = FakeTransport(
            [
                TransportResponse(
                    200,
                    {
                        "Content-Type": "text/csv",
                        "Content-Disposition": 'attachment; filename="trade-report.csv"',
                        "X-Request-ID": "req_synthetic",
                    },
                    b"instrument,pnl\nEURUSD,10\n",
                )
            ]
        )
        client = PipSyncClient(
            api_key="synthetic_test_key",
            base_url="https://api.example.test/v1",
            transport=transport,
        )
        report = client.download_trade_report("csv")
        self.assertEqual(report.filename, "trade-report.csv")
        self.assertEqual(report.request_id, "req_synthetic")
        self.assertEqual(report.data, b"instrument,pnl\nEURUSD,10\n")


if __name__ == "__main__":
    unittest.main()
