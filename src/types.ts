export type VehicleType = '2w' | '4w';

export type JobSource = 'online' | 'walkin';

export type JobStatus =
  | 'booked'
  | 'arrived'
  | 'washing'
  | 'ready'
  | 'collected'
  | 'cancelled'
  | 'no_show';

export interface Env {
  DB: D1Database;
  STAFF_ACCESS_KEY?: string;
}

export interface SettingsRow {
  id: number;
  shop_name: string;
  address: string;
  map_url: string;
  phone: string;
  timezone: string;
  bays_2w: number;
  bays_4w: number;
  closing_time: string;
  opened_at: string | null;
  closed_at: string | null;
  message_template: string;
  retention_days: number;
}

export interface ServiceRow {
  id: number;
  name: string;
  vehicle_type: VehicleType;
  price: number;
  duration_min: number;
  active: number;
}

export interface SlotRow {
  id: number;
  starts_at: string;
  ends_at: string;
  vehicle_type: VehicleType;
  places: number;
  blocked: number;
}

export interface SlotWithCount extends SlotRow {
  booked_count: number;
  available_places: number;
}

export interface JobRow {
  id: number;
  token_no: number;
  secret_hash: string | null;
  source: JobSource;
  slot_id: number | null;
  service_id: number;
  vehicle_type: VehicleType;
  name: string | null;
  phone: string | null;
  vehicle_no: string | null;
  status: JobStatus;
  booked_at: string | null;
  arrived_at: string | null;
  started_at: string | null;
  ready_at: string | null;
  alert_opened_at: string | null;
  collected_at: string | null;
  cancelled_at: string | null;
}

export interface JobDetail extends JobRow {
  service_name: string;
  service_duration_min: number;
  service_price: number;
  slot_starts_at: string | null;
  slot_ends_at: string | null;
  last_event_id: number | null;
  last_event_from: JobStatus | null;
  last_event_to: JobStatus | null;
  last_event_at: string | null;
}

export interface JobEventRow {
  id: number;
  job_id: number;
  from_status: JobStatus | null;
  to_status: JobStatus;
  created_at: string;
}

export interface ServiceDurationSuggestion {
  service_id: number;
  service_name: string;
  vehicle_type: VehicleType;
  current_duration_min: number;
  completed_count: number;
  median_actual_min: number;
}

export interface ShopStatusInfo {
  is_open: boolean;
  is_stale: boolean;
  last_updated_at: string | null;
  reason: 'open' | 'closed_default' | 'closed_manual' | 'closed_past_closing_time';
}

export interface WaitEstimate {
  vehicles_ahead: number;
  raw_minutes: number;
  min_minutes: number;
  max_minutes: number;
}
