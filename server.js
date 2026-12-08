/**
 * Pi Dönüştürücü — Yüksek Performanslı MP4 -> MP3 Dönüştürme ve İndirme Sunucusu
 * Sıfır harici bağımlılık (Pure Node.js + FFmpeg libmp3lame + RFC 5987 Türkçe İndirme + ZIP Paketleyici)
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
//yeni
const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const TEMP_DIR = path.join(__dirname, 'temp');

if (!fs.existsSync(TEMP_DIR)) {
  fs.mkdirSync(TEMP_DIR, { recursive: true });
}

// Aktif ve tamamlanan dönüşüm işleri bellekte tutulur
const jobs = new Map();
const sseClients = new Map();

let ffmpegCapabilities = {
  available: false,
  version: '',
  checked: false,
};

function checkFfmpeg() {
  return new Promise((resolve) => {
    execFile('ffmpeg', ['-version'], { timeout: 5000 }, (err, stdout) => {
      if (err) {
        ffmpegCapabilities = { available: false, version: '', checked: true };
        resolve(ffmpegCapabilities);
        return;
      }
      const firstLine = (stdout || '').split(/\r?\n/)[0] || 'ffmpeg';
      ffmpegCapabilities = {
        available: true,
        version: firstLine.trim(),
        checked: true,
      };
      resolve(ffmpegCapabilities);
    });
  });
}

// MIME tipleri
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
};

// Türkçe karakterleri koruyan güvenli dosya adı temizleyici
function sanitizeDisplayFilename(rawName, ext = '.mp3') {
  let base = String(rawName || 'pi-donusturucu-ses')
    .replace(/\.[^/.]+$/, '') // mevcut uzantıyı kaldır
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, ' ') // Windows yasaklı karakterleri temizle
    .replace(/\s+/g, ' ')
    .trim();

  if (!base || base === '.' || base === '..') {
    base = 'pi-donusturucu-ses';
  }
  if (base.length > 180) {
    base = base.slice(0, 180).trim();
  }
  return base + ext;
}

// HTTP Header için ASCII yedek dosya adı (ERR_INVALID_CHAR hatasını %100 önler)
function toAsciiFallbackFilename(utf8Filename) {
  const trMap = {
    ç: 'c', Ç: 'C',
    ğ: 'g', Ğ: 'G',
    ı: 'i', İ: 'I',
    ö: 'o', Ö: 'O',
    ş: 's', Ş: 'S',
    ü: 'u', Ü: 'U',
  };
  const mapped = utf8Filename
    .split('')
    .map((ch) => trMap[ch] || ch)
    .join('')
    .replace(/[^\x20-\x7E]/g, '_')
    .replace(/["\\]/g, '_');
  return mapped || 'pi-donusturucu.mp3';
}

// RFC 5987 UTF-8 dosya adı kodlaması (Tüm modern tarayıcılarda Türkçe karakterleri birebir indirir)
function buildContentDisposition(utf8Filename, dispositionType = 'attachment') {
  const cleanUtf8 = sanitizeDisplayFilename(utf8Filename, path.extname(utf8Filename) || '.mp3');
  const asciiFallback = toAsciiFallbackFilename(cleanUtf8);
  const encodedUtf8 = encodeURIComponent(cleanUtf8).replace(
    /['()*]/g,
    (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase()
  );
  return `${dispositionType}; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`;
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function broadcastJobUpdate(jobId) {
  const job = jobs.get(jobId);
  const clients = sseClients.get(jobId);
  if (!job || !clients || clients.size === 0) return;

  const data = `data: ${JSON.stringify(publicJobView(job))}\n\n`;
  for (const res of clients) {
    try {
      res.write(data);
    } catch (_) {
      clients.delete(res);
    }
  }
}

function publicJobView(job) {
  return {
    id: job.id,
    status: job.status,
    progress: job.progress,
    stage: job.stage,
    originalName: job.originalName,
    outputName: job.outputName,
    inputSize: job.inputSize,
    outputSize: job.outputSize,
    duration: job.duration,
    bitrate: job.bitrate,
    sampleRate: job.sampleRate,
    channels: job.channels,
    hasCover: Boolean(job.coverPath && fs.existsSync(job.coverPath)),
    error: job.error || null,
    createdAt: job.createdAt,
    completedAt: job.completedAt || null,
  };
}

// ffprobe ile medya bilgilerini (süre, ses/video kanalı varlığı) al
function probeMedia(filePath) {
  return new Promise((resolve, reject) => {
    const args = [
      '-v', 'error',
      '-show_entries', 'format=duration:stream=codec_type,codec_name,channels,sample_rate',
      '-of', 'json',
      filePath,
    ];
    execFile('ffprobe', args, { timeout: 20000 }, (err, stdout) => {
      if (err) {
        return reject(new Error('Dosya yapısı okunamadı veya geçersiz medya dosyası.'));
      }
      try {
        const parsed = JSON.parse(stdout || '{}');
        const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
        const hasAudio = streams.some((s) => s.codec_type === 'audio');
        const hasVideo = streams.some((s) => s.codec_type === 'video');
        const duration = parseFloat(parsed.format?.duration || '0') || 0;
        resolve({ hasAudio, hasVideo, duration, streams });
      } catch (_) {
        reject(new Error('Medya bilgileri çözümlenemedi.'));
      }
    });
  });
}

// Videodan otomatik kapak fotoğrafı karesi yakala
function extractCoverFrame(inputPath, outputCoverPath, seekSeconds = 1) {
  return new Promise((resolve) => {
    const safeSeek = Math.max(0, Number(seekSeconds) || 0);
    const args = [
      '-y',
      '-ss', safeSeek.toFixed(2),
      '-i', inputPath,
      '-frames:v', '1',
      '-vf', "scale='min(640,iw)':-2",
      '-q:v', '3',
      outputCoverPath,
    ];
    execFile('ffmpeg', args, { timeout: 15000 }, (err) => {
      if (err || !fs.existsSync(outputCoverPath) || fs.statSync(outputCoverPath).size === 0) {
        resolve(false);
      } else {
        resolve(true);
      }
    });
  });
}

// Ana FFmpeg MP4 -> MP3 Dönüştürücü
async function runConversionJob(job, options) {
  try {
    job.status = 'processing';
    job.progress = 4;
    job.stage = 'Medya akışları analiz ediliyor...';
    broadcastJobUpdate(job.id);

    const media = await probeMedia(job.inputPath);
    if (!media.hasAudio) {
      throw new Error('Bu videoda ses kanalı bulunamadı (sessiz video dosyası).');
    }

    const rawDuration = media.duration > 0 ? media.duration : 0;
    const trimStart = Math.max(0, Number(options.trimStart) || 0);
    const trimEndRaw = Number(options.trimEnd) || 0;
    const trimEnd =
      trimEndRaw > trimStart && (rawDuration === 0 || trimEndRaw <= rawDuration + 0.5)
        ? trimEndRaw
        : rawDuration;

    const targetDuration = trimEnd > trimStart ? trimEnd - trimStart : Math.max(0, rawDuration - trimStart);
    job.duration = targetDuration || rawDuration;

    // Kapak fotoğrafı hazırlığı (özel yüklenen kapak yoksa ve istenmişse videodan kare al)
    const shouldExtractCover = options.extractCover !== false && media.hasVideo;
    if (!job.coverPath && shouldExtractCover) {
      job.progress = 10;
      job.stage = 'Video kapak görseli yakalanıyor...';
      broadcastJobUpdate(job.id);

      const candidateCoverPath = path.join(TEMP_DIR, `${job.id}_cover.jpg`);
      const coverSeek =
        options.coverTime !== undefined && options.coverTime !== null
          ? Number(options.coverTime)
          : Math.min(Math.max(trimStart + 1.0, rawDuration * 0.15), Math.max(0, rawDuration - 0.5));

      const ok = await extractCoverFrame(job.inputPath, candidateCoverPath, coverSeek);
      if (ok) {
        job.coverPath = candidateCoverPath;
      }
    }

    job.progress = 15;
    job.stage = `MP3 kodlanıyor (${job.bitrate} kbps)...`;
    broadcastJobUpdate(job.id);

    const args = ['-y'];

    // Hızlı ve hassas kırpma başlangıcı
    if (trimStart > 0.01) {
      args.push('-ss', trimStart.toFixed(3));
    }
    if (trimEndRaw > trimStart + 0.05) {
      args.push('-to', trimEndRaw.toFixed(3));
    }

    args.push('-i', job.inputPath);

    const attachCover = Boolean(job.coverPath && fs.existsSync(job.coverPath) && options.embedCover !== false);
    if (attachCover) {
      args.push('-i', job.coverPath);
    }

    // Ses filtre zinciri (-filter:a)
    const audioFilters = [];
    const volumePct = Number(options.volume);
    if (!Number.isNaN(volumePct) && volumePct > 0 && Math.abs(volumePct - 100) >= 1) {
      const gain = Math.min(3.0, Math.max(0.1, volumePct / 100));
      audioFilters.push(`volume=${gain.toFixed(2)}`);
    }

    if (options.normalize === true) {
      audioFilters.push('dynaudnorm=f=150:g=15');
    }

    const fadeIn = Math.max(0, Number(options.fadeIn) || 0);
    const fadeOut = Math.max(0, Number(options.fadeOut) || 0);
    if (fadeIn > 0) {
      audioFilters.push(`afade=t=in:st=0:d=${fadeIn.toFixed(2)}`);
    }
    if (fadeOut > 0 && job.duration > fadeOut + 0.2) {
      const fadeOutStart = Math.max(0, job.duration - fadeOut);
      audioFilters.push(`afade=t=out:st=${fadeOutStart.toFixed(2)}:d=${fadeOut.toFixed(2)}`);
    }

    if (attachCover) {
      args.push('-map', '0:a:0', '-map', '1:v:0');
    } else {
      args.push('-vn');
    }

    if (audioFilters.length > 0) {
      args.push('-filter:a', audioFilters.join(','));
    }

    // MP3 Codec Ayarları (libmp3lame)
    args.push(
      '-c:a', 'libmp3lame',
      '-b:a', `${job.bitrate}k`,
      '-ar', String(job.sampleRate),
      '-ac', String(job.channels)
    );

    if (attachCover) {
      args.push(
        '-c:v', 'mjpeg',
        '-disposition:v', 'attached_pic',
        '-metadata:s:v', 'title=Album cover',
        '-metadata:s:v', 'comment=Cover (front)'
      );
    }

    // ID3v2.3 Müzik Etiketleri
    args.push('-id3v2_version', '3', '-write_id3v1', '1');
    const title = String(options.title || '').trim();
    const artist = String(options.artist || '').trim();
    const album = String(options.album || '').trim();

    if (title) args.push('-metadata', `title=${title}`);
    if (artist) args.push('-metadata', `artist=${artist}`);
    if (album) args.push('-metadata', `album=${album}`);
    args.push('-metadata', 'encoded_by=Pi Dönüştürücü');

    // Canlı ilerleme çıktısı
    args.push('-progress', 'pipe:1', '-nostats', job.outputPath);

    await new Promise((resolve, reject) => {
      const proc = spawn('ffmpeg', args, { windowsHide: true });
      job.proc = proc;

      let stderrLog = '';
      let stdoutBuf = '';

      proc.stdout.on('data', (chunk) => {
        stdoutBuf += chunk.toString('utf8');
        const lines = stdoutBuf.split(/\r?\n/);
        stdoutBuf = lines.pop() || '';

        for (const line of lines) {
          if (line.startsWith('out_time_us=') || line.startsWith('out_time_ms=')) {
            const rawVal = parseInt(line.split('=')[1], 10);
            if (!Number.isNaN(rawVal) && job.duration > 0) {
              const currentSec = rawVal / 1_000_000;
              const ratio = Math.min(1, Math.max(0, currentSec / job.duration));
              const pct = Math.min(98, Math.round(15 + ratio * 83));
              if (pct > job.progress) {
                job.progress = pct;
                broadcastJobUpdate(job.id);
              }
            }
          }
        }
      });

      proc.stderr.on('data', (chunk) => {
        stderrLog += chunk.toString('utf8');
        if (stderrLog.length > 4000) {
          stderrLog = stderrLog.slice(-4000);
        }
      });

      proc.on('error', (err) => {
        reject(new Error(`FFmpeg çalıştırılamadı: ${err.message}`));
      });

      proc.on('close', (code) => {
        job.proc = null;
        if (code !== 0) {
          reject(new Error('Ses dönüştürme işlemi sırasında bir hata oluştu.'));
          return;
        }
        resolve();
      });
    });

    if (!fs.existsSync(job.outputPath)) {
      throw new Error('Dönüştürülen MP3 dosyası oluşturulamadı.');
    }

    const outStat = fs.statSync(job.outputPath);
    job.outputSize = outStat.size;
    job.progress = 100;
    job.status = 'done';
    job.stage = 'İndirmeye Hazır';
    job.completedAt = Date.now();
    broadcastJobUpdate(job.id);

    // Girdi MP4 dosyasını dönüştürme biter bitmez diskten temizle (MP3 ve kapak kalır)
    safeUnlink(job.inputPath);
  } catch (err) {
    job.status = 'error';
    job.error = err.message || 'Bilinmeyen dönüştürme hatası.';
    job.stage = 'Hata Oluştu';
    broadcastJobUpdate(job.id);
    safeUnlink(job.inputPath);
  }
}

function safeUnlink(filePath) {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch (_) {}
}

// Sıfır bağımlılıklı hızlı ZIP oluşturucu (CRC32 + PKZIP Store)
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function createZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  const now = new Date();
  const dosTime =
    ((now.getHours() & 0x1f) << 11) |
    ((now.getMinutes() & 0x3f) << 5) |
    ((now.getSeconds() >> 1) & 0x1f);
  const dosDate =
    (((now.getFullYear() - 1980) & 0x7f) << 9) |
    (((now.getMonth() + 1) & 0x0f) << 5) |
    (now.getDate() & 0x1f);

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const dataBuf = entry.data;
    const crc = crc32(dataBuf);
    const size = dataBuf.length;

    // Local file header (30 bytes + name)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // signature
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag (bit 11)
    localHeader.writeUInt16LE(0, 8); // compression = 0 (store)
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(size, 18);
    localHeader.writeUInt32LE(size, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, dataBuf);

    // Central directory header (46 bytes + name)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 flag
    centralHeader.writeUInt16LE(0, 10); // store
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(size, 20);
    centralHeader.writeUInt32LE(size, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + size;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const endRecord = Buffer.alloc(22);
  endRecord.writeUInt32LE(0x06054b50, 0);
  endRecord.writeUInt16LE(0, 4);
  endRecord.writeUInt16LE(0, 6);
  endRecord.writeUInt16LE(entries.length, 8);
  endRecord.writeUInt16LE(entries.length, 10);
  endRecord.writeUInt32LE(centralDirBuf.length, 12);
  endRecord.writeUInt32LE(offset, 16);
  endRecord.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirBuf, endRecord]);
}

function readJsonBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('İstek gövdesi çok büyük.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch (_) {
        reject(new Error('Geçersiz JSON verisi.'));
      }
    });
    req.on('error', reject);
  });
}

// HTTP Sunucusu
const server = http.createServer(async (req, res) => {
  try {
    const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = decodeURIComponent(parsedUrl.pathname);

    // 1. Sağlık ve Motor Kontrolü
    if (req.method === 'GET' && pathname === '/api/health') {
      if (!ffmpegCapabilities.checked) {
        await checkFfmpeg();
      }
      return sendJson(res, 200, {
        ok: true,
        app: 'Pi Dönüştürücü',
        ffmpegAvailable: ffmpegCapabilities.available,
        ffmpegVersion: ffmpegCapabilities.version,
      });
    }

    // 2. Özel Kapak Fotoğrafı Yükleme (isteğe bağlı)
    if (req.method === 'POST' && pathname.startsWith('/api/cover/')) {
      const coverId = pathname.slice('/api/cover/'.length).replace(/[^a-zA-Z0-9_-]/g, '');
      if (!coverId) return sendJson(res, 400, { error: 'Geçersiz kimlik.' });

      const coverPath = path.join(TEMP_DIR, `${coverId}_custom_cover.jpg`);
      const ws = fs.createWriteStream(coverPath);
      let size = 0;
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > 15 * 1024 * 1024) {
          req.destroy();
        }
      });
      req.pipe(ws);
      ws.on('finish', () => {
        sendJson(res, 200, { ok: true, coverToken: coverId });
      });
      ws.on('error', () => {
        sendJson(res, 500, { error: 'Kapak görseli kaydedilemedi.' });
      });
      return;
    }

    // 3. MP4 Dosya Yükleme + Dönüştürme Başlatma
    if (req.method === 'POST' && pathname === '/api/convert') {
      if (!ffmpegCapabilities.checked) {
        await checkFfmpeg();
      }
      if (!ffmpegCapabilities.available) {
        return sendJson(res, 503, {
          error: 'Sunucu FFmpeg motoru bulunamadı, tarayıcı motorunu kullanın.',
        });
      }

      let options = {};
      try {
        const rawHeader = req.headers['x-pi-options'] || '';
        if (rawHeader) {
          options = JSON.parse(decodeURIComponent(rawHeader));
        }
      } catch (_) {
        options = {};
      }

      const jobId = crypto.randomBytes(9).toString('hex');
      const originalName = String(options.originalName || 'video.mp4');
      const origExt = (path.extname(originalName) || '.mp4').replace(/[^a-zA-Z0-9.]/g, '') || '.mp4';
      const outputName = sanitizeDisplayFilename(options.outputName || originalName, '.mp3');

      const allowedBitrates = [96, 128, 160, 192, 256, 320];
      const reqBitrate = Number(options.bitrate) || 192;
      const bitrate = allowedBitrates.includes(reqBitrate) ? reqBitrate : 192;

      const sampleRate = Number(options.sampleRate) === 48000 ? 48000 : 44100;
      const channels = Number(options.channels) === 1 ? 1 : 2;

      const inputPath = path.join(TEMP_DIR, `${jobId}_input${origExt}`);
      const outputPath = path.join(TEMP_DIR, `${jobId}_output.mp3`);

      let customCoverPath = null;
      if (options.coverToken) {
        const safeToken = String(options.coverToken).replace(/[^a-zA-Z0-9_-]/g, '');
        const candidate = path.join(TEMP_DIR, `${safeToken}_custom_cover.jpg`);
        if (fs.existsSync(candidate)) {
          customCoverPath = candidate;
        }
      }

      const job = {
        id: jobId,
        status: 'uploading',
        progress: 1,
        stage: 'Dosya alınıyor...',
        originalName,
        outputName,
        inputPath,
        outputPath,
        coverPath: customCoverPath,
        inputSize: 0,
        outputSize: 0,
        duration: 0,
        bitrate,
        sampleRate,
        channels,
        createdAt: Date.now(),
        completedAt: null,
        error: null,
        proc: null,
      };
      jobs.set(jobId, job);

      const writeStream = fs.createWriteStream(inputPath);
      let uploadedBytes = 0;

      req.on('data', (chunk) => {
        uploadedBytes += chunk.length;
      });

      req.pipe(writeStream);

      writeStream.on('finish', () => {
        job.inputSize = uploadedBytes;
        if (uploadedBytes === 0) {
          job.status = 'error';
          job.error = 'Yüklenen dosya boş.';
          safeUnlink(inputPath);
          return sendJson(res, 400, { error: job.error });
        }

        // Yükleme tamamlandı, dönüşümü arka planda hemen başlat ve jobId döndür
        runConversionJob(job, options);
        sendJson(res, 200, { ok: true, jobId, job: publicJobView(job) });
      });

      writeStream.on('error', () => {
        job.status = 'error';
        job.error = 'Dosya diske yazılamadı.';
        safeUnlink(inputPath);
        if (!res.headersSent) {
          sendJson(res, 500, { error: job.error });
        }
      });

      req.on('aborted', () => {
        writeStream.destroy();
        safeUnlink(inputPath);
        jobs.delete(jobId);
      });
      return;
    }

    // 4. İş Durumu Sorgulama (JSON)
    if (req.method === 'GET' && pathname.startsWith('/api/job/')) {
      const jobId = pathname.slice('/api/job/'.length);
      const job = jobs.get(jobId);
      if (!job) return sendJson(res, 404, { error: 'Dönüşüm kaydı bulunamadı.' });
      return sendJson(res, 200, { ok: true, job: publicJobView(job) });
    }

    // 5. Canlı İlerleme Akışı (SSE)
    if (req.method === 'GET' && pathname.startsWith('/api/progress/')) {
      const jobId = pathname.slice('/api/progress/'.length);
      const job = jobs.get(jobId);
      if (!job) return sendJson(res, 404, { error: 'Dönüşüm kaydı bulunamadı.' });

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });

      res.write(`data: ${JSON.stringify(publicJobView(job))}\n\n`);

      if (job.status === 'done' || job.status === 'error') {
        res.end();
        return;
      }

      if (!sseClients.has(jobId)) {
        sseClients.set(jobId, new Set());
      }
      sseClients.get(jobId).add(res);

      req.on('close', () => {
        const set = sseClients.get(jobId);
        if (set) {
          set.delete(res);
          if (set.size === 0) sseClients.delete(jobId);
        }
      });
      return;
    }

    // 6. Dönüştürülen MP3 Dosyasını Rahatça İndirme (Attachment + Türkçe Karakter Desteği)
    if (req.method === 'GET' && pathname.startsWith('/api/download/')) {
      const jobId = pathname.slice('/api/download/'.length);
      const job = jobs.get(jobId);
      if (!job || job.status !== 'done' || !fs.existsSync(job.outputPath)) {
        return sendJson(res, 404, { error: 'İndirilecek MP3 dosyası bulunamadı veya süresi doldu.' });
      }

      const customName = parsedUrl.searchParams.get('filename');
      const finalFilename = sanitizeDisplayFilename(customName || job.outputName, '.mp3');
      const stat = fs.statSync(job.outputPath);

      res.writeHead(200, {
        'Content-Type': 'audio/mpeg',
        'Content-Length': stat.size,
        'Content-Disposition': buildContentDisposition(finalFilename, 'attachment'),
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
      });

      fs.createReadStream(job.outputPath).pipe(res);
      return;
    }

    // 7. Tarayıcı İçi Ön Dinleme Oynatıcısı (Range 206 Desteği ile İleri/Geri Sarılabilir)
    if (req.method === 'GET' && pathname.startsWith('/api/stream/')) {
      const jobId = pathname.slice('/api/stream/'.length);
      const job = jobs.get(jobId);
      if (!job || job.status !== 'done' || !fs.existsSync(job.outputPath)) {
        return sendJson(res, 404, { error: 'Ses akışı bulunamadı.' });
      }

      const stat = fs.statSync(job.outputPath);
      const total = stat.size;
      const range = req.headers.range;

      if (range) {
        const match = /bytes=(\d*)-(\d*)/.exec(range);
        const start = match && match[1] ? parseInt(match[1], 10) : 0;
        const end = match && match[2] ? Math.min(total - 1, parseInt(match[2], 10)) : total - 1;

        if (start >= total || start > end) {
          res.writeHead(416, { 'Content-Range': `bytes */${total}` });
          return res.end();
        }

        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${total}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': end - start + 1,
          'Content-Type': 'audio/mpeg',
          'Cache-Control': 'no-cache',
        });
        fs.createReadStream(job.outputPath, { start, end }).pipe(res);
      } else {
        res.writeHead(200, {
          'Content-Length': total,
          'Accept-Ranges': 'bytes',
          'Content-Type': 'audio/mpeg',
          'Cache-Control': 'no-cache',
        });
        fs.createReadStream(job.outputPath).pipe(res);
      }
      return;
    }

    // 8. Kapak Fotoğrafı Görüntüleme
    if (req.method === 'GET' && pathname.startsWith('/api/cover-image/')) {
      const jobId = pathname.slice('/api/cover-image/'.length);
      const job = jobs.get(jobId);
      if (!job || !job.coverPath || !fs.existsSync(job.coverPath)) {
        res.writeHead(404);
        return res.end();
      }
      const stat = fs.statSync(job.coverPath);
      res.writeHead(200, {
        'Content-Type': 'image/jpeg',
        'Content-Length': stat.size,
        'Cache-Control': 'public, max-age=3600',
      });
      fs.createReadStream(job.coverPath).pipe(res);
      return;
    }

    // 9. Çoklu MP3 Dosyalarını Tek Tıkla ZIP Olarak İndirme
    if (req.method === 'POST' && pathname === '/api/download-zip') {
      const body = await readJsonBody(req);
      const items = Array.isArray(body.items) ? body.items : [];
      if (items.length === 0) {
        return sendJson(res, 400, { error: 'ZIP paketi için dosya seçilmedi.' });
      }

      const usedNames = new Set();
      const zipEntries = [];

      for (const item of items) {
        const job = jobs.get(String(item.jobId || ''));
        if (!job || job.status !== 'done' || !fs.existsSync(job.outputPath)) continue;

        let desiredName = sanitizeDisplayFilename(item.filename || job.outputName, '.mp3');
        if (usedNames.has(desiredName.toLowerCase())) {
          const base = desiredName.slice(0, -4);
          let counter = 2;
          while (usedNames.has(`${base} (${counter}).mp3`.toLowerCase())) {
            counter++;
          }
          desiredName = `${base} (${counter}).mp3`;
        }
        usedNames.add(desiredName.toLowerCase());

        zipEntries.push({
          name: desiredName,
          data: fs.readFileSync(job.outputPath),
        });
      }

      if (zipEntries.length === 0) {
        return sendJson(res, 404, { error: 'İndirilebilir hazır MP3 bulunamadı.' });
      }

      const zipBuf = createZipBuffer(zipEntries);
      const zipName = 'Pi-Donusturucu-MP3-Paket.zip';
      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Length': zipBuf.length,
        'Content-Disposition': buildContentDisposition(zipName, 'attachment'),
        'Cache-Control': 'no-store',
      });
      res.end(zipBuf);
      return;
    }

    // 10. Statik Web Arayüzü Dosyaları (/public)
    const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const safePath = path.normalize(path.join(PUBLIC_DIR, relPath));

    if (!safePath.startsWith(PUBLIC_DIR)) {
      res.writeHead(403);
      return res.end('Erişim reddedildi');
    }

    if (fs.existsSync(safePath) && fs.statSync(safePath).isFile()) {
      const ext = path.extname(safePath).toLowerCase();
      const mime = MIME_TYPES[ext] || 'application/octet-stream';
      const stat = fs.statSync(safePath);
      res.writeHead(200, {
        'Content-Type': mime,
        'Content-Length': stat.size,
        'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
      });
      fs.createReadStream(safePath).pipe(res);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Sayfa bulunamadı');
  } catch (err) {
    if (!res.headersSent) {
      sendJson(res, 500, { error: 'Sunucu hatası oluştu.' });
    } else {
      res.end();
    }
  }
});

// Eski geçici dosyaları her 30 dakikada bir otomatik temizle (2 saatten eski olanlar)
setInterval(() => {
  const cutoff = Date.now() - 2 * 60 * 60 * 1000;
  for (const [id, job] of jobs.entries()) {
    if (job.createdAt < cutoff) {
      safeUnlink(job.inputPath);
      safeUnlink(job.outputPath);
      safeUnlink(job.coverPath);
      jobs.delete(id);
    }
  }
}, 30 * 60 * 1000).unref();

if (require.main === module) {
  checkFfmpeg().then((caps) => {
    const onListen = () => {
      console.log(`\n✨ Pi Dönüştürücü hazır: http://localhost:${PORT}`);
      console.log(
        caps.available
          ? `🚀 Ses Motoru: Aktif (${caps.version})`
          : '⚡ Ses Motoru: Tarayıcı İçi Web Ses Motoru (FFmpeg bulunamadı)'
      );
    };
    if (HOST) {
      server.listen(PORT, HOST, onListen);
    } else {
      server.listen(PORT, onListen);
    }
  });
}

module.exports = {
  server,
  checkFfmpeg,
  probeMedia,
  extractCoverFrame,
  runConversionJob,
  createZipBuffer,
  buildContentDisposition,
  sanitizeDisplayFilename,
  jobs,
};
