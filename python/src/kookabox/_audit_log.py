from __future__ import annotations

import math
from datetime import datetime
from typing import Callable, List

from ._http import Http
from ._types import AuditEntry, AuditWay, read

PAGE = 100
"""The most that one request can ask for."""


def _seconds(at: datetime | float | None, whole: Callable[[float], int]) -> str | None:
    return None if at is None else str(whole(at.timestamp() if isinstance(at, datetime) else at))


def query(box_id: str | None, about: str | None, by: str | None, person_id: str | None, api_key_id: str | None, since: datetime | float | None, until: datetime | float | None) -> dict[str, str | None]:
    return {"box_id": box_id, "about": about, "by": by, "person_id": person_id, "api_key_id": api_key_id, "from": _seconds(since, math.floor), "to": _seconds(until, math.ceil)}


class AuditLog:
    """Who did what in your account, and when."""

    def __init__(self, http: Http) -> None:
        self._http = http

    def list(
        self,
        *,
        box_id: str | None = None,
        about: str | None = None,
        by: AuditWay | None = None,
        person_id: str | None = None,
        api_key_id: str | None = None,
        since: datetime | float | None = None,
        until: datetime | float | None = None,
        limit: int = 50,
        starting_after: str | None = None,
    ) -> List[AuditEntry]:
        """The newest entries first. With a `limit` over 100 it asks several times.

        box_id: only about this box. It can be deleted already.
        about: only actions that begin with this word, such as `box`, `command`, `file`, `secret` or `api_key`.
        by: how it was done. `agent` is through the MCP server, `visitor` someone who opened a preview link, and `kookabox` by us.
        person_id: only what this person did, with their API keys too.
        since: not before this time: a `datetime`, or Unix seconds. A `datetime` without a time zone is in your computer's own.
        until: before this time.
        starting_after: the id of the last entry you have, to get older ones.
        """
        params = query(box_id, about, by, person_id, api_key_id, since, until)
        entries: List[AuditEntry] = []
        while True:
            page = self._http.json("GET", "/v1/audit-log", params={**params, "starting_after": starting_after, "limit": str(min(PAGE, limit - len(entries)))}, timeout=60)
            entries += [read(AuditEntry, entry) for entry in page["data"]]
            if not page["has_more"] or not page["data"] or len(entries) >= limit:
                return entries
            starting_after = entries[-1].id
