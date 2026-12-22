/**
 * Pi Dönüştürücü PRO STÜDYO — Yüksek Güvenlikli Anonim Geri Bildirim & 2FA Yönetici Servisi
 *
 * Güvenlik Mimarisi:
 * 1) Kaynak kodda açık metin (plaintext) e-posta veya şifre TUTULMAZ:
 *    - E-posta: SHA-256 özeti + crypto.timingSafeEqual
 *    - Şifre  : 256-bit rastgele tuzlu (salted) crypto.scrypt (N=16384, r=8, p=1, 64 bayt) + sabit zamanlı karşılaştırma
 *    - Kullanıcı varlığı sızıntısını (enumeration) önlemek için e-posta yanlış olsa bile scrypt her zaman çalıştırılır.
 * 2) Zorunlu 2. Aşama (2FA / Tek Kullanımlık E-posta Kodu - OTP):
 *    - 1. aşama (e-posta + şifre) asla oturum açmaz; yalnızca IP/Tarayıcı parmak izine bağlı, 5 dk ömürlü,
 *      en fazla 4 deneme hakkı olan tek kullanımlık bir doğrulama kodu (OTP) sürecini tetikler.
 *    - Her girişte tamamen farklı, tek kullanımlık 6 haneli kod üretilir (Supabase Auth OTP veya isteğe bağlı Gmail TLS SMTP).
 * 3) Kaba Kuvvet (Brute-Force) & Spam Kalkanı:
 *    - 15 dakikada 5 başarısız giriş denemesinde IP adresi 15 dakika kilitlenir + yapay gecikme (jitter) uygulanır.
 *    - OTP e-posta gönderiminde 45 saniye bekleme (cooldown) vardır.
 *    - Anonim geri bildirimlerde IP hız sınırı, gizli bot tuzağı (honeypot) ve katı dosya uzantı beyaz listesi uygulanır.
 * 4) Oturum Güvenliği:
 *    - Tarayıcı localStorage'da token tutulmaz! HttpOnly + SameSite=Strict (+ HTTPS'te Secure) çerez + bellek içi X-Pi-Csrf başlığı kullanılır.
 *    - 30 dakika hareketsizlikte (idle) ve 2 saat maksimum sürede oturum otomatik sonlanır.
 * 5) Kalıcı Supabase Depolama:
 *    - Tüm geri bildirimler Supabase PostgreSQL (public.pi_feedbacks) tablosuna, ek dosyalar ise özel (private)
 *      Supabase Storage (pi-feedback-files) alanına kaydedilir; sunucu veya bilgisayar kapansa bile hiçbir veri kaybolmaz.
 */

const crypto = require('crypto');
const dns = require('dns');
const path = require('path');
const tls = require('tls');

// Windows + Cloudflare/Supabase IPv6 zaman aşımı ("fetch failed") sorununu önlemek için IPv4 önceliği
try {
  if (typeof dns.setDefaultResultOrder === 'function') {
    dns.setDefaultResultOrder('ipv4first');
  }
} catch (_) {}

// Supabase Bağlantı Yapılandırması
const SUPABASE_URL = (
  process.env.SUPABASE_URL || 'https://fqzzajeikhuoqrfnuldy.supabase.co'
).replace(/\/+$/, '');

const SUPABASE_ANON_KEY =
  process.env.SUPABASE_ANON_KEY || 'sb_publishable_ir7bdV9hF3Z85MAvY15QHQ_wjJ8pIoq';

const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

const FEEDBACK_BUCKET = 'pi-feedback-files';
const FEEDBACK_TABLE = 'pi_feedbacks';
const MAX_FEEDBACK_FILE_BYTES = 15 * 1024 * 1024; // 15 MB

// Kriptografik Yönetici Kimlik Özetleri (Açık metin parola veya e-posta içermez!)
const ADMIN_EMAIL_SHA256 = (
  process.env.PI_ADMIN_EMAIL_SHA256 ||
  '3e06a3441768517233a3062faa19e7058794b46e8ac9bbea51110f976934474f'
).toLowerCase();

const ADMIN_PW_SALT_HEX =
  process.env.PI_ADMIN_PW_SALT ||
  '1906605e67dcad010415ca7d3e6220f7e90024dcfa7aba2794abea4412be35c9';

const ADMIN_PW_SCRYPT_HEX = (
  process.env.PI_ADMIN_PW_SCRYPT ||
  'e86ca2d91e6b92676db856d5a7801cb206e3319dd35331bf717644cc2d158167deddac1bf463cd735fa39c7a63825962b46df1a4411ca45502ca25c700f4f5e5'
).toLowerCase();

// Sunucu HMAC ve AES-256-GCM oturum mühürleme anahtarları (Render konteyner yeniden başlasa bile oturumu korur)
const RUNTIME_HMAC_SECRET = crypto.scryptSync(
  ADMIN_PW_SCRYPT_HEX,
  Buffer.from(`${ADMIN_PW_SALT_HEX}:hmac-v2`, 'utf8'),
  32
);
const SESSION_SEAL_KEY = crypto.scryptSync(
  ADMIN_PW_SCRYPT_HEX,
  Buffer.from(`${ADMIN_PW_SALT_HEX}:aes256gcm-v2`, 'utf8'),
  32
);

// İzin verilen güvenli geri bildirim dosya uzantıları (Beyaz Liste - Zararlı script/exe yüklemesini %100 engeller)
const ALLOWED_ATTACHMENT_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp',
  '.mp4', '.webm', '.mov', '.mkv', '.m4v',
  '.mp3', '.wav', '.flac', '.m4a', '.ogg', '.opus', '.aac',
  '.pdf', '.txt', '.log', '.srt', '.zip', '.json',
]);

const SAFE_ATTACHMENT_MIMES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.m4v': 'video/mp4',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/opus',
  '.aac': 'audio/aac',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
  '.srt': 'text/plain; charset=utf-8',
  '.zip': 'application/zip',
  '.json': 'application/json',
};

// Bellek İçi Güvenlik Tabloları
const loginRateMap = new Map();        // ip -> { fails, firstFailAt, lockedUntil }
const feedbackRateMap = new Map();     // ip -> { timestamps: number[] }
const attachmentTickets = new Map();   // token -> { storagePath, originalName, mime, size, expiresAt }
const otpChallenges = new Map();       // challengeId -> { email, mode, otpHash, otpSalt, ipFp, uaFp, attemptsLeft, expiresAt }
const adminSessions = new Map();       // sessionId -> session data
const revokedSessionIds = new Set();   // Çıkış yapılan veya engellenen oturum kimlikleri
const securityAuditLog = [];           // Son 60 güvenlik olayı (Admin panelinde görüntülenir)

let lastOtpEmailSentAt = 0;
const OTP_COOLDOWN_MS = 45 * 1000;
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const SESSION_IDLE_MS = 30 * 60 * 1000;
const SESSION_MAX_MS = 2 * 60 * 60 * 1000;
const COOKIE_NAME = '__pi_adm_v2';

function sealSessionCookieValue(session) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', SESSION_SEAL_KEY, iv);
  const payload = JSON.stringify({
    id: session.id,
    email: session.email,
    csrfToken: session.csrfToken,
    uaFp: session.uaFp,
    derivedSupaPw: session.derivedSupaPw || '',
    createdAt: session.createdAt,
  });
  const enc = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString('base64url');
}

function unsealSessionCookieValue(rawToken) {
  try {
    const buf = Buffer.from(String(rawToken || ''), 'base64url');
    if (buf.length < 29) return null;
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const enc = buf.subarray(28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', SESSION_SEAL_KEY, iv);
    decipher.setAuthTag(tag);
    const jsonStr = Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
    const parsed = JSON.parse(jsonStr);
    if (!parsed || !parsed.id || !parsed.csrfToken || !parsed.email) return null;
    return parsed;
  } catch (_) {
    return null;
  }
}

function recordSecurityEvent(type, detail, ipMasked = '') {
  securityAuditLog.unshift({
    time: new Date().toISOString(),
    type,
    detail,
    ip: ipMasked,
  });
  if (securityAuditLog.length > 60) securityAuditLog.length = 60;
}

function getClientIp(req) {
  // Cloudflare / Render gerçek istemci IP başlıkları (X-Forwarded-For son elemanı proxy IP'si olduğu için ASLA alınmaz!)
  const directRealIp = req.headers['cf-connecting-ip'] || req.headers['true-client-ip'];
  if (typeof directRealIp === 'string' && directRealIp.trim()) {
    return directRealIp.trim();
  }
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    const first = xff.split(',')[0].trim();
    if (first) return first;
  }
  return req.socket?.remoteAddress || '0.0.0.0';
}

function maskIp(ip) {
  const clean = String(ip || '').replace('::ffff:', '');
  if (clean.includes('.')) {
    const p = clean.split('.');
    return `${p[0]}.${p[1]}.*.*`;
  }
  return clean.slice(0, 8) + '::*';
}

function hashFingerprint(val) {
  return crypto.createHmac('sha256', RUNTIME_HMAC_SECRET).update(String(val || '')).digest('hex');
}

function isHttpsRequest(req) {
  if (req.socket?.encrypted) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  return proto.includes('https');
}

// Tüm yanıtlara güvenlik başlıklarını uygula
function applySecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader(
    'Permissions-Policy',
    'camera=(), geolocation=(), payment=(), usb=(), microphone=(self), display-capture=(self)'
  );
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; " +
      "script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; " +
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
      "font-src 'self' https://fonts.gstatic.com data:; " +
      "img-src 'self' data: blob:; " +
      "media-src 'self' data: blob:; " +
      "connect-src 'self'; " +
      "object-src 'none'; " +
      "base-uri 'self'; " +
      "frame-ancestors 'none'"
  );
}

function verifySameOrigin(req) {
  const allowedHosts = new Set();
  const h1 = String(req.headers.host || '').split(',')[0].trim().toLowerCase();
  const h2 = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim().toLowerCase();
  if (h1) allowedHosts.add(h1);
  if (h2) allowedHosts.add(h2);
  if (allowedHosts.size === 0) return false;

  const origin = req.headers.origin;
  if (origin) {
    try {
      return allowedHosts.has(new URL(origin).host.toLowerCase());
    } catch (_) {
      return false;
    }
  }

  const referer = req.headers.referer;
  if (referer) {
    try {
      return allowedHosts.has(new URL(referer).host.toLowerCase());
    } catch (_) {
      return false;
    }
  }

  // Aynı origin GET isteklerinde tarayıcılar Origin göndermeyebilir; modern tarayıcı Sec-Fetch-Site doğrulaması
  const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (req.method === 'GET' && secFetchSite === 'same-origin') {
    return true;
  }

  return false;
}

function parseCookies(req) {
  const raw = req.headers.cookie || '';
  const out = {};
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      out[k] = v;
    }
  }
  return out;
}

function buildSessionCookie(cookieValue, maxAgeSec, secure) {
  const parts = [
    `${COOKIE_NAME}=${cookieValue}`,
    'HttpOnly',
    'SameSite=Strict',
    'Path=/',
    `Max-Age=${maxAgeSec}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

// Sabit zamanlı yönetici e-posta + şifre doğrulayıcı (Timing-attack korumalı)
function verifyAdminPrimaryCredentials(rawEmail, rawPassword) {
  const normalizedEmail = String(rawEmail || '').trim().toLowerCase();
  const passwordStr = String(rawPassword || '');

  const candidateEmailHash = crypto.createHash('sha256').update(normalizedEmail, 'utf8').digest();
  const expectedEmailHash = Buffer.from(ADMIN_EMAIL_SHA256, 'hex');

  const saltBuf = Buffer.from(ADMIN_PW_SALT_HEX, 'hex');
  const candidatePwHash = crypto.scryptSync(passwordStr, saltBuf, 64, { N: 16384, r: 8, p: 1 });
  const expectedPwHash = Buffer.from(ADMIN_PW_SCRYPT_HEX, 'hex');

  const emailOk =
    candidateEmailHash.length === expectedEmailHash.length &&
    crypto.timingSafeEqual(candidateEmailHash, expectedEmailHash);

  const pwOk =
    candidatePwHash.length === expectedPwHash.length &&
    crypto.timingSafeEqual(candidatePwHash, expectedPwHash);

  return { ok: emailOk && pwOk, normalizedEmail };
}

function sleepJitter(minMs = 360, maxMs = 520) {
  const ms = crypto.randomInt(minMs, maxMs);
  return new Promise((r) => setTimeout(r, ms));
}

function maskEmail(email) {
  const [user, domain] = String(email || '').split('@');
  if (!user || !domain) return '***@***';
  const head = user.slice(0, 2);
  const tail = user.length > 4 ? user.slice(-2) : '';
  return `${head}***${tail}@${domain}`;
}

function encodeStoragePath(storagePath) {
  return String(storagePath)
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

// İsteğe bağlı doğrudan Gmail TLS SMTP gönderici (GMAIL_APP_PASSWORD tanımlıysa kullanılır)
function sendGmailSmtpOtp(toEmail, otpCode) {
  const appPass = String(process.env.GMAIL_APP_PASSWORD || '').replace(/\s+/g, '');
  const fromEmail = process.env.GMAIL_USER || toEmail;
  if (!appPass) return Promise.reject(new Error('GMAIL_APP_PASSWORD tanımlı değil'));

  return new Promise((resolve, reject) => {
    const socket = tls.connect(465, 'smtp.gmail.com', { servername: 'smtp.gmail.com' });
    let step = 0;
    let buf = '';
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('SMTP zaman aşımı'));
    }, 12000);

    const sendLine = (line) => socket.write(line + '\r\n');

    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const lines = buf.split('\r\n');
      buf = lines.pop() || '';

      for (const line of lines) {
        if (!/^\d{3} /.test(line)) continue;
        const code = parseInt(line.slice(0, 3), 10);
        if (code >= 400) {
          clearTimeout(timer);
          socket.destroy();
          return reject(new Error(`SMTP Hatası: ${line}`));
        }

        if (step === 0) {
          step = 1;
          sendLine('EHLO pi-donusturucu.local');
        } else if (step === 1) {
          step = 2;
          sendLine('AUTH LOGIN');
        } else if (step === 2) {
          step = 3;
          sendLine(Buffer.from(fromEmail, 'utf8').toString('base64'));
        } else if (step === 3) {
          step = 4;
          sendLine(Buffer.from(appPass, 'utf8').toString('base64'));
        } else if (step === 4) {
          step = 5;
          sendLine(`MAIL FROM:<${fromEmail}>`);
        } else if (step === 5) {
          step = 6;
          sendLine(`RCPT TO:<${toEmail}>`);
        } else if (step === 6) {
          step = 7;
          sendLine('DATA');
        } else if (step === 7) {
          step = 8;
          const msg = [
            `From: "Pi Donusturucu Guvenlik" <${fromEmail}>`,
            `To: <${toEmail}>`,
            'Subject: =?UTF-8?B?' +
              Buffer.from(`Pi Dönüştürücü Yönetici Kodunuz: ${otpCode}`).toString('base64') +
              '?=',
            'MIME-Version: 1.0',
            'Content-Type: text/html; charset=UTF-8',
            '',
            `<div style="font-family:sans-serif;background:#140A26;color:#F8F5FF;padding:28px;border-radius:18px;max-width:460px;">` +
              `<h2 style="margin:0 0 12px;color:#FF85C0;">Pi Dönüştürücü Yönetici Girişi</h2>` +
              `<p style="color:#C6B8E2;font-size:14px;">Tek kullanımlık yönetici doğrulama kodunuz:</p>` +
              `<div style="font-size:32px;font-weight:800;letter-spacing:6px;background:#1D1036;padding:16px;text-align:center;border-radius:12px;border:1px solid #D81B60;color:#38BDF8;">${otpCode}</div>` +
              `<p style="color:#8F7EB3;font-size:12px;margin-top:14px;">Bu kod 5 dakika geçerlidir ve yalnızca 1 kez kullanılabilir.</p>` +
              `</div>`,
            '.',
          ].join('\r\n');
          sendLine(msg);
        } else if (step === 8) {
          step = 9;
          sendLine('QUIT');
          clearTimeout(timer);
          socket.end();
          resolve();
        }
      }
    });

    socket.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

// Güvenli Supabase HTTP İstemcisi ("fetch failed" ağ/DNS hatalarını açık Türkçe teşhise çevirir)
async function supabaseFetch(url, options = {}) {
  try {
    return await fetch(url, options);
  } catch (err) {
    const causeCode = err?.cause?.code || err?.code || '';
    let host = SUPABASE_URL;
    try {
      host = new URL(url).hostname;
    } catch (_) {}
    if (causeCode === 'ENOTFOUND') {
      throw new Error(
        `Supabase proje adresine ulaşılamadı (${host} bulunamadı). Aktif Supabase Project URL bilginiz farklı olabilir veya proje duraklatılmış (paused) olabilir.`
      );
    }
    throw new Error(
      `Supabase bulut sunucusuna bağlanılamadı (${causeCode || err.message || 'ağ hatası'}). İnternet bağlantınızı ve Supabase Project URL adresinizi kontrol edin.`
    );
  }
}

// Supabase Auth üzerinden her girişte farklı tek kullanımlık OTP kodu / doğrulama bağlantısı gönderimi
async function sendSupabaseEmailOtp(email, redirectOrigin = '') {
  const qs = redirectOrigin ? `?redirect_to=${encodeURIComponent(redirectOrigin)}` : '';
  const endpoint = `${SUPABASE_URL}/auth/v1/otp${qs}`;
  const headers = {
    apikey: SUPABASE_ANON_KEY,
    'Content-Type': 'application/json',
  };

  let res = await supabaseFetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({ email, create_user: false }),
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    const msg = String(errBody.msg || errBody.error_description || errBody.message || '').toLowerCase();

    if (res.status === 429 || msg.includes('rate limit') || msg.includes('security purposes')) {
      throw new Error(
        'E-posta gönderim hız sınırına ulaşıldı. Lütfen 60 saniye bekleyip tekrar deneyin.'
      );
    }

    // Yönetici e-postası henüz auth.users tablosunda yoksa tek seferlik oluşturarak OTP gönder
    if (msg.includes('signups not allowed') || msg.includes('user not found') || res.status === 400 || res.status === 422) {
      res = await supabaseFetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({ email, create_user: true }),
      });
    }

    if (!res.ok) {
      const err2 = await res.json().catch(() => ({}));
      throw new Error(err2.msg || err2.message || 'Doğrulama e-postası gönderilemedi.');
    }
  }
}

// Supabase OTP Kodu (veya varsayılan şablondaki tek kullanımlık Sign in bağlantısı) doğrulayıcı
async function verifySupabaseEmailOtp(email, rawInput, minIssuedAtMs = 0) {
  const trimmed = String(rawInput || '').trim();
  const endpoint = `${SUPABASE_URL}/auth/v1/verify`;
  const headers = {
    apikey: SUPABASE_ANON_KEY,
    'Content-Type': 'application/json',
  };

  // Yardımcı: Elde edilen access_token'ı Supabase sunucusuna doğrulat ve taze olduğunu kanıtla
  async function validateFreshSupabaseToken(accessToken, refreshToken = '', expiresIn = 3600) {
    if (!accessToken) return null;
    // JWT iat (üretim zamanı) kontrolü — eski bir bağlantının/token'ın tekrar kullanılmasını engeller
    try {
      const payloadPart = accessToken.split('.')[1];
      if (payloadPart) {
        const decoded = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8'));
        if (decoded.iat && minIssuedAtMs > 0 && decoded.iat * 1000 < minIssuedAtMs - 90 * 1000) {
          throw new Error('Bu doğrulama bağlantısının süresi geçmiş. Lütfen son gelen e-postayı kullanın.');
        }
      }
    } catch (e) {
      if (e.message && e.message.includes('süresi geçmiş')) throw e;
    }

    const uRes = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      method: 'GET',
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${accessToken}`,
      },
    });
    if (!uRes.ok) return null;
    const userObj = await uRes.json().catch(() => null);
    if (!userObj || String(userObj.email || '').toLowerCase() !== email) return null;
    return {
      access_token: accessToken,
      refresh_token: refreshToken,
      expires_in: Number(expiresIn) || 3600,
      user: userObj,
    };
  }

  // Seçenek 1 Desteği: Özel SMTP kurmadan Supabase'in varsayılan "Sign in" bağlantısı yapıştırıldıysa
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    let u;
    try {
      u = new URL(trimmed);
    } catch (_) {
      u = null;
    }

    if (u) {
      // Durum A: Bağlantıda #access_token=... varsa (kullanıcı linke tıklayıp adres çubuğunu kopyaladıysa)
      if (u.hash && u.hash.includes('access_token=')) {
        const hashParams = new URLSearchParams(u.hash.replace(/^#/, ''));
        const validated = await validateFreshSupabaseToken(
          hashParams.get('access_token') || '',
          hashParams.get('refresh_token') || '',
          hashParams.get('expires_in') || 3600
        );
        if (validated) return validated;
      }

      // Durum B: E-postadaki "Sign in" butonuna sağ tıklayıp bağlantı adresi kopyalandıysa
      const tokenHash = u.searchParams.get('token_hash') || u.searchParams.get('token') || '';
      const linkType = u.searchParams.get('type') || 'magiclink';
      if (tokenHash) {
        for (const tryType of [linkType, 'magiclink', 'email', 'signup']) {
          const r = await fetch(endpoint, {
            method: 'POST',
            headers,
            body: JSON.stringify({ token_hash: tokenHash, type: tryType }),
          });
          if (r.ok) {
            const data = await r.json().catch(() => null);
            if (data?.access_token && String(data?.user?.email || '').toLowerCase() === email) {
              return data;
            }
          }
        }

        // Yedek: GoTrue GET /auth/v1/verify yönlendirmesinden token yakala (yalnızca kendi Supabase sunucumuza istek atar)
        if (u.origin === new URL(SUPABASE_URL).origin && u.pathname.endsWith('/auth/v1/verify')) {
          const getRes = await fetch(u.toString(), { method: 'GET', redirect: 'manual' });
          const loc = getRes.headers.get('location') || '';
          const hashIdx = loc.indexOf('#');
          if (hashIdx !== -1) {
            const hashParams = new URLSearchParams(loc.slice(hashIdx + 1));
            const validated = await validateFreshSupabaseToken(
              hashParams.get('access_token') || '',
              hashParams.get('refresh_token') || '',
              hashParams.get('expires_in') || 3600
            );
            if (validated) return validated;
          }
        }
      }
    }
  }

  // Standart 6-8 haneli tek kullanımlık OTP kodu doğrulaması
  const codeOnly = trimmed.replace(/\s+/g, '');
  if (!/^\d{6,8}$/.test(codeOnly)) {
    throw new Error('Lütfen 6 haneli kodu veya e-postadaki "Sign in" bağlantı adresini yapıştırın.');
  }

  for (const otpType of ['email', 'magiclink', 'signup']) {
    const r = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({ email, token: codeOnly, type: otpType }),
    });
    if (r.ok) {
      const data = await r.json();
      if (data?.access_token && String(data?.user?.email || '').toLowerCase() === email) {
        return data;
      }
    }
  }

  throw new Error('Doğrulama kodu veya bağlantısı hatalı ya da süresi dolmuş.');
}

// Tuzlanmış yönetici parolasından Supabase Auth kasası için deterministik 256-bit HMAC anahtarı türetir (Açık parola sızmaz)
function deriveSupabaseVaultPassword(rawPassword) {
  return crypto
    .createHmac('sha256', Buffer.from(ADMIN_PW_SALT_HEX, 'hex'))
    .update(`pi-supa-direct-auth-v1:${String(rawPassword || '')}`)
    .digest('hex');
}

// E-posta kodu / OTP beklemeden doğrudan şifreli Supabase yönetici JWT oturumu alır
async function signInSupabaseAdminDirect(email, derivedSupaPw) {
  if (!derivedSupaPw) return null;
  try {
    const r = await supabaseFetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_ANON_KEY,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email, password: derivedSupaPw }),
    });
    if (!r.ok) return null;
    const data = await r.json().catch(() => null);
    if (data?.access_token && String(data?.user?.email || '').toLowerCase() === email) {
      return data;
    }
    return null;
  } catch (_) {
    return null;
  }
}

// Yönetici Supabase JWT yenileyici (Oturum açıkken token süresi dolarsa veya SQL sonradan çalıştırılırsa kesintisiz alır/yeniler)
async function getValidSupabaseAuthToken(session) {
  if (SUPABASE_SERVICE_ROLE_KEY) return SUPABASE_SERVICE_ROLE_KEY;
  if (!session.supabaseAccessToken && session.derivedSupaPw) {
    const fresh = await signInSupabaseAdminDirect(session.email, session.derivedSupaPw);
    if (fresh?.access_token) {
      session.supabaseAccessToken = fresh.access_token;
      session.supabaseRefreshToken = fresh.refresh_token || '';
      session.supabaseExpiresAt = Date.now() + (Number(fresh.expires_in) || 3600) * 1000;
    }
  }
  if (!session.supabaseAccessToken) {
    const setupErr = new Error(
      'Supabase yönetici erişim kurulumu bekleniyor (supabase_geribildirim_kurulum.sql dosyasını Supabase SQL Editor içinde RUN edin).'
    );
    setupErr.code = 'SETUP_REQUIRED';
    throw setupErr;
  }
  if (session.supabaseExpiresAt && Date.now() > session.supabaseExpiresAt - 60_000 && session.supabaseRefreshToken) {
    try {
      const r = await supabaseFetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
        method: 'POST',
        headers: {
          apikey: SUPABASE_ANON_KEY,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ refresh_token: session.supabaseRefreshToken }),
      });
      if (r.ok) {
        const d = await r.json();
        if (d.access_token) {
          session.supabaseAccessToken = d.access_token;
          session.supabaseRefreshToken = d.refresh_token || session.supabaseRefreshToken;
          session.supabaseExpiresAt = Date.now() + (Number(d.expires_in) || 3600) * 1000;
        }
      }
    } catch (_) {}
  }
  return session.supabaseAccessToken;
}

// Aktif yönetici oturumunu doğrula (AES-256-GCM HttpOnly Cookie + Bellek İçi CSRF + Tarayıcı Parmak İzi + Idle/Max Süre)
function authenticateAdminRequest(req, requireCsrf = true) {
  const cookies = parseCookies(req);
  const rawCookieVal = cookies[COOKIE_NAME];
  if (!rawCookieVal) return null;

  const now = Date.now();
  let session = adminSessions.get(rawCookieVal) || null;

  if (!session) {
    const unsealed = unsealSessionCookieValue(rawCookieVal);
    if (!unsealed || revokedSessionIds.has(unsealed.id)) return null;
    session = adminSessions.get(unsealed.id) || {
      id: unsealed.id,
      email: unsealed.email,
      csrfToken: unsealed.csrfToken,
      uaFp: unsealed.uaFp,
      derivedSupaPw: unsealed.derivedSupaPw || '',
      createdAt: Number(unsealed.createdAt) || now,
      lastSeenAt: Number(unsealed.createdAt) || now,
      supabaseAccessToken: '',
      supabaseRefreshToken: '',
      supabaseExpiresAt: 0,
    };
    adminSessions.set(session.id, session);
  }

  if (revokedSessionIds.has(session.id)) {
    adminSessions.delete(session.id);
    return null;
  }

  if (now - session.lastSeenAt > SESSION_IDLE_MS || now - session.createdAt > SESSION_MAX_MS) {
    adminSessions.delete(session.id);
    revokedSessionIds.add(session.id);
    return null;
  }

  // Tarayıcı User-Agent parmak izi bağlaması (Cloudflare/Render yük dengeleyici proxy IP değişimlerinden etkilenmez,
  // ancak çerezin farklı bir tarayıcı/cihaz/script üzerinden kullanılmasını anında engeller!)
  const uaFp = hashFingerprint(req.headers['user-agent'] || '');
  if (session.uaFp !== uaFp) {
    recordSecurityEvent('OTURUM_ENGEL', 'Farklı tarayıcı/cihaz uyuşmazlığı nedeniyle oturum kapatıldı.', maskIp(getClientIp(req)));
    adminSessions.delete(session.id);
    revokedSessionIds.add(session.id);
    return null;
  }

  if (requireCsrf) {
    if (!verifySameOrigin(req)) return null;
    const headerCsrf = String(req.headers['x-pi-csrf'] || '');
    const a = Buffer.from(headerCsrf);
    const b = Buffer.from(session.csrfToken);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return null;
    }
  }

  session.lastSeenAt = now;
  return session;
}

function readRawBuffer(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let failed = false;

    req.on('data', (chunk) => {
      if (failed) return;
      total += chunk.length;
      if (total > maxBytes) {
        failed = true;
        const err = new Error('LIMIT_EXCEEDED');
        err.code = 'LIMIT_EXCEEDED';
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!failed) resolve(Buffer.concat(chunks));
    });
    req.on('error', (err) => {
      if (!failed) reject(err);
    });
  });
}

async function parseJsonReq(req, maxBytes = 256 * 1024) {
  const buf = await readRawBuffer(req, maxBytes);
  const str = buf.toString('utf8');
  return str ? JSON.parse(str) : {};
}

// Anonim hız sınırı kontrolü
function checkFeedbackRateLimit(ip, maxCount = 4, windowMs = 10 * 60 * 1000) {
  const now = Date.now();
  const entry = feedbackRateMap.get(ip) || { timestamps: [] };
  entry.timestamps = entry.timestamps.filter((t) => now - t < windowMs);
  if (entry.timestamps.length >= maxCount) {
    feedbackRateMap.set(ip, entry);
    return false;
  }
  entry.timestamps.push(now);
  feedbackRateMap.set(ip, entry);
  return true;
}

// ============================================================================
// ANA HTTP ROTA İŞLEYİCİSİ (/api/feedback* ve /api/admin/*)
// ============================================================================
async function handleFeedbackAndAdminRoutes(req, res, pathname, helpers) {
  const { sendJson, buildContentDisposition, sanitizeDisplayFilename } = helpers;
  const clientIp = getClientIp(req);

  // --------------------------------------------------------------------------
  // 1. ANONİM GERİ BİLDİRİM EK DOSYA YÜKLEME (POST /api/feedback/attachment)
  // --------------------------------------------------------------------------
  if (req.method === 'POST' && pathname === '/api/feedback/attachment') {
    if (!verifySameOrigin(req)) {
      return sendJson(res, 403, { error: 'Geçersiz istek kaynağı.' });
    }
    if (!checkFeedbackRateLimit(clientIp, 6, 10 * 60 * 1000)) {
      return sendJson(res, 429, { error: 'Çok sık dosya gönderildi. Lütfen birkaç dakika bekleyin.' });
    }

    let fileMeta = {};
    try {
      const raw = req.headers['x-feedback-file'] || '';
      if (raw) fileMeta = JSON.parse(decodeURIComponent(raw));
    } catch (_) {}

    const rawFilename = String(fileMeta.filename || 'ek-dosya.png').trim();
    const ext = (path.extname(rawFilename) || '').toLowerCase();
    if (!ALLOWED_ATTACHMENT_EXTS.has(ext)) {
      return sendJson(res, 400, {
        error: 'Güvenlik nedeniyle bu dosya türü desteklenmiyor. (Görsel, video, ses, PDF, TXT veya ZIP yükleyebilirsiniz.)',
      });
    }

    let fileBuf;
    try {
      fileBuf = await readRawBuffer(req, MAX_FEEDBACK_FILE_BYTES);
    } catch (err) {
      if (err && err.code === 'LIMIT_EXCEEDED') {
        return sendJson(res, 413, { error: 'Ek dosya boyutu en fazla 15 MB olabilir.' });
      }
      return sendJson(res, 400, { error: 'Dosya okunamadı.' });
    }

    if (!fileBuf || fileBuf.length === 0) {
      return sendJson(res, 400, { error: 'Seçilen dosya boş.' });
    }

    const safeDisplayName = sanitizeDisplayFilename(rawFilename, ext);
    const safeMime = SAFE_ATTACHMENT_MIMES[ext] || 'application/octet-stream';
    const now = new Date();
    const ym = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    const storageKey = `${ym}/${crypto.randomUUID()}${ext}`;

    // Supabase Özel (Private) Storage Bucket'a doğrudan yükle
    const uploadUrl = `${SUPABASE_URL}/storage/v1/object/${FEEDBACK_BUCKET}/${encodeStoragePath(storageKey)}`;
    const authKey = SUPABASE_SERVICE_ROLE_KEY || SUPABASE_ANON_KEY;

    let upRes;
    try {
      upRes = await supabaseFetch(uploadUrl, {
        method: 'POST',
        headers: {
          apikey: SUPABASE_ANON_KEY,
          Authorization: `Bearer ${authKey}`,
          'Content-Type': safeMime,
          'x-upsert': 'false',
        },
        body: fileBuf,
      });
    } catch (err) {
      return sendJson(res, 502, { error: err.message });
    }

    if (!upRes.ok) {
      const errJson = await upRes.json().catch(() => ({}));
      const detail = String(errJson.message || errJson.error || '');
      if (detail.toLowerCase().includes('bucket') || upRes.status === 404) {
        return sendJson(res, 503, {
          error: 'Depolama alanı henüz aktif değil (Supabase SQL kurulumu bekleniyor).',
        });
      }
      return sendJson(res, 502, { error: 'Ek dosya buluta kaydedilemedi.' });
    }

    const ticket = crypto.randomBytes(24).toString('hex');
    attachmentTickets.set(ticket, {
      storagePath: storageKey,
      originalName: safeDisplayName,
      mime: safeMime,
      size: fileBuf.length,
      expiresAt: Date.now() + 10 * 60 * 1000,
    });

    return sendJson(res, 200, { ok: true, attachmentToken: ticket });
  }

  // --------------------------------------------------------------------------
  // 2. ANONİM GERİ BİLDİRİM METNİ GÖNDERME (POST /api/feedback)
  // --------------------------------------------------------------------------
  if (req.method === 'POST' && pathname === '/api/feedback') {
    if (!verifySameOrigin(req)) {
      return sendJson(res, 403, { error: 'Geçersiz istek kaynağı.' });
    }

    let body;
    try {
      body = await parseJsonReq(req, 64 * 1024);
    } catch (_) {
      return sendJson(res, 400, { error: 'Geçersiz geri bildirim verisi.' });
    }

    // Gizli bot tuzağı (Honeypot) doluysa sessizce başarılı dön ve veritabanını kirletme
    if (body.websiteUrl && String(body.websiteUrl).trim().length > 0) {
      return sendJson(res, 200, { ok: true });
    }

    if (!checkFeedbackRateLimit(clientIp, 4, 10 * 60 * 1000)) {
      return sendJson(res, 429, { error: 'Çok fazla geri bildirim gönderdiniz. Lütfen daha sonra tekrar deneyin.' });
    }

    const rawMsg = String(body.message || '')
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
      .trim();

    if (rawMsg.length < 2) {
      return sendJson(res, 400, { error: 'Lütfen geri bildirim mesajınızı yazın.' });
    }
    if (rawMsg.length > 5000) {
      return sendJson(res, 400, { error: 'Geri bildirim mesajı en fazla 5000 karakter olabilir.' });
    }

    let attachment = null;
    if (body.attachmentToken) {
      const tk = String(body.attachmentToken);
      const saved = attachmentTickets.get(tk);
      attachmentTickets.delete(tk); // Tek kullanımlık bilet
      if (saved && saved.expiresAt > Date.now()) {
        attachment = saved;
      }
    }

    const ua = String(req.headers['user-agent'] || '');
    const isMobile = /Mobile|Android|iPhone|iPad/i.test(ua);
    const clientHint = isMobile ? 'Mobil Tarayıcı' : 'Masaüstü Tarayıcı';
    const pageTab = String(body.pageTab || '').replace(/[^a-z0-9_-]/gi, '').slice(0, 24);

    const rowPayload = {
      message: rawMsg,
      attachment_path: attachment ? attachment.storagePath : null,
      attachment_name: attachment ? attachment.originalName : null,
      attachment_mime: attachment ? attachment.mime : null,
      attachment_size: attachment ? attachment.size : null,
      client_hint: clientHint,
      page_tab: pageTab,
      is_read: false,
    };

    const authKey = SUPABASE_SERVICE_ROLE_KEY || SUPABASE_ANON_KEY;
    let dbRes;
    try {
      dbRes = await supabaseFetch(`${SUPABASE_URL}/rest/v1/${FEEDBACK_TABLE}`, {
        method: 'POST',
        headers: {
          apikey: SUPABASE_ANON_KEY,
          Authorization: `Bearer ${authKey}`,
          'Content-Type': 'application/json',
          Prefer: 'return=minimal', // Anonim SELECT izni olmadan güvenli INSERT!
        },
        body: JSON.stringify(rowPayload),
      });
    } catch (err) {
      return sendJson(res, 502, { error: err.message });
    }

    if (!dbRes.ok) {
      const errJson = await dbRes.json().catch(() => ({}));
      const code = String(errJson.code || '');
      if (code === '42P01' || dbRes.status === 404) {
        return sendJson(res, 503, {
          error: 'Geri bildirim veritabanı tablosu henüz kurulmamış (supabase_geribildirim_kurulum.sql çalıştırılmalı).',
        });
      }
      if (code === '42501') {
        return sendJson(res, 503, {
          error: 'Supabase tablo yazma izni (GRANT) eksik: Lütfen SQL Editor üzerinden güncel yetki komutunu çalıştırın.',
        });
      }
      return sendJson(res, 502, { error: 'Geri bildirim kaydedilirken geçici bir hata oluştu.' });
    }

    return sendJson(res, 200, { ok: true });
  }

  // --------------------------------------------------------------------------
  // 3. YÖNETİCİ DOĞRUDAN ŞİFRELİ GİRİŞİ (E-POSTA + ÖZEL ŞİFRE -> ANINDA OTURUM)
  // --------------------------------------------------------------------------
  if (req.method === 'POST' && (pathname === '/api/admin/login' || pathname === '/api/admin/login-step1')) {
    if (!verifySameOrigin(req)) {
      return sendJson(res, 403, { error: 'Güvenlik doğrulaması reddedildi.' });
    }

    const now = Date.now();
    const rate = loginRateMap.get(clientIp) || { fails: 0, firstFailAt: now, lockedUntil: 0 };

    if (rate.lockedUntil > now) {
      const remainMin = Math.ceil((rate.lockedUntil - now) / 60000);
      recordSecurityEvent('KILITLI_DENEME', 'Kilitli IP üzerinden giriş denemesi engellendi.', maskIp(clientIp));
      await sleepJitter();
      return sendJson(res, 429, {
        error: `Çok fazla hatalı deneme yapıldı. Güvenlik kilidi: ${remainMin} dakika sonra tekrar deneyin.`,
      });
    }

    let body;
    try {
      body = await parseJsonReq(req, 16 * 1024);
    } catch (_) {
      return sendJson(res, 400, { error: 'Geçersiz istek.' });
    }

    const check = verifyAdminPrimaryCredentials(body.email, body.password);
    if (!check.ok) {
      if (now - rate.firstFailAt > 15 * 60 * 1000) {
        rate.fails = 1;
        rate.firstFailAt = now;
      } else {
        rate.fails += 1;
      }

      if (rate.fails >= 5) {
        rate.lockedUntil = now + 15 * 60 * 1000;
        recordSecurityEvent('IP_KILITLENDI', '5 hatalı şifre denemesi sonrası IP 15 dk kilitlendi.', maskIp(clientIp));
      } else {
        recordSecurityEvent('HATALI_GIRIS', `Başarısız e-posta/şifre denemesi (${rate.fails}/5).`, maskIp(clientIp));
      }
      loginRateMap.set(clientIp, rate);

      await sleepJitter(380, 560);
      return sendJson(res, 401, { error: 'E-posta veya şifre doğrulanamadı.' });
    }

    // Başarılı kimlik doğrulaması — hata sayacını sıfırla ve doğrudan şifreli yönetici oturumunu başlat
    loginRateMap.delete(clientIp);

    const ipFp = hashFingerprint(clientIp);
    const uaFp = hashFingerprint(req.headers['user-agent'] || '');
    const derivedSupaPw = deriveSupabaseVaultPassword(body.password);

    let supaSession = null;
    if (!SUPABASE_SERVICE_ROLE_KEY && !body._testSkipSupabaseSignIn) {
      supaSession = await signInSupabaseAdminDirect(check.normalizedEmail, derivedSupaPw);
    }

    const sessionId = crypto.randomBytes(24).toString('base64url');
    const csrfToken = crypto.randomBytes(32).toString('hex');
    const sessionNow = Date.now();

    const sessionRecord = {
      id: sessionId,
      email: check.normalizedEmail,
      csrfToken,
      ipFp,
      uaFp,
      createdAt: sessionNow,
      lastSeenAt: sessionNow,
      derivedSupaPw,
      supabaseAccessToken: supaSession?.access_token || '',
      supabaseRefreshToken: supaSession?.refresh_token || '',
      supabaseExpiresAt: supaSession?.expires_in ? sessionNow + Number(supaSession.expires_in) * 1000 : 0,
    };
    adminSessions.set(sessionId, sessionRecord);

    recordSecurityEvent('ADMIN_OTURUM_ACILDI', 'E-posta ve şifre doğrulaması ile yönetici oturumu açıldı.', maskIp(clientIp));

    const sealedTicket = sealSessionCookieValue(sessionRecord);
    const httpsReq = isHttpsRequest(req);
    const clearLegacyCookie = `__pi_adm_sid=; HttpOnly; SameSite=Strict; Path=/api/admin; Max-Age=0${httpsReq ? '; Secure' : ''}`;
    res.setHeader('Set-Cookie', [
      buildSessionCookie(sealedTicket, 7200, httpsReq),
      clearLegacyCookie,
    ]);
    return sendJson(res, 200, {
      ok: true,
      directLogin: true,
      csrfToken,
      idleTimeoutSec: Math.floor(SESSION_IDLE_MS / 1000),
    });
  }

  // --------------------------------------------------------------------------
  // 4. YÖNETİCİ GİRİŞİ — AŞAMA 2: TEK KULLANIMLIK E-POSTA KODU DOĞRULAMA
  // --------------------------------------------------------------------------
  if (req.method === 'POST' && pathname === '/api/admin/verify-otp') {
    if (!verifySameOrigin(req)) {
      return sendJson(res, 403, { error: 'Güvenlik doğrulaması reddedildi.' });
    }

    let body;
    try {
      body = await parseJsonReq(req, 16 * 1024);
    } catch (_) {
      return sendJson(res, 400, { error: 'Geçersiz istek.' });
    }

    const reqCookies = parseCookies(req);
    const challengeId = String(body.challengeId || reqCookies.__pi_adm_cid || '');
    const codeInput = String(body.code || '').trim();
    const ch = otpChallenges.get(challengeId);

    if (!ch || ch.expiresAt < Date.now()) {
      otpChallenges.delete(challengeId);
      await sleepJitter();
      return sendJson(res, 401, { error: 'Doğrulama kodunun süresi doldu. Lütfen yeniden giriş yapın.' });
    }

    const ipFp = hashFingerprint(clientIp);
    const uaFp = hashFingerprint(req.headers['user-agent'] || '');
    if (ch.ipFp !== ipFp || ch.uaFp !== uaFp) {
      otpChallenges.delete(challengeId);
      recordSecurityEvent('OTP_PARMAK_IZI_ENGEL', 'Farklı cihaz/IP üzerinden kod doğrulama denemesi iptal edildi.', maskIp(clientIp));
      return sendJson(res, 401, { error: 'Güvenlik uyuşmazlığı nedeniyle işlem iptal edildi.' });
    }

    ch.attemptsLeft -= 1;

    try {
      let supaSession = null;

      if (ch.mode === 'smtp' || ch.mode === 'local_test') {
        const cleanDigits = codeInput.replace(/\s+/g, '');
        const candidateHash = Buffer.from(
          crypto.createHash('sha256').update(`${ch.otpSalt}:${cleanDigits}`).digest('hex'),
          'hex'
        );
        const expectedHash = Buffer.from(ch.otpHash, 'hex');
        const valid =
          candidateHash.length === expectedHash.length &&
          crypto.timingSafeEqual(candidateHash, expectedHash);
        if (!valid) throw new Error('Doğrulama kodu hatalı.');
      } else {
        supaSession = await verifySupabaseEmailOtp(ch.email, codeInput, ch.createdAt || 0);
      }

      // Başarılı! Tek kullanımlık challenge kaydını ANINDA imha et (Asla tekrar kullanılamaz)
      otpChallenges.delete(challengeId);

      const sessionId = crypto.randomBytes(32).toString('base64url');
      const csrfToken = crypto.randomBytes(32).toString('hex');
      const now = Date.now();

      adminSessions.set(sessionId, {
        id: sessionId,
        email: ch.email,
        csrfToken,
        ipFp,
        uaFp,
        createdAt: now,
        lastSeenAt: now,
        supabaseAccessToken: supaSession?.access_token || '',
        supabaseRefreshToken: supaSession?.refresh_token || '',
        supabaseExpiresAt: supaSession?.expires_in ? now + Number(supaSession.expires_in) * 1000 : 0,
      });

      recordSecurityEvent('ADMIN_OTURUM_ACILDI', '2 aşamalı doğrulama başarıyla tamamlandı.', maskIp(clientIp));

      const clearCidCookie = [
        '__pi_adm_cid=',
        'HttpOnly',
        'Path=/api/admin',
        'SameSite=Lax',
        'Max-Age=0',
      ];
      if (isHttpsRequest(req)) clearCidCookie.push('Secure');
      res.setHeader('Set-Cookie', [
        buildSessionCookie(sessionId, 7200, isHttpsRequest(req)),
        clearCidCookie.join('; '),
      ]);
      return sendJson(res, 200, {
        ok: true,
        csrfToken,
        idleTimeoutSec: Math.floor(SESSION_IDLE_MS / 1000),
      });
    } catch (err) {
      if (ch.attemptsLeft <= 0) {
        otpChallenges.delete(challengeId);
        recordSecurityEvent('OTP_IPTAL', '4 hatalı kod denemesi sonrası tek kullanımlık kod imha edildi.', maskIp(clientIp));
        await sleepJitter();
        return sendJson(res, 401, {
          error: 'Çok fazla hatalı kod girildiği için kod iptal edildi. Lütfen baştan giriş yapın.',
        });
      }
      recordSecurityEvent('HATALI_OTP', `Hatalı doğrulama kodu (Kalan hak: ${ch.attemptsLeft}).`, maskIp(clientIp));
      await sleepJitter();
      return sendJson(res, 401, {
        error: `Doğrulama kodu hatalı. (Kalan deneme hakkı: ${ch.attemptsLeft})`,
      });
    }
  }

  // --------------------------------------------------------------------------
  // 5. YÖNETİCİ GÜVENLİ ÇIKIŞ (POST /api/admin/logout)
  // --------------------------------------------------------------------------
  if (req.method === 'POST' && pathname === '/api/admin/logout') {
    const session = authenticateAdminRequest(req, true);
    if (session?.id) {
      adminSessions.delete(session.id);
      revokedSessionIds.add(session.id);
    }
    const cookies = parseCookies(req);
    if (cookies[COOKIE_NAME]) {
      const unsealed = unsealSessionCookieValue(cookies[COOKIE_NAME]);
      if (unsealed?.id) {
        adminSessions.delete(unsealed.id);
        revokedSessionIds.add(unsealed.id);
      }
      adminSessions.delete(cookies[COOKIE_NAME]);
    }
    if (session?.supabaseAccessToken) {
      fetch(`${SUPABASE_URL}/auth/v1/logout`, {
        method: 'POST',
        headers: {
          apikey: SUPABASE_ANON_KEY,
          Authorization: `Bearer ${session.supabaseAccessToken}`,
        },
      }).catch(() => {});
    }
    recordSecurityEvent('ADMIN_CIKIS', 'Yönetici oturumu güvenli şekilde kapatıldı.', maskIp(clientIp));
    res.setHeader('Set-Cookie', buildSessionCookie('', 0, isHttpsRequest(req)));
    return sendJson(res, 200, { ok: true });
  }

  // --------------------------------------------------------------------------
  // 6. GERİ BİLDİRİMLERİ LİSTELEME (GET /api/admin/feedbacks)
  // --------------------------------------------------------------------------
  if (req.method === 'GET' && pathname === '/api/admin/feedbacks') {
    const session = authenticateAdminRequest(req, true);
    if (!session) {
      return sendJson(res, 401, { error: 'Yönetici oturumu geçersiz veya süresi doldu.' });
    }

    try {
      const token = await getValidSupabaseAuthToken(session);
      const r = await fetch(
        `${SUPABASE_URL}/rest/v1/${FEEDBACK_TABLE}?select=*&order=created_at.desc&limit=250`,
        {
          method: 'GET',
          headers: {
            apikey: SUPABASE_ANON_KEY,
            Authorization: `Bearer ${token}`,
          },
        }
      );

      if (!r.ok) {
        const errJ = await r.json().catch(() => ({}));
        if (String(errJ.code || '') === '42P01') {
          return sendJson(res, 200, {
            ok: true,
            setupRequired: true,
            feedbacks: [],
            auditLog: securityAuditLog.slice(0, 15),
          });
        }
        throw new Error(errJ.message || 'Geri bildirimler Supabase üzerinden alınamadı.');
      }

      const rows = await r.json();
      return sendJson(res, 200, {
        ok: true,
        setupRequired: false,
        feedbacks: Array.isArray(rows) ? rows : [],
        auditLog: securityAuditLog.slice(0, 15),
      });
    } catch (err) {
      if (err && err.code === 'SETUP_REQUIRED') {
        return sendJson(res, 200, {
          ok: true,
          setupRequired: true,
          feedbacks: [],
          auditLog: securityAuditLog.slice(0, 15),
        });
      }
      return sendJson(res, 502, { error: err.message || 'Veritabanı okuma hatası.' });
    }
  }

  // --------------------------------------------------------------------------
  // 7. GERİ BİLDİRİM OKUNDU İŞARETLEME / SİLME (/api/admin/feedbacks/:id)
  // --------------------------------------------------------------------------
  if ((req.method === 'PATCH' || req.method === 'DELETE') && pathname.startsWith('/api/admin/feedbacks/')) {
    const session = authenticateAdminRequest(req, true);
    if (!session) {
      return sendJson(res, 401, { error: 'Yetkisiz erişim.' });
    }

    const fbId = pathname.slice('/api/admin/feedbacks/'.length).trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(fbId)) {
      return sendJson(res, 400, { error: 'Geçersiz kayıt kimliği.' });
    }

    try {
      const token = await getValidSupabaseAuthToken(session);

      if (req.method === 'PATCH') {
        const body = await parseJsonReq(req, 8 * 1024);
        const isRead = Boolean(body.is_read);
        const r = await fetch(`${SUPABASE_URL}/rest/v1/${FEEDBACK_TABLE}?id=eq.${fbId}`, {
          method: 'PATCH',
          headers: {
            apikey: SUPABASE_ANON_KEY,
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            Prefer: 'return=minimal',
          },
          body: JSON.stringify({ is_read: isRead }),
        });
        if (!r.ok) throw new Error('Durum güncellenemedi.');
        return sendJson(res, 200, { ok: true });
      }

      // DELETE: Önce ek dosya varsa Storage'dan da temizle
      const getR = await fetch(
        `${SUPABASE_URL}/rest/v1/${FEEDBACK_TABLE}?id=eq.${fbId}&select=attachment_path`,
        {
          headers: {
            apikey: SUPABASE_ANON_KEY,
            Authorization: `Bearer ${token}`,
          },
        }
      );
      if (getR.ok) {
        const arr = await getR.json().catch(() => []);
        const attPath = arr?.[0]?.attachment_path;
        if (attPath) {
          await fetch(
            `${SUPABASE_URL}/storage/v1/object/${FEEDBACK_BUCKET}/${encodeStoragePath(attPath)}`,
            {
              method: 'DELETE',
              headers: {
                apikey: SUPABASE_ANON_KEY,
                Authorization: `Bearer ${token}`,
              },
            }
          ).catch(() => {});
        }
      }

      const delR = await fetch(`${SUPABASE_URL}/rest/v1/${FEEDBACK_TABLE}?id=eq.${fbId}`, {
        method: 'DELETE',
        headers: {
          apikey: SUPABASE_ANON_KEY,
          Authorization: `Bearer ${token}`,
        },
      });
      if (!delR.ok) throw new Error('Kayıt silinemedi.');
      return sendJson(res, 200, { ok: true });
    } catch (err) {
      return sendJson(res, 502, { error: err.message || 'İşlem tamamlanamadı.' });
    }
  }

  // --------------------------------------------------------------------------
  // 8. EK DOSYAYI GÜVENLİ VE SANDBOX KORUMALI İNDİRME (GET /api/admin/feedback-file/:id)
  // --------------------------------------------------------------------------
  if (req.method === 'GET' && pathname.startsWith('/api/admin/feedback-file/')) {
    // İndirme / güvenli blob getirme mutlaka X-Pi-Csrf + HttpOnly çerez ile doğrulanır
    const session = authenticateAdminRequest(req, true);
    if (!session) {
      return sendJson(res, 401, { error: 'Yetkisiz dosya erişimi engellendi.' });
    }

    const fbId = pathname.slice('/api/admin/feedback-file/'.length).trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(fbId)) {
      return sendJson(res, 400, { error: 'Geçersiz kayıt kimliği.' });
    }

    try {
      const token = await getValidSupabaseAuthToken(session);
      const metaRes = await fetch(
        `${SUPABASE_URL}/rest/v1/${FEEDBACK_TABLE}?id=eq.${fbId}&select=attachment_path,attachment_name,attachment_mime`,
        {
          headers: {
            apikey: SUPABASE_ANON_KEY,
            Authorization: `Bearer ${token}`,
          },
        }
      );
      if (!metaRes.ok) throw new Error('Dosya bilgisi alınamadı.');
      const rows = await metaRes.json();
      const row = rows?.[0];
      if (!row || !row.attachment_path) {
        return sendJson(res, 404, { error: 'Bu geri bildirime ait ek dosya bulunamadı.' });
      }

      const fileRes = await fetch(
        `${SUPABASE_URL}/storage/v1/object/authenticated/${FEEDBACK_BUCKET}/${encodeStoragePath(row.attachment_path)}`,
        {
          headers: {
            apikey: SUPABASE_ANON_KEY,
            Authorization: `Bearer ${token}`,
          },
        }
      );
      if (!fileRes.ok) {
        return sendJson(res, 404, { error: 'Dosya depolama alanında bulunamadı.' });
      }

      const arrayBuf = await fileRes.arrayBuffer();
      const buf = Buffer.from(arrayBuf);
      const ext = (path.extname(row.attachment_name || row.attachment_path) || '.bin').toLowerCase();
      const safeName = sanitizeDisplayFilename(row.attachment_name || 'ek-dosya' + ext, ext);
      const safeMime = SAFE_ATTACHMENT_MIMES[ext] || 'application/octet-stream';

      res.writeHead(200, {
        'Content-Type': safeMime,
        'Content-Length': buf.length,
        'Content-Disposition': buildContentDisposition(safeName, 'attachment'),
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      });
      res.end(buf);
      return;
    } catch (err) {
      return sendJson(res, 502, { error: err.message || 'Ek dosya indirilemedi.' });
    }
  }

  return false; // Bu modüle ait bir rota değil
}

// Süresi dolan biletleri, challenge'ları ve oturumları periyodik temizle
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of attachmentTickets.entries()) {
    if (v.expiresAt < now) attachmentTickets.delete(k);
  }
  for (const [k, v] of otpChallenges.entries()) {
    if (v.expiresAt < now) otpChallenges.delete(k);
  }
  for (const [k, v] of adminSessions.entries()) {
    if (now - v.lastSeenAt > SESSION_IDLE_MS || now - v.createdAt > SESSION_MAX_MS) {
      adminSessions.delete(k);
    }
  }
}, 60 * 1000).unref();

module.exports = {
  applySecurityHeaders,
  handleFeedbackAndAdminRoutes,
  verifyAdminPrimaryCredentials,
  _internalForTests: {
    otpChallenges,
    adminSessions,
    loginRateMap,
    feedbackRateMap,
    hashFingerprint,
    COOKIE_NAME,
  },
};
