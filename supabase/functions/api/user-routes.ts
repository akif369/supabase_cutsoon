import type { Hono } from "jsr:@hono/hono";
import { requireAuth } from "../_shared/auth.ts";
import { ApiError } from "../_shared/errors.ts";
import { logNotification, sendEmail } from "../_shared/notifications.ts";
import {
  ensureBookingAccess,
  getRequestContext,
  hydrateBookings,
  optionalString,
  pagination,
  parseJsonBody,
  requireString,
  requireStringArray,
} from "./helpers.ts";

export function registerUserRoutes(app: Hono<any>) {
  app.get("/auth/me", async (c) => {
    const context = getRequestContext(c);
    const { profile, user } = requireAuth(context);
    return c.json({
      id: user.id,
      email: user.email,
      profile,
    });
  });

  app.get("/users/me", async (c) => {
    const context = getRequestContext(c);
    const { profile } = requireAuth(context);
    const { data: bookings, error } = await context.adminClient
      .from("bookings")
      .select("status")
      .eq("customer_id", profile.id);

    if (error) {
      throw new ApiError(500, "booking_stats_failed", "Unable to load booking stats");
    }

    const stats = (bookings ?? []).reduce(
      (accumulator: any, booking: any) => {
        accumulator.totalBookings += 1;
        if (["pending", "confirmed", "in_progress"].includes(booking.status)) {
          accumulator.upcomingBookings += 1;
        }
        if (booking.status === "completed") {
          accumulator.completedBookings += 1;
        }
        return accumulator;
      },
      {
        totalBookings: 0,
        upcomingBookings: 0,
        completedBookings: 0,
      },
    );

    return c.json({ ...profile, stats });
  });

  app.patch("/users/me", async (c) => {
    const context = getRequestContext(c);
    const { profile } = requireAuth(context);
    const body = await parseJsonBody<Record<string, unknown>>(c);

    const patch: Record<string, unknown> = {};
    if (typeof body.fullName === "string") {
      patch.full_name = body.fullName.trim();
    }
    if (typeof body.phone === "string") {
      patch.phone = body.phone.trim();
    }
    if (typeof body.avatarUrl === "string") {
      patch.avatar_url = body.avatarUrl.trim();
    }
    if (typeof body.location === "string") {
      patch.location = body.location.trim();
    }

    const { data, error } = await context.adminClient
      .from("profiles")
      .update(patch)
      .eq("id", profile.id)
      .select("*")
      .single();

    if (error) {
      throw new ApiError(500, "profile_update_failed", "Unable to update profile");
    }

    return c.json(data);
  });

  app.get("/users/me/bookings", async (c) => {
    const context = getRequestContext(c);
    const { profile } = requireAuth(context);
    const { from, to, page, pageSize } = pagination(c);

    let query = context.adminClient
      .from("bookings")
      .select("*", { count: "exact" })
      .eq("customer_id", profile.id)
      .order("starts_at", { ascending: false })
      .range(from, to);

    const status = c.req.query("status");
    if (status) {
      query = query.eq("status", status);
    }

    const { data, error, count } = await query;
    if (error) {
      throw new ApiError(500, "booking_list_failed", "Unable to load bookings");
    }

    return c.json({
      data: await hydrateBookings(context.adminClient, data ?? []),
      meta: { page, pageSize, total: count ?? 0 },
    });
  });

  app.post("/bookings", async (c) => {
    const context = getRequestContext(c);
    const { profile } = requireAuth(context);
    const body = await parseJsonBody<Record<string, unknown>>(c);

    const salonId = requireString(body.salonId, "salonId");
    const serviceIds = requireStringArray(body.serviceIds, "serviceIds");
    const bookingDate = requireString(body.date, "date");
    const startTime = requireString(body.startTime, "startTime");
    const staffId = optionalString(body.staffId);
    const notes = optionalString(body.notes);
    const idempotencyKey =
      c.req.header("Idempotency-Key") ??
      `booking:${profile.id}:${salonId}:${bookingDate}:${startTime}:${serviceIds.join(",")}`;

    const { data, error } = await context.userClient.rpc("create_booking", {
      p_salon_id: salonId,
      p_service_ids: serviceIds,
      p_booking_date: bookingDate,
      p_start_time: startTime,
      p_staff_member_id: staffId ?? null,
      p_notes: notes ?? null,
      p_idempotency_key: idempotencyKey,
    });

    if (error) {
      throw new ApiError(400, "booking_create_failed", error.message);
    }

    const bookingId = data.id;
    const { data: booking } = await context.adminClient
      .from("bookings")
      .select("*")
      .eq("id", bookingId)
      .single();
    const [{ data: salon }, { data: services }, { data: staff }] = await Promise.all([
      context.adminClient.from("salons").select("name, contact_email").eq("id", salonId).maybeSingle(),
      context.adminClient
        .from("services")
        .select("name")
        .in("id", serviceIds),
      context.adminClient.from("staff_members").select("display_name").eq("id", data.staffMemberId).maybeSingle(),
    ]);

    if (profile.email && booking) {
      try {
        const serviceNames = (services ?? []).map((service: any) => service.name).join(", ");
        await sendEmail({
          to: profile.email,
          subject: "CutSoon booking created",
          html: `<p>Your booking at <strong>${salon?.name ?? "CutSoon"}</strong> is pending.</p>
                 <p>Date: ${booking.booking_date}</p>
                 <p>Time: ${data.startTime} - ${data.endTime}</p>
                 <p>Services: ${serviceNames}</p>
                 <p>Staff: ${staff?.display_name ?? "Assigned staff"}</p>`,
        });

        await logNotification(context.adminClient, {
          booking_id: booking.id,
          user_id: profile.id,
          salon_id: booking.salon_id,
          channel: "email",
          kind: "booking_created",
          recipient: profile.email,
          subject: "CutSoon booking created",
          body: { bookingId: booking.id },
          status: "sent",
          sent_at: new Date().toISOString(),
        });
      } catch (notificationError) {
        console.error("booking-created email failed", notificationError);
      }
    }

    return c.json(data, 201);
  });

  app.get("/bookings/:id", async (c) => {
    const context = getRequestContext(c);
    requireAuth(context);
    const booking = await ensureBookingAccess(context, c.req.param("id"));
    const hydrated = await hydrateBookings(context.adminClient, [booking]);
    return c.json(hydrated[0]);
  });

  app.post("/bookings/:id/cancel", async (c) => {
    const context = getRequestContext(c);
    const { profile } = requireAuth(context);
    const booking = await ensureBookingAccess(context, c.req.param("id"));
    const body = await parseJsonBody<Record<string, unknown>>(c).catch(() => ({}));

    if (!["pending", "confirmed"].includes(booking.status)) {
      throw new ApiError(400, "invalid_booking_state", "This booking can no longer be cancelled");
    }

    const status = booking.customer_id === profile.id ? "cancelled" : "cancelled_by_salon";
    const { data, error } = await context.adminClient
      .from("bookings")
      .update({
        status,
        cancelled_at: new Date().toISOString(),
        notes: optionalString(body.reason) ?? booking.notes,
      })
      .eq("id", booking.id)
      .select("*")
      .single();

    if (error) {
      throw new ApiError(500, "booking_cancel_failed", "Unable to cancel booking");
    }

    return c.json(data);
  });

  app.post("/payments/intent", async (c) => {
    const context = getRequestContext(c);
    requireAuth(context);
    const body = await parseJsonBody<Record<string, unknown>>(c);
    const bookingId = requireString(body.bookingId, "bookingId");
    const method = requireString(body.method, "method");
    const booking = await ensureBookingAccess(context, bookingId);

    if (method !== "pay_on_cut") {
      return c.json(
        {
          status: "coming_soon",
          message: "Online payments are not enabled yet. Show 'Coming Soon' in checkout.",
        },
        501,
      );
    }

    const { data, error } = await context.adminClient
      .from("payments")
      .insert({
        booking_id: bookingId,
        method,
        amount: booking.total_price,
        currency: booking.currency,
        status: "pending",
        payload: {
          message: "Pay on cut selected",
        },
      })
      .select("*")
      .single();

    if (error) {
      throw new ApiError(500, "payment_intent_failed", "Unable to create payment intent");
    }

    await context.adminClient
      .from("bookings")
      .update({
        payment_method: method,
        payment_status: "pending",
      })
      .eq("id", bookingId);

    return c.json(data, 201);
  });

  app.get("/payments/:bookingId", async (c) => {
    const context = getRequestContext(c);
    requireAuth(context);
    await ensureBookingAccess(context, c.req.param("bookingId"));
    const { data, error } = await context.adminClient
      .from("payments")
      .select("*")
      .eq("booking_id", c.req.param("bookingId"))
      .order("created_at", { ascending: false });

    if (error) {
      throw new ApiError(500, "payment_lookup_failed", "Unable to load payment status");
    }

    return c.json({ data: data ?? [] });
  });

  app.post("/bookings/:id/review", async (c) => {
    const context = getRequestContext(c);
    const { profile } = requireAuth(context);
    const booking = await ensureBookingAccess(context, c.req.param("id"));
    const body = await parseJsonBody<Record<string, unknown>>(c);

    if (booking.customer_id !== profile.id) {
      throw new ApiError(403, "forbidden", "Only the booking customer can leave a review");
    }

    if (booking.status !== "completed") {
      throw new ApiError(400, "invalid_booking_state", "Reviews can only be added to completed bookings");
    }

    const { data: existingReview } = await context.adminClient
      .from("reviews")
      .select("id")
      .eq("booking_id", booking.id)
      .maybeSingle();

    if (existingReview) {
      throw new ApiError(409, "review_exists", "A review already exists for this booking");
    }

    const rating = Number(body.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      throw new ApiError(400, "validation_error", "rating must be an integer between 1 and 5");
    }

    const { data, error } = await context.adminClient
      .from("reviews")
      .insert({
        booking_id: booking.id,
        salon_id: booking.salon_id,
        customer_id: profile.id,
        rating,
        comment: optionalString(body.comment) ?? null,
      })
      .select("*")
      .single();

    if (error) {
      throw new ApiError(500, "review_create_failed", "Unable to create review");
    }

    return c.json(data, 201);
  });
}
