import { buildRequestContext } from "../_shared/auth.ts";
import { getEnv } from "../_shared/env.ts";
import { logNotification, sendEmail } from "../_shared/notifications.ts";

Deno.serve(async (request) => {
  try {
    const env = getEnv();
    const cronSecret = request.headers.get("x-cron-secret");
    if (env.CRON_SECRET && cronSecret !== env.CRON_SECRET) {
      return json({ error: "Unauthorized" }, 401);
    }

    const context = await buildRequestContext(request);
    const adminClient = context.adminClient;
    const now = new Date();
    const inTwoHours = new Date(now.getTime() + 2 * 60 * 60 * 1000).toISOString();
    const inTwentyFourHours = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();

    const [{ data: nearBookings }, { data: upcomingBookings }] = await Promise.all([
      adminClient
        .from("bookings")
        .select("id, customer_id, salon_id, starts_at, booking_date, reminder_2h_sent_at")
        .gte("starts_at", now.toISOString())
        .lte("starts_at", inTwoHours)
        .is("reminder_2h_sent_at", null)
        .in("status", ["pending", "confirmed"]),
      adminClient
        .from("bookings")
        .select("id, customer_id, salon_id, starts_at, booking_date, reminder_24h_sent_at")
        .gte("starts_at", inTwoHours)
        .lte("starts_at", inTwentyFourHours)
        .is("reminder_24h_sent_at", null)
        .in("status", ["pending", "confirmed"]),
    ]);

    const reminded = await sendReminderBatch(adminClient, nearBookings ?? [], "2h");
    const reminded24h = await sendReminderBatch(adminClient, upcomingBookings ?? [], "24h");

    return json({
      success: true,
      sent2h: reminded,
      sent24h: reminded24h,
    });
  } catch (error) {
    console.error("send-booking-reminders failed", error);
    return json({ error: "Unexpected server error" }, 500);
  }
});

async function sendReminderBatch(adminClient: any, bookings: any[], window: "2h" | "24h") {
  let sent = 0;

  for (const booking of bookings) {
    const [{ data: customer }, { data: salon }] = await Promise.all([
      adminClient.from("profiles").select("id, email, full_name").eq("id", booking.customer_id).maybeSingle(),
      adminClient.from("salons").select("id, name").eq("id", booking.salon_id).maybeSingle(),
    ]);

    if (!customer?.email) {
      continue;
    }

    try {
      await sendEmail({
        to: customer.email,
        subject: `CutSoon reminder: your appointment is in ${window === "2h" ? "less than 2 hours" : "less than 24 hours"}`,
        html: `<p>Hello ${customer.full_name},</p>
               <p>This is a reminder for your appointment at <strong>${salon?.name ?? "CutSoon"}</strong>.</p>
               <p>Appointment date: ${booking.booking_date}</p>`,
      });

      await adminClient
        .from("bookings")
        .update(window === "2h" ? { reminder_2h_sent_at: new Date().toISOString() } : { reminder_24h_sent_at: new Date().toISOString() })
        .eq("id", booking.id);

      await logNotification(adminClient, {
        booking_id: booking.id,
        user_id: customer.id,
        salon_id: booking.salon_id,
        channel: "email",
        kind: `booking_reminder_${window}`,
        recipient: customer.email,
        subject: "CutSoon booking reminder",
        body: { window, bookingId: booking.id },
        status: "sent",
        sent_at: new Date().toISOString(),
      });

      sent += 1;
    } catch (error) {
      console.error("reminder send failed", booking.id, error);
      await logNotification(adminClient, {
        booking_id: booking.id,
        user_id: customer.id,
        salon_id: booking.salon_id,
        channel: "email",
        kind: `booking_reminder_${window}`,
        recipient: customer.email,
        subject: "CutSoon booking reminder",
        body: { window, bookingId: booking.id },
        status: "failed",
        error_message: String(error),
      });
    }
  }

  return sent;
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
    },
  });
}
