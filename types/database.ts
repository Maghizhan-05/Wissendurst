/**
 * Hand-authored database types mirroring the Postgres schema in
 * supabase/migrations. Kept in sync manually (this project does not run
 * `supabase gen types`). Money is stored as INTEGER PAISE everywhere.
 */
import type { EventCoordinator } from "@/lib/events/coordinators";
import type {
  AdminScope,
  ApprovalStatus,
  EventPermission,
  EventCategory,
  PaymentStatus,
  RegistrationStatus,
  UserRole,
} from "@/lib/constants";

export interface ProfileRow {
  id: string; // = auth.users.id
  participant_id: string | null; // null until an admin approves the signup
  full_name: string;
  email: string;
  phone: string | null;
  college: string | null;
  course: string | null;
  year: string | null;
  profile_photo: string | null;
  role: UserRole;
  approval_status: ApprovalStatus;
  id_card_path: string | null;
  approved_by: string | null;
  approved_at: string | null;
  is_super_admin: boolean;
  admin_scopes: AdminScope[];
  created_at: string;
  updated_at: string;
}

/** event_categories (0027). Writes only via the admin_*_event_category RPCs. */
export interface EventCategoryRow {
  id: string;
  slug: string; // immutable URL contract; events.category references it
  label: string;
  position: number;
  icon_key: string; // allowlist: CATEGORY_ICON_KEYS
  color_key: string; // allowlist: CATEGORY_COLOR_KEYS
  archived_at: string | null;
  archived_by: string | null;
  created_at: string;
  created_by: string | null;
  updated_at: string;
  updated_by: string | null;
}

export interface EventRow {
  id: string;
  parent_event_id: string | null; // null = top-level event; set = sub-event
  slug: string;
  title: string;
  short_description: string;
  description: string;
  category: EventCategory; // event_categories.slug (FK, immutable; 0027)
  hero_image: string | null;
  thumbnail_image: string | null;
  rules: string[]; // jsonb array of rule paragraphs (D-022; may contain \n)
  /** Public coordinator contact boxes (0035; validated jsonb, max 10). */
  coordinators: EventCoordinator[];
  eligibility: string | null;
  registration_fee: number; // paise
  venue: string | null;
  event_date: string | null; // date (YYYY-MM-DD)
  start_time: string | null; // time
  end_time: string | null; // time
  max_participants: number | null; // null = unlimited
  registration_open: boolean;
  featured: boolean;
  is_live: boolean; // false = "Coming soon" (locked), no registration
  /** Held online (0040): team heads may add teammates without an account. */
  is_online: boolean;
  upi_id: string | null; // per-event UPI; resolved leaf-first up the tree
  /** @deprecated Retired by 0019 (directed Event Offers); kept, never used. */
  discount_enabled: boolean;
  /** @deprecated Retired by 0019 (directed Event Offers); kept, never used. */
  discount_amount: number;
  team_enabled: boolean; // registration happens as a team
  team_min: number; // smallest team size (head included)
  team_max: number; // largest team size (head included)
  /** @deprecated Retired by 0030 (per-size prices: event_team_price_tiers); kept, never used. */
  team_fee: number;
  archived_at: string | null; // set = archived: hidden publicly, no registration
  archived_by: string | null; // admin who archived it
  /** Included in General Registration (0023); set only via the admin RPC. */
  general_registration_covered: boolean;
  created_at: string;
  updated_at: string;
}

/**
 * Current ban of an account (0035). Exists only while banned; written only by
 * super_set_user_ban. Readable by the account itself and Users-scope admins.
 */
export interface ProfileBanRow {
  profile_id: string;
  banned_at: string;
  banned_by: string | null;
  reason: string;
}

/** Append-only ban/unban history (0035). */
export interface ProfileBanEventRow {
  id: number;
  profile_id: string;
  action: "ban" | "unban";
  actor: string | null;
  reason: string;
  created_at: string;
}

/**
 * Per-event administrator assignment (0034). Additive to global admin scopes;
 * readable by its own account and the super admin; written only via
 * super_set_event_admin.
 */
export interface EventAdminAssignmentRow {
  event_id: string;
  profile_id: string;
  permissions: EventPermission[];
  assigned_by: string | null;
  created_at: string;
  updated_at: string;
}

/** One price per team size (0030): sizes 1..team_max of a team event. */
export interface EventTeamPriceTierRow {
  event_id: string;
  team_size: number;
  fee: number; // paise
}

export interface TeamRow {
  id: string;
  event_id: string;
  head_profile_id: string;
  /** Team name (1–60 chars); null for solo registrations and pre-0030 teams. */
  name: string | null;
  /** Team registration code W27/T/0001 (0032); set once the team has 2+ members. */
  code: string | null;
  created_at: string;
}

export interface RegistrationRow {
  id: string;
  profile_id: string;
  event_id: string;
  registration_status: RegistrationStatus;
  payment_status: PaymentStatus;
  transaction_id: string | null;
  duplicate_of: string | null; // registration id that first used this txn
  payment_screenshot: string | null; // storage path
  ocr_raw_text: string | null;
  ocr_confidence: number | null;
  amount: number; // paise
  team_id: string | null; // set when this registration is part of a team
  is_team_head: boolean; // the member who registered & pays for the team
  hold_expires_at: string | null; // seat hold deadline for unpaid/screenshot-only intents
  list_price: number | null; // paise; event price when the intent was created (null = legacy)
  offer_discount: number; // paise; Event Offer discount frozen on the intent
  offer_source_event_id: string | null; // event whose verified payment unlocked the offer
  registered_at: string;
  verified_at: string | null;
  verified_by: string | null;
  updated_at: string;
}

/** Directed Event Offer: a verified payment for `source` discounts `target`. */
export interface EventOfferRow {
  id: string;
  source_event_id: string;
  target_event_id: string;
  discount_amount: number; // paise
  enabled: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

/** General Registration settings singleton (0023). Fee in paise. */
export interface GeneralRegistrationSettingsRow {
  id: 1;
  enabled: boolean;
  fee: number;
  upi_id: string | null; // dedicated; never falls back to an event/default UPI
  payee_name: string;
  description: string;
  instructions: string;
  updated_at: string;
  updated_by: string | null;
}

/** A participant's General Registration payment (0023). Terms frozen at creation. */
export interface GeneralRegistrationRow {
  id: string;
  profile_id: string;
  status: PaymentStatus;
  amount: number; // paise, frozen
  upi_id: string; // frozen destination
  payee_name: string; // frozen payee
  transaction_id: string | null;
  payment_screenshot: string | null;
  ocr_raw_text: string | null;
  ocr_confidence: number | null;
  review_note: string | null;
  previous_participant_id: string | null; // E id released on verification
  new_participant_id: string | null; // GR id assigned on verification
  created_at: string;
  submitted_at: string | null;
  verified_at: string | null;
  verified_by: string | null;
  updated_at: string;
}

/** Append-only General Registration audit (0023). */
export interface GeneralRegistrationEventRow {
  id: number;
  general_registration_id: string;
  profile_id: string;
  actor_id: string | null;
  action: string;
  from_status: PaymentStatus | null;
  to_status: PaymentStatus | null;
  note: string | null;
  previous_participant_id: string | null;
  new_participant_id: string | null;
  created_at: string;
}

/** Participant-ID namespaces: E (standard) and GR (General Registration). */
export type ParticipantIdNamespace = "E" | "GR" | "ADMIN" | "SUPADMIN";

/** Active participant id (0021). Read-only to clients; signups admins may read. */
export interface ParticipantIdAllocationRow {
  namespace: ParticipantIdNamespace;
  number: number;
  participant_id: string; // W27/E/0001, W27/GR/0001, admin/01, supadmin/01
  profile_id: string | null; // null once the owning account was deleted
  allocated_at: string;
  allocated_by: string | null;
}

/** Append-only participant-id log (0021). */
export interface ParticipantIdHistoryRow {
  id: number;
  namespace: ParticipantIdNamespace;
  number: number;
  participant_id: string;
  profile_id: string | null;
  action: "assigned" | "released" | "backfilled";
  actor: string | null;
  reason: string | null;
  created_at: string;
}

export interface PaymentEventRow {
  id: string;
  registration_id: string;
  actor_id: string | null;
  action: string;
  from_status: PaymentStatus | null;
  to_status: PaymentStatus | null;
  note: string | null;
  created_at: string;
}

/** Joined shapes returned by queries. */
/** Embedded `team:teams!team_id(name,member_count)`; null when not on a team. */
export type EmbeddedTeam = { name: string | null; member_count: number; code: string | null } | null;

export interface RegistrationWithEvent extends RegistrationRow {
  event: EventRow;
  team?: EmbeddedTeam;
}

export interface RegistrationWithEventAndProfile extends RegistrationRow {
  event: Pick<EventRow, "id" | "slug" | "title" | "registration_fee">;
  profile: Pick<
    ProfileRow,
    "id" | "participant_id" | "full_name" | "email" | "phone"
  >;
  team?: EmbeddedTeam;
}
