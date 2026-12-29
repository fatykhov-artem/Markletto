"""Bounded in-process cache for the public article representation.

Only the guest read-only HTML fragment/page is stored; owner editor HTML,
drafts, cookies, preview and private media never enter this cache. Keys include
the article version and rendering policy, so edits and policy/settings changes
produce a new entry. Old entries are removed by version invalidation and LRU
bounds. A per-key lock prevents duplicate concurrent renders.
"""

from __future__ import annotations

import threading
from collections import OrderedDict
from typing import Callable


class PublicArticleCache:
    def __init__(self, *, max_entries: int = 64, max_bytes: int = 8 * 1024 * 1024):
        self.max_entries = max_entries
        self.max_bytes = max_bytes
        self._entries: OrderedDict[tuple, tuple[str, int]] = OrderedDict()
        self._bytes = 0
        self._guard = threading.Lock()
        # Fixed striped locks avoid unbounded per-version lock growth while still
        # serializing concurrent renders of the same cache key.
        self._render_locks = tuple(threading.Lock() for _ in range(64))

    def _lock_for(self, key: tuple) -> threading.Lock:
        return self._render_locks[hash(key) % len(self._render_locks)]

    def _lookup(self, key: tuple) -> str | None:
        with self._guard:
            item = self._entries.get(key)
            if item is None:
                return None
            self._entries.move_to_end(key)
            return item[0]

    def _store(self, key: tuple, value: str) -> None:
        size = len(value.encode("utf-8"))
        if size > self.max_bytes:
            return
        with self._guard:
            old = self._entries.pop(key, None)
            if old is not None:
                self._bytes -= old[1]
            self._entries[key] = (value, size)
            self._bytes += size
            while len(self._entries) > self.max_entries or self._bytes > self.max_bytes:
                _, (_, removed_size) = self._entries.popitem(last=False)
                self._bytes -= removed_size

    def get_or_render(self, key: tuple, render: Callable[[], str]) -> str:
        cached = self._lookup(key)
        if cached is not None:
            return cached
        lock = self._lock_for(key)
        with lock:
            cached = self._lookup(key)
            if cached is not None:
                return cached
            value = render()
            self._store(key, value)
            return value

    def invalidate(self, public_id: object) -> None:
        marker = str(public_id)
        with self._guard:
            for key in [key for key in self._entries if key and str(key[0]) == marker]:
                _, size = self._entries.pop(key)
                self._bytes -= size

    def clear(self) -> None:
        with self._guard:
            self._entries.clear()
            self._bytes = 0

    def __len__(self) -> int:
        with self._guard:
            return len(self._entries)
