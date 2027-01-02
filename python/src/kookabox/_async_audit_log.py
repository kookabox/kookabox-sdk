from __future__ import annotations

from datetime import datetime
from typing import List

from ._audit_log import PAGE, query
from ._http import AsyncHttp
from ._types import AuditEntry, AuditWay, read


class AsyncAuditLog:
    """Who did what in your account, and when."""

    def __init__(self, http: AsyncHttp) -> None:
        self._http = http

    async def list(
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
            page = await self._http.json("GET", "/v1/audit-log", params={**params, "starting_after": starting_after, "limit": str(min(PAGE, limit - len(entries)))}, timeout=60)
            entries += [read(AuditEntry, entry) for entry in page["data"]]
            if not page["has_more"] or not page["data"] or len(entries) >= limit:
                return entries
            starting_after = entries[-1].id
