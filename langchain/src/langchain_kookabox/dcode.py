"""`dcode --sandbox kookabox`. Only Deep Agents Code loads this file."""

from __future__ import annotations

from typing import Any

from deepagents_code.integrations.sandbox_provider import SandboxInstallHint, SandboxNotFoundError, SandboxProvider, SandboxProviderMetadata
from kookabox import KookaBox, KookaBoxError

from ._sandbox import KookaBoxSandbox


class KookaBoxProvider(SandboxProvider):
    @property
    def metadata(self) -> SandboxProviderMetadata:
        return SandboxProviderMetadata(name="kookabox", working_dir="/workspace", install=SandboxInstallHint(kind="package", name="langchain-kookabox"))

    def get_or_create(self, *, sandbox_id: str | None = None, **kwargs: Any) -> KookaBoxSandbox:
        """kwargs: for a new box, the options of `kooka.boxes.create()`, such as `image`."""
        kooka = KookaBox()
        if sandbox_id is None:
            return KookaBoxSandbox(box=kooka.boxes.create(**kwargs))
        try:
            return KookaBoxSandbox(box=kooka.boxes.get(sandbox_id))
        except KookaBoxError as err:
            if err.code != "not_found":
                raise
            raise SandboxNotFoundError(f"There is no box {sandbox_id} in your account.") from err

    def delete(self, *, sandbox_id: str, **kwargs: Any) -> None:
        with KookaBox() as kooka:
            kooka.boxes.get(sandbox_id).delete()
