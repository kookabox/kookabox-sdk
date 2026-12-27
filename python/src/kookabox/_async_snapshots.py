from __future__ import annotations

import asyncio
import time
from typing import Any, List
from urllib.parse import quote

from ._http import AsyncHttp
from ._snapshots import SnapshotBase
from ._types import SnapshotData, fill


class AsyncSnapshot(SnapshotBase):
    """A saved box, with its details as they were at the last call. Use `box.save_snapshot()` or `kooka.snapshots` to get one."""

    def __init__(self, http: AsyncHttp, data: dict[str, Any]) -> None:
        super().__init__(data)
        self._http = http

    async def refresh(self) -> AsyncSnapshot:
        """Reads the snapshot's details again."""
        fill(self, SnapshotData, await self._http.json("GET", self._path, timeout=60))
        return self

    async def wait(self, *, timeout_seconds: float = 900) -> AsyncSnapshot:
        """Waits until a box can start from it. Raises `snapshot_failed` when it couldn't be saved."""
        end = time.monotonic() + timeout_seconds
        while wait := self._ready_wait(end, timeout_seconds):
            await asyncio.sleep(wait)
            await self.refresh()
        return self

    async def delete(self) -> None:
        """Deletes it for good. This doesn't work while there are boxes that were made from it: delete those first."""
        await self._http.json("DELETE", self._path, timeout=120)


class AsyncSnapshots:
    """Make one with `box.save_snapshot()`."""

    def __init__(self, http: AsyncHttp) -> None:
        self._http = http

    async def get(self, id: str) -> AsyncSnapshot:
        return AsyncSnapshot(self._http, await self._http.json("GET", "/v1/snapshots/" + quote(id, safe=""), timeout=60))

    async def list(self) -> List[AsyncSnapshot]:
        return [AsyncSnapshot(self._http, snapshot) for snapshot in (await self._http.json("GET", "/v1/snapshots", timeout=60))["data"]]
