import { createClient } from "npm:@supabase/supabase-js@2";
import { ApiError } from "./errors.ts";
import { getEnv } from "./env.ts";

type RequestContext = {
  adminClient: ReturnType<typeof createClient>;
  userClient: ReturnType<typeof createClient>;
  authHeader?: string;
  user: any | null;
  profile: any | null;
};

export async function buildRequestContext(request: Request): Promise<RequestContext> {
  const env = getEnv();
  const authHeader = request.headers.get("Authorization") ?? undefined;

  const adminClient = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });

  const userClient = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
    global: authHeader
      ? {
          headers: {
            Authorization: authHeader,
          },
        }
      : undefined,
  });

  if (!authHeader) {
    return {
      adminClient,
      userClient,
      authHeader,
      user: null,
      profile: null,
    };
  }

  const {
    data: { user },
    error: userError,
  } = await userClient.auth.getUser();

  if (userError || !user) {
    throw new ApiError(401, "unauthorized", "Invalid or expired access token");
  }

  const { data: profile, error: profileError } = await adminClient
    .from("profiles")
    .select("*")
    .eq("id", user.id)
    .maybeSingle();

  if (profileError) {
    throw new ApiError(500, "profile_lookup_failed", "Unable to load the authenticated profile");
  }

  if (!profile) {
    throw new ApiError(403, "profile_missing", "Authenticated user does not have a profile");
  }

  return {
    adminClient,
    userClient,
    authHeader,
    user,
    profile,
  };
}

export function requireAuth(context: RequestContext) {
  if (!context.user || !context.profile) {
    throw new ApiError(401, "unauthorized", "Authentication required");
  }

  return {
    user: context.user,
    profile: context.profile,
  };
}

export function requireRole(context: RequestContext, roles: string[]) {
  const { profile } = requireAuth(context);
  if (!roles.includes(profile.role)) {
    throw new ApiError(403, "forbidden", "You do not have access to this resource");
  }

  return profile;
}

export async function assertSalonOwnership(context: RequestContext, salonId: string) {
  const { profile } = requireAuth(context);
  if (profile.role === "admin") {
    return;
  }

  const { data, error } = await context.adminClient
    .from("salons")
    .select("id")
    .eq("id", salonId)
    .eq("owner_id", profile.id)
    .maybeSingle();

  if (error) {
    throw new ApiError(500, "salon_lookup_failed", "Unable to verify salon ownership");
  }

  if (!data) {
    throw new ApiError(403, "forbidden", "You do not manage this salon");
  }
}

export async function assertStaffSelf(context: RequestContext) {
  const { profile } = requireAuth(context);
  const { data, error } = await context.adminClient
    .from("staff_members")
    .select("*")
    .eq("profile_id", profile.id)
    .eq("is_active", true)
    .maybeSingle();

  if (error) {
    throw new ApiError(500, "staff_lookup_failed", "Unable to load staff profile");
  }

  if (!data) {
    throw new ApiError(403, "staff_profile_missing", "Authenticated user is not an active staff member");
  }

  return data;
}
