import type { Hono } from "jsr:@hono/hono";
import { ApiError } from "../_shared/errors.ts";
import { calculateAvailableSlots } from "../_shared/availability.ts";
import { getRequestContext, pagination, parseJsonBody } from "./helpers.ts";

export function registerPublicRoutes(app: Hono<any>) {
  app.get("/health", async (c) => {
    const context = getRequestContext(c);
    const { error } = await context.adminClient.from("platform_settings").select("id").limit(1);
    if (error) {
      throw new ApiError(500, "health_check_failed", "Database connectivity check failed");
    }

    return c.json({ status: "ok", service: "cutsoon-backend" });
  });

  app.get("/salons", async (c) => {
    const context = getRequestContext(c);
    const { from, to, page, pageSize } = pagination(c);
    const q = c.req.query("q");
    const city = c.req.query("city");
    const sort = c.req.query("sort") ?? "rating";

    let query = context.adminClient
      .from("salons")
      .select("*", { count: "exact" })
      .eq("status", "approved")
      .range(from, to);

    if (q) {
      query = query.or(`name.ilike.%${q}%,description.ilike.%${q}%`);
    }

    if (city) {
      query = query.ilike("city", `%${city}%`);
    }

    if (sort === "price") {
      query = query.order("premium", { ascending: false }).order("created_at", { ascending: false });
    } else {
      query = query.order("rating_average", { ascending: false }).order("review_count", { ascending: false });
    }

    const { data, error, count } = await query;
    if (error) {
      throw new ApiError(500, "salon_list_failed", "Unable to load salons");
    }

    return c.json({
      data: data ?? [],
      meta: {
        page,
        pageSize,
        total: count ?? 0,
      },
    });
  });

  app.get("/salons/:id", async (c) => {
    const context = getRequestContext(c);
    const salonId = c.req.param("id");

    const [{ data: salon, error: salonError }, { data: services }, { data: staff }, { data: config }, { data: hours }, { data: breaks }] =
      await Promise.all([
        context.adminClient.from("salons").select("*").eq("id", salonId).eq("status", "approved").maybeSingle(),
        context.adminClient.from("services").select("*").eq("salon_id", salonId).eq("is_active", true),
        context.adminClient.from("staff_members").select("*").eq("salon_id", salonId).eq("is_active", true),
        context.adminClient.from("salon_configs").select("*").eq("salon_id", salonId).maybeSingle(),
        context.adminClient.from("salon_operating_hours").select("*").eq("salon_id", salonId).order("weekday"),
        context.adminClient.from("salon_break_times").select("*").eq("salon_id", salonId).order("weekday"),
      ]);

    if (salonError) {
      throw new ApiError(500, "salon_lookup_failed", "Unable to load salon");
    }

    if (!salon) {
      throw new ApiError(404, "salon_not_found", "Salon not found");
    }

    return c.json({
      ...salon,
      services: services ?? [],
      staff: staff ?? [],
      config,
      operatingHours: hours ?? [],
      breakTimes: breaks ?? [],
    });
  });

  app.get("/salons/:id/services", async (c) => {
    const context = getRequestContext(c);
    const { data, error } = await context.adminClient
      .from("services")
      .select("*")
      .eq("salon_id", c.req.param("id"))
      .eq("is_active", true)
      .order("created_at");

    if (error) {
      throw new ApiError(500, "service_list_failed", "Unable to load salon services");
    }

    return c.json({ data: data ?? [] });
  });

  app.get("/salons/:id/staff", async (c) => {
    const context = getRequestContext(c);
    const { data, error } = await context.adminClient
      .from("staff_members")
      .select("*")
      .eq("salon_id", c.req.param("id"))
      .eq("is_active", true)
      .order("display_name");

    if (error) {
      throw new ApiError(500, "staff_list_failed", "Unable to load salon staff");
    }

    return c.json({ data: data ?? [] });
  });

  app.post("/salons/:id/availability/slots", async (c) => {
    const context = getRequestContext(c);
    const salonId = c.req.param("id");
    const body = await parseJsonBody<{ date: string; serviceIds: string[]; staffId?: string }>(c);
    const slots = await calculateAvailableSlots(context.adminClient, salonId, body.date, body.serviceIds, body.staffId);
    return c.json({ slots });
  });

  app.get("/salons/:id/reviews", async (c) => {
    const context = getRequestContext(c);
    const { from, to, page, pageSize } = pagination(c);
    const { data: reviews, error } = await context.adminClient
      .from("reviews")
      .select("id, customer_id, rating, comment, created_at")
      .eq("salon_id", c.req.param("id"))
      .order("created_at", { ascending: false })
      .range(from, to);

    if (error) {
      throw new ApiError(500, "review_list_failed", "Unable to load reviews");
    }

    const customerIds = [...new Set((reviews ?? []).map((review: any) => review.customer_id))];
    const { data: customers } = customerIds.length
      ? await context.adminClient.from("profiles").select("id, full_name, avatar_url").in("id", customerIds)
      : { data: [] };
    const customersById = Object.fromEntries((customers ?? []).map((customer: any) => [customer.id, customer]));

    return c.json({
      data: (reviews ?? []).map((review: any) => ({
        ...review,
        customer: customersById[review.customer_id] ?? null,
      })),
      meta: { page, pageSize },
    });
  });

  app.get("/salons/:id/rating-summary", async (c) => {
    const context = getRequestContext(c);
    const salonId = c.req.param("id");
    const [{ data: salon }, { data: reviews }] = await Promise.all([
      context.adminClient.from("salons").select("rating_average, review_count").eq("id", salonId).maybeSingle(),
      context.adminClient.from("reviews").select("rating").eq("salon_id", salonId),
    ]);

    const distribution = (reviews ?? []).reduce<Record<string, number>>((accumulator, review: any) => {
      const key = String(review.rating);
      accumulator[key] = (accumulator[key] ?? 0) + 1;
      return accumulator;
    }, {});

    return c.json({
      rating: salon?.rating_average ?? 0,
      reviewCount: salon?.review_count ?? 0,
      distribution,
    });
  });
}
