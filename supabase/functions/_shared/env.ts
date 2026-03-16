export type AppEnv = {
  SUPABASE_URL: string;
  SUPABASE_ANON_KEY: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
  RESEND_API_KEY?: string;
  RESEND_FROM_EMAIL?: string;
  APP_BASE_URL?: string;
  CRON_SECRET?: string;
};

let cachedEnv: AppEnv | null = null;

export function getEnv(): AppEnv {
  if (cachedEnv) {
    return cachedEnv;
  }

  const env: AppEnv = {
    SUPABASE_URL: mustGet("SUPABASE_URL"),
    SUPABASE_ANON_KEY: mustGet("SUPABASE_ANON_KEY"),
    SUPABASE_SERVICE_ROLE_KEY: mustGet("SUPABASE_SERVICE_ROLE_KEY"),
    RESEND_API_KEY: Deno.env.get("RESEND_API_KEY") ?? undefined,
    RESEND_FROM_EMAIL: Deno.env.get("RESEND_FROM_EMAIL") ?? undefined,
    APP_BASE_URL: Deno.env.get("APP_BASE_URL") ?? undefined,
    CRON_SECRET: Deno.env.get("CRON_SECRET") ?? undefined,
  };

  cachedEnv = env;
  return env;
}

function mustGet(name: string): string {
  const value = Deno.env.get(name);
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }

  return value;
}
