import type { Hono } from "jsr:@hono/hono";
import { assertSalonOwnership, assertStaffSelf, requireAuth, requireRole } from "../_shared/auth.ts";
import { ApiError } from "../_shared/errors.ts";
import {
  ensureBookingAccess,
  getRequestContext,
  hydrateBookings,
  normalizeActionStatus,
  optionalString,
  parseJsonBody,
  requireString,
  todayInTimeZone,
} from "./helpers.ts";

export function registerManagementRoutes(app: Hono<any>) {
  app.get("/owner/salons", async (c) => {
    const context = getRequestContext(c);
    const profile = requireRole(context, ["salon_owner", "admin"]);
    let query = context.adminClient.from("salons").select("*").order("created_at", { ascending: false });
    if (profile.role !== "admin") {
      query = query.eq("owner_id", profile.id);
    }
    const { data, error } = await query;
    if (error) {
      throw new ApiError(500, "owner_salon_list_failed", "Unable to load owner salons");
    }
    return c.json({ data: data ?? [] });
  });

  app.get("/owner/salons/:id", async (c) => {
    const context = getRequestContext(c);
    requireRole(context, ["salon_owner", "admin"]);
    const salonId = c.req.param("id");
    await assertSalonOwnership(context, salonId);

    const { data: salon, error } = await context.adminClient.from("salons").select("*").eq("id", salonId).single();
    if (error) {
      throw new ApiError(500, "owner_salon_lookup_failed", "Unable to load salon");
    }

    const today = todayInTimeZone(salon.timezone);
    const [{ count: todayBookings }, { data: completedBookings }] = await Promise.all([
      context.adminClient
        .from("bookings")
        .select("id", { count: "exact", head: true })
        .eq("salon_id", salonId)
        .eq("booking_date", today),
      context.adminClient
        .from("bookings")
        .select("total_price")
        .eq("salon_id", salonId)
        .eq("status", "completed"),
    ]);

    const totalRevenue = (completedBookings ?? []).reduce(
      (sum: number, booking: any) => sum + Number(booking.total_price),
      0,
    );

    return c.json({
      ...salon,
      stats: {
        todayBookings: todayBookings ?? 0,
        totalRevenue,
      },
    });
  });

  app.patch("/owner/salons/:id", async (c) => {
    const context = getRequestContext(c);
    requireRole(context, ["salon_owner", "admin"]);
    const salonId = c.req.param("id");
    await assertSalonOwnership(context, salonId);
    const body = await parseJsonBody<Record<string, unknown>>(c);

    const patch = {
      name: optionalString(body.name),
      description: optionalString(body.description),
      city: optionalString(body.city),
      area: optionalString(body.area),
      address_line: optionalString(body.addressLine),
      hero_image_url: optionalString(body.heroImageUrl),
      contact_email: optionalString(body.contactEmail),
      contact_phone: optionalString(body.contactPhone),
      timezone: optionalString(body.timezone),
      amenities: Array.isArray(body.amenities) ? body.amenities : undefined,
      image_urls: Array.isArray(body.imageUrls) ? body.imageUrls : undefined,
    };

    const { data, error } = await context.adminClient
      .from("salons")
      .update(cleanPatch(patch))
      .eq("id", salonId)
      .select("*")
      .single();

    if (error) {
      throw new ApiError(500, "owner_salon_update_failed", "Unable to update salon");
    }

    return c.json(data);
  });

  app.get("/owner/salons/:id/config", async (c) => {
    const context = getRequestContext(c);
    requireRole(context, ["salon_owner", "admin"]);
    const salonId = c.req.param("id");
    await assertSalonOwnership(context, salonId);

    const [configResult, hoursResult, breaksResult] = await Promise.all([
      context.adminClient.from("salon_configs").select("*").eq("salon_id", salonId).maybeSingle(),
      context.adminClient.from("salon_operating_hours").select("*").eq("salon_id", salonId).order("weekday"),
      context.adminClient.from("salon_break_times").select("*").eq("salon_id", salonId).order("weekday"),
    ]);

    return c.json({
      config: configResult.data,
      operatingHours: hoursResult.data ?? [],
      breakTimes: breaksResult.data ?? [],
    });
  });

  app.patch("/owner/salons/:id/config", async (c) => {
    const context = getRequestContext(c);
    requireRole(context, ["salon_owner", "admin"]);
    const salonId = c.req.param("id");
    await assertSalonOwnership(context, salonId);
    const body = await parseJsonBody<Record<string, any>>(c);

    const configPatch = cleanPatch({
      currency: optionalString(body.currency),
      time_slot_interval_minutes: numberOrUndefined(body.timeSlotIntervalMinutes),
      buffer_time_minutes: numberOrUndefined(body.bufferTimeMinutes),
      max_advance_days: numberOrUndefined(body.maxAdvanceDays),
      min_advance_minutes: numberOrUndefined(body.minAdvanceMinutes),
      cancellation_notice_minutes: numberOrUndefined(body.cancellationNoticeMinutes),
    });

    if (Object.keys(configPatch).length) {
      await context.adminClient.from("salon_configs").update(configPatch).eq("salon_id", salonId);
    }

    if (Array.isArray(body.operatingHours)) {
      await context.adminClient.from("salon_operating_hours").delete().eq("salon_id", salonId);
      await context.adminClient.from("salon_operating_hours").insert(
        body.operatingHours.map((item: any) => ({
          salon_id: salonId,
          weekday: item.weekday,
          is_open: item.isOpen,
          opens_at: item.isOpen ? item.opensAt : null,
          closes_at: item.isOpen ? item.closesAt : null,
        })),
      );
    }

    if (Array.isArray(body.breakTimes)) {
      await context.adminClient.from("salon_break_times").delete().eq("salon_id", salonId);
      if (body.breakTimes.length) {
        await context.adminClient.from("salon_break_times").insert(
          body.breakTimes.map((item: any) => ({
            salon_id: salonId,
            weekday: item.weekday,
            start_time: item.startTime,
            end_time: item.endTime,
          })),
        );
      }
    }

    return c.json({ success: true });
  });

  app.get("/owner/salons/:id/services", async (c) => {
    const context = getRequestContext(c);
    requireRole(context, ["salon_owner", "admin"]);
    await assertSalonOwnership(context, c.req.param("id"));
    const { data, error } = await context.adminClient
      .from("services")
      .select("*")
      .eq("salon_id", c.req.param("id"))
      .order("created_at");

    if (error) {
      throw new ApiError(500, "owner_service_list_failed", "Unable to load services");
    }

    return c.json({ data: data ?? [] });
  });

  app.post("/owner/salons/:id/services", async (c) => {
    const context = getRequestContext(c);
    requireRole(context, ["salon_owner", "admin"]);
    const salonId = c.req.param("id");
    await assertSalonOwnership(context, salonId);
    const body = await parseJsonBody<Record<string, unknown>>(c);

    const { data, error } = await context.adminClient
      .from("services")
      .insert({
        salon_id: salonId,
        name: requireString(body.name, "name"),
        description: optionalString(body.description) ?? null,
        price: Number(body.price),
        duration_minutes: Number(body.durationMinutes),
        category: optionalString(body.category) ?? null,
      })
      .select("*")
      .single();

    if (error) {
      throw new ApiError(500, "owner_service_create_failed", "Unable to create service");
    }

    return c.json(data, 201);
  });

  app.patch("/owner/services/:serviceId", async (c) => {
    const context = getRequestContext(c);
    requireRole(context, ["salon_owner", "admin"]);
    const serviceId = c.req.param("serviceId");
    const { data: service, error: serviceError } = await context.adminClient
      .from("services")
      .select("id, salon_id")
      .eq("id", serviceId)
      .maybeSingle();
    if (serviceError) {
      throw new ApiError(500, "service_lookup_failed", "Unable to load service");
    }
    if (!service) {
      throw new ApiError(404, "service_not_found", "Service not found");
    }
    await assertSalonOwnership(context, service.salon_id);
    const body = await parseJsonBody<Record<string, unknown>>(c);

    const { data, error } = await context.adminClient
      .from("services")
      .update(
        cleanPatch({
          name: optionalString(body.name),
          description: optionalString(body.description),
          price: numberOrUndefined(body.price),
          duration_minutes: numberOrUndefined(body.durationMinutes),
          category: optionalString(body.category),
          is_active: typeof body.isActive === "boolean" ? body.isActive : undefined,
        }),
      )
      .eq("id", serviceId)
      .select("*")
      .single();

    if (error) {
      throw new ApiError(500, "owner_service_update_failed", "Unable to update service");
    }

    return c.json(data);
  });

  app.delete("/owner/services/:serviceId", async (c) => {
    const context = getRequestContext(c);
    requireRole(context, ["salon_owner", "admin"]);
    const serviceId = c.req.param("serviceId");
    const { data: service, error: serviceError } = await context.adminClient
      .from("services")
      .select("id, salon_id")
      .eq("id", serviceId)
      .maybeSingle();
    if (serviceError) {
      throw new ApiError(500, "service_lookup_failed", "Unable to load service");
    }
    if (!service) {
      throw new ApiError(404, "service_not_found", "Service not found");
    }
    await assertSalonOwnership(context, service.salon_id);
    await context.adminClient.from("services").delete().eq("id", serviceId);
    return c.json({ success: true });
  });

  app.get("/owner/salons/:id/staff", async (c) => {
    const context = getRequestContext(c);
    requireRole(context, ["salon_owner", "admin"]);
    const salonId = c.req.param("id");
    await assertSalonOwnership(context, salonId);
    const { data, error } = await context.adminClient
      .from("staff_members")
      .select("*")
      .eq("salon_id", salonId)
      .order("display_name");

    if (error) {
      throw new ApiError(500, "owner_staff_list_failed", "Unable to load staff");
    }

    return c.json({ data: data ?? [] });
  });

  app.post("/owner/salons/:id/staff", async (c) => {
    const context = getRequestContext(c);
    requireRole(context, ["salon_owner", "admin"]);
    const salonId = c.req.param("id");
    await assertSalonOwnership(context, salonId);
    const body = await parseJsonBody<Record<string, unknown>>(c);

    const { data, error } = await context.adminClient
      .from("staff_members")
      .insert({
        salon_id: salonId,
        profile_id: optionalString(body.profileId) ?? null,
        display_name: requireString(body.displayName, "displayName"),
        bio: optionalString(body.bio) ?? null,
        avatar_url: optionalString(body.avatarUrl) ?? null,
        specialties: Array.isArray(body.specialties) ? body.specialties : [],
      })
      .select("*")
      .single();

    if (error) {
      throw new ApiError(500, "owner_staff_create_failed", "Unable to create staff member");
    }

    return c.json(data, 201);
  });

  app.patch("/owner/staff/:id", async (c) => {
    const context = getRequestContext(c);
    requireRole(context, ["salon_owner", "admin"]);
    const staffId = c.req.param("id");
    const { data: staff, error: staffError } = await context.adminClient
      .from("staff_members")
      .select("id, salon_id")
      .eq("id", staffId)
      .maybeSingle();
    if (staffError) {
      throw new ApiError(500, "staff_lookup_failed", "Unable to load staff member");
    }
    if (!staff) {
      throw new ApiError(404, "staff_not_found", "Staff member not found");
    }
    await assertSalonOwnership(context, staff.salon_id);
    const body = await parseJsonBody<Record<string, unknown>>(c);

    const { data, error } = await context.adminClient
      .from("staff_members")
      .update(
        cleanPatch({
          profile_id: optionalString(body.profileId),
          display_name: optionalString(body.displayName),
          bio: optionalString(body.bio),
          avatar_url: optionalString(body.avatarUrl),
          specialties: Array.isArray(body.specialties) ? body.specialties : undefined,
          is_active: typeof body.isActive === "boolean" ? body.isActive : undefined,
        }),
      )
      .eq("id", staffId)
      .select("*")
      .single();

    if (error) {
      throw new ApiError(500, "owner_staff_update_failed", "Unable to update staff member");
    }

    return c.json(data);
  });

  app.patch("/owner/staff/:id/availability", async (c) => {
    const context = getRequestContext(c);
    requireRole(context, ["salon_owner", "admin"]);
    const staffId = c.req.param("id");
    const { data: staff, error: staffError } = await context.adminClient
      .from("staff_members")
      .select("id, salon_id")
      .eq("id", staffId)
      .maybeSingle();
    if (staffError) {
      throw new ApiError(500, "staff_lookup_failed", "Unable to load staff member");
    }
    if (!staff) {
      throw new ApiError(404, "staff_not_found", "Staff member not found");
    }
    await assertSalonOwnership(context, staff.salon_id);
    const body = await parseJsonBody<Record<string, any>>(c);

    await context.adminClient.from("staff_availability").delete().eq("staff_member_id", staffId);
    await context.adminClient.from("staff_break_times").delete().eq("staff_member_id", staffId);

    if (Array.isArray(body.availability) && body.availability.length) {
      await context.adminClient.from("staff_availability").insert(
        body.availability.map((item: any) => ({
          staff_member_id: staffId,
          weekday: item.weekday,
          is_available: item.isAvailable,
          start_time: item.isAvailable ? item.startTime : null,
          end_time: item.isAvailable ? item.endTime : null,
        })),
      );
    }

    if (Array.isArray(body.breakTimes) && body.breakTimes.length) {
      await context.adminClient.from("staff_break_times").insert(
        body.breakTimes.map((item: any) => ({
          staff_member_id: staffId,
          weekday: item.weekday,
          start_time: item.startTime,
          end_time: item.endTime,
        })),
      );
    }

    return c.json({ success: true });
  });

  app.get("/owner/salons/:id/bookings/today", async (c) => {
    const context = getRequestContext(c);
    requireRole(context, ["salon_owner", "admin"]);
    const salonId = c.req.param("id");
    await assertSalonOwnership(context, salonId);
    const { data: salon, error: salonError } = await context.adminClient
      .from("salons")
      .select("timezone")
      .eq("id", salonId)
      .maybeSingle();
    if (salonError) {
      throw new ApiError(500, "salon_lookup_failed", "Unable to load salon");
    }
    if (!salon) {
      throw new ApiError(404, "salon_not_found", "Salon not found");
    }
    const today = todayInTimeZone(salon.timezone);
    const { data, error } = await context.adminClient
      .from("bookings")
      .select("*")
      .eq("salon_id", salonId)
      .eq("booking_date", today)
      .order("starts_at");

    if (error) {
      throw new ApiError(500, "owner_today_bookings_failed", "Unable to load today's bookings");
    }

    return c.json({ data: await hydrateBookings(context.adminClient, data ?? []) });
  });

  app.get("/owner/salons/:id/bookings/current-next", async (c) => {
    const context = getRequestContext(c);
    requireRole(context, ["salon_owner", "admin"]);
    const salonId = c.req.param("id");
    await assertSalonOwnership(context, salonId);
    const schedule = await getTodaySchedule(context.adminClient, salonId);
    return c.json(schedule);
  });

  app.post("/owner/bookings/:id/action", async (c) => {
    const context = getRequestContext(c);
    const actor = requireRole(context, ["salon_owner", "admin"]);
    const booking = await ensureBookingAccess(context, c.req.param("id"));
    const body = await parseJsonBody<Record<string, unknown>>(c);
    const status = normalizeActionStatus(requireString(body.action, "action"));

    const { data, error } = await context.adminClient
      .from("bookings")
      .update({ status })
      .eq("id", booking.id)
      .select("*")
      .single();

    if (error) {
      throw new ApiError(500, "owner_booking_action_failed", "Unable to update booking status");
    }

    await context.adminClient.rpc("log_audit_event", {
      actor: actor.id,
      action_name: `booking_${status}`,
      entity_type_name: "booking",
      entity_id_value: booking.id,
      salon_id_value: booking.salon_id,
      metadata_value: { previousStatus: booking.status },
    });

    return c.json(data);
  });

  app.get("/staff/me", async (c) => {
    const context = getRequestContext(c);
    requireAuth(context);
    const staff = await assertStaffSelf(context);
    const { data: salon, error: salonError } = await context.adminClient
      .from("salons")
      .select("timezone")
      .eq("id", staff.salon_id)
      .maybeSingle();
    if (salonError) {
      throw new ApiError(500, "salon_lookup_failed", "Unable to load staff salon");
    }
    if (!salon) {
      throw new ApiError(404, "salon_not_found", "Staff salon not found");
    }
    const [{ count: todayCount }, { count: totalCount }, { count: completedCount }] = await Promise.all([
      context.adminClient
        .from("bookings")
        .select("id", { count: "exact", head: true })
        .eq("staff_member_id", staff.id)
        .eq("booking_date", todayInTimeZone(salon.timezone)),
      context.adminClient
        .from("bookings")
        .select("id", { count: "exact", head: true })
        .eq("staff_member_id", staff.id),
      context.adminClient
        .from("bookings")
        .select("id", { count: "exact", head: true })
        .eq("staff_member_id", staff.id)
        .eq("status", "completed"),
    ]);

    return c.json({
      ...staff,
      stats: {
        totalBookings: totalCount ?? 0,
        todayBookings: todayCount ?? 0,
        completedBookings: completedCount ?? 0,
      },
    });
  });

  app.patch("/staff/me/availability", async (c) => {
    const context = getRequestContext(c);
    requireAuth(context);
    const staff = await assertStaffSelf(context);
    const body = await parseJsonBody<Record<string, any>>(c);

    await context.adminClient.from("staff_availability").delete().eq("staff_member_id", staff.id);
    await context.adminClient.from("staff_break_times").delete().eq("staff_member_id", staff.id);

    if (Array.isArray(body.availability) && body.availability.length) {
      await context.adminClient.from("staff_availability").insert(
        body.availability.map((item: any) => ({
          staff_member_id: staff.id,
          weekday: item.weekday,
          is_available: item.isAvailable,
          start_time: item.isAvailable ? item.startTime : null,
          end_time: item.isAvailable ? item.endTime : null,
        })),
      );
    }

    if (Array.isArray(body.breakTimes) && body.breakTimes.length) {
      await context.adminClient.from("staff_break_times").insert(
        body.breakTimes.map((item: any) => ({
          staff_member_id: staff.id,
          weekday: item.weekday,
          start_time: item.startTime,
          end_time: item.endTime,
        })),
      );
    }

    return c.json({ success: true });
  });

  app.get("/staff/me/bookings/today", async (c) => {
    const context = getRequestContext(c);
    requireAuth(context);
    const staff = await assertStaffSelf(context);
    const schedule = await getTodaySchedule(context.adminClient, staff.salon_id, staff.id);
    return c.json({ data: schedule.todaySchedule });
  });

  app.get("/staff/me/bookings/current-next", async (c) => {
    const context = getRequestContext(c);
    requireAuth(context);
    const staff = await assertStaffSelf(context);
    const schedule = await getTodaySchedule(context.adminClient, staff.salon_id, staff.id);
    return c.json(schedule);
  });

  app.post("/staff/bookings/:id/action", async (c) => {
    const context = getRequestContext(c);
    requireAuth(context);
    const staff = await assertStaffSelf(context);
    const booking = await ensureBookingAccess(context, c.req.param("id"));
    if (booking.staff_member_id !== staff.id) {
      throw new ApiError(403, "forbidden", "You can only update your own bookings");
    }

    const body = await parseJsonBody<Record<string, unknown>>(c);
    const status = normalizeActionStatus(requireString(body.action, "action"));

    const { data, error } = await context.adminClient
      .from("bookings")
      .update({ status })
      .eq("id", booking.id)
      .select("*")
      .single();

    if (error) {
      throw new ApiError(500, "staff_booking_action_failed", "Unable to update booking status");
    }

    return c.json(data);
  });

  app.get("/admin/summary", async (c) => {
    const context = getRequestContext(c);
    requireRole(context, ["admin"]);

    const [
      { count: totalSalons },
      { count: totalUsers },
      { count: totalBookings },
      { data: completedBookings },
    ] = await Promise.all([
      context.adminClient.from("salons").select("id", { count: "exact", head: true }),
      context.adminClient.from("profiles").select("id", { count: "exact", head: true }),
      context.adminClient.from("bookings").select("id", { count: "exact", head: true }),
      context.adminClient.from("bookings").select("total_price").eq("status", "completed"),
    ]);

    return c.json({
      totalSalons: totalSalons ?? 0,
      totalUsers: totalUsers ?? 0,
      totalBookings: totalBookings ?? 0,
      totalRevenue: (completedBookings ?? []).reduce((sum: number, booking: any) => sum + Number(booking.total_price), 0),
    });
  });

  app.get("/admin/salons", async (c) => {
    const context = getRequestContext(c);
    requireRole(context, ["admin"]);
    const { data, error } = await context.adminClient
      .from("salons")
      .select("*")
      .order("created_at", { ascending: false });

    if (error) {
      throw new ApiError(500, "admin_salon_list_failed", "Unable to load salons");
    }

    return c.json({ data: data ?? [] });
  });

  app.get("/admin/salons/pending-approvals", async (c) => {
    const context = getRequestContext(c);
    requireRole(context, ["admin"]);
    const { data, error } = await context.adminClient
      .from("salons")
      .select("*")
      .eq("status", "pending")
      .order("created_at");

    if (error) {
      throw new ApiError(500, "admin_pending_salons_failed", "Unable to load pending salons");
    }

    return c.json({ data: data ?? [] });
  });

  app.post("/admin/salons/:id/approve", async (c) => {
    const context = getRequestContext(c);
    const admin = requireRole(context, ["admin"]);
    const { data, error } = await context.adminClient
      .from("salons")
      .update({ status: "approved" })
      .eq("id", c.req.param("id"))
      .select("*")
      .single();

    if (error) {
      throw new ApiError(500, "admin_salon_approve_failed", "Unable to approve salon");
    }

    await context.adminClient.rpc("log_audit_event", {
      actor: admin.id,
      action_name: "salon_approved",
      entity_type_name: "salon",
      entity_id_value: data.id,
      salon_id_value: data.id,
      metadata_value: {},
    });

    return c.json(data);
  });

  app.post("/admin/salons/:id/reject", async (c) => {
    const context = getRequestContext(c);
    const admin = requireRole(context, ["admin"]);
    const body = await parseJsonBody<Record<string, unknown>>(c).catch(() => ({}));
    const { data, error } = await context.adminClient
      .from("salons")
      .update({
        status: "rejected",
        metadata: { rejectionReason: optionalString(body.reason) ?? null },
      })
      .eq("id", c.req.param("id"))
      .select("*")
      .single();

    if (error) {
      throw new ApiError(500, "admin_salon_reject_failed", "Unable to reject salon");
    }

    await context.adminClient.rpc("log_audit_event", {
      actor: admin.id,
      action_name: "salon_rejected",
      entity_type_name: "salon",
      entity_id_value: data.id,
      salon_id_value: data.id,
      metadata_value: { reason: optionalString(body.reason) ?? null },
    });

    return c.json(data);
  });

  app.get("/admin/platform-settings", async (c) => {
    const context = getRequestContext(c);
    requireRole(context, ["admin"]);
    const { data, error } = await context.adminClient.from("platform_settings").select("*").single();
    if (error) {
      throw new ApiError(500, "admin_settings_lookup_failed", "Unable to load platform settings");
    }
    return c.json(data);
  });

  app.patch("/admin/platform-settings", async (c) => {
    const context = getRequestContext(c);
    requireRole(context, ["admin"]);
    const body = await parseJsonBody<Record<string, unknown>>(c);
    const { data, error } = await context.adminClient
      .from("platform_settings")
      .update(
        cleanPatch({
          commission_rate: numberOrUndefined(body.commissionRate),
          global_min_advance_minutes: numberOrUndefined(body.globalMinAdvanceMinutes),
          global_max_advance_days: numberOrUndefined(body.globalMaxAdvanceDays),
          support_email: optionalString(body.supportEmail),
          support_phone: optionalString(body.supportPhone),
        }),
      )
      .eq("id", true)
      .select("*")
      .single();

    if (error) {
      throw new ApiError(500, "admin_settings_update_failed", "Unable to update platform settings");
    }

    return c.json(data);
  });

  app.get("/admin/reports", async (c) => {
    const context = getRequestContext(c);
    requireRole(context, ["admin"]);
    const [{ data: bookings }, { data: salons }] = await Promise.all([
      context.adminClient.from("bookings").select("booking_date, total_price, status, salon_id"),
      context.adminClient.from("salons").select("id, city"),
    ]);

    const cityBySalonId = Object.fromEntries((salons ?? []).map((salon: any) => [salon.id, salon.city]));
    const revenueByMonth = (bookings ?? []).reduce<Record<string, number>>((accumulator, booking: any) => {
      if (booking.status !== "completed") {
        return accumulator;
      }
      const month = booking.booking_date.slice(0, 7);
      accumulator[month] = (accumulator[month] ?? 0) + Number(booking.total_price);
      return accumulator;
    }, {});

    const bookingsByCity = (bookings ?? []).reduce<Record<string, number>>((accumulator, booking: any) => {
      const city = cityBySalonId[booking.salon_id] ?? "Unknown";
      accumulator[city] = (accumulator[city] ?? 0) + 1;
      return accumulator;
    }, {});

    return c.json({ revenueByMonth, bookingsByCity });
  });
}

async function getTodaySchedule(adminClient: any, salonId: string, staffMemberId?: string) {
  const { data: salon, error } = await adminClient.from("salons").select("timezone").eq("id", salonId).maybeSingle();
  if (error) {
    throw new ApiError(500, "salon_lookup_failed", "Unable to load salon schedule");
  }
  if (!salon) {
    throw new ApiError(404, "salon_not_found", "Salon not found");
  }
  const today = todayInTimeZone(salon.timezone);
  let query = adminClient
    .from("bookings")
    .select("*")
    .eq("salon_id", salonId)
    .eq("booking_date", today)
    .order("starts_at");

  if (staffMemberId) {
    query = query.eq("staff_member_id", staffMemberId);
  }

  const { data } = await query;
  const hydrated = await hydrateBookings(adminClient, data ?? []);
  const now = new Date();
  const currentAppointment = hydrated.find((booking: any) => new Date(booking.starts_at) <= now && new Date(booking.ends_at) > now) ?? null;
  const nextAppointment = hydrated.find((booking: any) => new Date(booking.starts_at) > now) ?? null;

  return {
    currentAppointment,
    nextAppointment,
    todaySchedule: hydrated,
  };
}

function cleanPatch<T extends Record<string, unknown>>(value: T) {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined));
}

function numberOrUndefined(value: unknown) {
  if (value === null || value === undefined || value === "") {
    return undefined;
  }

  const numberValue = Number(value);
  return Number.isFinite(numberValue) ? numberValue : undefined;
}
