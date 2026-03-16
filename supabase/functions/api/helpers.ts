import type { buildRequestContext } from "../_shared/auth.ts";
import { ApiError } from "../_shared/errors.ts";

export type RequestContext = Awaited<ReturnType<typeof buildRequestContext>>;
export type AppVariables = {
  requestContext: RequestContext;
};

export function getRequestContext(c: any): RequestContext {
  return c.get("requestContext");
}

export async function parseJsonBody<T>(c: any): Promise<T> {
  try {
    return await c.req.json();
  } catch {
    throw new ApiError(400, "invalid_json", "Request body must be valid JSON");
  }
}

export function requireString(value: unknown, fieldName: string) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new ApiError(400, "validation_error", `${fieldName} is required`);
  }

  return value.trim();
}

export function requireStringArray(value: unknown, fieldName: string) {
  if (!Array.isArray(value) || value.length === 0 || value.some((item) => typeof item !== "string")) {
    throw new ApiError(400, "validation_error", `${fieldName} must be a non-empty array of strings`);
  }

  return value;
}

export function optionalString(value: unknown) {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

export function pagination(c: any) {
  const page = Math.max(1, Number(c.req.query("page") ?? 1));
  const pageSize = Math.min(100, Math.max(1, Number(c.req.query("pageSize") ?? 20)));
  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;
  return { page, pageSize, from, to };
}

export function todayInTimeZone(timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());

  const map = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

export async function hydrateBookings(adminClient: any, bookings: any[]) {
  if (!bookings.length) {
    return [];
  }

  const salonIds = [...new Set(bookings.map((booking) => booking.salon_id))];
  const staffIds = [...new Set(bookings.map((booking) => booking.staff_member_id))];
  const bookingIds = bookings.map((booking) => booking.id);

  const [{ data: salons }, { data: staffMembers }, { data: bookingServices }] = await Promise.all([
    adminClient.from("salons").select("id, name, city, area, timezone").in("id", salonIds),
    adminClient.from("staff_members").select("id, display_name").in("id", staffIds),
    adminClient
      .from("booking_services")
      .select("booking_id, price_at_booking, duration_minutes, services(id, name)")
      .in("booking_id", bookingIds),
  ]);

  const salonsById = toMap(salons ?? [], "id");
  const staffById = toMap(staffMembers ?? [], "id");
  const servicesByBookingId = groupBy(bookingServices ?? [], "booking_id");

  return bookings.map((booking) => ({
    ...booking,
    salon: salonsById[booking.salon_id] ?? null,
    staff: staffById[booking.staff_member_id] ?? null,
    services: (servicesByBookingId[booking.id] ?? []).map((item: any) => ({
      id: item.services?.id,
      name: item.services?.name,
      price: item.price_at_booking,
      durationMinutes: item.duration_minutes,
    })),
  }));
}

export async function ensureBookingAccess(context: RequestContext, bookingId: string) {
  const { adminClient, profile } = context;
  if (!profile) {
    throw new ApiError(401, "unauthorized", "Authentication required");
  }

  const { data: booking, error } = await adminClient
    .from("bookings")
    .select("*")
    .eq("id", bookingId)
    .maybeSingle();

  if (error) {
    throw new ApiError(500, "booking_lookup_failed", "Unable to load booking");
  }

  if (!booking) {
    throw new ApiError(404, "booking_not_found", "Booking not found");
  }

  if (profile.role === "admin") {
    return booking;
  }

  const isCustomer = booking.customer_id === profile.id;
  const { data: staff } = await adminClient
    .from("staff_members")
    .select("id")
    .eq("id", booking.staff_member_id)
    .eq("profile_id", profile.id)
    .maybeSingle();
  const { data: salon } = await adminClient
    .from("salons")
    .select("id")
    .eq("id", booking.salon_id)
    .eq("owner_id", profile.id)
    .maybeSingle();

  if (!isCustomer && !staff && !salon) {
    throw new ApiError(403, "forbidden", "You do not have access to this booking");
  }

  return booking;
}

export function normalizeActionStatus(action: string) {
  const actionToStatus: Record<string, string> = {
    start: "in_progress",
    complete: "completed",
    cancel: "cancelled_by_salon",
    "no-show": "no_show",
  };

  const status = actionToStatus[action];
  if (!status) {
    throw new ApiError(400, "validation_error", "Unsupported booking action");
  }

  return status;
}

function toMap(items: any[], key: string) {
  return items.reduce<Record<string, any>>((accumulator, item) => {
    accumulator[item[key]] = item;
    return accumulator;
  }, {});
}

function groupBy(items: any[], key: string) {
  return items.reduce<Record<string, any[]>>((accumulator, item) => {
    const value = item[key];
    if (!accumulator[value]) {
      accumulator[value] = [];
    }
    accumulator[value].push(item);
    return accumulator;
  }, {});
}
