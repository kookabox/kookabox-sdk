from __future__ import annotations

import os
from types import TracebackType
from typing import Any, List
from urllib.parse import quote, urlsplit
from uuid import uuid4

import httpx

from ._audit_log import AuditLog
from ._box import Box
from ._errors import KookaBoxError
from ._http import Http
from ._snapshots import Snapshots
from ._types import Balance, Image, Isolation, NetworkToSet, OnTimeout, PackagesToInstall, RepoToDownload, read


def key_and_address(api_key: str | None, base_url: str | None) -> tuple[str, str]:
    key = (api_key if api_key is not None else os.environ.get("KOOKABOX_API_KEY", "")).strip()
    if not key:
        raise KookaBoxError("invalid_options", "No API key. Set KOOKABOX_API_KEY, or pass api_key. Keys are made at https://app.kookabox.dev/keys.")
    base = (base_url or os.environ.get("KOOKABOX_API_URL") or "https://api.kookabox.dev").rstrip("/")
    try:
        url = urlsplit(base)
        scheme, host = url.scheme, url.hostname
    except ValueError:
        scheme, host = "", None
    if not scheme or not host:
        raise KookaBoxError("invalid_options", "base_url isn't a web address.")
    if scheme != "https" and not (scheme == "http" and host in ("localhost", "127.0.0.1", "::1")):
        raise KookaBoxError("invalid_options", "base_url must start with https://, so nobody can read your API key on the way.")
    return key, base


def create_body(*, cpu: float | None, memory_mb: int | None, disk_mb: int | None, **rest: Any) -> dict[str, Any]:
    size = {k: v for k, v in {"cpu": cpu, "memory_mb": memory_mb, "disk_mb": disk_mb}.items() if v is not None}
    return {**rest, "resources": size or None}


class KookaBox:
    """The KookaBox API.

    api_key: default: the environment variable `KOOKABOX_API_KEY`.
    base_url: default: `KOOKABOX_API_URL`, or else `https://api.kookabox.dev`.
    http_client: your own `httpx.Client`, for a proxy or for tests. You close it yourself.
    """

    def __init__(self, api_key: str | None = None, *, base_url: str | None = None, http_client: httpx.Client | None = None) -> None:
        self._http = Http(*key_and_address(api_key, base_url), http_client)
        self.audit_log = AuditLog(self._http)
        self.boxes = Boxes(self._http)
        self.images = Images(self._http)
        self.snapshots = Snapshots(self._http)

    def balance(self) -> Balance:
        return read(Balance, self._http.json("GET", "/v1/balance", timeout=60))

    def close(self) -> None:
        """Closes the connections. `with KookaBox() as kooka:` does it for you. Your boxes keep running."""
        self._http.close()

    def __enter__(self) -> KookaBox:
        return self

    def __exit__(self, kind: type[BaseException] | None, error: BaseException | None, trace: TracebackType | None) -> None:
        self.close()


class Boxes:
    def __init__(self, http: Http) -> None:
        self._http = http

    def create(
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
    ) -> Box:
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
        return Box(self._http, self._http.json("POST", "/v1/boxes", body=body, timeout=180, once=idempotency_key or str(uuid4())))

    def get(self, id: str) -> Box:
        return Box(self._http, self._http.json("GET", "/v1/boxes/" + quote(id, safe=""), timeout=60))

    def list(self) -> List[Box]:
        return [Box(self._http, box) for box in self._http.json("GET", "/v1/boxes", timeout=60)["data"]]


class Images:
    def __init__(self, http: Http) -> None:
        self._http = http

    def get(self, name: str) -> Image:
        return read(Image, self._http.json("GET", "/v1/images/" + quote(name, safe=""), timeout=60))

    def list(self) -> List[Image]:
        return [read(Image, image) for image in self._http.json("GET", "/v1/images", timeout=60)["data"]]
