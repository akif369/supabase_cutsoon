create extension if not exists pgcrypto;
create extension if not exists btree_gist;
create extension if not exists citext;

do $$
begin
  if not exists (select 1 from pg_type where typname = 'app_role') then
    create type public.app_role as enum ('customer', 'salon_owner', 'barber', 'admin');
  end if;

  if not exists (select 1 from pg_type where typname = 'salon_status') then
    create type public.salon_status as enum ('pending', 'approved', 'rejected', 'suspended');
  end if;

  if not exists (select 1 from pg_type where typname = 'booking_status') then
    create type public.booking_status as enum (
      'pending',
      'confirmed',
      'in_progress',
      'completed',
      'cancelled',
      'cancelled_by_salon',
      'no_show'
    );
  end if;

  if not exists (select 1 from pg_type where typname = 'payment_status') then
    create type public.payment_status as enum ('unpaid', 'pending', 'paid', 'failed', 'refunded');
  end if;

  if not exists (select 1 from pg_type where typname = 'payment_method') then
    create type public.payment_method as enum (
      'coming_soon',
      'pay_on_cut',
      'upi',
      'card',
      'netbanking',
      'wallet'
    );
  end if;

  if not exists (select 1 from pg_type where typname = 'notification_status') then
    create type public.notification_status as enum ('queued', 'sent', 'failed', 'skipped');
  end if;
end $$;

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = timezone('utc', now());
  return new;
end;
$$;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email citext,
  phone text,
  full_name text not null default 'Customer',
  role public.app_role not null default 'customer',
  avatar_url text,
  location text,
  status text not null default 'active',
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

create table if not exists public.salons (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles(id) on delete restrict,
  name text not null,
  slug text unique,
  description text,
  contact_email citext,
  contact_phone text,
  city text not null,
  area text,
  address_line text,
  latitude double precision,
  longitude double precision,
  timezone text not null default 'Asia/Kolkata',
  hero_image_url text,
  image_urls text[] not null default '{}',
  amenities text[] not null default '{}',
  premium boolean not null default false,
  status public.salon_status not null default 'pending',
  rating_average numeric(3,2) not null default 0,
  review_count integer not null default 0,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

create table if not exists public.salon_configs (
  salon_id uuid primary key references public.salons(id) on delete cascade,
  currency text not null default 'INR',
  time_slot_interval_minutes integer not null default 15 check (time_slot_interval_minutes > 0),
  buffer_time_minutes integer not null default 5 check (buffer_time_minutes >= 0),
  max_advance_days integer not null default 30 check (max_advance_days >= 1),
  min_advance_minutes integer not null default 30 check (min_advance_minutes >= 0),
  cancellation_notice_minutes integer not null default 120 check (cancellation_notice_minutes >= 0),
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

create table if not exists public.salon_operating_hours (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons(id) on delete cascade,
  weekday smallint not null check (weekday between 0 and 6),
  is_open boolean not null default true,
  opens_at time,
  closes_at time,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  unique (salon_id, weekday),
  check (
    (is_open = false and opens_at is null and closes_at is null)
    or
    (is_open = true and opens_at is not null and closes_at is not null and opens_at < closes_at)
  )
);

create table if not exists public.salon_break_times (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons(id) on delete cascade,
  weekday smallint not null check (weekday between 0 and 6),
  start_time time not null,
  end_time time not null,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  check (start_time < end_time)
);

create table if not exists public.services (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons(id) on delete cascade,
  name text not null,
  description text,
  price numeric(10,2) not null check (price >= 0),
  duration_minutes integer not null check (duration_minutes > 0),
  category text,
  is_active boolean not null default true,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

create table if not exists public.staff_members (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons(id) on delete cascade,
  profile_id uuid references public.profiles(id) on delete set null,
  display_name text not null,
  bio text,
  avatar_url text,
  specialties text[] not null default '{}',
  is_active boolean not null default true,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  unique (salon_id, profile_id)
);

create table if not exists public.staff_availability (
  id uuid primary key default gen_random_uuid(),
  staff_member_id uuid not null references public.staff_members(id) on delete cascade,
  weekday smallint not null check (weekday between 0 and 6),
  is_available boolean not null default true,
  start_time time,
  end_time time,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  unique (staff_member_id, weekday),
  check (
    (is_available = false and start_time is null and end_time is null)
    or
    (is_available = true and start_time is not null and end_time is not null and start_time < end_time)
  )
);

create table if not exists public.staff_break_times (
  id uuid primary key default gen_random_uuid(),
  staff_member_id uuid not null references public.staff_members(id) on delete cascade,
  weekday smallint not null check (weekday between 0 and 6),
  start_time time not null,
  end_time time not null,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  check (start_time < end_time)
);

create table if not exists public.bookings (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.profiles(id) on delete restrict,
  salon_id uuid not null references public.salons(id) on delete restrict,
  staff_member_id uuid not null references public.staff_members(id) on delete restrict,
  booking_date date not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  time_span tstzrange generated always as (tstzrange(starts_at, ends_at, '[)')) stored,
  status public.booking_status not null default 'pending',
  payment_status public.payment_status not null default 'unpaid',
  payment_method public.payment_method not null default 'coming_soon',
  total_price numeric(10,2) not null check (total_price >= 0),
  currency text not null default 'INR',
  notes text,
  source text not null default 'web',
  reminder_24h_sent_at timestamptz,
  reminder_2h_sent_at timestamptz,
  cancelled_at timestamptz,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  check (starts_at < ends_at)
);

create table if not exists public.booking_services (
  booking_id uuid not null references public.bookings(id) on delete cascade,
  service_id uuid not null references public.services(id) on delete restrict,
  price_at_booking numeric(10,2) not null check (price_at_booking >= 0),
  duration_minutes integer not null check (duration_minutes > 0),
  primary key (booking_id, service_id)
);

create table if not exists public.reviews (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null unique references public.bookings(id) on delete cascade,
  salon_id uuid not null references public.salons(id) on delete cascade,
  customer_id uuid not null references public.profiles(id) on delete cascade,
  rating integer not null check (rating between 1 and 5),
  comment text,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

create table if not exists public.payments (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings(id) on delete cascade,
  method public.payment_method not null,
  provider text,
  provider_reference text,
  amount numeric(10,2) not null check (amount >= 0),
  currency text not null default 'INR',
  status public.payment_status not null default 'pending',
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid references public.bookings(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete cascade,
  salon_id uuid references public.salons(id) on delete cascade,
  channel text not null,
  kind text not null,
  recipient text,
  subject text,
  body jsonb not null default '{}'::jsonb,
  status public.notification_status not null default 'queued',
  provider_reference text,
  error_message text,
  sent_at timestamptz,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

create table if not exists public.audit_logs (
  id bigint generated always as identity primary key,
  actor_user_id uuid references public.profiles(id) on delete set null,
  salon_id uuid references public.salons(id) on delete set null,
  entity_type text not null,
  entity_id text not null,
  action text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default timezone('utc', now())
);

create table if not exists public.platform_settings (
  id boolean primary key default true,
  commission_rate numeric(5,2) not null default 10.00 check (commission_rate >= 0),
  global_min_advance_minutes integer not null default 30 check (global_min_advance_minutes >= 0),
  global_max_advance_days integer not null default 60 check (global_max_advance_days >= 1),
  support_email citext,
  support_phone text,
  metadata jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default timezone('utc', now())
);

create table if not exists public.booking_idempotency_keys (
  user_id uuid not null references public.profiles(id) on delete cascade,
  idempotency_key text not null,
  booking_id uuid not null references public.bookings(id) on delete cascade,
  created_at timestamptz not null default timezone('utc', now()),
  primary key (user_id, idempotency_key)
);

create unique index if not exists salons_owner_slug_idx on public.salons (owner_id, slug);
create index if not exists salons_status_city_idx on public.salons (status, city);
create index if not exists services_salon_active_idx on public.services (salon_id, is_active);
create index if not exists staff_members_salon_active_idx on public.staff_members (salon_id, is_active);
create index if not exists bookings_customer_idx on public.bookings (customer_id, booking_date desc);
create index if not exists bookings_salon_date_idx on public.bookings (salon_id, booking_date);
create index if not exists bookings_staff_date_idx on public.bookings (staff_member_id, booking_date);
create index if not exists bookings_status_idx on public.bookings (status, payment_status);
create index if not exists reviews_salon_idx on public.reviews (salon_id, created_at desc);
create index if not exists payments_booking_idx on public.payments (booking_id, created_at desc);
create index if not exists notifications_booking_idx on public.notifications (booking_id, created_at desc);

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'bookings_no_overlap_for_staff'
  ) then
    alter table public.bookings
      add constraint bookings_no_overlap_for_staff
      exclude using gist (
        staff_member_id with =,
        time_span with &&
      )
      where (status in ('pending', 'confirmed', 'in_progress'));
  end if;
end $$;

insert into public.platform_settings (id, support_email, support_phone)
values (true, 'support@cutsoon.com', '+91 00000 00000')
on conflict (id) do nothing;
