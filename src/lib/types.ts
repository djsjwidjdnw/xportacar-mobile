// Mirrors the web app's DB types (minimum subset used by mobile).

export type VehicleStatus =
  | "draft" | "inspection_scheduled" | "inspected" | "listed" | "in_auction"
  | "sold"  | "payment_pending" | "paid" | "picked_up" | "in_transit"
  | "collected" | "shipped" | "delivered";

export type AuctionStatus = "scheduled" | "active" | "ended" | "sold" | "cancelled";

export interface VehicleRow {
  id: string;
  vin: string;
  make: string;
  model: string;
  trim?: string | null;
  year: number;
  mileage_km: number;
  fuel_type: string;
  transmission: string;
  exterior_color: string | null;
  interior_color: string | null;
  body_type: string | null;
  location_city: string;
  location_country: string;
  status: VehicleStatus;
  sold_at?: string | null;
  listed_price_eur: number | null;
  reserve_price_eur: number | null;
  buy_now_price_eur: number | null;
  description: string | null;
  features: string[] | null;
  seller_name?: string | null;
  seller_phone?: string | null;
  inspector_id?: string | null;
  inspection_date?: string | null;
  inspection_notes?: string | null;
  engine?: string | null;
  drivetrain?: string | null;
  market_spec?: string | null;
  first_registration?: string | null;
}

// Columns selected for BUYER-facing vehicle reads. Deliberately excludes
// seller_name / seller_phone / seller_email so seller PII never reaches the
// buyer device over the wire (select('*') would return it under the current
// RLS). Keep in sync with the non-seller fields of VehicleRow.
export const VEHICLE_PUBLIC_COLUMNS =
  "id, vin, make, model, trim, year, mileage_km, fuel_type, transmission, " +
  "exterior_color, interior_color, body_type, location_city, location_country, " +
  "status, sold_at, listed_price_eur, reserve_price_eur, buy_now_price_eur, " +
  "description, features, inspector_id, inspection_date, inspection_notes, " +
  "engine, drivetrain, market_spec, first_registration";

export interface AuctionRow {
  id: string;
  vehicle_id: string;
  status: AuctionStatus;
  start_time: string;
  end_time: string;
  starting_price_eur: number;
  current_bid_eur: number | null;
  buy_now_price_eur: number | null;
  reserve_price_eur: number | null;
  bid_count: number;
  bidder_count: number;
  winner_id: string | null;
}

export interface VehiclePhotoRow {
  id: string;
  vehicle_id: string;
  url: string;
  sort_order: number;
  caption: string | null;
  category: string;
}

export interface VehicleDamageRow {
  id: string;
  vehicle_id: string;
  location: string;
  description: string;
  severity: "cosmetic" | "minor" | "moderate" | "major";
  photo_url: string | null;
}

// One row per body panel (unique on vehicle_id + panel). `panel` is a canonical
// English key (e.g. "front_bumper", "roof"); the per-panel gauge photo lives on
// photo_url of this same row (NOT in vehicle_photos). Written by the inspector app.
export interface PaintThicknessReadingRow {
  panel: string;
  reading_microns: number | null;
  photo_url: string | null;
  notes: string | null;
}

export interface BidRow {
  id: string;
  auction_id: string;
  bidder_id: string;
  amount_eur: number;
  is_proxy: boolean;
  proxy_max_eur: number | null;
  created_at: string;
}

export interface ProfileRow {
  id: string;
  full_name: string | null;
  company_name: string | null;
  country: string | null;
  phone: string | null;
  email: string | null;
  avatar_url: string | null;
  role: "buyer" | "admin" | "inspector" | "superadmin";
  kyc_status: "pending" | "verified" | "rejected";
  kyc_is_business?: boolean;
  kyc_rejection_reason?: string | null;
}
