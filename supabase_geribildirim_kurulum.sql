-- ============================================================================
-- Pİ DÖNÜŞTÜRÜCÜ PRO STÜDYO — SUPABASE GERİ BİLDİRİM & YÖNETİCİ GÜVENLİK KURULUMU
-- ============================================================================
-- KURULUM ADIMLARI (2 DAKİKA):
-- 1) Supabase Panelinize (https://supabase.com/dashboard) girin.
-- 2) Sol menüden "SQL Editor" -> "New Query" tıklayın.
-- 3) Bu dosyanın tamamını yapıştırıp sağ alttaki "RUN" butonuna basın.
--
-- E-POSTA KODU (OTP) AYARI (ÇOK ÖNEMLİ - 30 SANİYE):
-- Her girişte e-postanıza 6 haneli tek kullanımlık doğrulama kodu gelmesi için:
-- Supabase Panelinde -> Sol menüden "Authentication" -> "Email Templates" -> "Magic Link"
-- bölümüne girin ve mesaj gövdesine (Body) şu satırı ekleyin:
--
--   <h2>Pi Dönüştürücü Yönetici Giriş Kodunuz: {{ .Token }}</h2>
--   <p>Bu tek kullanımlık kod 5 dakika geçerlidir. Kimseyle paylaşmayın.</p>
--
-- Ardından "Save" butonuna basın.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. GERİ BİLDİRİMLER TABLOSU (Kimlik / Hesap Bilgisi İstenmez, Kalıcı Saklanır)
CREATE TABLE IF NOT EXISTS public.pi_feedbacks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  message text NOT NULL CHECK (char_length(trim(message)) >= 1 AND char_length(message) <= 5000),
  attachment_path text DEFAULT NULL,
  attachment_name text DEFAULT NULL,
  attachment_mime text DEFAULT NULL,
  attachment_size bigint DEFAULT NULL CHECK (attachment_size IS NULL OR (attachment_size >= 0 AND attachment_size <= 16777216)),
  client_hint text DEFAULT '',
  page_tab text DEFAULT '',
  is_read boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_pi_feedbacks_created_at
  ON public.pi_feedbacks (created_at DESC);

-- 2. SIKI SATIR BAZLI GÜVENLİK (ROW LEVEL SECURITY - RLS) VE TABLO YETKİLERİ
ALTER TABLE public.pi_feedbacks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pi_feedbacks FORCE ROW LEVEL SECURITY;

-- Anonim ziyaretçilere YALNIZCA INSERT yetkisi ver (SELECT/UPDATE/DELETE tablo seviyesinde bile kapalı!)
REVOKE ALL ON TABLE public.pi_feedbacks FROM anon, authenticated;
GRANT USAGE ON SCHEMA public TO anon, authenticated;
GRANT INSERT ON TABLE public.pi_feedbacks TO anon, authenticated;
GRANT SELECT, UPDATE, DELETE ON TABLE public.pi_feedbacks TO authenticated;

-- Yalnızca şifreli Supabase JWT oturumu doğrulanmış ferhatyalp8052@gmail.com hesabına izin veren fonksiyon
CREATE OR REPLACE FUNCTION public.is_pi_donusturucu_admin()
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
STABLE
AS $$
  SELECT LOWER(COALESCE(auth.jwt() ->> 'email', '')) = 'ferhatyalp8052@gmail.com';
$$;

GRANT EXECUTE ON FUNCTION public.is_pi_donusturucu_admin() TO anon, authenticated;

-- A) Anonim ziyaretçiler YALNIZCA yeni geri bildirim ekleyebilir (Okuyamaz, silemez, düzenleyemez!)
DROP POLICY IF EXISTS "pi_feedbacks_anon_insert" ON public.pi_feedbacks;
CREATE POLICY "pi_feedbacks_anon_insert"
ON public.pi_feedbacks
FOR INSERT
TO anon, authenticated
WITH CHECK (
  is_read = false
  AND char_length(trim(message)) >= 1
  AND char_length(message) <= 5000
);

-- B) Geri bildirimleri YALNIZCA ferhatyalp8052@gmail.com okuyabilir
DROP POLICY IF EXISTS "pi_feedbacks_admin_select" ON public.pi_feedbacks;
CREATE POLICY "pi_feedbacks_admin_select"
ON public.pi_feedbacks
FOR SELECT
TO authenticated
USING (public.is_pi_donusturucu_admin());

-- C) Okundu durumunu YALNIZCA ferhatyalp8052@gmail.com güncelleyebilir
DROP POLICY IF EXISTS "pi_feedbacks_admin_update" ON public.pi_feedbacks;
CREATE POLICY "pi_feedbacks_admin_update"
ON public.pi_feedbacks
FOR UPDATE
TO authenticated
USING (public.is_pi_donusturucu_admin())
WITH CHECK (public.is_pi_donusturucu_admin());

-- D) Geri bildirimleri YALNIZCA ferhatyalp8052@gmail.com silebilir
DROP POLICY IF EXISTS "pi_feedbacks_admin_delete" ON public.pi_feedbacks;
CREATE POLICY "pi_feedbacks_admin_delete"
ON public.pi_feedbacks
FOR DELETE
TO authenticated
USING (public.is_pi_donusturucu_admin());

-- 3. ÖZEL (PRIVATE) EK DOSYA DEPOLAMA ALANI (Dışarıdan Linkle Erişilemez, 15 MB Sınırlı)
INSERT INTO storage.buckets (id, name, public, file_size_limit)
VALUES ('pi-feedback-files', 'pi-feedback-files', false, 15728640)
ON CONFLICT (id) DO UPDATE
SET public = false,
    file_size_limit = 15728640;

-- Anonim kullanıcılar geri bildirim eki yükleyebilir ama hiçbir dosyayı listeleyemez veya indiremez
DROP POLICY IF EXISTS "pi_feedback_files_anon_insert" ON storage.objects;
CREATE POLICY "pi_feedback_files_anon_insert"
ON storage.objects
FOR INSERT
TO anon, authenticated
WITH CHECK (bucket_id = 'pi-feedback-files');

-- Eklenen dosyaları YALNIZCA ferhatyalp8052@gmail.com görüntüleyebilir ve indirebilir
DROP POLICY IF EXISTS "pi_feedback_files_admin_select" ON storage.objects;
CREATE POLICY "pi_feedback_files_admin_select"
ON storage.objects
FOR SELECT
TO authenticated
USING (
  bucket_id = 'pi-feedback-files'
  AND public.is_pi_donusturucu_admin()
);

-- Eklenen dosyaları YALNIZCA ferhatyalp8052@gmail.com silebilir
DROP POLICY IF EXISTS "pi_feedback_files_admin_delete" ON storage.objects;
CREATE POLICY "pi_feedback_files_admin_delete"
ON storage.objects
FOR DELETE
TO authenticated
USING (
  bucket_id = 'pi-feedback-files'
  AND public.is_pi_donusturucu_admin()
);
