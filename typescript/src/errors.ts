/** Everything that goes wrong with a call. A command that fails in a box isn't an error: look at its `exitCode`. */
export class KookaBoxError extends Error {
  override name = "KookaBoxError";
  /**
   * What went wrong, for your program: the API's code, such as `not_found` or `account_limit`
   * (https://docs.kookabox.dev/good-to-know/errors), or `connection_failed`, `timeout`, `packages_failed` or `invalid_options` from this SDK.
   */
  readonly code: string;
  /** The HTTP status. Missing when the API didn't answer. */
  readonly status: number | undefined;

  constructor(code: string, message: string, status?: number, options?: { cause?: unknown }) {
    super(message, options);
    this.code = code;
    this.status = status;
  }
}
