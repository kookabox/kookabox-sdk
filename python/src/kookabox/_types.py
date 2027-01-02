"""The API's shapes. A test compares them with openapi.json, so a change in the API can't be missed here."""

from __future__ import annotations

import dataclasses
import types
import typing
from dataclasses import dataclass
from typing import Any, Literal, TypedDict, TypeVar

BoxStatus = Literal["running", "paused", "sleeping", "stopped", "blocked", "unreachable"]
OnTimeout = Literal["stop", "delete"]
StoppedFor = Literal["memory", "balance", "spend_limit"]
NetworkMode = Literal["open", "list", "none"]
Isolation = Literal["gvisor", "microvm"]
AuditWay = Literal["dashboard", "api_key", "agent", "visitor", "kookabox"]


class PackagesToInstall(TypedDict, total=False):
    npm: list[str]
    pip: list[str]


@dataclass(frozen=True)
class Resources:
    cpu: float
    memory_mb: int
    disk_mb: int | None


@dataclass(frozen=True)
class Packages:
    npm: list[str]
    pip: list[str]
    status: Literal["installing", "installed", "failed"]
    error: str | None


class _RepoName(TypedDict):
    name: str


class RepoToDownload(_RepoName, total=False):
    branch: str


@dataclass(frozen=True)
class Repo:
    name: str
    branch: str | None
    status: Literal["downloading", "ready", "failed"]
    error: str | None


@dataclass(frozen=True)
class StartCommand:
    command: str
    status: Literal["waiting", "running", "finished", "failed"] | None
    exit_code: int | None
    error: str | None


class _Mode(TypedDict):
    mode: NetworkMode


class NetworkToSet(_Mode, total=False):
    allow: list[str]


@dataclass(frozen=True)
class BoxNetwork:
    mode: NetworkMode
    allow: list[str]
    """Empty, unless the mode is `list`."""


@dataclass(frozen=True)
class RefusedWebsite:
    name: str
    at: int


@dataclass(frozen=True)
class NetworkDetails:
    mode: NetworkMode
    allow: list[str]
    refused: list[RefusedWebsite]
    """The last 20 websites that the box asked for and couldn't reach, the newest first."""


@dataclass(frozen=True)
class SnapshotPackages:
    npm: list[str]
    pip: list[str]


@dataclass(frozen=True)
class Creator:
    """Someone in your team."""

    id: str
    name: str | None
    self: bool
    """Whether it was you: whoever made this API key."""
    left: bool
    """Whether they have left the team since."""


class SnapshotData:
    """A snapshot's details as they were at the last call. `refresh()` reads them again."""

    id: str
    name: str | None
    status: Literal["saving", "ready", "failed"]
    """A box can start from it once it is `ready`."""
    error: str | None
    """Why it failed."""
    size_mb: int
    """Everything in it that isn't in our image. It counts towards your account's disk."""
    box_id: str
    """The box it was made from. That box may be gone by now."""
    image: str
    image_version: str | None
    isolation: Isolation
    """New boxes from it are of this kind."""
    start_command: str | None
    sleep_after_seconds: int | None
    wake_on_visit: bool
    network: BoxNetwork
    packages: SnapshotPackages
    """The packages from `create()` that are installed in it."""
    secret_names: list[str]
    """The secrets that the box had. Only their names: a new box needs the values again."""
    created_at: int
    created_by: Creator | None
    """Who made the snapshot. Only in a team, and only for its admins. None otherwise."""


class BoxData:
    """A box's details as they were at the last call. `refresh()` reads them again."""

    id: str
    status: BoxStatus
    """`stopped` ends programs and keeps the files. `paused` and `sleeping` usually keep the programs too: see `programs_saved`."""
    name: str | None
    metadata: dict[str, str]
    resources: Resources
    image: str
    image_version: str | None
    isolation: Isolation
    """The kind of box: `gvisor` is a Light box, `microvm` a Full Linux box with a kernel of its own."""
    snapshot_id: str | None
    """The snapshot it was made from."""
    packages: Packages | None
    repo: Repo | None
    """The GitHub repo from `create()`. The box works while it is still `downloading`."""
    created_at: int
    """In Unix seconds, like every time here."""
    timeout_seconds: int | None
    on_timeout: OnTimeout | None
    expires_at: int | None
    delete_after_stopped_seconds: int | None
    """It is deleted this long after a stop. None: a stopped box stays."""
    deletes_at: int | None
    """When it will be deleted, unless it is started before. None while it isn't stopped."""
    sleep_after_seconds: int | None
    slept_at: int | None
    wake_on_visit: bool
    programs_saved: bool
    """True while the box is paused or asleep and its programs are saved. They go on where they were, and until then only disk costs.
    False on a paused box: its server had no room for them, so it costs like a running one. On a sleeping box: they have ended."""
    start_command: StartCommand | None
    stopped_for: StoppedFor | None
    """Why we stopped the box, until it starts again. `memory`: the box used all its memory, or its server
    ran out of memory while the box used more than its reserved part.
    `balance`: your balance is used up. `spend_limit`: the box has cost as much as it may. None otherwise."""
    price_per_hour: float | None
    """In Australian dollars, like every amount here. None while boxes are free."""
    cost_so_far: float | None
    spend_limit: float | None
    preview_url_template: str
    private_previews: bool
    """Whether only people with the full link can open the box's preview links."""
    preview_key: str | None
    """The secret in a private link. Treat it like a password. None when anyone with a link can open it."""
    network: BoxNetwork | None
    """Which websites the box can reach. None while we can't reach its server."""
    created_by: Creator | None
    """Who made the box. Only in a team, and only for its admins. None otherwise."""
    warnings: list[str] | None
    """Set when part of a request couldn't be applied."""


@dataclass(frozen=True)
class CommandResult:
    exit_code: int
    """`0` usually means that it worked."""
    stdout: str
    stderr: str
    timed_out: bool
    """It ran past `timeout_seconds` and was stopped."""
    truncated: bool | None = None
    """There was more output than fits in one answer, and the rest was dropped."""


class ProgramData:
    """A program's details as they were at the last call. `refresh()` reads them again."""

    id: str
    command: str
    """We keep it and show it, so never put keys in it."""
    cwd: str
    user: Literal["sandbox", "root"]
    stdin: bool
    """Whether it takes input."""
    timeout_seconds: int | None
    pid: int | None
    """Its process number in the box."""
    status: Literal["running", "ended"]
    exit_code: int | None
    """None while it runs, and when its box ended it."""
    ended_by: Literal["itself", "stop", "time_limit", "box"] | None
    """`box`: the box stopped or went down."""
    started_at: int
    ended_at: int | None


@dataclass(frozen=True)
class ProgramOutput:
    """A piece of a program's output."""

    stream: Literal["stdout", "stderr"]
    text: str
    data: bytes
    """The same, exactly as the program wrote it."""
    cursor: str
    """Where the next piece begins, for `output(cursor=...)`."""
    skipped: int = 0
    """So many bytes before this piece are gone, because the program wrote faster than you read, or long ago."""


@dataclass(frozen=True)
class UploadedFile:
    path: str
    size: int
    entries: int | None = None
    """Only for a tar archive: how many entries were unpacked."""


@dataclass(frozen=True)
class SecretInfo:
    name: str
    updated_at: int
    protected_sites: list[str] = dataclasses.field(default_factory=list)
    """The sites a protected secret may go to. Empty: a normal secret, which programs in the box can read."""


@dataclass(frozen=True)
class Tool:
    name: str
    version: str


@dataclass(frozen=True)
class ImageVersion:
    version: str
    status: Literal["available", "retired", "blocked"]
    notes: str


@dataclass(frozen=True)
class Image:
    name: str
    title: str
    description: str
    publisher: str
    version: str
    size_mb: int
    tools: list[Tool]
    versions: list[ImageVersion]


@dataclass(frozen=True)
class Balance:
    """All amounts are None while boxes are free."""

    currency: Literal["aud"]
    total: float | None
    """`trial`, `plan` and `paid` together, used in that order."""
    trial: float | None
    plan: float | None
    """What is left of this month's credit from a monthly plan."""
    paid: float | None


@dataclass(frozen=True)
class AuditKey:
    id: str
    name: str | None


@dataclass(frozen=True)
class AuditBox:
    id: str
    name: str | None
    """Its name at that time."""


@dataclass(frozen=True)
class AuditBy:
    type: AuditWay
    """`agent`: through the MCP server. `visitor`: someone who opened a preview link. `kookabox`: by us."""
    person: Creator | None
    """For an API key, the person who made it."""
    api_key: AuditKey | None
    app: str | None
    """The AI app, by the name it gives itself. Anyone can choose that name."""


@dataclass(frozen=True)
class AuditEntry:
    """One thing that someone did."""

    id: str
    created_at: int
    action: str
    """What was done, such as `box.deleted`, `command.run` or `secret.set`. New ones are added over time."""
    by: AuditBy
    box: AuditBox | None
    details: dict[str, Any]
    """More about it, depending on the action. A changed setting has `from` and `to`."""
    command: str | None
    """The command, if your account records commands: at most 2,000 characters, without the secrets we found in it."""
    path: str | None
    """The path of a written file, if your account records commands."""
    status: Literal["started", "done", "failed"]
    """`started`: a command that still runs, or whose end we didn't see."""
    exit_code: int | None
    error: str | None
    """Why a command failed without a result, such as `timed_out`."""
    seconds: float | None
    """How long a command took."""
    request_id: str | None


T = TypeVar("T")
_hints: dict[type, dict[str, Any]] = {}


def hints(cls: type) -> dict[str, Any]:
    if cls not in _hints:
        _hints[cls] = typing.get_type_hints(cls)
    return _hints[cls]


def read(cls: type[T], value: dict[str, Any]) -> T:
    """An API answer as one of the classes above. Fields that this version doesn't know are left out."""
    own = {f.name for f in dataclasses.fields(cls) if f.default_factory is not dataclasses.MISSING}  # type: ignore[arg-type]
    return cls(**{name: _read(hint, value.get(name)) for name, hint in hints(cls).items() if name in value or name not in own})


def _read(hint: Any, value: Any) -> Any:
    if value is None:
        return None
    origin = typing.get_origin(hint)
    if origin in (typing.Union, types.UnionType):
        return _read(next(a for a in typing.get_args(hint) if a is not type(None)), value)
    if origin is list:
        return [_read(typing.get_args(hint)[0], item) for item in value]
    if dataclasses.is_dataclass(hint) and isinstance(hint, type):
        return read(hint, value)
    return value


def fill(thing: T, cls: type[T], value: dict[str, Any]) -> None:
    for name, hint in hints(cls).items():
        setattr(thing, name, _read(hint, value.get(name)))
