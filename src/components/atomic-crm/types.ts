import type { Identifier, RaRecord } from "ra-core";
import type { ComponentType } from "react";

import type {
  COMPANY_CREATED,
  CONTACT_CREATED,
  CONTACT_NOTE_CREATED,
  DEAL_CREATED,
  DEAL_NOTE_CREATED,
} from "./consts";

export type SignUpData = {
  email: string;
  password: string;
  first_name: string;
  last_name: string;
};

export type SalesFormData = {
  avatar?: string;
  email: string;
  password?: string;
  first_name: string;
  last_name: string;
  administrator: boolean;
  disabled: boolean;
};

export type Sale = {
  first_name: string;
  last_name: string;
  administrator: boolean;
  avatar?: RAFile;
  disabled?: boolean;
  user_id: string;

  /**
   * This is a copy of the user's email, to make it easier to handle by react admin
   * DO NOT UPDATE this field directly, it should be updated by the backend
   */
  email: string;

  /**
   * This is used by the fake rest provider to store the password
   * DO NOT USE this field in your code besides the fake rest provider
   * @deprecated
   */
  password?: string;
} & Pick<RaRecord, "id">;

export type Company = {
  name: string;
  logo: RAFile;
  sector: string;
  customer_type?: string | null;
  local_seo_relevant?: boolean | null;
  primary_geo_area?: string | null;
  primary_goal?: string | null;
  size: 1 | 10 | 50 | 250 | 500;
  linkedin_url: string;
  website: string;
  phone_number: string;
  email?: string;
  address: string;
  zipcode: string;
  city: string;
  state_abbr: string;
  sales_id?: Identifier;
  created_at: string;
  description: string;
  revenue: string;
  tax_identifier: string;
  country: string;
  context_links?: (string | { url: string; title: string; source: string })[];
  nb_contacts?: number;
  nb_deals?: number;
  // Swedish CRM fields
  org_number?: string;
  google_business_url?: string;
  has_website?: boolean;
  website_quality?: "none" | "poor" | "ok" | "good";
  source?:
    | "google_maps"
    | "import"
    | "hitta"
    | "allabolag"
    | "eniro"
    | "manual"
    | "referral"
    | "field";
  lead_status?:
    | "new"
    | "contacted"
    | "no_response"
    | "info_sent"
    | "send_info"
    | "interested"
    | "meeting_booked"
    | "proposal_sent"
    | "closed_won"
    | "closed_lost"
    | "not_interested"
    | "bad_fit";
  next_followup_date?: string;
  assigned_to?: string;
  tags?: string[];
  industry?: string;
  employees_estimate?: number;
  // Enrichment fields
  lead_score?: number;
  enrichment_data?: Record<string, unknown>;
  enriched_at?: string;
  segment?: "hot_lead" | "warm_lead" | "cold_lead" | "nurture" | "disqualified";
  facebook_url?: string;
  instagram_url?: string;
  has_facebook?: boolean;
  has_instagram?: boolean;
  website_score?: number;
  // Operational fields
  owner_sales_id?: Identifier;
  last_touch_at?: string;
  last_touch_type?: "call" | "email" | "meeting" | "note" | "quote";
  next_action_at?: string;
  next_action_type?:
    | "call"
    | "email"
    | "meeting"
    | "follow_up"
    | "send_quote"
    | "other";
  next_action_note?: string;
  pipeline_state?:
    | "new"
    | "qualified"
    | "contact_attempted"
    | "contacted"
    | "meeting_booked"
    | "proposal_pending"
    | "negotiation"
    | "won"
    | "lost"
    | "nurture";
  priority_score?: number;
  data_quality_status?:
    | "complete"
    | "missing_contact"
    | "possible_duplicate"
    | "missing_owner"
    | "missing_next_step";
  import_source_id?: Identifier | null;
  import_run_id?: Identifier | null;
  source_row_number?: number | null;
  processing_order?: number | null;
  prospecting_status?:
    | "imported"
    | "enriching"
    | "call_ready"
    | "needs_review"
    | "completed"
    | "disqualified";
} & Pick<RaRecord, "id">;

export type ImportFilterConfig = {
  min_revenue_kkr?: number | null;
  exclude_holding?: boolean;
  exclude_name_keywords?: string[];
  exclude_org_forms?: string[];
  min_employees?: number | null;
  max_employees?: number | null;
  include_verksamhet_keywords?: string[];
  exclude_verksamhet_keywords?: string[];
  pre_qualify_website?: boolean;
};

export type LeadImportSource = {
  name: string;
  source_type: "google_sheet_csv";
  sheet_url: string;
  sheet_gid?: string | null;
  is_active: boolean;
  batch_size_default: number;
  last_imported_row: number;
  last_successful_run_at?: string | null;
  last_run_status: "idle" | "running" | "success" | "partial" | "failed";
  last_run_message?: string | null;
  filter_config?: ImportFilterConfig;
  created_at?: string;
  updated_at?: string;
} & Pick<RaRecord, "id">;

export type LeadImportRun = {
  source_id: Identifier;
  triggered_by: "manual" | "scheduled";
  requested_batch_size: number;
  actual_batch_size: number;
  started_at: string;
  finished_at?: string | null;
  rows_scanned: number;
  rows_inserted: number;
  rows_skipped_duplicates: number;
  rows_skipped_filtered: number;
  rows_failed: number;
  sheet_writeback_status: "not_attempted" | "success" | "partial" | "failed";
  sheet_rows_marked: number;
  sheet_rows_failed: number;
  sheet_writeback_error?: string | null;
  status: "running" | "success" | "partial" | "failed";
  error_summary?: string | null;
  imported_company_ids?: number[];
} & Pick<RaRecord, "id">;

export type EmailAndType = {
  email: string;
  type: "Work" | "Home" | "Other";
};

export type PhoneNumberAndType = {
  number: string;
  type: "Work" | "Home" | "Other";
};

export type Contact = {
  first_name: string;
  last_name?: string;
  title: string;
  company_id?: Identifier | null;
  email_jsonb: EmailAndType[];
  avatar?: Partial<RAFile>;
  linkedin_url?: string | null;
  first_seen: string;
  last_seen: string;
  has_newsletter: boolean;
  tags: Identifier[];
  gender: string;
  sales_id?: Identifier;
  status: string;
  background: string;
  phone_jsonb: PhoneNumberAndType[];
  nb_tasks?: number;
  company_name?: string;
} & Pick<RaRecord, "id">;

export type ContactNote = {
  contact_id: Identifier;
  text: string;
  date: string;
  sales_id: Identifier;
  status: string;
  attachments?: AttachmentNote[];
} & Pick<RaRecord, "id">;

export type Deal = {
  name: string;
  company_id: Identifier;
  /** Company that should receive/pay the invoice when different from company_id. */
  billing_company_id?: Identifier | null;
  /** Extra companies that the same delivery/deal also applies to. */
  delivery_company_ids?: Identifier[] | null;
  contact_ids: Identifier[];
  category: string;
  stage: string;
  description: string;
  amount: number;
  recurring_amount?: number | null;
  recurring_interval?: "monthly" | "quarterly" | "yearly" | null;
  billing_schedule_type?: "standard" | "installment" | null;
  installment_count?: number | null;
  installment_interval_months?: number | null;
  /**
   * Contract number from Fortnox's legacy `/3/contracts` system.
   *
   * @deprecated Superseded by `fortnox_recurring_id`. The column is kept in the
   * database rather than dropped — it is null on every deal, so there is
   * nothing to migrate, and removing a column is not worth the risk. Nothing
   * reads it any more.
   */
  fortnox_contract_number?: number | null;
  /** UUID of this deal's recurring invoicing in Fortnox Recurring Billing. */
  fortnox_recurring_id?: string | null;
  /** Last known Fortnox status; DRAFT bills nobody. */
  fortnox_recurring_status?:
    | "DRAFT"
    | "ACTIVE"
    | "INACTIVE"
    | "FINISHED"
    | null;
  /** Fortnox invoice number for the one-time amount, once it has been invoiced. */
  fortnox_invoice_number?: number | null;
  /** How many installment invoices have been created; the next part is this + 1. */
  installments_invoiced?: number | null;
  /** Recurring billing covered/invoiced through this date (correctable by hand). */
  invoiced_through?: string | null;
  /** Date the recurring billing period started; seeds the first invoice date. */
  billing_start_date?: string | null;
  /** Free-text note about the customer's billing arrangement. */
  billing_notes?: string | null;
  created_at: string;
  updated_at: string;
  archived_at?: string;
  expected_closing_date: string;
  sales_id: Identifier;
  index: number;
} & Pick<RaRecord, "id">;

export type DealNote = {
  deal_id: Identifier;
  text: string;
  date: string;
  sales_id: Identifier;
  attachments?: AttachmentNote[];

  // This is defined for compatibility with `ContactNote`
  status?: undefined;
} & Pick<RaRecord, "id">;

export type Tag = {
  id: number;
  name: string;
  color: string;
};

export type Task = {
  contact_id: Identifier;
  type: string;
  text: string;
  due_date: string;
  done_date?: string | null;
  sales_id?: Identifier;
} & Pick<RaRecord, "id">;

export type CalendarEventAttendee = {
  name?: string;
  email: string;
};

export type CalendarEventStatus = "scheduled" | "completed" | "cancelled";

export type CalendarEventSource = "crm" | "calcom" | "google";

export type CalendarMeetingProvider = "google_meet";

export type CalendarEvent = {
  id: Identifier;
  title: string;
  description?: string;
  starts_at: string;
  ends_at: string;
  time_zone?: string;
  contact_id?: Identifier | null;
  company_id?: Identifier | null;
  sales_id?: Identifier | null;
  status: CalendarEventStatus;
  source: CalendarEventSource;
  google_event_id?: string | null;
  calcom_event_id?: string | null;
  meeting_provider: CalendarMeetingProvider;
  meet_link?: string | null;
  attendees?: CalendarEventAttendee[];
  metadata?: Record<string, unknown> | null;
  created_at?: string;
  updated_at?: string;
} & Pick<RaRecord, "id">;

export type CallLog = {
  company_id: Identifier;
  contact_id?: Identifier | null;
  user_id?: string;
  call_outcome:
    | "none"
    // 7 Relationsstatus outcomes
    | "hot_lead"
    | "active_customer"
    | "under_negotiation"
    | "follow_up"
    | "never_contacted"
    | "contacted_no_response"
    | "not_interested"
    // Legacy outcomes (historical data)
    | "no_answer"
    | "busy"
    | "wrong_number"
    | "spoke_gatekeeper"
    | "spoke_decision_maker"
    | "interested"
    | "meeting_booked"
    | "send_info"
    | "callback_requested";
  notes?: string;
  call_duration_seconds?: number;
  followup_date?: string;
  followup_note?: string;
  created_at: string;
} & Pick<RaRecord, "id">;

export type QuoteStatus =
  | "draft"
  | "generated"
  | "sent"
  | "viewed"
  | "signed"
  | "declined"
  | "expired";

export type QuoteHighlightCard = {
  icon: string;
  title: string;
  text: string;
};

export type QuoteProblemCard = {
  number: string;
  title: string;
  text: string;
};

export type QuoteUpgradePackage = {
  title: string;
  description: string;
  price: string;
  includes: string[];
  benefits: string[];
} | null;

export type QuoteProcessStep = {
  number: string;
  title: string;
  text: string;
};

export type QuoteSupportCard = {
  icon: string;
  title: string;
  text: string;
};

export type QuoteTechItem = {
  icon: string;
  title: string;
  text: string;
};

export type QuoteFounderCard = {
  initials: string;
  name: string;
  role: string;
  description: string;
};

export type QuoteAboutFact = {
  value: string;
  label: string;
};

export type QuoteGeneratedSections = {
  summary_pitch: string;
  highlight_cards: QuoteHighlightCard[];
  design_demo_description?: string | null;
  proposal_body: string;
  problem_cards?: QuoteProblemCard[];
  problem_section_title?: string;
  package_includes?: string[];
  package_section_title?: string;
  package_section_text?: string;
  upgrade_package?: QuoteUpgradePackage;
  process_steps?: QuoteProcessStep[];
  process_section_title?: string;
  process_section_text?: string;
  support_cards?: QuoteSupportCard[];
  support_section_title?: string;
  tech_items?: QuoteTechItem[];
  tech_section_title?: string;
  founders?: QuoteFounderCard[];
  about_section_title?: string;
  about_section_text?: string;
  reference_section_title?: string;
  reference_section_text?: string;
  reference_projects?: Array<{
    title: string;
    description: string;
    type: string;
  }>;
  price_summary_bullets?: string[];
  recurring_amount?: number | null;
  recurring_interval?: "monthly" | "quarterly" | "yearly" | null;
  // Kat. B — copy keys that were hardcoded literals in premiumSections.ts
  upgrade_benefits_title?: string;
  reference_cta_label?: string;
  about_facts?: QuoteAboutFact[];
  price_summary_title?: string;
  terms_section_title?: string;
};

export type QuoteReferenceImage = {
  title: string;
  url: string;
  link: string;
  type: string;
  description: string;
};

export type Quote = {
  title: string;
  quote_number?: string;
  template_type?: string;
  company_id: Identifier;
  contact_id?: Identifier | null;
  deal_id?: Identifier | null;
  sales_id?: Identifier;
  status: QuoteStatus;
  generated_text?: string;
  custom_text?: string;
  generated_sections?: QuoteGeneratedSections | null;
  accent_color?: string;
  reference_images?: QuoteReferenceImage[];
  subtotal: number;
  vat_rate: number;
  vat_amount: number;
  discount_percent: number;
  total_amount: number;
  currency: string;
  payment_terms?: string;
  delivery_terms?: string;
  customer_reference?: string;
  terms_and_conditions?: string;
  notes_internal?: string;
  valid_until?: string;
  docuseal_submission_id?: string;
  docuseal_document_url?: string;
  pdf_url?: string;
  approval_token?: string;
  signed_at?: string;
  sent_at?: string;
  created_at: string;
  updated_at: string;
} & Pick<RaRecord, "id">;

export type QuoteLineItem = {
  quote_id: Identifier;
  description: string;
  quantity: number;
  unit_price: number;
  vat_rate?: number;
  total: number;
  sort_order: number;
  created_at: string;
} & Pick<RaRecord, "id">;

export type SalesEntry = {
  amount: number;
  period_type: "day" | "week" | "month";
  period_date: string;
  description?: string;
  sales_id: Identifier;
  deal_id?: Identifier | null;
  company_id?: Identifier | null;
  contact_id?: Identifier | null;
  created_at: string;
  updated_at: string;
} & Pick<RaRecord, "id">;

export type ActivityCompanyCreated = {
  type: typeof COMPANY_CREATED;
  company_id: Identifier;
  company: Company;
  sales_id: Identifier;
  date: string;
} & Pick<RaRecord, "id">;

export type ActivityContactCreated = {
  type: typeof CONTACT_CREATED;
  company_id: Identifier;
  sales_id?: Identifier;
  contact: Contact;
  date: string;
} & Pick<RaRecord, "id">;

export type ActivityContactNoteCreated = {
  type: typeof CONTACT_NOTE_CREATED;
  sales_id?: Identifier;
  contactNote: ContactNote;
  date: string;
} & Pick<RaRecord, "id">;

export type ActivityDealCreated = {
  type: typeof DEAL_CREATED;
  company_id: Identifier;
  sales_id?: Identifier;
  deal: Deal;
  date: string;
};

export type ActivityDealNoteCreated = {
  type: typeof DEAL_NOTE_CREATED;
  sales_id?: Identifier;
  dealNote: DealNote;
  date: string;
};

export type Activity = RaRecord &
  (
    | ActivityCompanyCreated
    | ActivityContactCreated
    | ActivityContactNoteCreated
    | ActivityDealCreated
    | ActivityDealNoteCreated
  );

export type MeetingTranscription = {
  id: Identifier;
  calendar_event_id: Identifier | null;
  contact_id: Identifier | null;
  company_id: Identifier | null;
  transcription_text: string;
  transcription_source: "manual" | "fireflies" | "whisper" | "google_meet";
  analysis: {
    summary: string;
    customer_needs: string[];
    objections: string[];
    action_items: Array<{
      text: string;
      assignee: string;
      due_days: number;
    }>;
    quote_context: {
      services_discussed: string[];
      budget_mentioned: string | null;
      timeline: string | null;
      decision_makers: string[];
      next_steps: string;
    };
    sentiment: "positive" | "neutral" | "negative";
    deal_probability: number;
  } | null;
  analyzed_at: string | null;
  fireflies_meeting_id: string | null;
  fireflies_data: {
    title: string;
    date: string;
    duration: number;
    transcript_url: string;
    audio_url: string;
    meeting_attendees: Array<{ displayName: string; email: string }>;
    summary: {
      keywords: string[];
      action_items: string[];
      overview: string;
      short_summary: string;
      topics_discussed: string[];
    };
    sentiments: {
      positive_pct: number;
      neutral_pct: number;
      negative_pct: number;
    };
  } | null;
  created_at: string;
  updated_at: string;
};

export interface RAFile {
  src: string;
  title: string;
  path?: string;
  rawFile: File;
  type?: string;
}

export type AttachmentNote = RAFile;

export interface LabeledValue {
  value: string;
  label: string;
}

export type DealStage = LabeledValue;

export interface NoteStatus extends LabeledValue {
  color: string;
}

export interface ContactGender {
  value: string;
  label: string;
  icon: ComponentType<{ className?: string }>;
}

// Feedback inbox ("chatt-widget") — delad teaminkorg för feedback om CRM:t självt.
export type FeedbackCategory = "works" | "bug" | "request";
export type FeedbackStatus = "open" | "done";

export type FeedbackItem = {
  text: string;
  category: FeedbackCategory;
  status: FeedbackStatus;
  page_context?: string | null;
  /** Publika URL:er till skärmdumpar i bucketen feedback-images. DB: NOT NULL DEFAULT '{}'. */
  image_urls?: string[];
  sales_id: Identifier;
  created_at: string;
  updated_at: string;
  /** Sätts av DB-trigger när innehållet skrivs om — inte vid klarmarkering. */
  edited_at?: string | null;
  edited_by_sales_id?: Identifier | null;
} & Pick<RaRecord, "id">;

// Kundregister — samlad info för levererade kunder (1:1 mot companies).
export type CustomerAgreement = {
  name: string;
  signed_date?: string | null;
  url?: string | null;
  note?: string | null;
};

// OBS: endast referenser till var uppgifter förvaras — aldrig faktiska lösenord.
export type CustomerCredentialRef = {
  label: string;
  location: string;
};

export type CustomerDetails = {
  company_id: Identifier;
  delivered_website_url?: string | null;
  launch_date?: string | null;
  agreements: CustomerAgreement[];
  credential_refs: CustomerCredentialRef[];
  competitor_urls?: string[];
  gbp_location_id?: string | null;
  local_rank_keywords?: string[];
  notes?: string | null;
  created_at: string;
  updated_at: string;
} & Pick<RaRecord, "id">;

// Hemsidestatistik (Fas 2 av kundregistret) — en rad per analys, tidsserie.

// Labb-mätvärden (Lighthouse, syntetiskt). `desktop` är en valfri parallell
// körning; toppnivån är mobil (Google är mobile-first).
export type PageSpeedDiagnosticItem = {
  url: string;
  wasted_bytes?: number | null;
  wasted_ms?: number | null;
  total_bytes?: number | null;
};

export type PageSpeedDiagnostic = {
  id: string;
  title: string;
  kind: "opportunity" | "diagnostic";
  display_value?: string | null;
  savings_ms?: number | null;
  items?: PageSpeedDiagnosticItem[];
};

export type PageSpeedLabMetrics = {
  performance_score?: number | null;
  seo_score?: number | null;
  lcp_ms?: number | null;
  cls?: number | null;
  tbt_ms?: number | null;
  fcp_ms?: number | null;
  speed_index_ms?: number | null;
  tti_ms?: number | null;
  opportunities?: Array<{ id: string; title: string; savings_ms: number }>;
  /** Detaljerad Lighthouse-åtgärdslista (bilder, render-blocking, oanvänd kod). */
  diagnostics?: PageSpeedDiagnostic[];
  desktop?: PageSpeedLabMetrics | null;
};

export type WebsiteFinding = {
  key: string;
  severity: "high" | "medium" | "low";
  title: string;
  description: string;
  internalNote?: string;
  service: string;
};

export type WebsiteSnapshot = {
  company_id: Identifier;
  fetched_at: string;
  source: "manual" | "cron";
  url: string;
  period_start?: string | null;
  period_end?: string | null;
  window_kind?: "legacy" | "rolling_28d" | "calendar_month";
  data_coverage?: {
    available_sources?: number;
    total_sources?: number;
    ratio?: number;
    has_search_console?: boolean;
    has_field_data?: boolean;
    backfilled?: boolean;
  };
  source_status?: Record<
    string,
    {
      status: "available" | "unavailable" | "error";
      message?: string;
    }
  >;
  performance_score?: number | null;
  seo_score?: number | null;
  pagespeed?: PageSpeedLabMetrics | null;
  field_data?: {
    scope: "url" | "origin";
    lcp_ms?: number | null;
    inp_ms?: number | null;
    cls?: number | null;
    lcp_rating?: "GOOD" | "NEEDS_IMPROVEMENT" | "POOR" | null;
    inp_rating?: "GOOD" | "NEEDS_IMPROVEMENT" | "POOR" | null;
    cls_rating?: "GOOD" | "NEEDS_IMPROVEMENT" | "POOR" | null;
  } | null;
  seo_checks?: {
    title?: string | null;
    meta_description?: string | null;
    og_tags?: boolean;
    schema_org?: boolean;
    sitemap?: boolean;
    sitemap_url_count?: number | null;
    lastmod_newest?: string | null;
    stale_count?: number | null;
    robots?: boolean;
    llms_txt?: boolean;
    h1?: boolean;
    h1_count?: number | null;
    indexable?: boolean | null;
  } | null;
  business_profile?: {
    found: boolean;
    rating?: number | null;
    reviews_count?: number | null;
    place_id?: string | null;
  } | null;
  search_console?: {
    clicks: number;
    impressions: number;
    ctr?: number;
    position: number;
    period_start?: string;
    period_end?: string;
    data_state?: "final";
    top_queries: Array<{
      query: string;
      clicks: number;
      impressions: number;
      ctr?: number;
      position: number;
    }>;
    top_pages?: Array<{
      page: string;
      clicks: number;
      impressions: number;
      ctr: number;
      position: number;
    }>;
    device_breakdown?: Partial<
      Record<
        "mobile" | "desktop" | "tablet",
        { clicks: number; impressions: number; ctr: number; position: number }
      >
    >;
    top_countries?: Array<{
      country: string;
      clicks: number;
      impressions: number;
      ctr: number;
      position: number;
    }>;
    branded?: { clicks: number; impressions: number; queries: number };
    non_branded?: { clicks: number; impressions: number; queries: number };
    opportunities?: Array<{
      kind: "low_ctr" | "position_4_10" | "position_11_20";
      query: string;
      clicks: number;
      impressions: number;
      ctr: number;
      position: number;
    }>;
  } | null;
  competitors?: Array<{
    url: string;
    performance_score: number | null;
    seo_score: number | null;
    lcp_ms: number | null;
    cls: number | null;
    has_title: boolean;
    has_schema: boolean;
    has_sitemap: boolean;
  }> | null;
  gbp_actions?: {
    calls: number;
    website_clicks: number;
    direction_requests: number;
    period_start: string;
    period_end: string;
  } | null;
  local_rank?: Array<{
    keyword: string;
    position: number | null;
    found: boolean;
  }> | null;
  findings: WebsiteFinding[];
  created_at: string;
} & Pick<RaRecord, "id">;

/** Ett upsell-erbjudande i månadsrapport-katalogen (utan pris — pris tas i dialog). */
export type UpsellOffer = {
  service: string;
  label: string;
  description: string;
  internalNote?: string;
  pitch: string;
};

/** En trend för ett mått i månadsrapporten. */
export type MetricTrend = {
  current: number | null;
  previous: number | null;
  deltaPct: number | null;
  deltaAbsolute: number | null;
};

export type ReportActionItem = {
  key: string;
  what_we_see: string;
  what_it_means: string;
  how_we_help: string;
  next_step: string;
};

/** AI-genererat, kundvänt rapportinnehåll. */
export type ReportAiContent = {
  greeting: string;
  summary: string;
  recommended_action: string;
  upsell_pitch: string;
  action_plan?: ReportActionItem[];
  /** Manuellt vald "Rekommenderad huvudåtgärd" (matchar UpsellOffer.service). */
  recommended_service?: string;
};

export type ReportStatus = "good" | "needs_attention" | "poor" | "missing";

export type ReportTone = "celebrate" | "balanced" | "reassure";

/**
 * Presentations-policy: vilka kundvända sektioner/siffror som visas + ton.
 * Speglar PresentationPolicy i supabase/functions/_shared/monthlyReport.
 */
export type PresentationPolicy = {
  tone: ReportTone;
  showClicks: boolean;
  showImpressions: boolean;
  showCtr: boolean;
  showPositionAbsolute: boolean;
  showPositionTrend: boolean;
  showPerformanceScore: boolean;
  showLcp: boolean;
  showPageExperience: boolean;
  showFourParts: boolean;
  showMethodology: boolean;
  filterZeroClickQueries: boolean;
};

export type ReportViewModel = {
  version: 2;
  companyName: string;
  period: { start: string; end: string; label: string };
  comparisonPeriod: { start: string; end: string } | null;
  coverage: {
    available: number;
    total: number;
    ratio: number;
    missingSources: string[];
  };
  metrics: Record<string, MetricTrend | unknown> & {
    topQueries?: Array<{ query: string; clicks: number; position: number }>;
    topPages?: Array<{
      page: string;
      clicks: number;
      impressions: number;
      ctr: number;
      position: number;
    }>;
    opportunities?: NonNullable<
      NonNullable<WebsiteSnapshot["search_console"]>["opportunities"]
    >;
    branded?: NonNullable<WebsiteSnapshot["search_console"]>["branded"] | null;
    nonBranded?:
      | NonNullable<WebsiteSnapshot["search_console"]>["non_branded"]
      | null;
  };
  statuses: {
    googleVisibility: ReportStatus;
    pageExperience: ReportStatus;
    localVisibility: ReportStatus;
    technicalFoundation: ReportStatus;
  };
  technicalChecks: Array<{
    key: string;
    label: string;
    passed: boolean | null;
    explanation: string;
  }>;
  recommendations: WebsiteFinding[];
  primaryRecommendation: WebsiteFinding | null;
  presentation?: PresentationPolicy;
  /** Sant först när samtliga begärda kalendermånader hade en snapshot. */
  periodCoverage?: {
    monthsRequested: number;
    monthsFound: number;
    complete: boolean;
  };
};

/** En brist som kvalitetsgrinden hittat (speglar _shared/monthlyReport/reportQualityGate.ts). */
export type ReportQualityIssue = {
  code: string;
  severity: "blocker" | "major" | "minor";
  message: string;
  field?: string;
  excerpt?: string;
};

export type ReportQualityResult = {
  version: number;
  score: number;
  passed: boolean;
  blockers: number;
  issues: ReportQualityIssue[];
  checked_at: string;
};

/** En månatlig kundrapport (draft → godkänd → skickad). Tabell: monthly_reports. */
export type MonthlyReport = {
  company_id: Identifier;
  period: string; // YYYY-MM-01
  snapshot_id?: number | null;
  previous_snapshot_id?: number | null;
  status: "draft" | "approved" | "sent" | "failed" | "skipped" | "archived";
  recipient_email?: string | null;
  recipient_name?: string | null;
  ai_content?: ReportAiContent | null;
  selected_upsells: UpsellOffer[];
  metrics?: Record<string, MetricTrend | unknown> | null;
  generated_html?: string | null;
  public_url?: string | null;
  data_period_start?: string | null;
  data_period_end?: string | null;
  report_version?: number;
  pdf_storage_path?: string | null;
  pdf_generated_at?: string | null;
  view_model?: ReportViewModel | null;
  presentation_overrides?: Partial<PresentationPolicy> | null;
  /** Kvalitetsgrindens resultat. NULL = rapporten skapades före grinden. */
  quality_score?: number | null;
  quality_passed?: boolean | null;
  quality?: ReportQualityResult | null;
  approval_token: string;
  email_send_id?: number | null;
  error?: string | null;
  approved_at?: string | null;
  sent_at?: string | null;
  created_at: string;
} & Pick<RaRecord, "id">;

export type ReportPipelineQueueItem = {
  company_id: Identifier;
  period_start: string;
  period_end: string;
  stage: "snapshot" | "report";
  status: "pending" | "processing" | "done" | "failed";
  attempts: number;
  error?: string | null;
  claimed_at?: string | null;
  completed_at?: string | null;
  created_at: string;
} & Pick<RaRecord, "id">;

export type MonthlyAnalysisPeriodSummary = {
  period_start: string;
  period_end: string;
  total_count: number;
  done_count: number;
  in_progress_count: number;
  not_done_count: number;
};

export type CustomerPerformanceCategory =
  | "very_good"
  | "good"
  | "watch"
  | "poor"
  | "missing";

export type CustomerReportDeliveryStatus =
  | "sent"
  | "draft"
  | "missing"
  | "failed"
  | "archived";

export type CustomerVisibilityDashboardResponse = {
  period: { start: string; end: string };
  previous_period: { start: string; end: string };
  rows: Array<{
    company_id: Identifier;
    company_name: string;
    local_seo_relevant?: boolean | null;
    delivered_website_url: string;
    launch_date?: string | null;
    current_snapshot: WebsiteSnapshot | null;
    previous_snapshot: WebsiteSnapshot | null;
    latest_analysis: WebsiteSnapshot | null;
    report: MonthlyReport | null;
    history: WebsiteSnapshot[];
  }>;
};

export type EmailSendStatsChannel = {
  channel: "monthly_report" | "docuseal_signing" | "template" | "other";
  sent: number;
  delivered: number;
  opened: number;
  clicked: number;
  bounced: number;
  replied: number;
  open_rate: number | null;
  click_rate: number | null;
  reply_rate: number | null;
};

export type EmailSendStatsTemplate = {
  template_id: Identifier;
  template_name: string;
  category: string;
  sent: number;
  opened: number;
  clicked: number;
  replied: number;
  open_rate: number | null;
  click_rate: number | null;
  reply_rate: number | null;
};

export type EmailSendStatsTrendPoint = {
  period_start: string;
  sent: number;
  opened: number;
  clicked: number;
  replied: number;
  open_rate: number | null;
  click_rate: number | null;
  reply_rate: number | null;
};

export type EmailSendStatsResponse = {
  totals: {
    sent: number;
    delivered: number;
    opened: number;
    clicked: number;
    bounced: number;
    complained: number;
    replied: number;
    open_rate: number | null;
    click_rate: number | null;
    bounce_rate: number | null;
    reply_rate: number | null;
  };
  by_channel: EmailSendStatsChannel[];
  by_template: EmailSendStatsTemplate[];
  trend: EmailSendStatsTrendPoint[];
};

export type ScannerLeadStatsTrendPoint = {
  period_start: string;
  requests: number;
  leads: number;
};

export type ScannerLeadStatsLead = {
  created_at: string;
  url: string;
  email: string;
  total_score: number | null;
  verdict_band: "risk" | "needs_work" | "leaking" | "strong" | null;
  report_slug: string | null;
  company_id: Identifier | null;
  meeting_booked: boolean;
};

export type ScannerLeadStatsResponse = {
  totals: {
    requests: number;
    scans_completed: number;
    leads_with_email: number;
    conversion_rate: number | null;
    avg_score_leads: number | null;
    meetings_booked: number;
    meeting_conversion_rate: number | null;
    open_followups: number;
    unassigned_followups: number;
  };
  trend: ScannerLeadStatsTrendPoint[];
  latest_leads: ScannerLeadStatsLead[];
};

export type CustomerVisibilityReason = {
  tone: "positive" | "neutral" | "negative";
  label: string;
};

export type CustomerVisibilityRow = {
  companyId: Identifier;
  companyName: string;
  websiteUrl: string;
  localSeoRelevant: boolean | null;
  launchDate: string | null;
  category: CustomerPerformanceCategory;
  reasons: CustomerVisibilityReason[];
  currentSnapshot: WebsiteSnapshot | null;
  previousSnapshot: WebsiteSnapshot | null;
  dataBasis: "official_month" | "combined" | "latest_analysis" | "missing";
  analysisFetchedAt: string | null;
  report: MonthlyReport | null;
  reportStatus: CustomerReportDeliveryStatus;
  viewModel: ReportViewModel | null;
  brandShare: number | null;
  history: WebsiteSnapshot[];
};

export type CustomerPortfolioTrendPoint = {
  period: string;
  customers: number;
  clicks: number | null;
  impressions: number | null;
  ctr: number | null;
  position: number | null;
  performance: number | null;
  gbpActions: number | null;
};

export type CustomerPortfolioViewModel = {
  period: { start: string; end: string; label: string };
  previousPeriod: { start: string; end: string };
  rows: CustomerVisibilityRow[];
  counts: Record<CustomerPerformanceCategory, number>;
  reports: Record<CustomerReportDeliveryStatus, number>;
  metrics: {
    customers: number;
    analyzedCustomers: number;
    improved: number;
    declined: number;
    clicks: number | null;
    impressions: number | null;
    ctr: number | null;
    position: number | null;
    performance: number | null;
    technicalHealthy: number;
    technicalCustomers: number;
    healthyCoreWebVitals: number;
    coreWebVitalsCustomers: number;
    googleBusinessRating: number | null;
    googleBusinessCustomers: number;
    reviews: number | null;
    gbpActions: number | null;
    gbpActionCustomers: number;
    searchCustomers: number;
    brandShare: number | null;
  };
  trends: CustomerPortfolioTrendPoint[];
};

/**
 * Live Fortnox connection status, as reported by the `fortnox_connect` edge
 * function. `connected` reflects an actual probe of Fortnox, not just the
 * presence of a stored token — a grant revoked inside Fortnox reads as
 * disconnected with `error` set.
 */
/**
 * Which Fortnox company a connection points at. Sandboxes are full Fortnox
 * companies from the developer portal, held as a separate connection so the
 * 15-minute invoice sync can never read test data into the production mirror.
 */
export type FortnoxEnvironment = "production" | "sandbox";

export type FortnoxStatus = {
  connected: boolean;
  environment?: FortnoxEnvironment;
  company_name?: string | null;
  org_number?: string | null;
  scopes?: string | null;
  connected_at?: string | null;
  error?: string | null;
  /** "service_account" needs no re-auth; "refresh_token" expires after 45 days. */
  auth_mode?: "service_account" | "refresh_token";
};

/** A Fortnox invoice, mirrored into the CRM. Read-only — Fortnox owns it. */
export type FortnoxInvoice = {
  document_number: number;
  company_id: number | null;
  deal_id: number | null;
  quote_id: number | null;
  customer_number: string | null;
  customer_name: string | null;
  organisation_number: string | null;
  invoice_date: string | null;
  due_date: string | null;
  final_pay_date: string | null;
  currency: string | null;
  total: number | null;
  total_vat: number | null;
  balance: number | null;
  booked: boolean;
  sent: boolean;
  cancelled: boolean;
  invoice_type: string | null;
  ocr: string | null;
  reminders: number | null;
  invoice_rows?: Array<Record<string, unknown>>;
  /** Derived in the database so every view agrees. */
  status: "cancelled" | "paid" | "overdue" | "unpaid";
  synced_at: string;
};

/**
 * A Fortnox customer number that has mirrored invoices but no CRM company —
 * the orphans behind a wrong "betalt". Aggregated per customer number so the
 * user can adopt the whole group with one click.
 */
export type UnlinkedFortnoxCustomer = {
  customer_number: string;
  customer_name: string | null;
  invoice_count: number;
  total_amount: number;
  latest_invoice_date: string | null;
};

export type FortnoxInvoiceStats = {
  total_invoices: number;
  unpaid_count: number;
  unpaid_amount: number;
  overdue_count: number;
  overdue_amount: number;
  paid_count: number;
  paid_amount: number;
  unsent_count: number;
  unsent_amount: number;
  last_synced_at: string | null;
};

export type FortnoxSupplierInvoice = {
  given_number: number;
  supplier_number: string | null;
  supplier_name: string | null;
  invoice_number: string | null;
  invoice_date: string | null;
  due_date: string | null;
  final_pay_date: string | null;
  currency: string | null;
  total: number | null;
  vat: number | null;
  balance: number | null;
  booked: boolean;
  cancelled: boolean;
  credit: boolean;
  /** Derived in the database so every view agrees. */
  status: "cancelled" | "paid" | "overdue" | "unpaid";
  synced_at: string;
};

export type FortnoxCostMonth = {
  month: string;
  invoice_count: number;
  total_cost: number;
  total_cost_ex_vat: number;
};

export type FortnoxRecurringSupplier = {
  supplier_number: string | null;
  supplier_name: string | null;
  invoice_count: number;
  month_count: number;
  avg_total: number;
  min_total: number;
  max_total: number;
  first_invoice_date: string | null;
  last_invoice_date: string | null;
  sum_total: number;
};

/**
 * Ekonomi fas 2 — the real cost picture, mirrored from Fortnox vouchers
 * (bokföring). On the cash method the voucher stream IS the cost stream, so
 * these numbers reconcile to Fortnox's own result. See `fortnox_vouchers.sql`.
 */

/** One month of the result report, straight from the bookkeeping. */
export type FortnoxResultMonth = {
  /** First day of the month, ISO date. */
  month: string;
  revenue: number;
  cost: number;
  /** revenue − cost. Sum over a year equals Fortnox beräknat resultat. */
  result: number;
};

/** Net cost per BAS account — "where the money goes". */
export type FortnoxCostAccount = {
  account: number;
  account_description: string | null;
  cost: number;
  voucher_count: number;
};

/**
 * A recurring named cost — a subscription read by name from the voucher
 * Description ("CLAUDE.AI SUBSCRIPTION"). Columns mirror
 * {@link FortnoxRecurringSupplier} so `classifyRecurring` /
 * `estimatedMonthlyCost` work unchanged.
 */
export type FortnoxNamedSubscription = {
  normalized_name: string;
  name: string | null;
  invoice_count: number;
  month_count: number;
  avg_total: number;
  min_total: number;
  max_total: number;
  first_invoice_date: string | null;
  last_invoice_date: string | null;
  sum_total: number;
};

/**
 * One won-deal customer's billing coverage — the row behind the Kundtäckning
 * page and the "pengar att hämta" widget. Answers, per company: are they set up
 * for billing, invoiced, recurring, and on a contract?
 */
export type CustomerCoverage = {
  company_id: Identifier;
  company_name: string | null;
  /** Linked as a Fortnox customer (fortnox_customer_number set). */
  is_fortnox_customer: boolean;
  /** Has at least one invoice mirrored against this company. */
  has_invoice: boolean;
  won_deal_count: number;
  /** Sum of one-time deal amounts (kronor). */
  won_amount: number;
  /** Recurring revenue from this company, normalised to per-month (kronor). */
  recurring_monthly: number;
  has_recurring: boolean;
  /** A recurring deal here already has recurring invoicing set up in Fortnox. */
  has_contract: boolean;
};

/**
 * A manually maintained subscription — the source of truth for what the company
 * actually pays for, reconciled against the bookkeeping. See
 * `subscriptions_registry.sql`.
 */
export type Subscription = {
  id: Identifier;
  name: string;
  vendor: string | null;
  category: string | null;
  monthly_amount: number;
  currency: string;
  status: "active" | "paused" | "ended";
  started_on: string | null;
  ended_on: string | null;
  /** Uppercase patterns matched against Fortnox voucher descriptions. */
  aliases: string[];
  notes: string | null;
  created_at: string;
  updated_at: string;
};

/** Fields a user supplies when creating or editing a subscription. */
export type SubscriptionInput = {
  name: string;
  vendor?: string | null;
  category?: string | null;
  monthly_amount: number;
  currency?: string;
  status?: "active" | "paused" | "ended";
  started_on?: string | null;
  ended_on?: string | null;
  aliases?: string[];
  notes?: string | null;
};

/**
 * One vendor's booked operating cost from the bookkeeping — the reconciliation
 * counterpart to a {@link Subscription}. From `fortnox_cost_by_description`.
 */
export type FortnoxCostDescription = {
  description: string;
  month_count: number;
  total_cost: number;
  /** Net cost booked in the trailing 90 days. */
  cost_90d: number;
  first_date: string | null;
  last_date: string | null;
};

/**
 * A won, active deal carrying recurring revenue — the income side of the
 * Likviditet page. `recurring_amount` is in whole kronor at
 * `recurring_interval` cadence.
 */
export type RecurringRevenueDeal = {
  id: Identifier;
  name: string;
  company_id: Identifier | null;
  company_name: string | null;
  billing_company_id: Identifier | null;
  billing_company_name: string | null;
  amount: number;
  recurring_amount: number;
  recurring_interval: "monthly" | "quarterly" | "yearly" | null;
  billing_schedule_type: "standard" | "installment";
  installment_count: number | null;
  installment_interval_months: number | null;
  /** Recurring billing covered/invoiced through this date (correctable by hand). */
  invoiced_through: string | null;
  /** Date the recurring billing period started; seeds the first invoice date. */
  billing_start_date: string | null;
};

/**
 * Customer-level recurring-revenue billing overview. Deals describe the
 * expected cadence and value; mirrored Fortnox invoices describe what has
 * actually been invoiced and paid.
 */
export type CustomerBillingRow = {
  company_id: Identifier;
  company_name: string | null;
  deal_count: number;
  monthly_recurring: number;
  expected_yearly: number;
  billing_cadence:
    | "monthly"
    | "quarterly"
    | "yearly"
    | "mixed"
    | "one_time"
    | "installment";
  invoiced_year_to_date: number;
  paid_year_to_date: number;
  remaining_to_invoice_this_year: number;
  outstanding_balance: number;
  /** True when this customer has a Fortnox invoice past its due date and still unpaid. */
  has_overdue_invoice: boolean;
  /** Ex-VAT balance still owed across all overdue invoices. */
  overdue_invoice_amount: number;
  last_invoice_date: string | null;
  next_invoice_date: string | null;
  next_invoice_amount: number;
  next_invoice_deals: Array<{
    deal_id: Identifier;
    deal_name: string;
    company_id: Identifier | null;
    company_name: string | null;
    amount: number;
    next_invoice_date: string | null;
  }>;
  deals: Array<{
    deal_id: Identifier;
    deal_name: string;
    company_id: Identifier | null;
    company_name: string | null;
    one_time_amount: number;
    recurring_amount: number;
    recurring_interval: "monthly" | "quarterly" | "yearly" | null;
    billing_schedule_type: "standard" | "installment";
    installment_index: number | null;
    installment_count: number | null;
    next_invoice_date: string | null;
    next_invoice_amount: number;
    status: "ok" | "needs_invoice" | "needs_review";
    note: string | null;
  }>;
  billing_confidence: "high" | "needs_review";
  billing_warnings: string[];
  billing_status:
    | "ok"
    | "due_soon"
    | "overdue"
    | "never_invoiced"
    | "fully_invoiced";
  /** True when at least one deal carries a hand-set "invoiced through" date. */
  has_manual_schedule: boolean;
};
