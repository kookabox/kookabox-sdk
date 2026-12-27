from __future__ import annotations

import time
from typing import Any, List
from urllib.parse import quote

from ._errors import KookaBoxError
from ._http import Http
from ._types import SnapshotData, fill


class SnapshotBase(SnapshotData):
    """What `Snapshot` and `AsyncSnapshot` have in common: everything that needs no call."""

    def __init__(self, data: dict[str, Any]) -> None:
        fill(self, SnapshotData, data)
        self._path = "/v1/snapshots/" + quote(self.id, safe="")

    def __repr__(self) -> str:
        return f"<{type(self).__name__} {self.id} {self.name!r} {self.status}>"

    def _ready_wait(self, end: float, timeout_seconds: float) -> float:
        """How many seconds until the next look. 0 when it is ready."""
        if self.status == "saving":
            left = end - time.monotonic()
            if left <= 0:
                raise KookaBoxError("timeout", f"The snapshot wasn't ready within {timeout_seconds:g} seconds. It is still being saved.")
            return min(1, left)
        if self.status == "failed":
            raise KookaBoxError("snapshot_failed", self.error or "The snapshot couldn't be saved.")
        return 0


class Snapshot(SnapshotBase):
    """A saved box, with its details as they were at the last call. Use `box.save_snapshot()` or `kooka.snapshots` to get one."""

    def __init__(self, http: Http, data: dict[str, Any]) -> None:
        super().__init__(data)
        self._http = http

    def refresh(self) -> Snapshot:
        """Reads the snapshot's details again."""
        fill(self, SnapshotData, self._http.json("GET", self._path, timeout=60))
        return self

    def wait(self, *, timeout_seconds: float = 900) -> Snapshot:
        """Waits until a box can start from it. Raises `snapshot_failed` when it couldn't be saved."""
        end = time.monotonic() + timeout_seconds
        while wait := self._ready_wait(end, timeout_seconds):
            time.sleep(wait)
            self.refresh()
        return self

    def delete(self) -> None:
        """Deletes it for good. This doesn't work while there are boxes that were made from it: delete those first."""
        self._http.json("DELETE", self._path, timeout=120)


class Snapshots:
    """Make one with `box.save_snapshot()`."""

    def __init__(self, http: Http) -> None:
        self._http = http

    def get(self, id: str) -> Snapshot:
        return Snapshot(self._http, self._http.json("GET", "/v1/snapshots/" + quote(id, safe=""), timeout=60))

    def list(self) -> List[Snapshot]:
        return [Snapshot(self._http, snapshot) for snapshot in self._http.json("GET", "/v1/snapshots", timeout=60)["data"]]
