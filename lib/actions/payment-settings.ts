"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { requireSuperAdmin } from "@/lib/auth";
import { UPI_ID_PATTERN } from "@/lib/general-registration";
import { DEFAULT_UPI_ERRORS, mapDefaultUpiError } from "@/lib/default-event-upi";
import type { GrActionState } from "@/lib/actions/general-registration";

/**
 * Sets the site-default event UPI (D-035). Super admins only: the app gate
 * (requireSuperAdmin) runs first and the database re-checks is_super_admin()
 * inside admin_set_default_event_upi (0043). The submitted value is never
 * logged or echoed back.
 */
export async function saveDefaultEventUpi(_prev: GrActionState, formData: FormData): Promise<GrActionState> {
  await requireSuperAdmin();
  const upi = String(formData.get("default_upi_id") ?? "").trim();
  if (!UPI_ID_PATTERN.test(upi)) return { ok: false, error: DEFAULT_UPI_ERRORS.INVALID_UPI_ID };

  const supabase = await createClient();
  const { error } = await supabase.rpc("admin_set_default_event_upi", { p_upi_id: upi });
  if (error) {
    console.error("admin_set_default_event_upi failed:", { code: error.code ?? "UNKNOWN" });
    return { ok: false, error: mapDefaultUpiError(error.message) };
  }
  revalidatePath("/admin/general-registration");
  return { ok: true, message: "Site default event UPI saved." };
}
