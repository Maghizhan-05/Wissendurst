/**
 * Site-default event UPI control (D-035) — shared by server and client code.
 * Only super admins (profiles.is_super_admin) may change the default; every
 * other admin who can open General Registration sees it read-only.
 */

export const DEFAULT_UPI_READ_ONLY_COPY = "Only a super admin can change this";

/** Admin-facing messages for admin_set_default_event_upi errors. */
export const DEFAULT_UPI_ERRORS: Record<string, string> = {
  INVALID_UPI_ID: "Enter a valid UPI ID exactly as your UPI app shows it.",
  FORBIDDEN: "Only a super admin can change the site default event UPI.",
  DEFAULT_UPI_MATCHES_GENERAL_REGISTRATION_UPI:
    "The site default can't be General Registration's dedicated UPI ID. Use a different account.",
};

const GENERIC_ERROR = "Could not save the site default event UPI. Please try again.";

/** Maps an RPC error to safe copy; unknown database text is never shown. */
export function mapDefaultUpiError(message: string | undefined): string {
  if (message) {
    for (const key of Object.keys(DEFAULT_UPI_ERRORS)) if (message.includes(key)) return DEFAULT_UPI_ERRORS[key];
  }
  return GENERIC_ERROR;
}

/**
 * View model for the control. `value` is the stored database setting only
 * (null when not configured) — never the environment fallback.
 */
export function defaultUpiControl({
  isSuper,
  stored,
}: {
  isSuper: boolean;
  stored: string | null;
}): { editable: boolean; value: string | null } {
  return { editable: isSuper === true, value: stored?.trim() || null };
}
