create or replace function public.current_app_role()
returns public.app_role
language sql
stable
as $$
  select coalesce(
    (select role from public.profiles where id = auth.uid()),
    'customer'::public.app_role
  );
$$;

create or replace function public.can_manage_salon(target_salon_id uuid)
returns boolean
language sql
stable
as $$
  select
    public.current_app_role() = 'admin'
    or exists (
      select 1
      from public.salons s
      where s.id = target_salon_id
        and s.owner_id = auth.uid()
    );
$$;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  requested_role text;
begin
  requested_role := coalesce(new.raw_user_meta_data ->> 'role', 'customer');

  insert into public.profiles (
    id,
    email,
    phone,
    full_name,
    role
  )
  values (
    new.id,
    new.email,
    new.phone,
    coalesce(
      nullif(new.raw_user_meta_data ->> 'full_name', ''),
      nullif(new.raw_user_meta_data ->> 'name', ''),
      coalesce(split_part(new.email, '@', 1), 'Customer')
    ),
    case
      when requested_role in ('customer', 'salon_owner', 'barber', 'admin') then requested_role::public.app_role
      else 'customer'::public.app_role
    end
  )
  on conflict (id) do update
  set
    email = excluded.email,
    phone = excluded.phone,
    full_name = excluded.full_name,
    updated_at = timezone('utc', now());

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute procedure public.handle_new_user();

create or replace function public.apply_default_salon_config()
returns trigger
language plpgsql
as $$
begin
  insert into public.salon_configs (salon_id)
  values (new.id)
  on conflict (salon_id) do nothing;

  insert into public.salon_operating_hours (salon_id, weekday, is_open, opens_at, closes_at)
  select new.id, d.weekday, true, '09:00', '21:00'
  from (select generate_series(0, 6)::smallint as weekday) d
  on conflict (salon_id, weekday) do nothing;

  return new;
end;
$$;

drop trigger if exists salons_apply_default_config on public.salons;
create trigger salons_apply_default_config
after insert on public.salons
for each row execute procedure public.apply_default_salon_config();

create or replace function public.refresh_salon_rating_from_review()
returns trigger
language plpgsql
as $$
declare
  target_salon_id uuid;
begin
  target_salon_id := coalesce(new.salon_id, old.salon_id);

  update public.salons s
  set
    rating_average = coalesce(r.avg_rating, 0),
    review_count = coalesce(r.total_reviews, 0),
    updated_at = timezone('utc', now())
  from (
    select
      salon_id,
      round(avg(rating)::numeric, 2) as avg_rating,
      count(*)::integer as total_reviews
    from public.reviews
    where salon_id = target_salon_id
    group by salon_id
  ) r
  where s.id = target_salon_id;

  if not exists (select 1 from public.reviews where salon_id = target_salon_id) then
    update public.salons
    set
      rating_average = 0,
      review_count = 0,
      updated_at = timezone('utc', now())
    where id = target_salon_id;
  end if;

  return coalesce(new, old);
end;
$$;

drop trigger if exists reviews_refresh_salon_rating on public.reviews;
create trigger reviews_refresh_salon_rating
after insert or update or delete on public.reviews
for each row execute procedure public.refresh_salon_rating_from_review();

alter table public.profiles enable row level security;
alter table public.salons enable row level security;
alter table public.salon_configs enable row level security;
alter table public.salon_operating_hours enable row level security;
alter table public.salon_break_times enable row level security;
alter table public.services enable row level security;
alter table public.staff_members enable row level security;
alter table public.staff_availability enable row level security;
alter table public.staff_break_times enable row level security;
alter table public.bookings enable row level security;
alter table public.booking_services enable row level security;
alter table public.reviews enable row level security;
alter table public.payments enable row level security;
alter table public.notifications enable row level security;
alter table public.audit_logs enable row level security;
alter table public.platform_settings enable row level security;
alter table public.booking_idempotency_keys enable row level security;

drop policy if exists "profiles_select_own_or_admin" on public.profiles;
create policy "profiles_select_own_or_admin"
on public.profiles for select
using (auth.uid() = id or public.current_app_role() = 'admin');

drop policy if exists "profiles_update_own_or_admin" on public.profiles;
create policy "profiles_update_own_or_admin"
on public.profiles for update
using (auth.uid() = id or public.current_app_role() = 'admin')
with check (auth.uid() = id or public.current_app_role() = 'admin');

drop policy if exists "salons_public_or_owned" on public.salons;
create policy "salons_public_or_owned"
on public.salons for select
using (
  status = 'approved'
  or owner_id = auth.uid()
  or public.current_app_role() = 'admin'
);

drop policy if exists "salons_owner_insert" on public.salons;
create policy "salons_owner_insert"
on public.salons for insert
with check (owner_id = auth.uid() or public.current_app_role() = 'admin');

drop policy if exists "salons_owner_update" on public.salons;
create policy "salons_owner_update"
on public.salons for update
using (owner_id = auth.uid() or public.current_app_role() = 'admin')
with check (owner_id = auth.uid() or public.current_app_role() = 'admin');

drop policy if exists "salon_configs_public_or_manageable" on public.salon_configs;
create policy "salon_configs_public_or_manageable"
on public.salon_configs for select
using (
  exists (select 1 from public.salons s where s.id = salon_id and s.status = 'approved')
  or public.can_manage_salon(salon_id)
);

drop policy if exists "salon_configs_manageable" on public.salon_configs;
create policy "salon_configs_manageable"
on public.salon_configs for all
using (public.can_manage_salon(salon_id))
with check (public.can_manage_salon(salon_id));

drop policy if exists "salon_hours_public_or_manageable" on public.salon_operating_hours;
create policy "salon_hours_public_or_manageable"
on public.salon_operating_hours for select
using (
  exists (select 1 from public.salons s where s.id = salon_id and s.status = 'approved')
  or public.can_manage_salon(salon_id)
);

drop policy if exists "salon_hours_manageable" on public.salon_operating_hours;
create policy "salon_hours_manageable"
on public.salon_operating_hours for all
using (public.can_manage_salon(salon_id))
with check (public.can_manage_salon(salon_id));

drop policy if exists "salon_breaks_public_or_manageable" on public.salon_break_times;
create policy "salon_breaks_public_or_manageable"
on public.salon_break_times for select
using (
  exists (select 1 from public.salons s where s.id = salon_id and s.status = 'approved')
  or public.can_manage_salon(salon_id)
);

drop policy if exists "salon_breaks_manageable" on public.salon_break_times;
create policy "salon_breaks_manageable"
on public.salon_break_times for all
using (public.can_manage_salon(salon_id))
with check (public.can_manage_salon(salon_id));

drop policy if exists "services_public_or_manageable" on public.services;
create policy "services_public_or_manageable"
on public.services for select
using (
  exists (
    select 1
    from public.salons s
    where s.id = salon_id
      and (s.status = 'approved' or s.owner_id = auth.uid() or public.current_app_role() = 'admin')
  )
);

drop policy if exists "services_manageable" on public.services;
create policy "services_manageable"
on public.services for all
using (public.can_manage_salon(salon_id))
with check (public.can_manage_salon(salon_id));

drop policy if exists "staff_public_or_manageable" on public.staff_members;
create policy "staff_public_or_manageable"
on public.staff_members for select
using (
  exists (
    select 1
    from public.salons s
    where s.id = salon_id
      and (s.status = 'approved' or s.owner_id = auth.uid() or public.current_app_role() = 'admin')
  )
  or profile_id = auth.uid()
);

drop policy if exists "staff_manageable" on public.staff_members;
create policy "staff_manageable"
on public.staff_members for all
using (
  public.can_manage_salon(salon_id)
  or profile_id = auth.uid()
  or public.current_app_role() = 'admin'
)
with check (
  public.can_manage_salon(salon_id)
  or public.current_app_role() = 'admin'
);

drop policy if exists "staff_availability_visible" on public.staff_availability;
create policy "staff_availability_visible"
on public.staff_availability for select
using (
  exists (
    select 1
    from public.staff_members sm
    join public.salons s on s.id = sm.salon_id
    where sm.id = staff_member_id
      and (
        s.status = 'approved'
        or s.owner_id = auth.uid()
        or sm.profile_id = auth.uid()
        or public.current_app_role() = 'admin'
      )
  )
);

drop policy if exists "staff_availability_manageable" on public.staff_availability;
create policy "staff_availability_manageable"
on public.staff_availability for all
using (
  exists (
    select 1
    from public.staff_members sm
    where sm.id = staff_member_id
      and (
        public.can_manage_salon(sm.salon_id)
        or sm.profile_id = auth.uid()
        or public.current_app_role() = 'admin'
      )
  )
)
with check (
  exists (
    select 1
    from public.staff_members sm
    where sm.id = staff_member_id
      and (
        public.can_manage_salon(sm.salon_id)
        or sm.profile_id = auth.uid()
        or public.current_app_role() = 'admin'
      )
  )
);
