import { SandboxError, type ErrorCode } from "@opencoredev/sandbox-sdk/provider";
import { KookaBoxError } from "kookabox";

type Known = { code: ErrorCode; retryable?: boolean; hint?: string };

/** KookaBox's codes: https://docs.kookabox.dev/good-to-know/errors */
const codes: Record<string, Known> = {
  not_found: { code: "not_found" },
  unauthorized: { code: "auth" },
  account_blocked: { code: "auth", hint: "Email abuse@kookabox.dev." },
  box_blocked: { code: "provider", hint: "KookaBox stopped this box because of misuse. Email abuse@kookabox.dev." },
  account_limit: { code: "quota", hint: "Destroy or pause a sandbox, or use a smaller one. Limits: https://docs.kookabox.dev/good-to-know/limits" },
  top_up_required: { code: "quota" },
  insufficient_balance: { code: "quota" },
  spend_limit_reached: { code: "quota" },
  machine_full: { code: "quota", retryable: true },
  rate_limited: { code: "quota", retryable: true },
  too_many_commands: { code: "quota", retryable: true },
  too_many_uploads: { code: "quota", retryable: true },
  invalid_request: { code: "invalid_argument" },
  invalid_options: { code: "invalid_argument" },
  payload_too_large: { code: "invalid_argument", hint: "A file can have up to 100 MB." },
  box_not_running: { code: "unavailable", hint: "Call box.resume() first." },
  box_waiting_for_secrets: { code: "unavailable", retryable: true },
  internal_error: { code: "unavailable", retryable: true },
  upstream_error: { code: "unavailable", retryable: true },
  sandbox_service_unavailable: { code: "unavailable", retryable: true },
  isolation_unavailable: { code: "unavailable", retryable: true },
  uploads_unavailable: { code: "unavailable", retryable: true },
  auth_unavailable: { code: "unavailable", retryable: true },
  secrets_unavailable: { code: "unavailable" },
  timeout: { code: "timeout", retryable: true },
};

export function fail(message: string, code: ErrorCode, more: { sandboxId?: string; hint?: string; retryable?: boolean } = {}): SandboxError {
  return new SandboxError(`KookaBox: ${message}`, { ...more, code, provider: "kookabox" });
}

/**
 * Any failure as a SandboxError, without the original, which could hold request data. `changes` is for calls that change something: when their
 * answer is lost, they may have worked.
 */
export function translate(error: unknown, doing: string, { sandboxId, changes = false }: { sandboxId?: string; changes?: boolean } = {}): SandboxError {
  if (error instanceof SandboxError) return error;
  if (!(error instanceof KookaBoxError)) return fail(`${doing} failed: ${error instanceof Error ? error.message : "unknown error"}`, "provider", { sandboxId });
  if (changes && (error.code === "connection_failed" || error.code === "timeout")) return fail(`${doing}: the answer was lost`, "outcome_unknown", { sandboxId });
  if (error.code === "connection_failed") return fail(`${doing}: ${error.message}`, "unavailable", { sandboxId, retryable: true });
  const known = codes[error.code] ?? { code: "provider" };
  return fail(`${doing}: ${error.message}`, known.code, { sandboxId, retryable: known.retryable, hint: known.hint });
}
