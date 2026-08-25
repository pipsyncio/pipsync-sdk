"""Bounded pagination helpers that do not invent an API cursor."""

from __future__ import annotations

from collections.abc import Callable, Iterable, Iterator
from typing import TypeVar

State = TypeVar("State")
Page = TypeVar("Page")
Item = TypeVar("Item")


def iter_pages(
    *,
    initial: State,
    fetch_page: Callable[[State], Page],
    next_state: Callable[[Page, State], State | None],
    max_pages: int = 100,
) -> Iterator[Page]:
    if isinstance(max_pages, bool) or not isinstance(max_pages, int) or max_pages < 1:
        raise ValueError("max_pages must be a positive integer")
    state = initial
    for _ in range(max_pages):
        page = fetch_page(state)
        yield page
        following = next_state(page, state)
        if following is None:
            return
        state = following


def collect_pages(
    *,
    initial: State,
    fetch_page: Callable[[State], Page],
    next_state: Callable[[Page, State], State | None],
    items: Callable[[Page], Iterable[Item]],
    max_pages: int = 100,
) -> list[Item]:
    result: list[Item] = []
    for page in iter_pages(
        initial=initial,
        fetch_page=fetch_page,
        next_state=next_state,
        max_pages=max_pages,
    ):
        result.extend(items(page))
    return result
