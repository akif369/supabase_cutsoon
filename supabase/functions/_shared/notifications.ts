import { getEnv } from "./env.ts";

export async function sendEmail(params: {
  to: string;
  subject: string;
  html: string;
}) {
  const env = getEnv();
  if (!env.RESEND_API_KEY || !env.RESEND_FROM_EMAIL) {
    return { skipped: true };
  }

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: env.RESEND_FROM_EMAIL,
      to: [params.to],
      subject: params.subject,
      html: params.html,
    }),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Resend request failed: ${text}`);
  }

  return await response.json();
}

export async function logNotification(adminClient: any, payload: Record<string, unknown>) {
  await adminClient.from("notifications").insert(payload);
}
