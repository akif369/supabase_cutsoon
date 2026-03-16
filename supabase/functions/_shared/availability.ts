import { ApiError } from "./errors.ts";

const ACTIVE_BOOKING_STATUSES = new Set(["pending", "confirmed", "in_progress"]);

export async function calculateAvailableSlots(
  adminClient: any,
  salonId: string,
  bookingDate: string,
  serviceIds: string[],
  requestedStaffId?: string,
) {
  const [{ data: salon }, { data: config }, { data: services }] = await Promise.all([
    adminClient.from("salons").select("id, timezone, status").eq("id", salonId).maybeSingle(),
    adminClient.from("salon_configs").select("*").eq("salon_id", salonId).maybeSingle(),
    adminClient
      .from("services")
      .select("id, duration_minutes")
      .eq("salon_id", salonId)
      .eq("is_active", true)
      .in("id", serviceIds),
  ]);

  if (!salon || salon.status !== "approved") {
    throw new ApiError(404, "salon_not_found", "Salon not found");
  }

  if (!config) {
    throw new ApiError(500, "salon_config_missing", "Salon configuration is missing");
  }

  if (!services || services.length !== serviceIds.length) {
    throw new ApiError(400, "invalid_services", "One or more services are invalid");
  }

  const weekday = new Date(`${bookingDate}T00:00:00Z`).getUTCDay();
  const totalDuration =
    services.reduce((sum: number, service: any) => sum + Number(service.duration_minutes), 0) +
    Number(config.buffer_time_minutes ?? 0);

  let staffQuery = adminClient
    .from("staff_members")
    .select("id, display_name")
    .eq("salon_id", salonId)
    .eq("is_active", true);

  if (requestedStaffId) {
    staffQuery = staffQuery.eq("id", requestedStaffId);
  }

  const [{ data: operatingHours }, { data: salonBreaks }, { data: staffMembers }] = await Promise.all([
    adminClient
      .from("salon_operating_hours")
      .select("*")
      .eq("salon_id", salonId)
      .eq("weekday", weekday)
      .maybeSingle(),
    adminClient
      .from("salon_break_times")
      .select("*")
      .eq("salon_id", salonId)
      .eq("weekday", weekday),
    staffQuery,
  ]);

  const activeStaff = staffMembers ?? [];

  if (!operatingHours?.is_open) {
    return [];
  }

  if (!activeStaff.length) {
    return [];
  }

  const staffIds = activeStaff.map((staff: any) => staff.id);

  const [{ data: staffAvailability }, { data: staffBreaks }, { data: bookings }] = await Promise.all([
    adminClient
      .from("staff_availability")
      .select("*")
      .eq("weekday", weekday)
      .in("staff_member_id", staffIds),
    adminClient
      .from("staff_break_times")
      .select("*")
      .eq("weekday", weekday)
      .in("staff_member_id", staffIds),
    adminClient
      .from("bookings")
      .select("staff_member_id, starts_at, ends_at, status")
      .eq("salon_id", salonId)
      .eq("booking_date", bookingDate)
      .in("staff_member_id", staffIds),
  ]);

  const now = getZonedNow(salon.timezone);
  const selectedDate = bookingDate;
  const openMinutes = toMinutes(operatingHours.opens_at);
  const closeMinutes = toMinutes(operatingHours.closes_at);

  if (selectedDate < now.date || daysBetween(now.date, selectedDate) > Number(config.max_advance_days)) {
    return [];
  }

  const staffAvailabilityById = groupBy(staffAvailability ?? [], "staff_member_id");
  const staffBreaksById = groupBy(staffBreaks ?? [], "staff_member_id");
  const bookingsByStaffId = groupBy(
    (bookings ?? []).filter((booking: any) => ACTIVE_BOOKING_STATUSES.has(booking.status)),
    "staff_member_id",
  );

  const slots = [];

  for (
    let start = openMinutes;
    start + totalDuration <= closeMinutes;
    start += Number(config.time_slot_interval_minutes)
  ) {
    const end = start + totalDuration;
    const startLabel = formatMinutes(start);
    const endLabel = formatMinutes(end);

    let available = false;
    let reason = "No staff available";

    if (
      selectedDate === now.date &&
      start < now.minutes + Number(config.min_advance_minutes)
    ) {
      slots.push({ time: startLabel, endTime: endLabel, available: false, reason: "Advance window closed" });
      continue;
    }

    if (overlapsAny(start, end, salonBreaks ?? [], "start_time", "end_time")) {
      slots.push({ time: startLabel, endTime: endLabel, available: false, reason: "Salon break" });
      continue;
    }

    for (const staff of activeStaff) {
      const availability = (staffAvailabilityById[staff.id] ?? [])[0];
      if (!availability?.is_available) {
        continue;
      }

      const availabilityStart = toMinutes(availability.start_time);
      const availabilityEnd = toMinutes(availability.end_time);

      if (start < availabilityStart || end > availabilityEnd) {
        reason = "Outside staff availability";
        continue;
      }

      if (overlapsAny(start, end, staffBreaksById[staff.id] ?? [], "start_time", "end_time")) {
        reason = "Staff break";
        continue;
      }

      const hasOverlap = (bookingsByStaffId[staff.id] ?? []).some((booking: any) => {
        const bookingStart = zonedMinutes(booking.starts_at, salon.timezone);
        const bookingEnd = zonedMinutes(booking.ends_at, salon.timezone);
        return start < bookingEnd && end > bookingStart;
      });

      if (hasOverlap) {
        reason = "Already booked";
        continue;
      }

      available = true;
      reason = "";
      break;
    }

    slots.push({
      time: startLabel,
      endTime: endLabel,
      available,
      reason: available ? undefined : reason,
    });
  }

  return slots;
}

function toMinutes(value: string) {
  const [hours, minutes] = value.slice(0, 5).split(":").map(Number);
  return hours * 60 + minutes;
}

function formatMinutes(value: number) {
  const hours = Math.floor(value / 60)
    .toString()
    .padStart(2, "0");
  const minutes = Math.floor(value % 60)
    .toString()
    .padStart(2, "0");
  return `${hours}:${minutes}`;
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

function overlapsAny(start: number, end: number, items: any[], startKey: string, endKey: string) {
  return items.some((item) => {
    const itemStart = toMinutes(item[startKey]);
    const itemEnd = toMinutes(item[endKey]);
    return start < itemEnd && end > itemStart;
  });
}

function getZonedNow(timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date());

  const map = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return {
    date: `${map.year}-${map.month}-${map.day}`,
    minutes: Number(map.hour) * 60 + Number(map.minute),
  };
}

function zonedMinutes(iso: string, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date(iso));

  const map = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return Number(map.hour) * 60 + Number(map.minute);
}

function daysBetween(startDate: string, endDate: string) {
  const start = new Date(`${startDate}T00:00:00Z`).getTime();
  const end = new Date(`${endDate}T00:00:00Z`).getTime();
  return Math.floor((end - start) / (24 * 60 * 60 * 1000));
}
