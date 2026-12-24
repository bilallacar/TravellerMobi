-- ============================================================================
-- TravellerMobi — Migration v5: Abonelik Planı (Free / Pro) ve AI Fiş Tarama Kotası
-- ============================================================================
-- Güvenle tekrar çalıştırılabilir (idempotent).
-- Supabase Dashboard → SQL Editor'de yapıştırıp RUN'a basın.
-- ============================================================================

-- 1. Profillere abonelik planı sütunları ekle
alter table public.profiles
  add column if not exists plan text not null default 'free';

alter table public.profiles
  add column if not exists plan_expires_at timestamp with time zone;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'profiles_plan_check'
      and conrelid = 'public.profiles'::regclass
  ) then
    alter table public.profiles
      add constraint profiles_plan_check check (plan in ('free', 'pro'));
  end if;
end $$;

create index if not exists idx_profiles_plan on public.profiles(plan);

-- 2. Normal kullanıcıların kendi plan/rol/durum alanlarını yükseltmesini engelle (Defense-in-Depth)
create or replace function public.protect_profile_privileged_fields()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- SQL Editor / service_role (auth.uid() is null) veya onaylı admin değişiklik yapabilir
  if auth.uid() is not null and not public.is_admin_user(auth.uid()) then
    if new.plan is distinct from old.plan
       or new.plan_expires_at is distinct from old.plan_expires_at
       or new.status is distinct from old.status
       or new.role_id is distinct from old.role_id then
      raise exception 'Yetkisiz profil alan değişikliği.';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_protect_profile_privileged_fields on public.profiles;
create trigger trg_protect_profile_privileged_fields
  before update on public.profiles
  for each row execute function public.protect_profile_privileged_fields();

-- 3. Aylık AI Fiş Tarama Kullanım Tablosu (Adil Kullanım Kotası)
create table if not exists public.ai_usage_monthly (
  user_id uuid references auth.users on delete cascade not null,
  month_key text not null,
  receipt_scans integer not null default 0 check (receipt_scans >= 0),
  updated_at timestamp with time zone default timezone('utc'::text, now()) not null,
  primary key (user_id, month_key)
);

alter table public.ai_usage_monthly enable row level security;

-- Doğrudan yazmayı kapat (sadece SECURITY DEFINER RPC üzerinden artar)
revoke insert, update, delete on public.ai_usage_monthly from anon, authenticated;

drop policy if exists "Users can read own ai usage" on public.ai_usage_monthly;
create policy "Users can read own ai usage" on public.ai_usage_monthly
  for select using ((select auth.uid()) = user_id);

drop policy if exists "Admins can read all ai usage" on public.ai_usage_monthly;
create policy "Admins can read all ai usage" on public.ai_usage_monthly
  for select using (public.is_admin_user((select auth.uid())));

-- 4. Fiş Tarama Yetki & Kota Ön Kontrol RPC (salt okunur)
create or replace function public.check_receipt_scan_quota(p_monthly_limit integer default 150)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_status text;
  v_plan text;
  v_expires_at timestamp with time zone;
  v_is_admin boolean := false;
  v_is_pro boolean := false;
  v_month_key text := to_char(timezone('utc', now()), 'YYYY-MM');
  v_limit integer := greatest(1, least(coalesce(p_monthly_limit, 150), 1000));
  v_used integer := 0;
begin
  if v_uid is null then
    return jsonb_build_object('allowed', false, 'reason', 'unauthorized');
  end if;

  select p.status, coalesce(p.plan, 'free'), p.plan_expires_at, public.is_admin_user(v_uid)
    into v_status, v_plan, v_expires_at, v_is_admin
  from public.profiles p
  where p.id = v_uid;

  if v_status is distinct from 'approved' then
    return jsonb_build_object('allowed', false, 'reason', 'not_approved');
  end if;

  v_is_pro := v_is_admin or (v_plan = 'pro' and (v_expires_at is null or v_expires_at > now()));
  if not v_is_pro then
    return jsonb_build_object(
      'allowed', false,
      'reason', 'pro_required',
      'plan', coalesce(v_plan, 'free')
    );
  end if;

  select coalesce(u.receipt_scans, 0)
    into v_used
  from public.ai_usage_monthly u
  where u.user_id = v_uid and u.month_key = v_month_key;

  v_used := coalesce(v_used, 0);

  if not v_is_admin and v_used >= v_limit then
    return jsonb_build_object(
      'allowed', false,
      'reason', 'quota_exceeded',
      'plan', v_plan,
      'used', v_used,
      'limit', v_limit,
      'remaining', 0
    );
  end if;

  return jsonb_build_object(
    'allowed', true,
    'plan', case when v_is_admin then 'admin' else v_plan end,
    'used', v_used,
    'limit', v_limit,
    'remaining', greatest(0, v_limit - v_used)
  );
end;
$$;

-- 5. Fiş Tarama Kota Düşümü RPC (başarılı AI taraması sonrası atomik +1)
create or replace function public.consume_receipt_scan_quota(p_monthly_limit integer default 150)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_status text;
  v_plan text;
  v_expires_at timestamp with time zone;
  v_is_admin boolean := false;
  v_is_pro boolean := false;
  v_month_key text := to_char(timezone('utc', now()), 'YYYY-MM');
  v_limit integer := greatest(1, least(coalesce(p_monthly_limit, 150), 1000));
  v_used integer := 0;
begin
  if v_uid is null then
    return jsonb_build_object('allowed', false, 'reason', 'unauthorized');
  end if;

  select p.status, coalesce(p.plan, 'free'), p.plan_expires_at, public.is_admin_user(v_uid)
    into v_status, v_plan, v_expires_at, v_is_admin
  from public.profiles p
  where p.id = v_uid;

  if v_status is distinct from 'approved' then
    return jsonb_build_object('allowed', false, 'reason', 'not_approved');
  end if;

  v_is_pro := v_is_admin or (v_plan = 'pro' and (v_expires_at is null or v_expires_at > now()));
  if not v_is_pro then
    return jsonb_build_object(
      'allowed', false,
      'reason', 'pro_required',
      'plan', coalesce(v_plan, 'free')
    );
  end if;

  insert into public.ai_usage_monthly (user_id, month_key, receipt_scans)
  values (v_uid, v_month_key, 0)
  on conflict (user_id, month_key) do nothing;

  select receipt_scans into v_used
  from public.ai_usage_monthly
  where user_id = v_uid and month_key = v_month_key
  for update;

  if not v_is_admin and v_used >= v_limit then
    return jsonb_build_object(
      'allowed', false,
      'reason', 'quota_exceeded',
      'plan', v_plan,
      'used', v_used,
      'limit', v_limit,
      'remaining', 0
    );
  end if;

  update public.ai_usage_monthly
  set receipt_scans = receipt_scans + 1,
      updated_at = timezone('utc', now())
  where user_id = v_uid and month_key = v_month_key
  returning receipt_scans into v_used;

  return jsonb_build_object(
    'allowed', true,
    'plan', case when v_is_admin then 'admin' else v_plan end,
    'used', v_used,
    'limit', v_limit,
    'remaining', greatest(0, v_limit - v_used)
  );
end;
$$;

-- 6. RPC Çalıştırma İzinleri (yalnızca giriş yapmış kullanıcılar)
revoke execute on function public.protect_profile_privileged_fields() from public, anon, authenticated;
revoke execute on function public.check_receipt_scan_quota(integer) from public, anon;
grant execute on function public.check_receipt_scan_quota(integer) to authenticated;
revoke execute on function public.consume_receipt_scan_quota(integer) from public, anon;
grant execute on function public.consume_receipt_scan_quota(integer) to authenticated;
