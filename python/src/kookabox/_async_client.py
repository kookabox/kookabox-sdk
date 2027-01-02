from __future__ import annotations

from types import TracebackType
from typing import List
from urllib.parse import quote
from uuid import uuid4

import httpx

from ._async_audit_log import AsyncAuditLog
from ._async_box import AsyncBox
from ._async_snapshots import AsyncSnapshots
from ._client import create_body, key_and_address
from ._http import AsyncHttp
from ._types import Balance, Image, Isolation, NetworkToSet, OnTimeout, PackagesToInstall, RepoToDownload, read


class AsyncKookaBox:
    """The KookaBox API for async code: the same as `KookaBox`, with `await` before each call.

    api_key: default: the environment variable `KOOKABOX_API_KEY`.
    base_url: default: `KOOKABOX_API_URL`, or else `https://api.kookabox.dev`.
    http_client: your own `httpx.AsyncClient`, for a proxy or for tests. You close it yourself.
    """

    def __init__(self, api_key: str | None = None, *, base_url: str | None = None, http_client: httpx.AsyncClient | None = None) -> None:
        self._http = AsyncHttp(*key_and_address(api_key, base_url), http_client)
        self.audit_log = AsyncAuditLog(self._http)
        self.boxes = AsyncBoxes(self._http)
        self.images = AsyncImages(self._http)
        self.snapshots = AsyncSnapshots(self._http)

    async def balance(self) -> Balance:
        return read(Balance, await self._http.json("GET", "/v1/balance", timeout=60))

    async def close(self) -> None:
        """Closes the connections. `async with AsyncKookaBox() as kooka:` does it for you. Your boxes keep running."""
        await self._http.close()

    async def __aenter__(self) -> AsyncKookaBox:
        return self

    async def __aexit__(self, kind: type[BaseException] | None, error: BaseException | None, trace: TracebackType | None) -> None:
        await self.close()


class AsyncBoxes:
    def __init__(self, http: AsyncHttp) -> None:
        self._http = http

    async def create(
        self,
        *,
        name: str | None = None,
        metadata: dict[str, str] | None = None,
        image: str | None = None,
        isolation: Isolation | None = None,
        snapshot: str | None = None,
        packages: PackagesToInstall | None = None,
        repo: RepoToDownload | None = None,
        cpu: float | None = None,
        memory_mb: int | None = None,
        disk_mb: int | None = None,
        timeout_seconds: int | None = None,
        on_timeout: OnTimeout | None = None,
        delete_after_stopped_seconds: int | None = None,
        sleep_after_seconds: int | None = None,
        start_command: str | None = None,
        wake_on_visit: bool | None = None,
        private_previews: bool | None = None,
        network: NetworkToSet | None = None,
        secrets: dict[str, str] | None = None,
        protected_sites: dict[str, List[str]] | None = None,
        spend_limit: float | None = None,
        idempotency_key: str | None = None,
    ) -> AsyncBox:
        """Makes a box and starts it. When the connection is lost, it asks again by itself, and never makes a second box.

        name: a name for you to recognise the box by.
        metadata: your own labels.
        image: what the box starts from, such as `browser`. Default: `base`.
        isolation: the kind of box, which can't change later. `gvisor`, the default, is a Light box and starts fastest. `microvm` is a Full Linux box
            with a kernel of its own, where `sudo`, `apt` and Docker work. Leave it out with `snapshot`: its boxes are of the kind it was saved from.
        snapshot: the id of a snapshot to start from, instead of an image. The box also gets the start command, sleep setting and limit on connections
            that were saved, unless you give others: `start_command=""` and `sleep_after_seconds=0` are for none. Secrets aren't in it: give them again.
        packages: `{"npm": [...], "pip": [...]}`, installed in the background once the box runs: see `box.wait_for_packages()`.
        repo: a public GitHub repo to download into `/workspace`, as `{"name": "owner/name"}`, in the background: see `box.wait_for_repo()`.
            `branch` is a branch or tag. Not with `snapshot`.
        cpu: vCPUs.
        timeout_seconds: end the box after this long, whatever it is doing.
        on_timeout: what happens then. `stop` keeps the files. Default: `stop`.
        delete_after_stopped_seconds: delete the box and its files for good once it has been stopped for this long, from 3600. Starting it
            cancels that. Without it, a stopped box stays.
        sleep_after_seconds: put the box to sleep after this long without use, from 60, or from 300 with `wake_on_visit`. Its files are
            kept, and usually its programs. A program that only waits doesn't count as use. `0` is never. Without it, most new boxes sleep
            after 900, but not on a monthly plan.
        start_command: runs each time the box starts, such as `npm start`.
        wake_on_visit: let visitors of a preview link wake the box with a Start button. Needs `sleep_after_seconds` and `start_command`.
        private_previews: make the preview links private from the start: only people with the full link from `box.preview_url()` can open them.
        network: limit which websites the box can reach, from the start: `{"mode": "list", "allow": [...]}`. With `packages`, add `packages` to the list. See `box.set_network()`.
        secrets: environment variables for the programs in the box, such as API keys. We store them encrypted.
        protected_sites: protects some of the secrets: the sites each may go to, such as `{"OPENAI_API_KEY": ["api.openai.com"]}`. Programs in the
            box get a stand-in, and the real value is put in on the way to those sites.
        spend_limit: the most this box may cost in its whole life, in Australian dollars.
        idempotency_key: a text of your own, for when your whole program may start again. The same text with the same options gives back the
            first box for 24 hours. Use a new one for each box.
        """
        body = create_body(
            name=name, metadata=metadata, image=image, isolation=isolation, snapshot=snapshot, packages=packages, repo=repo, cpu=cpu, memory_mb=memory_mb, disk_mb=disk_mb, timeout_seconds=timeout_seconds,
            on_timeout=on_timeout, delete_after_stopped_seconds=delete_after_stopped_seconds, sleep_after_seconds=sleep_after_seconds, start_command=start_command, wake_on_visit=wake_on_visit,
            private_previews=private_previews, network=network, secrets=secrets, protected_sites=protected_sites, spend_limit=spend_limit,
        )
        return AsyncBox(self._http, await self._http.json("POST", "/v1/boxes", body=body, timeout=180, once=idempotency_key or str(uuid4())))

    async def get(self, id: str) -> AsyncBox:
        return AsyncBox(self._http, await self._http.json("GET", "/v1/boxes/" + quote(id, safe=""), timeout=60))

    async def list(self) -> List[AsyncBox]:
        return [AsyncBox(self._http, box) for box in (await self._http.json("GET", "/v1/boxes", timeout=60))["data"]]


class AsyncImages:
    def __init__(self, http: AsyncHttp) -> None:
        self._http = http

    async def get(self, name: str) -> Image:
        return read(Image, await self._http.json("GET", "/v1/images/" + quote(name, safe=""), timeout=60))

    async def list(self) -> List[Image]:
        return [read(Image, image) for image in (await self._http.json("GET", "/v1/images", timeout=60))["data"]]
