type AuthErrorLike = {
  code?: unknown;
  status?: unknown;
};

type AuthFailureDiagnostic = {
  event: "teammate_auth_create";
  outcome: "failed";
  status?: number;
  code?: string;
};

export type TeammateAuthErrorClassification =
  | { exists: true }
  | { exists: false; diagnostic: AuthFailureDiagnostic };

export function classifyTeammateAuthError(error: unknown): TeammateAuthErrorClassification {
  const candidate = error && typeof error === "object" ? (error as AuthErrorLike) : {};
  if (candidate.code === "email_exists") return { exists: true };

  const diagnostic: AuthFailureDiagnostic = { event: "teammate_auth_create", outcome: "failed" };
  if (typeof candidate.status === "number" && Number.isInteger(candidate.status)) diagnostic.status = candidate.status;
  if (typeof candidate.code === "string" && /^[a-z0-9_]{1,64}$/.test(candidate.code)) diagnostic.code = candidate.code;
  return { exists: false, diagnostic };
}
