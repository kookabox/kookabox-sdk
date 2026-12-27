from __future__ import annotations


class KookaBoxError(Exception):
    """Everything that goes wrong with a call. A command that fails in a box isn't an error: look at its `exit_code`."""

    code: str
    """What went wrong, for your program: the API's code, such as `not_found` or `account_limit`
    (https://docs.kookabox.dev/good-to-know/errors), or `connection_failed`, `timeout`, `packages_failed` or `invalid_options` from this SDK."""
    status: int | None
    """The HTTP status. None when the API didn't answer."""
    message: str

    def __init__(self, code: str, message: str, status: int | None = None) -> None:
        super().__init__(code, message, status)
        self.code = code
        self.message = message
        self.status = status

    def __str__(self) -> str:
        return f"{self.message} ({self.code})"
