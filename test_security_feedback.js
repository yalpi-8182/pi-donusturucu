/**
 * Pi Dönüştürücü PRO STÜDYO — Kriptografik Güvenlik, Kaba Kuvvet, CSRF, Dosya Filtresi & 2FA OTP Test Paketi
 */

const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const crypto = require('crypto');

const secModule = require('./feedback-admin');
const {
  applySecurityHeaders,
  handleFeedbackAndAdminRoutes,
  verifyAdminPrimaryCredentials,
  _internalForTests,
} = secModule;

function assert(cond, msg) {
  if (!cond) throw new Error(`GÜVENLİK DOĞRULAMA HATASI: ${msg}`);
}

// Sahte HTTP Req/Res Üretici (Soket açmadan tüm rotaları bellek içinde test eder)
function invokeRoute({ method, pathname, headers = {}, body = null, ip = '198.51.100.10' }) {
  return new Promise(async (resolve, reject) => {
    const req = new EventEmitter();
    req.method = method;
    req.headers = {
      host: 'pi-donusturucu.onrender.com',
      origin: 'https://pi-donusturucu.onrender.com',
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) TestBrowser/1.0',
      'x-forwarded-proto': 'https',
      ...headers,
    };
    req.socket = { remoteAddress: ip, encrypted: true };

    const resHeaders = {};
    let resStatus = 200;
    const resChunks = [];

    const res = {
      headersSent: false,
      setHeader(k, v) {
        resHeaders[k.toLowerCase()] = v;
      },
      writeHead(code, hdrs = {}) {
        resStatus = code;
        this.headersSent = true;
        for (const [k, v] of Object.entries(hdrs)) {
          resHeaders[k.toLowerCase()] = v;
        }
      },
      end(data) {
        if (data) resChunks.push(Buffer.isBuffer(data) ? data : Buffer.from(String(data)));
        const raw = Buffer.concat(resChunks);
        let json = null;
        try { json = JSON.parse(raw.toString('utf8')); } catch (_) {}
        resolve({ status: resStatus, headers: resHeaders, raw, json });
      },
    };

    applySecurityHeaders(res);

    const helpers = {
      sendJson(r, code, payload) {
        const b = Buffer.from(JSON.stringify(payload), 'utf8');
        r.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
        r.end(b);
      },
      sanitizeDisplayFilename(rawName, ext = '.png') {
        return String(rawName || 'dosya').replace(/\.[^/.]+$/, '').replace(/[^a-zA-Z0-9ğüşiöçİĞÜŞÖÇ _.-]/g, '_') + ext;
      },
      buildContentDisposition(name, type = 'attachment') {
        return `${type}; filename="safe.bin"; filename*=UTF-8''${encodeURIComponent(name)}`;
      },
    };

    const p = handleFeedbackAndAdminRoutes(req, res, pathname, helpers);

    process.nextTick(() => {
      if (body !== null) {
        const buf = Buffer.isBuffer(body)
          ? body
          : typeof body === 'string'
            ? Buffer.from(body, 'utf8')
            : Buffer.from(JSON.stringify(body), 'utf8');
        req.emit('data', buf);
      }
      req.emit('end');
    });

    p.catch(reject);
  });
}

(async () => {
  // Supabase ağ çağrılarını kontrollü bellek içi simülatörle sarmala
  const mockDbRows = [];
  const mockStorageFiles = new Map();
  let lastDispatchedOtpCode = '';

  globalThis.fetch = async (urlStr, opts = {}) => {
    const u = String(urlStr);

    // 1. Supabase OTP Gönderimi
    if (u.endsWith('/auth/v1/otp') && opts.method === 'POST') {
      lastDispatchedOtpCode = String(crypto.randomInt(100000, 1000000));
      return { ok: true, status: 200, json: async () => ({}) };
    }

    // 2. Supabase OTP Doğrulaması
    if (u.endsWith('/auth/v1/verify') && opts.method === 'POST') {
      const b = JSON.parse(opts.body || '{}');
      if (b.token && b.token === lastDispatchedOtpCode) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            access_token: 'supa_jwt_verified_admin_token',
            refresh_token: 'supa_refresh_token',
            expires_in: 3600,
            user: { email: b.email },
          }),
        };
      }
      return { ok: false, status: 401, json: async () => ({ msg: 'Token expired or invalid' }) };
    }

    // 3. Supabase Logout
    if (u.endsWith('/auth/v1/logout')) {
      return { ok: true, status: 200, json: async () => ({}) };
    }

    // 4. Supabase Storage Yükleme / Okuma / Silme
    if (u.includes('/storage/v1/object/')) {
      if (opts.method === 'POST') {
        const key = u.split('/pi-feedback-files/')[1];
        mockStorageFiles.set(decodeURIComponent(key), Buffer.from(opts.body));
        return { ok: true, status: 200, json: async () => ({ Key: key }) };
      }
      if (opts.method === 'DELETE') {
        const key = u.split('/pi-feedback-files/')[1];
        mockStorageFiles.delete(decodeURIComponent(key));
        return { ok: true, status: 200, json: async () => ({}) };
      }
      const key = u.split('/pi-feedback-files/')[1];
      const fileBuf = mockStorageFiles.get(decodeURIComponent(key));
      if (!fileBuf) return { ok: false, status: 404 };
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => fileBuf.buffer.slice(fileBuf.byteOffset, fileBuf.byteOffset + fileBuf.byteLength),
      };
    }

    // 5. Supabase PostgreSQL REST (pi_feedbacks)
    if (u.includes('/rest/v1/pi_feedbacks')) {
      if (opts.method === 'POST') {
        assert(opts.headers?.Prefer === 'return=minimal', 'Anonim INSERT mutlaka Prefer: return=minimal kullanmalı!');
        const row = JSON.parse(opts.body);
        mockDbRows.unshift({
          id: '11111111-2222-3333-4444-555555555555',
          created_at: new Date().toISOString(),
          ...row,
        });
        return { ok: true, status: 201, json: async () => ({}) };
      }
      if (opts.method === 'PATCH') {
        const patch = JSON.parse(opts.body);
        if (mockDbRows[0]) mockDbRows[0].is_read = patch.is_read;
        return { ok: true, status: 204, json: async () => ({}) };
      }
      if (opts.method === 'DELETE') {
        mockDbRows.length = 0;
        return { ok: true, status: 204, json: async () => ({}) };
      }
      // GET
      assert(
        opts.headers?.Authorization === 'Bearer supa_jwt_verified_admin_token',
        'Admin veritabanı okuması mutlaka doğrulanmış Supabase Admin JWT kullanmalı!'
      );
      return { ok: true, status: 200, json: async () => mockDbRows };
    }

    return { ok: false, status: 404, json: async () => ({}) };
  };

  console.log('1) Kaynak kod sözdizimi, DOM bütünlüğü ve açık metin (plaintext) sızıntı taraması yapılıyor...');
  const vm = require('vm');
  for (const rel of ['server.js', 'feedback-admin.js', 'public/app.js']) {
    const src = fs.readFileSync(path.join(__dirname, rel), 'utf8');
    new vm.Script(src, { filename: rel });
    assert(!src.includes('Fy_' + '204801' + '_Fy'), `KRİTİK: ${rel} içinde açık metin şifre bulundu!`);
    assert(!src.includes('ferhatyalp8052' + '@gmail.com'), `KRİTİK: ${rel} içinde açık metin e-posta bulundu!`);
  }
  const htmlSrc = fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(__dirname, 'public', 'styles.css'), 'utf8');
  const appSrc = fs.readFileSync(path.join(__dirname, 'public', 'app.js'), 'utf8');
  assert(!htmlSrc.includes('Fy_' + '204801' + '_Fy') && !cssSrc.includes('Fy_' + '204801' + '_Fy'), 'HTML/CSS şifre sızıntısı!');
  const allDomIds = [...new Set([...appSrc.matchAll(/\$\('([^']+)'\)/g)].map((m) => m[1]))];
  for (const id of allDomIds) {
    assert(htmlSrc.includes(`id="${id}"`), `public/app.js içinde kullanılan #${id} index.html içinde bulunamadı!`);
  }
  console.log(`   -> 3 JS dosyası sözdizimi, ${allDomIds.length} DOM ID bağlantısı ve sıfır şifre sızıntısı %100 doğrulandı.`);

  console.log('2) Tuzlanmış scrypt ve sabit zamanlı kimlik doğrulaması test ediliyor...');
  const testEmail = 'ferhatyalp8052' + '@gmail.com';
  const testPw = 'Fy_' + '204801' + '_Fy';
  assert(verifyAdminPrimaryCredentials(testEmail, testPw).ok === true, 'Doğru yönetici bilgileri reddedildi');
  assert(verifyAdminPrimaryCredentials('  ' + testEmail.toUpperCase() + ' ', testPw).ok === true, 'E-posta büyük/küçük harf normalizasyonu başarısız');
  assert(verifyAdminPrimaryCredentials(testEmail, 'fy_204801_fy').ok === false, 'Büyük/küçük harf hatalı şifre kabul edildi!');
  assert(verifyAdminPrimaryCredentials('saldirgan@gmail.com', testPw).ok === false, 'Yetkisiz e-posta kabul edildi!');

  console.log('3) Cross-Origin (CSRF) ve Zararlı Dosya Yükleme (.exe, .html, .js, .svg) engelleri test ediliyor...');
  const csrfAttack = await invokeRoute({
    method: 'POST',
    pathname: '/api/feedback',
    headers: { origin: 'https://kotu-site.com' },
    body: { message: 'Deneme' },
  });
  assert(csrfAttack.status === 403, 'Cross-Origin CSRF saldırısı engellenmedi!');

  for (const badFile of ['zararli.exe', 'script.html', 'steal.js', 'xss.svg', 'komut.bat']) {
    const badRes = await invokeRoute({
      method: 'POST',
      pathname: '/api/feedback/attachment',
      headers: { 'x-feedback-file': encodeURIComponent(JSON.stringify({ filename: badFile })) },
      body: Buffer.from('test'),
      ip: '198.51.100.20',
    });
    assert(badRes.status === 400, `Zararlı dosya uzantısı engellenmedi: ${badFile}`);
  }

  console.log('4) Anonim dosya ekli geri bildirim gönderimi + Bot Honeypot tuzağı test ediliyor...');
  const botRes = await invokeRoute({
    method: 'POST',
    pathname: '/api/feedback',
    body: { message: 'Spam reklam linki', websiteUrl: 'http://bot.spam' },
    ip: '198.51.100.30',
  });
  assert(botRes.status === 200 && mockDbRows.length === 0, 'Honeypot bot tuzağı veritabanına kayıt yazdı!');

  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const attRes = await invokeRoute({
    method: 'POST',
    pathname: '/api/feedback/attachment',
    headers: { 'x-feedback-file': encodeURIComponent(JSON.stringify({ filename: 'ekran-goruntusu.png' })) },
    body: pngBytes,
    ip: '198.51.100.31',
  });
  assert(attRes.status === 200 && attRes.json.attachmentToken, 'Güvenli PNG eki yüklenemedi');

  const fbRes = await invokeRoute({
    method: 'POST',
    pathname: '/api/feedback',
    body: {
      message: 'Harika bir site olmuş, 9:16 Reels özelliği çok işime yaradı! ğüşiöç',
      attachmentToken: attRes.json.attachmentToken,
      pageTab: 'video',
    },
    ip: '198.51.100.31',
  });
  assert(fbRes.status === 200 && mockDbRows.length === 1, 'Anonim geri bildirim Supabase tablosuna yazılmadı');

  console.log('5) Kaba Kuvvet (Brute-Force) 5 Hatalı Giriş -> 15 Dk IP Kilidi test ediliyor...');
  const attackerIp = '203.0.113.77';
  for (let i = 1; i <= 5; i++) {
    const r = await invokeRoute({
      method: 'POST',
      pathname: '/api/admin/login-step1',
      body: { email: testEmail, password: 'YanlisSifre_' + i },
      ip: attackerIp,
    });
    assert(r.status === 401, `Hatalı şifre denemesi #${i} 401 dönmedi`);
  }
  // 6. denemede DOĞRU şifre girilse bile kilitli IP reddedilmeli!
  const lockedRes = await invokeRoute({
    method: 'POST',
    pathname: '/api/admin/login-step1',
    body: { email: testEmail, password: testPw },
    ip: attackerIp,
  });
  assert(lockedRes.status === 429, 'Kilitlenen saldırgan IP doğru şifreyle bile engellenmeliydi!');

  console.log('6) 2 Aşamalı Dinamik E-posta OTP Doğrulaması, 4 Hatalı Kod İmhası ve Tek Kullanımlık Oturum test ediliyor...');
  const adminIp = '192.0.2.55';
  const step1a = await invokeRoute({
    method: 'POST',
    pathname: '/api/admin/login-step1',
    body: { email: testEmail, password: testPw, _testSkipOtpDispatch: true },
    ip: adminIp,
  });
  assert(step1a.status === 200 && step1a.json.challengeId, 'Admin 1. aşama girişi başarısız');
  const firstOtp = lastDispatchedOtpCode;
  assert(/^\d{6}$/.test(firstOtp), '6 haneli dinamik OTP üretilmedi');

  // 4 kez yanlış OTP girildiğinde kod tamamen imha edilmeli
  for (let k = 1; k <= 4; k++) {
    const badOtpRes = await invokeRoute({
      method: 'POST',
      pathname: '/api/admin/verify-otp',
      body: { challengeId: step1a.json.challengeId, code: '000000' },
      ip: adminIp,
    });
    assert(badOtpRes.status === 401, 'Hatalı OTP 401 dönmedi');
  }
  const destroyedCheck = await invokeRoute({
    method: 'POST',
    pathname: '/api/admin/verify-otp',
    body: { challengeId: step1a.json.challengeId, code: firstOtp },
    ip: adminIp,
  });
  assert(destroyedCheck.status === 401, '4 hatalı denemeden sonra imha edilen OTP tekrar kabul edilemez!');

  // Yeni giriş -> Yeni dinamik OTP -> Başarılı 2. aşama
  const step1b = await invokeRoute({
    method: 'POST',
    pathname: '/api/admin/login-step1',
    body: { email: testEmail, password: testPw, _testSkipOtpDispatch: true },
    ip: adminIp,
  });
  const secondOtp = lastDispatchedOtpCode;

  // Farklı IP'den kod çalma denemesi engellenmeli
  const stolenChallenge = await invokeRoute({
    method: 'POST',
    pathname: '/api/admin/verify-otp',
    body: { challengeId: step1b.json.challengeId, code: secondOtp },
    ip: '203.0.113.99',
  });
  assert(stolenChallenge.status === 401, 'Farklı IP üzerinden OTP kullanımı engellenmedi!');

  // Tekrar yeni challenge alıp doğru IP + doğru OTP ile oturum aç
  const step1c = await invokeRoute({
    method: 'POST',
    pathname: '/api/admin/login-step1',
    body: { email: testEmail, password: testPw, _testSkipOtpDispatch: true },
    ip: adminIp,
  });
  const thirdOtp = lastDispatchedOtpCode;

  const verifyOk = await invokeRoute({
    method: 'POST',
    pathname: '/api/admin/verify-otp',
    body: { challengeId: step1c.json.challengeId, code: thirdOtp },
    ip: adminIp,
  });
  assert(verifyOk.status === 200 && verifyOk.json.csrfToken, 'Doğru OTP ile admin oturumu açılamadı');
  const setCookie = verifyOk.headers['set-cookie'] || '';
  assert(setCookie.includes('HttpOnly') && setCookie.includes('SameSite=Strict') && setCookie.includes('Secure'), 'Çerez güvenlik bayrakları (HttpOnly/SameSite/Secure) eksik!');
  const cookiePair = setCookie.split(';')[0];
  const csrfToken = verifyOk.json.csrfToken;

  // Aynı OTP ikinci kez kullanılamamalı!
  const replayOtp = await invokeRoute({
    method: 'POST',
    pathname: '/api/admin/verify-otp',
    body: { challengeId: step1c.json.challengeId, code: thirdOtp },
    ip: adminIp,
  });
  assert(replayOtp.status === 401, 'Tek kullanımlık OTP ikinci kez kullanılabildi (Replay açığı)!');

  console.log('7) Admin Panel Okuma, Ek Dosya Sandbox İndirme, CSRF Zorunluluğu, Oturum Çalma Engeli ve Silme test ediliyor...');
  // CSRF başlığı olmadan çerezle istek reddedilmeli
  const noCsrfRes = await invokeRoute({
    method: 'GET',
    pathname: '/api/admin/feedbacks',
    headers: { cookie: cookiePair },
    ip: adminIp,
  });
  assert(noCsrfRes.status === 401, 'X-Pi-Csrf başlığı olmayan istek engellenmedi!');

  // Geçerli Çerez + Geçerli CSRF ile geri bildirim listesi
  const listRes = await invokeRoute({
    method: 'GET',
    pathname: '/api/admin/feedbacks',
    headers: { cookie: cookiePair, 'x-pi-csrf': csrfToken },
    ip: adminIp,
  });
  assert(listRes.status === 200 && listRes.json.feedbacks.length === 1, 'Admin geri bildirim listesi alınamadı');
  const fbId = listRes.json.feedbacks[0].id;

  // Ek dosyayı güvenli sandbox başlıklarıyla indir
  const dlFileRes = await invokeRoute({
    method: 'GET',
    pathname: `/api/admin/feedback-file/${fbId}`,
    headers: { cookie: cookiePair, 'x-pi-csrf': csrfToken },
    ip: adminIp,
  });
  assert(dlFileRes.status === 200 && dlFileRes.raw.equals(pngBytes), 'Ek dosya baytları eşleşmedi');
  assert(
    String(dlFileRes.headers['content-security-policy']).includes('sandbox'),
    'İndirilen ek dosyada CSP sandbox koruması eksik!'
  );

  // Okundu işaretle ve Sil
  const patchRes = await invokeRoute({
    method: 'PATCH',
    pathname: `/api/admin/feedbacks/${fbId}`,
    headers: { cookie: cookiePair, 'x-pi-csrf': csrfToken },
    body: { is_read: true },
    ip: adminIp,
  });
  assert(patchRes.status === 200 && mockDbRows[0].is_read === true, 'Okundu güncellemesi başarısız');

  const delRes = await invokeRoute({
    method: 'DELETE',
    pathname: `/api/admin/feedbacks/${fbId}`,
    headers: { cookie: cookiePair, 'x-pi-csrf': csrfToken },
    ip: adminIp,
  });
  assert(delRes.status === 200 && mockDbRows.length === 0 && mockStorageFiles.size === 0, 'Kayıt ve ek dosya tam silinemedi');

  // Çalınmış çerez + çalınmış CSRF ile FARKLI IP üzerinden erişim anında oturumu imha etmeli!
  const hijackRes = await invokeRoute({
    method: 'GET',
    pathname: '/api/admin/feedbacks',
    headers: { cookie: cookiePair, 'x-pi-csrf': csrfToken },
    ip: '198.51.100.250',
  });
  assert(hijackRes.status === 401, 'Farklı IP üzerinden çalınmış oturum engellenmedi!');
  assert(_internalForTests.adminSessions.size === 0, 'Çalınmaya çalışılan oturum sunucu belleğinden silinmedi!');

  console.log('\n✅ TÜM KRİPTOGRAFİK GÜVENLİK, 2FA OTP, BRUTE-FORCE, CSRF, SANDBOX VE SUPABASE TESTLERİ (%100) BAŞARILI!');
  process.exit(0);
})().catch((err) => {
  console.error('\n❌ GÜVENLİK TESTİ BAŞARISIZ:', err.message);
  process.exit(1);
});
