from __future__ import annotations

import unittest

from pipsync import collect_pages, iter_pages


class PaginationTests(unittest.TestCase):
    def test_collects_caller_driven_pages(self) -> None:
        result = collect_pages(
            initial=0,
            fetch_page=lambda offset: {"offset": offset, "items": [offset, offset + 1]},
            next_state=lambda page, _state: None if page["offset"] >= 2 else page["offset"] + 2,
            items=lambda page: page["items"],
        )
        self.assertEqual(result, [0, 1, 2, 3])

    def test_maximum_page_guard(self) -> None:
        result = list(
            iter_pages(
                initial=0,
                fetch_page=lambda state: state,
                next_state=lambda _page, state: state + 1,
                max_pages=3,
            )
        )
        self.assertEqual(result, [0, 1, 2])


if __name__ == "__main__":
    unittest.main()
