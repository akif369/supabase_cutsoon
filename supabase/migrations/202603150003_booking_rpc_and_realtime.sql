create or replace function public.log_audit_event(
  actor uuid,
  action_name text,
  entity_type_name text,
  entity_id_value text,
  salon_id_value uuid default null,
  metadata_value jsonb default '{}'::jsonb
)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.audit_logs (
    actor_user_id,
    salon_id,
    entity_type,
    entity_id,
    action,
    metadata
  )
  values (
    actor,
    salon_id_value,
    entity_type_name,
    entity_id_value,
    action_name,
    metadata_value
  );
$$;

create or replace function public.create_booking(
  p_salon_id uuid,
  p_service_ids uuid[],
  p_booking_date date,
  p_start_time time,
  p_staff_member_id uuid default null,
  p_notes text default null,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_role public.app_role;
  v_existing_booking_id uuid;
  v_salon public.salons%rowtype;
  v_config public.salon_configs%rowtype;
  v_service_count integer;
  v_total_price numeric(10,2);
  v_total_duration integer;
  v_weekday smallint := extract(dow from p_booking_date)::smallint;
  v_hours public.salon_operating_hours%rowtype;
  v_start_hour integer;
  v_start_min integer;
  v_starts_at timestamptz;
  v_ends_at timestamptz;
  v_booking_id uuid;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  select role into v_role from public.profiles where id = v_user_id;

  if v_role is null then
    raise exception 'Profile not found';
  end if;

  if p_service_ids is null or array_length(p_service_ids, 1) is null then
    raise exception 'At least one service is required';
  end if;

  if p_idempotency_key is not null then
    select booking_id into v_existing_booking_id
    from public.booking_idempotency_keys
    where user_id = v_user_id
      and idempotency_key = p_idempotency_key;

    if v_existing_booking_id is not null then
      return (
        select jsonb_build_object(
          'id', b.id,
          'amount', b.total_price,
          'currency', b.currency,
          'startTime', to_char(b.starts_at at time zone s.timezone, 'HH24:MI'),
          'endTime', to_char(b.ends_at at time zone s.timezone, 'HH24:MI'),
          'bookingDate', b.booking_date,
          'staffMemberId', b.staff_member_id,
          'status', b.status,
          'paymentStatus', b.payment_status
        )
        from public.bookings b
        join public.salons s on s.id = b.salon_id
        where b.id = v_existing_booking_id
      );
    end if;
  end if;

  select * into v_salon
  from public.salons
  where id = p_salon_id
    and status = 'approved';

  if not found then
    raise exception 'Salon not found or unavailable';
  end if;

  select * into v_config
  from public.salon_configs
  where salon_id = p_salon_id;

  if not found then
    raise exception 'Salon configuration is missing';
  end if;

  select * into v_hours
  from public.salon_operating_hours
  where salon_id = p_salon_id
    and weekday = v_weekday
    and is_open = true;

  if not found then
    raise exception 'Salon is closed on the selected day';
  end if;

  select
    count(*)::integer,
    coalesce(sum(price), 0)::numeric(10,2),
    coalesce(sum(duration_minutes), 0)::integer
  into v_service_count, v_total_price, v_total_duration
  from public.services
  where salon_id = p_salon_id
    and is_active = true
    and id = any(p_service_ids);

  if v_service_count <> array_length(p_service_ids, 1) then
    raise exception 'One or more services are invalid';
  end if;

  v_total_duration := v_total_duration + v_config.buffer_time_minutes;
  v_start_hour := extract(hour from p_start_time);
  v_start_min := extract(minute from p_start_time);

  v_starts_at := make_timestamptz(
    extract(year from p_booking_date)::integer,
    extract(month from p_booking_date)::integer,
    extract(day from p_booking_date)::integer,
    v_start_hour,
    v_start_min,
    0,
    v_salon.timezone
  );

  v_ends_at := v_starts_at + make_interval(mins => v_total_duration);

  if p_start_time < v_hours.opens_at or (p_start_time + make_interval(mins => v_total_duration))::time > v_hours.closes_at then
    raise exception 'Selected slot is outside operating hours';
  end if;

  if exists (
    select 1
    from public.salon_break_times sbt
    where sbt.salon_id = p_salon_id
      and sbt.weekday = v_weekday
      and sbt.start_time < (p_start_time + make_interval(mins => v_total_duration))::time
      and sbt.end_time > p_start_time
  ) then
    raise exception 'Selected slot overlaps a salon break';
  end if;

  if p_staff_member_id is null then
    select sm.id into p_staff_member_id
    from public.staff_members sm
    join public.staff_availability sa
      on sa.staff_member_id = sm.id
     and sa.weekday = v_weekday
     and sa.is_available = true
    where sm.salon_id = p_salon_id
      and sm.is_active = true
      and sa.start_time <= p_start_time
      and sa.end_time >= (p_start_time + make_interval(mins => v_total_duration))::time
      and not exists (
        select 1
        from public.staff_break_times sb
        where sb.staff_member_id = sm.id
          and sb.weekday = v_weekday
          and sb.start_time < (p_start_time + make_interval(mins => v_total_duration))::time
          and sb.end_time > p_start_time
      )
      and not exists (
        select 1
        from public.bookings b
        where b.staff_member_id = sm.id
          and b.status in ('pending', 'confirmed', 'in_progress')
          and b.time_span && tstzrange(v_starts_at, v_ends_at, '[)')
      )
    order by sm.created_at
    limit 1;
  else
    if not exists (
      select 1
      from public.staff_members sm
      where sm.id = p_staff_member_id
        and sm.salon_id = p_salon_id
        and sm.is_active = true
    ) then
      raise exception 'Selected staff member is invalid';
    end if;

    if not exists (
      select 1
      from public.staff_availability sa
      where sa.staff_member_id = p_staff_member_id
        and sa.weekday = v_weekday
        and sa.is_available = true
        and sa.start_time <= p_start_time
        and sa.end_time >= (p_start_time + make_interval(mins => v_total_duration))::time
    ) then
      raise exception 'Selected staff member is unavailable';
    end if;

    if exists (
      select 1
      from public.staff_break_times sb
      where sb.staff_member_id = p_staff_member_id
        and sb.weekday = v_weekday
        and sb.start_time < (p_start_time + make_interval(mins => v_total_duration))::time
        and sb.end_time > p_start_time
    ) then
      raise exception 'Selected staff member is on break';
    end if;
  end if;

  if p_staff_member_id is null then
    raise exception 'No staff member is available for the selected slot';
  end if;

  insert into public.bookings (
    customer_id,
    salon_id,
    staff_member_id,
    booking_date,
    starts_at,
    ends_at,
    total_price,
    currency,
    notes,
    status,
    payment_status
  )
  values (
    v_user_id,
    p_salon_id,
    p_staff_member_id,
    p_booking_date,
    v_starts_at,
    v_ends_at,
    v_total_price,
    v_config.currency,
    p_notes,
    'pending',
    'unpaid'
  )
  returning id into v_booking_id;

  insert into public.booking_services (booking_id, service_id, price_at_booking, duration_minutes)
  select
    v_booking_id,
    s.id,
    s.price,
    s.duration_minutes
  from public.services s
  where s.id = any(p_service_ids);

  if p_idempotency_key is not null then
    insert into public.booking_idempotency_keys (user_id, idempotency_key, booking_id)
    values (v_user_id, p_idempotency_key, v_booking_id)
    on conflict (user_id, idempotency_key) do nothing;
  end if;

  perform public.log_audit_event(
    v_user_id,
    'booking_created',
    'booking',
    v_booking_id::text,
    p_salon_id,
    jsonb_build_object('staffMemberId', p_staff_member_id, 'bookingDate', p_booking_date)
  );

  return jsonb_build_object(
    'id', v_booking_id,
    'amount', v_total_price,
    'currency', v_config.currency,
    'startTime', to_char(v_starts_at at time zone v_salon.timezone, 'HH24:MI'),
    'endTime', to_char(v_ends_at at time zone v_salon.timezone, 'HH24:MI'),
    'bookingDate', p_booking_date,
    'staffMemberId', p_staff_member_id,
    'status', 'pending',
    'paymentStatus', 'unpaid'
  );
exception
  when exclusion_violation then
    raise exception 'Selected slot is no longer available';
end;
$$;

grant execute on function public.create_booking(uuid, uuid[], date, time, uuid, text, text) to authenticated;
grant execute on function public.log_audit_event(uuid, text, text, text, uuid, jsonb) to authenticated;

drop policy if exists "staff_breaks_visible" on public.staff_break_times;
create policy "staff_breaks_visible"
on public.staff_break_times for select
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

drop policy if exists "staff_breaks_manageable" on public.staff_break_times;
create policy "staff_breaks_manageable"
on public.staff_break_times for all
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

drop policy if exists "bookings_visible_to_participants" on public.bookings;
create policy "bookings_visible_to_participants"
on public.bookings for select
using (
  customer_id = auth.uid()
  or public.current_app_role() = 'admin'
  or exists (select 1 from public.salons s where s.id = salon_id and s.owner_id = auth.uid())
  or exists (select 1 from public.staff_members sm where sm.id = staff_member_id and sm.profile_id = auth.uid())
);

drop policy if exists "bookings_insert_customer" on public.bookings;
create policy "bookings_insert_customer"
on public.bookings for insert
with check (customer_id = auth.uid() or public.current_app_role() = 'admin');

drop policy if exists "bookings_update_participants" on public.bookings;
create policy "bookings_update_participants"
on public.bookings for update
using (
  customer_id = auth.uid()
  or public.current_app_role() = 'admin'
  or exists (select 1 from public.salons s where s.id = salon_id and s.owner_id = auth.uid())
  or exists (select 1 from public.staff_members sm where sm.id = staff_member_id and sm.profile_id = auth.uid())
)
with check (
  customer_id = auth.uid()
  or public.current_app_role() = 'admin'
  or exists (select 1 from public.salons s where s.id = salon_id and s.owner_id = auth.uid())
  or exists (select 1 from public.staff_members sm where sm.id = staff_member_id and sm.profile_id = auth.uid())
);

drop policy if exists "booking_services_visible_to_booking_viewers" on public.booking_services;
create policy "booking_services_visible_to_booking_viewers"
on public.booking_services for select
using (
  exists (
    select 1
    from public.bookings b
    where b.id = booking_id
      and (
        b.customer_id = auth.uid()
        or public.current_app_role() = 'admin'
        or exists (select 1 from public.salons s where s.id = b.salon_id and s.owner_id = auth.uid())
        or exists (select 1 from public.staff_members sm where sm.id = b.staff_member_id and sm.profile_id = auth.uid())
      )
  )
);

drop policy if exists "booking_services_insert_customer" on public.booking_services;
create policy "booking_services_insert_customer"
on public.booking_services for insert
with check (
  exists (
    select 1
    from public.bookings b
    where b.id = booking_id
      and (b.customer_id = auth.uid() or public.current_app_role() = 'admin')
  )
);

drop policy if exists "reviews_public_read" on public.reviews;
create policy "reviews_public_read"
on public.reviews for select
using (true);

drop policy if exists "reviews_insert_customer" on public.reviews;
create policy "reviews_insert_customer"
on public.reviews for insert
with check (customer_id = auth.uid() or public.current_app_role() = 'admin');

drop policy if exists "payments_visible_to_booking_participants" on public.payments;
create policy "payments_visible_to_booking_participants"
on public.payments for select
using (
  exists (
    select 1
    from public.bookings b
    where b.id = booking_id
      and (
        b.customer_id = auth.uid()
        or public.current_app_role() = 'admin'
        or exists (select 1 from public.salons s where s.id = b.salon_id and s.owner_id = auth.uid())
      )
  )
);

drop policy if exists "payments_manage_by_admin" on public.payments;
create policy "payments_manage_by_admin"
on public.payments for all
using (public.current_app_role() = 'admin')
with check (public.current_app_role() = 'admin');

drop policy if exists "notifications_visible_to_owners" on public.notifications;
create policy "notifications_visible_to_owners"
on public.notifications for select
using (
  user_id = auth.uid()
  or public.current_app_role() = 'admin'
  or exists (select 1 from public.salons s where s.id = salon_id and s.owner_id = auth.uid())
);

drop policy if exists "notifications_manage_admin" on public.notifications;
create policy "notifications_manage_admin"
on public.notifications for all
using (public.current_app_role() = 'admin')
with check (public.current_app_role() = 'admin');

drop policy if exists "audit_logs_admin_only" on public.audit_logs;
create policy "audit_logs_admin_only"
on public.audit_logs for select
using (public.current_app_role() = 'admin');

drop policy if exists "platform_settings_readable" on public.platform_settings;
create policy "platform_settings_readable"
on public.platform_settings for select
using (public.current_app_role() in ('admin', 'salon_owner'));

drop policy if exists "platform_settings_admin_manage" on public.platform_settings;
create policy "platform_settings_admin_manage"
on public.platform_settings for all
using (public.current_app_role() = 'admin')
with check (public.current_app_role() = 'admin');

drop policy if exists "idempotency_keys_owner_only" on public.booking_idempotency_keys;
create policy "idempotency_keys_owner_only"
on public.booking_idempotency_keys for select
using (user_id = auth.uid() or public.current_app_role() = 'admin');

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'bookings'
    ) then
      alter publication supabase_realtime add table public.bookings;
    end if;

    if not exists (
      select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'notifications'
    ) then
      alter publication supabase_realtime add table public.notifications;
    end if;
  end if;
end $$;

drop trigger if exists profiles_set_updated_at on public.profiles;
create trigger profiles_set_updated_at
before update on public.profiles
for each row execute procedure public.set_updated_at();

drop trigger if exists salons_set_updated_at on public.salons;
create trigger salons_set_updated_at
before update on public.salons
for each row execute procedure public.set_updated_at();

drop trigger if exists salon_configs_set_updated_at on public.salon_configs;
create trigger salon_configs_set_updated_at
before update on public.salon_configs
for each row execute procedure public.set_updated_at();

drop trigger if exists salon_operating_hours_set_updated_at on public.salon_operating_hours;
create trigger salon_operating_hours_set_updated_at
before update on public.salon_operating_hours
for each row execute procedure public.set_updated_at();

drop trigger if exists salon_break_times_set_updated_at on public.salon_break_times;
create trigger salon_break_times_set_updated_at
before update on public.salon_break_times
for each row execute procedure public.set_updated_at();

drop trigger if exists services_set_updated_at on public.services;
create trigger services_set_updated_at
before update on public.services
for each row execute procedure public.set_updated_at();

drop trigger if exists staff_members_set_updated_at on public.staff_members;
create trigger staff_members_set_updated_at
before update on public.staff_members
for each row execute procedure public.set_updated_at();

drop trigger if exists staff_availability_set_updated_at on public.staff_availability;
create trigger staff_availability_set_updated_at
before update on public.staff_availability
for each row execute procedure public.set_updated_at();

drop trigger if exists staff_break_times_set_updated_at on public.staff_break_times;
create trigger staff_break_times_set_updated_at
before update on public.staff_break_times
for each row execute procedure public.set_updated_at();

drop trigger if exists bookings_set_updated_at on public.bookings;
create trigger bookings_set_updated_at
before update on public.bookings
for each row execute procedure public.set_updated_at();

drop trigger if exists reviews_set_updated_at on public.reviews;
create trigger reviews_set_updated_at
before update on public.reviews
for each row execute procedure public.set_updated_at();

drop trigger if exists payments_set_updated_at on public.payments;
create trigger payments_set_updated_at
before update on public.payments
for each row execute procedure public.set_updated_at();

drop trigger if exists notifications_set_updated_at on public.notifications;
create trigger notifications_set_updated_at
before update on public.notifications
for each row execute procedure public.set_updated_at();
