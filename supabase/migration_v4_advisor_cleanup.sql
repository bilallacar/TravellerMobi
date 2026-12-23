-- ============================================================================
-- TravellerMobi — Supabase Security Advisor Temizlik Migration'ı (v4.0)
-- ============================================================================
-- KULLANIM: Supabase Dashboard -> SQL Editor -> New Query -> Yapıştır & RUN
-- 1. traveller-photos bucket'ını kesinlikle Private (public = false) yapar
--    (Uygulama zaten authenticated .download() kullandığı için fotoğraflar sorunsuz açılır)
-- 2. public-content üzerinde dosya listelemeye izin veren geniş SELECT politikasını kaldırır
--    (Public bucket doğrudan URL ile görselleri servis etmeye devam eder)
-- 3. SECURITY DEFINER fonksiyonlardan gereksiz PUBLIC / anon EXECUTE izinlerini kaldırır
-- ============================================================================

-- 1. traveller-photos kesinlikle PRIVATE olmalı (önceki kurulumdan public=true kalmışsa kapatır)
update storage.buckets
set public = false
where id = 'traveller-photos';

-- 2. public-content bucket'ında anonim dosya listeleme (listing) politikasını kapat
--    (Public URL ile /storage/v1/object/public/public-content/... görselleri çalışmaya devam eder)
drop policy if exists "Anyone can view public content images" on storage.objects;

-- 3. Trigger fonksiyonu dışarıdan hiç çağrılmamalı
revoke execute on function public.handle_new_user() from public, anon, authenticated;

-- 4. Yalnızca giriş yapmış (authenticated) kullanıcıların çağırabileceği RPC'lerden PUBLIC ve anon iznini kaldır
revoke execute on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;

revoke execute on function public.save_shared_route(text, text, jsonb, text) from public, anon;
grant execute on function public.save_shared_route(text, text, jsonb, text) to authenticated;

revoke execute on function public.link_visitor_to_user(text, uuid, text) from public, anon;
grant execute on function public.link_visitor_to_user(text, uuid, text) to authenticated;

-- 5. Misafir (anon) erişimi gerçekten gereken RPC'lerden yalnızca PUBLIC rolünü temizle
revoke execute on function public.get_shared_route(text, text) from public;
grant execute on function public.get_shared_route(text, text) to anon, authenticated;

revoke execute on function public.suggest_shared_route_place(text, text, jsonb) from public;
grant execute on function public.suggest_shared_route_place(text, text, jsonb) to anon, authenticated;

revoke execute on function public.increment_blog_view(text) from public;
grant execute on function public.increment_blog_view(text) to anon, authenticated;

revoke execute on function public.record_site_visit(
  text, text, text, text, text, text, text, text, text, text, text,
  text, text, text, text, text, text, text, text, text, boolean,
  uuid, text, integer, integer, text, integer
) from public;
grant execute on function public.record_site_visit(
  text, text, text, text, text, text, text, text, text, text, text,
  text, text, text, text, text, text, text, text, text, boolean,
  uuid, text, integer, integer, text, integer
) to anon, authenticated;
