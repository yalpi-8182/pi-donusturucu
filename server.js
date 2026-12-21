/**
 * Pi Dönüştürücü PRO STÜDYO v2.0 — Çok Modüllü Profesyonel Video & Ses İşleme Sunucusu
 * Modüller:
 * 1) audio_master   : Çoklu Format Dönüştürme (MP3/WAV/FLAC/M4A/OGG/OPUS), AI Gürültü Silme (afftdn),
 *                     Otomatik Sessizlik Kesici (silenceremove), Hız & Pitch (rubberband), 8D, Vokal Azaltma,
 *                     Slowed+Reverb, Nightcore, Podcast Mastering, 3-Band EQ, ID3 & Kapak Gömme
 * 2) video_studio   : Video Kırpma, 16:9 -> 9:16 Bulanık Arka Planlı Reels/TikTok Dönüştürücü, Boyut Sıkıştırma,
 *                     Sinematik Renk (Color Grading), Hız/Slow-Mo, Döndürme, Yazı/Logo Filigran, SRT Altyazı, HD GIF
 * 3) merge_mix      : Çoklu Video Birleştirici, Çoklu Ses Birleştirici (Crossfade), Video + Müzik Mikseri (Auto-Ducking!)
 * 4) spectrum_video : MP3/Ses -> 1080p YouTube / Reels / Instagram Animasyonlu Ses Dalgası Videosu Üretici
 * 5) frame_capture  : Yüksek Çözünürlüklü Kare & Başlıklı YouTube/Reels Thumbnail Yakalayıcı
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const {
  applySecurityHeaders,
  handleFeedbackAndAdminRoutes,
} = require('./feedback-admin');

const PORT = Number(process.env.PORT) || 3840;
const HOST = process.env.HOST || (process.env.RENDER ? '0.0.0.0' : '');
const PUBLIC_DIR = path.join(__dirname, 'public');
const TEMP_DIR = path.join(__dirname, 'temp');

if (!fs.existsSync(TEMP_DIR)) {
  fs.mkdirSync(TEMP_DIR, { recursive: true });
}

const uploads = new Map(); // fileId -> { id, path, filename, ext, size, probe, createdAt }
const jobs = new Map();    // jobId  -> job state
const sseClients = new Map();

let ffmpegCapabilities = {
  available: false,
  version: '',
  checked: false,
};

// Windows ve Linux (Render / Docker Debian) sistem fontlarını tespit et (Türkçe karakter tam uyumlu)
function resolveSystemFontPath(bold = true) {
  const candidates = bold
    ? [
        'C:/Windows/Fonts/segoeuib.ttf',
        'C:/Windows/Fonts/arialbd.ttf',
        'C:/Windows/Fonts/calibrib.ttf',
        'C:/Windows/Fonts/segoeui.ttf',
        '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
        '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',
        '/usr/share/fonts/truetype/freefont/FreeSansBold.ttf',
        '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
      ]
    : [
        'C:/Windows/Fonts/segoeui.ttf',
        'C:/Windows/Fonts/arial.ttf',
        'C:/Windows/Fonts/calibri.ttf',
        '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
        '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
        '/usr/share/fonts/truetype/freefont/FreeSans.ttf',
      ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return '';
}

// FFmpeg filtre içi dosya yolu kaçışlayıcı (Windows C:\... -> C\:/...)
function escapeFilterPath(filePath) {
  return String(filePath)
    .replace(/\\/g, '/')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'");
}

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
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/opus',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.srt': 'text/plain; charset=utf-8',
  '.zip': 'application/zip',
};

function sanitizeDisplayFilename(rawName, ext = '.mp3') {
  const safeExt = ext.startsWith('.') ? ext : `.${ext}`;
  let base = String(rawName || 'pi-studyo-cikti')
    .replace(/\.[^/.]+$/, '')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!base || base === '.' || base === '..') {
    base = 'pi-studyo-cikti';
  }
  if (base.length > 180) {
    base = base.slice(0, 180).trim();
  }
  return base + safeExt;
}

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
  return mapped || 'pi-studyo-cikti';
}

function buildContentDisposition(utf8Filename, dispositionType = 'attachment') {
  const ext = path.extname(utf8Filename) || '.mp3';
  const cleanUtf8 = sanitizeDisplayFilename(utf8Filename, ext);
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

function safeUnlink(filePath) {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch (_) {}
}

function publicJobView(job) {
  return {
    id: job.id,
    jobType: job.jobType,
    status: job.status,
    progress: job.progress,
    stage: job.stage,
    originalName: job.originalName,
    outputName: job.outputName,
    outputExt: job.outputExt,
    outputMime: MIME_TYPES[job.outputExt] || 'application/octet-stream',
    mediaKind: job.mediaKind, // 'audio' | 'video' | 'image'
    inputSize: job.inputSize,
    outputSize: job.outputSize,
    duration: job.duration,
    hasCover: Boolean(job.coverPath && fs.existsSync(job.coverPath)),
    outputProbe: job.outputProbe || null,
    error: job.error || null,
    createdAt: job.createdAt,
    completedAt: job.completedAt || null,
  };
}

function broadcastJobUpdate(jobId) {
  const job = jobs.get(jobId);
  const clients = sseClients.get(jobId);
  if (!job || !clients || clients.size === 0) return;

  const data = `data: ${JSON.stringify(publicJobView(job))}\n\n`;
  const finished = job.status === 'done' || job.status === 'error';
  for (const res of clients) {
    try {
      res.write(data);
      if (finished) res.end();
    } catch (_) {
      clients.delete(res);
    }
  }
  if (finished) {
    sseClients.delete(jobId);
  }
}

// Detaylı Medya Röntgeni (ffprobe)
function probeMedia(filePath) {
  return new Promise((resolve, reject) => {
    const args = [
      '-v', 'error',
      '-show_format',
      '-show_streams',
      '-of', 'json',
      filePath,
    ];
    execFile('ffprobe', args, { timeout: 25000 }, (err, stdout) => {
      if (err) {
        return reject(new Error('Medya dosyası okunamadı veya desteklenmeyen format.'));
      }
      try {
        const parsed = JSON.parse(stdout || '{}');
        const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
        const format = parsed.format || {};

        const vStream = streams.find((s) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1);
        const picStream = streams.find((s) => s.codec_type === 'video' && s.disposition?.attached_pic === 1);
        const aStream = streams.find((s) => s.codec_type === 'audio');

        let fps = 0;
        if (vStream && vStream.r_frame_rate) {
          const [num, den] = String(vStream.r_frame_rate).split('/').map(Number);
          if (num && den) fps = Math.round((num / den) * 100) / 100;
        }

        const duration = parseFloat(format.duration || vStream?.duration || aStream?.duration || '0') || 0;
        const bitRate = parseInt(format.bit_rate || '0', 10) || 0;

        resolve({
          hasAudio: Boolean(aStream),
          hasVideo: Boolean(vStream),
          hasAttachedPic: Boolean(picStream),
          duration,
          bitRate,
          formatName: format.format_name || '',
          tags: format.tags || {},
          video: vStream
            ? {
                codec: vStream.codec_name || '',
                width: Number(vStream.width) || 0,
                height: Number(vStream.height) || 0,
                fps,
                pixFmt: vStream.pix_fmt || '',
                bitRate: parseInt(vStream.bit_rate || '0', 10) || 0,
              }
            : null,
          audio: aStream
            ? {
                codec: aStream.codec_name || '',
                sampleRate: parseInt(aStream.sample_rate || '0', 10) || 0,
                channels: Number(aStream.channels) || 0,
                channelLayout: aStream.channel_layout || '',
                bitRate: parseInt(aStream.bit_rate || '0', 10) || 0,
              }
            : null,
          streams,
        });
      } catch (_) {
        reject(new Error('Medya teknik verileri çözümlenemedi.'));
      }
    });
  });
}

function extractCoverFrame(inputPath, outputCoverPath, seekSeconds = 1) {
  return new Promise((resolve) => {
    const safeSeek = Math.max(0, Number(seekSeconds) || 0);
    const args = [
      '-y',
      '-ss', safeSeek.toFixed(2),
      '-i', inputPath,
      '-frames:v', '1',
      '-vf', "scale='min(720,iw)':-2",
      '-q:v', '2',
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

// FFmpeg çalıştırıcı (canlı % ilerleme takipli)
function spawnFfmpegWithProgress(job, args, expectedDurationSec, startPct = 15, endPct = 97) {
  return new Promise((resolve, reject) => {
    const fullArgs = [...args, '-progress', 'pipe:1', '-nostats', job.outputPath];
    const proc = spawn('ffmpeg', fullArgs, { windowsHide: true });
    job.proc = proc;

    let stderrLog = '';
    let stdoutBuf = '';
    const span = Math.max(5, endPct - startPct);

    proc.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString('utf8');
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() || '';

      for (const line of lines) {
        if (line.startsWith('out_time_us=') || line.startsWith('out_time_ms=')) {
          const rawVal = parseInt(line.split('=')[1], 10);
          if (!Number.isNaN(rawVal) && expectedDurationSec > 0) {
            const currentSec = rawVal / 1_000_000;
            const ratio = Math.min(1, Math.max(0, currentSec / expectedDurationSec));
            const pct = Math.min(endPct, Math.round(startPct + ratio * span));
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
      if (stderrLog.length > 6000) stderrLog = stderrLog.slice(-6000);
    });

    proc.on('error', (err) => {
      reject(new Error(`FFmpeg çalıştırılamadı: ${err.message}`));
    });

    proc.on('close', (code) => {
      job.proc = null;
      if (code !== 0) {
        const lastLines = stderrLog.trim().split(/\r?\n/).slice(-3).join(' | ');
        reject(new Error(`Medya işleme hatası oluştu.${lastLines ? ' Detay: ' + lastLines : ''}`));
        return;
      }
      resolve();
    });
  });
}

// Her hız oranını (0.25x - 4.0x) destekleyen atempo zinciri
function buildAtempoChain(speed) {
  let s = Math.max(0.25, Math.min(4.0, Number(speed) || 1.0));
  if (Math.abs(s - 1.0) < 0.01) return [];
  const chain = [];
  while (s < 0.5) {
    chain.push('atempo=0.5');
    s /= 0.5;
  }
  while (s > 2.0) {
    chain.push('atempo=2.0');
    s /= 2.0;
  }
  if (Math.abs(s - 1.0) >= 0.01) {
    chain.push(`atempo=${s.toFixed(4)}`);
  }
  return chain;
}

// ============================================================================
// MODÜL 1: SES DÖNÜŞTÜRÜCÜ & MASTERING STÜDYOSU (audio_master)
// ============================================================================
async function executeAudioMasterJob(job, inputRecord, settings) {
  job.stage = 'Ses akışı analiz ediliyor...';
  job.progress = 6;
  broadcastJobUpdate(job.id);

  const media = inputRecord.probe || (await probeMedia(inputRecord.path));
  if (!media.hasAudio) {
    throw new Error('Yüklenen dosyada ses kanalı bulunamadı (sessiz video).');
  }

  const rawDuration = media.duration > 0 ? media.duration : 0;
  const trimStart = Math.max(0, Number(settings.trimStart) || 0);
  const trimEndRaw = Number(settings.trimEnd) || 0;
  const trimEnd =
    trimEndRaw > trimStart + 0.05 && (rawDuration === 0 || trimEndRaw <= rawDuration + 0.5)
      ? trimEndRaw
      : rawDuration;
  const baseClipDur = trimEnd > trimStart ? trimEnd - trimStart : Math.max(0, rawDuration - trimStart);

  const format = String(settings.format || 'mp3').toLowerCase();
  const bitrate = [96, 128, 160, 192, 256, 320].includes(Number(settings.bitrate))
    ? Number(settings.bitrate)
    : 320;
  const sampleRate = Number(settings.sampleRate) === 48000 ? 48000 : 44100;
  let channels = Number(settings.channels) === 1 ? 1 : 2;
  const preset = String(settings.preset || 'clean');

  if (preset === 'surround_8d' || preset === 'vocal_cut') {
    channels = 2; // 8D ve Vokal Azaltma stereo gerektirir
  }

  // Kapak fotoğrafı (yalnızca MP3 için gömülür)
  if (format === 'mp3' && settings.embedCover !== false) {
    if (settings.coverFileId && uploads.has(settings.coverFileId)) {
      job.coverPath = uploads.get(settings.coverFileId).path;
    } else if (!job.coverPath && (media.hasVideo || media.hasAttachedPic)) {
      job.stage = 'Kapak görseli yakalanıyor...';
      job.progress = 10;
      broadcastJobUpdate(job.id);

      const candidateCover = path.join(TEMP_DIR, `${job.id}_cover.jpg`);
      const coverSeek =
        settings.coverTime !== undefined && settings.coverTime !== null
          ? Number(settings.coverTime)
          : Math.min(Math.max(trimStart + 1.0, rawDuration * 0.15), Math.max(0, rawDuration - 0.3));
      const ok = await extractCoverFrame(inputRecord.path, candidateCover, media.hasAttachedPic ? 0 : coverSeek);
      if (ok) job.coverPath = candidateCover;
    }
  }

  const af = [];

  // 1) AI / FFT Dip Gürültü Silici (Denoise)
  const denoise = String(settings.denoise || 'off');
  if (denoise === 'light') af.push('afftdn=nr=10:nf=-45');
  else if (denoise === 'medium') af.push('afftdn=nr=18:nf=-40');
  else if (denoise === 'strong') af.push('afftdn=nr=28:nf=-35');

  // 2) Otomatik Boşluk / Sessizlik Kesici (Jump-Cut Podcast/YouTube)
  if (settings.removeSilence === true) {
    af.push(
      'silenceremove=start_periods=1:start_duration=0.12:start_threshold=-38dB:stop_periods=-1:stop_duration=0.35:stop_threshold=-38dB'
    );
  }

  // 3) Tek Tık Profesyonel Stüdyo Presetleri
  let effectiveSpeed = 1.0;
  const pitchSemitones = Math.max(-12, Math.min(12, Number(settings.pitch) || 0));

  if (preset === 'podcast') {
    af.push(
      'highpass=f=80',
      'afftdn=nr=12:nf=-42',
      'acompressor=threshold=-18dB:ratio=3.5:attack=10:release=120:makeup=2',
      'equalizer=f=135:t=q:w=1.2:g=2.5',
      'equalizer=f=4200:t=q:w=1.4:g=2.5'
    );
  } else if (preset === 'bass_boost') {
    af.push('bass=g=9:f=95:w=0.6', 'acompressor=threshold=-11dB:ratio=2.5:makeup=1');
  } else if (preset === 'slowed_reverb') {
    af.push(
      `asetrate=${sampleRate}*0.86`,
      `aresample=${sampleRate}`,
      'aecho=0.8:0.88:60|110:0.28|0.18',
      'lowpass=f=14500'
    );
    effectiveSpeed *= 0.86;
  } else if (preset === 'nightcore') {
    af.push(`asetrate=${sampleRate}*1.22`, `aresample=${sampleRate}`, 'treble=g=2:f=4200');
    effectiveSpeed *= 1.22;
  } else if (preset === 'surround_8d') {
    af.push('aformat=channel_layouts=stereo', 'apulsator=mode=sine:hz=0.125:amount=0.85', 'aecho=0.8:0.85:35:0.2');
  } else if (preset === 'vocal_cut') {
    af.push('aformat=channel_layouts=stereo', 'stereotools=mlev=0.05:slev=1.15');
  } else if (preset === 'lofi') {
    af.push('highpass=f=240', 'lowpass=f=3600', 'aecho=0.8:0.72:28:0.16', 'vibrato=f=3.2:d=0.07');
  }

  // 4) Bağımsız Hız & Yarı-Ton Pitch (Evrensel Windows + Linux Docker FFmpeg Uyumlu Motor)
  const userSpeed = Math.max(0.5, Math.min(2.0, Number(settings.speed) || 1.0));
  if (Math.abs(pitchSemitones) >= 0.1) {
    const pitchFactor = Math.pow(2, pitchSemitones / 12);
    const pitchedRate = Math.round(sampleRate * pitchFactor);
    af.push(`asetrate=${pitchedRate}`, `aresample=${sampleRate}`);
    const compensatedTempo = userSpeed / pitchFactor;
    af.push(...buildAtempoChain(compensatedTempo));
    effectiveSpeed *= userSpeed;
  } else if (Math.abs(userSpeed - 1.0) >= 0.02) {
    af.push(...buildAtempoChain(userSpeed));
    effectiveSpeed *= userSpeed;
  }

  // 5) 3-Band Manuel Ekolayzır (Bas / Mid / Tiz)
  const eqBass = Number(settings.eqBass) || 0;
  const eqMid = Number(settings.eqMid) || 0;
  const eqTreble = Number(settings.eqTreble) || 0;
  if (Math.abs(eqBass) >= 0.5) af.push(`bass=g=${eqBass.toFixed(1)}:f=100`);
  if (Math.abs(eqMid) >= 0.5) af.push(`equalizer=f=1000:t=q:w=1.0:g=${eqMid.toFixed(1)}`);
  if (Math.abs(eqTreble) >= 0.5) af.push(`treble=g=${eqTreble.toFixed(1)}:f=4500`);

  // 6) Ses Seviyesi (Volume %10 - %300)
  const volumePct = Number(settings.volume);
  if (!Number.isNaN(volumePct) && volumePct > 0 && Math.abs(volumePct - 100) >= 1) {
    const gain = Math.min(3.5, Math.max(0.1, volumePct / 100));
    af.push(`volume=${gain.toFixed(2)}`);
  }

  // 7) EBU R128 Yayın Normalizasyonu (-14 LUFS YouTube/Spotify Standardı)
  if (settings.normalize === true || preset === 'podcast') {
    af.push('dynaudnorm=f=150:g=15');
  }

  const outExpectedDur = Math.max(0.5, baseClipDur / Math.max(0.4, effectiveSpeed));
  job.duration = outExpectedDur;

  // 8) Yumuşak Giriş / Çıkış (Fade In & Out)
  const fadeIn = Math.max(0, Number(settings.fadeIn) || 0);
  const fadeOut = Math.max(0, Number(settings.fadeOut) || 0);
  if (fadeIn > 0) af.push(`afade=t=in:st=0:d=${fadeIn.toFixed(2)}`);
  if (fadeOut > 0 && outExpectedDur > fadeOut + 0.2) {
    af.push(`afade=t=out:st=${Math.max(0, outExpectedDur - fadeOut).toFixed(2)}:d=${fadeOut.toFixed(2)}`);
  }

  const args = ['-y'];
  if (trimStart > 0.01) args.push('-ss', trimStart.toFixed(3));
  if (trimEndRaw > trimStart + 0.05) args.push('-to', trimEndRaw.toFixed(3));
  args.push('-i', inputRecord.path);

  const attachCover = Boolean(
    format === 'mp3' && job.coverPath && fs.existsSync(job.coverPath) && settings.embedCover !== false
  );
  if (attachCover) {
    args.push('-i', job.coverPath, '-map', '0:a:0', '-map', '1:v:0');
  } else {
    args.push('-vn');
  }

  if (af.length > 0) {
    args.push('-filter:a', af.join(','));
  }

  // Çıktı Codec Seçimi
  if (format === 'wav') {
    const pcmCodec = Number(settings.bitDepth) === 24 ? 'pcm_s24le' : 'pcm_s16le';
    args.push('-c:a', pcmCodec, '-ar', String(sampleRate), '-ac', String(channels));
  } else if (format === 'flac') {
    args.push('-c:a', 'flac', '-ar', String(sampleRate), '-ac', String(channels));
  } else if (format === 'm4a') {
    args.push('-c:a', 'aac', '-b:a', `${Math.min(320, bitrate)}k`, '-ar', String(sampleRate), '-ac', String(channels), '-movflags', '+faststart');
  } else if (format === 'ogg') {
    args.push('-c:a', 'libvorbis', '-b:a', `${Math.min(320, bitrate)}k`, '-ar', String(sampleRate), '-ac', String(channels));
  } else if (format === 'opus') {
    args.push('-c:a', 'libopus', '-b:a', `${Math.min(256, bitrate)}k`, '-ar', '48000', '-ac', String(channels));
  } else {
    // Varsayılan MP3
    args.push('-c:a', 'libmp3lame', '-b:a', `${bitrate}k`, '-ar', String(sampleRate), '-ac', String(channels));
    if (attachCover) {
      args.push(
        '-c:v', 'mjpeg',
        '-disposition:v', 'attached_pic',
        '-metadata:s:v', 'title=Album cover',
        '-metadata:s:v', 'comment=Cover (front)'
      );
    }
    args.push('-id3v2_version', '3', '-write_id3v1', '1');
  }

  // Etiketler
  const title = String(settings.title || '').trim();
  const artist = String(settings.artist || '').trim();
  const album = String(settings.album || '').trim();
  if (title) args.push('-metadata', `title=${title}`);
  if (artist) args.push('-metadata', `artist=${artist}`);
  if (album) args.push('-metadata', `album=${album}`);
  args.push('-metadata', 'encoded_by=Pi Dönüştürücü Pro Stüdyo');

  job.stage = `${format.toUpperCase()} mastering işlemi yapılıyor...`;
  job.progress = 16;
  broadcastJobUpdate(job.id);

  await spawnFfmpegWithProgress(job, args, outExpectedDur);
}

// ============================================================================
// MODÜL 2: VİDEO KURGU, REELS 9:16, FİLİGRAN, RENK & GIF STÜDYOSU (video_studio)
// ============================================================================
async function executeVideoStudioJob(job, inputRecord, settings) {
  job.stage = 'Video katmanları hazırlanıyor...';
  job.progress = 6;
  broadcastJobUpdate(job.id);

  const media = inputRecord.probe || (await probeMedia(inputRecord.path));
  if (!media.hasVideo) {
    throw new Error('Yüklenen dosyada video görüntüsü bulunamadı.');
  }

  const rawDuration = media.duration > 0 ? media.duration : 0;
  const trimStart = Math.max(0, Number(settings.trimStart) || 0);
  const trimEndRaw = Number(settings.trimEnd) || 0;
  const trimEnd =
    trimEndRaw > trimStart + 0.05 && (rawDuration === 0 || trimEndRaw <= rawDuration + 0.5)
      ? trimEndRaw
      : rawDuration;
  const baseClipDur = trimEnd > trimStart ? trimEnd - trimStart : Math.max(0, rawDuration - trimStart);

  const videoSpeed = Math.max(0.25, Math.min(4.0, Number(settings.speed) || 1.0));
  const outExpectedDur = Math.max(0.4, baseClipDur / videoSpeed);
  job.duration = outExpectedDur;

  const outFormat = String(settings.format || 'mp4').toLowerCase();
  const isGif = outFormat === 'gif';
  const tempFilesToClean = [];

  try {
    const args = ['-y'];
    if (trimStart > 0.01) args.push('-ss', trimStart.toFixed(3));
    if (trimEndRaw > trimStart + 0.05) args.push('-to', trimEndRaw.toFixed(3));
    args.push('-i', inputRecord.path);

    let logoInputIdx = -1;
    if (settings.logoFileId && uploads.has(settings.logoFileId)) {
      logoInputIdx = 1;
      args.push('-i', uploads.get(settings.logoFileId).path);
    }

    const postFilters = [];

    // 1) Döndürme ve Aynalama
    const rotate = Number(settings.rotate) || 0;
    if (rotate === 90) postFilters.push('transpose=1');
    else if (rotate === 180) postFilters.push('transpose=1,transpose=1');
    else if (rotate === 270) postFilters.push('transpose=2');
    if (settings.hflip === true) postFilters.push('hflip');
    if (settings.vflip === true) postFilters.push('vflip');

    // 2) Sinematik Renk Düzenleme (Color Grading) + Manuel Ayarlar
    const colorPreset = String(settings.colorPreset || 'none');
    if (colorPreset === 'cinematic') {
      postFilters.push(
        'eq=contrast=1.12:saturation=1.14:brightness=-0.02',
        'colorbalance=rs=-0.06:gs=-0.01:bs=0.07:rh=0.07:gh=0.02:bh=-0.05'
      );
    } else if (colorPreset === 'piya_neon') {
      postFilters.push(
        'eq=contrast=1.16:saturation=1.34:gamma=1.04',
        'colorbalance=rm=0.08:bm=0.12:rh=0.06:bh=0.10'
      );
    } else if (colorPreset === 'vintage') {
      postFilters.push(
        'eq=contrast=0.94:saturation=0.75:brightness=0.03',
        'colorbalance=rs=0.08:gs=0.04:bs=-0.08:rh=0.08:gh=0.05:bh=-0.06'
      );
    } else if (colorPreset === 'noir') {
      postFilters.push('hue=s=0', 'eq=contrast=1.24:brightness=-0.02');
    } else if (colorPreset === 'hdr_vivid') {
      postFilters.push('eq=contrast=1.14:saturation=1.26:gamma=1.03', 'unsharp=5:5:0.85:5:5:0.0');
    }

    const brightness = Number(settings.brightness) || 0; // -0.5 .. +0.5
    const contrast = Number(settings.contrast) || 1;     // 0.5 .. 2.0
    const saturation = Number(settings.saturation) || 1; // 0.0 .. 2.5
    const sharpen = Number(settings.sharpen) || 0;       // 0 .. 2.0
    if (Math.abs(brightness) >= 0.01 || Math.abs(contrast - 1) >= 0.02 || Math.abs(saturation - 1) >= 0.02) {
      postFilters.push(
        `eq=brightness=${brightness.toFixed(2)}:contrast=${contrast.toFixed(2)}:saturation=${saturation.toFixed(2)}`
      );
    }
    if (sharpen >= 0.1) {
      postFilters.push(`unsharp=5:5:${Math.min(2.5, sharpen).toFixed(2)}:5:5:0.0`);
    }

    // 3) SRT Altyazı Gömme (Hardsub)
    if (settings.subtitleFileId && uploads.has(settings.subtitleFileId)) {
      const srtPath = uploads.get(settings.subtitleFileId).path;
      postFilters.push(`subtitles='${escapeFilterPath(srtPath)}'`);
    }

    // 4) Özel Metin / Kanal Filigranı (drawtext + güvenli UTF-8 textfile)
    const wmText = String(settings.watermarkText || '').trim();
    if (wmText) {
      const txtFile = path.join(TEMP_DIR, `${job.id}_wm.txt`);
      fs.writeFileSync(txtFile, wmText, 'utf8');
      tempFilesToClean.push(txtFile);

      const fontPath = resolveSystemFontPath(true);
      const fontClause = fontPath ? `fontfile='${escapeFilterPath(fontPath)}':` : '';
      const fontSize = Math.max(14, Math.min(120, Number(settings.watermarkSize) || 34));
      const pos = String(settings.watermarkPos || 'bottom_right');

      let xy = 'x=w-tw-32:y=h-th-32';
      if (pos === 'top_left') xy = 'x=32:y=32';
      else if (pos === 'top_right') xy = 'x=w-tw-32:y=32';
      else if (pos === 'bottom_left') xy = 'x=32:y=h-th-32';
      else if (pos === 'center') xy = 'x=(w-tw)/2:y=(h-th)/2';
      else if (pos === 'bottom_center') xy = 'x=(w-tw)/2:y=h-th-44';

      const colorHex = String(settings.watermarkColor || '#FFFFFF').replace(/[^#0-9a-fA-F]/g, '') || '#FFFFFF';
      const boxClause = settings.watermarkBox !== false ? ':box=1:boxcolor=black@0.48:boxborderw=12' : ':shadowcolor=black@0.7:shadowx=2:shadowy=2';

      postFilters.push(
        `drawtext=${fontClause}textfile='${escapeFilterPath(txtFile)}':expansion=none:fontsize=${fontSize}:fontcolor=${colorHex}:${xy}${boxClause}`
      );
    }

    // 5) Hız (Slow-Mo / Timelapse) ve Kare Hızı (FPS)
    if (Math.abs(videoSpeed - 1.0) >= 0.01) {
      postFilters.push(`setpts=${(1 / videoSpeed).toFixed(5)}*PTS`);
    }
    const targetFps = Number(settings.fps) || (isGif ? 15 : 0);
    if (targetFps > 0) {
      postFilters.push(`fps=${Math.min(60, Math.max(5, targetFps))}`);
    }

    // 6) En-Boy Oranı (9:16 Reels Bulanık Arka Plan / Kırpma / 1:1 / Çözünürlük)
    const aspectMode = String(settings.aspectMode || 'original');
    const reqRes = Number(settings.resolution) || 0; // 2160, 1080, 720, 480 veya 0 (orijinal)
    const baseShortSide = reqRes > 0 ? reqRes : isGif ? 480 : 1080;

    const filterComplexParts = [];
    let currentVidLabel = '0:v';

    if (aspectMode === '9:16_blur') {
      const outW = baseShortSide;
      const outH = Math.round((baseShortSide * 16) / 9 / 2) * 2;
      filterComplexParts.push(
        `[${currentVidLabel}]split=2[vbg][vfg]`,
        `[vbg]scale=${outW}:${outH}:force_original_aspect_ratio=increase,crop=${outW}:${outH},boxblur=24:4,eq=brightness=-0.10[vbg2]`,
        `[vfg]scale=${outW}:${outH}:force_original_aspect_ratio=decrease[vfg2]`,
        `[vbg2][vfg2]overlay=(W-w)/2:(H-h)/2[vbase]`
      );
      currentVidLabel = 'vbase';
    } else if (aspectMode === '9:16_crop') {
      const outW = baseShortSide;
      const outH = Math.round((baseShortSide * 16) / 9 / 2) * 2;
      postFilters.unshift(`scale=${outW}:${outH}:force_original_aspect_ratio=increase,crop=${outW}:${outH}`);
    } else if (aspectMode === '1:1_crop') {
      const sq = Math.round(baseShortSide / 2) * 2;
      postFilters.unshift(`scale=${sq}:${sq}:force_original_aspect_ratio=increase,crop=${sq}:${sq}`);
    } else if (aspectMode === '16:9_pad') {
      const outH = baseShortSide;
      const outW = Math.round((baseShortSide * 16) / 9 / 2) * 2;
      postFilters.unshift(
        `scale=${outW}:${outH}:force_original_aspect_ratio=decrease,pad=${outW}:${outH}:(ow-iw)/2:(oh-ih)/2:color=#140A26`
      );
    } else if (reqRes > 0) {
      postFilters.unshift(`scale=-2:${Math.round(reqRes / 2) * 2}`);
    } else if (isGif) {
      postFilters.unshift("scale='min(540,iw)':-2");
    } else {
      postFilters.unshift('scale=trunc(iw/2)*2:trunc(ih/2)*2');
    }

    if (postFilters.length > 0) {
      filterComplexParts.push(`[${currentVidLabel}]${postFilters.join(',')}[vpost]`);
      currentVidLabel = 'vpost';
    }

    // Logo PNG Filigran Katmanı
    if (logoInputIdx > 0) {
      const logoScale = Math.max(40, Math.min(500, Number(settings.logoWidth) || 140));
      const logoOpacity = Math.max(0.1, Math.min(1.0, (Number(settings.logoOpacity) || 85) / 100));
      const lPos = String(settings.logoPos || 'top_right');
      let oxy = 'W-w-28:28';
      if (lPos === 'top_left') oxy = '28:28';
      else if (lPos === 'bottom_left') oxy = '28:H-h-28';
      else if (lPos === 'bottom_right') oxy = 'W-w-28:H-h-28';
      else if (lPos === 'center') oxy = '(W-w)/2:(H-h)/2';

      filterComplexParts.push(
        `[${logoInputIdx}:v]scale=${logoScale}:-1,format=rgba,colorchannelmixer=aa=${logoOpacity.toFixed(2)}[wmimg]`,
        `[${currentVidLabel}][wmimg]overlay=${oxy}[vwithlogo]`
      );
      currentVidLabel = 'vwithlogo';
    }

    // GIF yüksek kalite palet üretimi
    if (isGif) {
      filterComplexParts.push(
        `[${currentVidLabel}]split[g0][g1]`,
        `[g0]palettegen=stats_mode=diff[gp]`,
        `[g1][gp]paletteuse=dither=bayer:bayer_scale=5[vfinal]`
      );
      currentVidLabel = 'vfinal';
    }

    if (filterComplexParts.length > 0) {
      args.push('-filter_complex', filterComplexParts.join(';'), '-map', `[${currentVidLabel}]`);
    } else {
      args.push('-map', '0:v:0');
    }

    // Video içindeki ses akışı kontrolü
    const includeAudio = !isGif && media.hasAudio && settings.muteAudio !== true;
    if (includeAudio) {
      args.push('-map', '0:a:0?');
      const vAf = [];
      if (settings.denoiseAudio === true) vAf.push('afftdn=nr=16:nf=-40');
      vAf.push(...buildAtempoChain(videoSpeed));
      const aVol = Number(settings.audioVolume);
      if (!Number.isNaN(aVol) && aVol > 0 && Math.abs(aVol - 100) >= 1) {
        vAf.push(`volume=${(aVol / 100).toFixed(2)}`);
      }
      if (settings.normalizeAudio === true) vAf.push('dynaudnorm=f=150:g=15');
      if (vAf.length > 0) args.push('-filter:a', vAf.join(','));
    } else {
      args.push('-an');
    }

    // Video Codec & Sıkıştırma (CRF) Ayarları
    const crf = [18, 22, 26, 31].includes(Number(settings.crf)) ? Number(settings.crf) : 22;
    if (isGif) {
      args.push('-loop', '0');
    } else if (outFormat === 'webm') {
      args.push('-c:v', 'libvpx-vp9', '-crf', String(crf + 6), '-b:v', '0');
      if (includeAudio) args.push('-c:a', 'libopus', '-b:a', '160k');
    } else {
      // MP4 / MOV / MKV (H.264 Evrensel Uyumluluk)
      args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(crf), '-pix_fmt', 'yuv420p');
      if (outFormat === 'mp4' || outFormat === 'mov') {
        args.push('-movflags', '+faststart');
      }
      if (includeAudio) {
        args.push('-c:a', 'aac', '-b:a', '192k');
      }
    }

    job.stage = isGif ? 'Kristal netliğinde GIF üretiliyor...' : 'Video kurgulanıyor ve kodlanıyor...';
    job.progress = 16;
    broadcastJobUpdate(job.id);

    await spawnFfmpegWithProgress(job, args, outExpectedDur);
  } finally {
    for (const f of tempFilesToClean) safeUnlink(f);
  }
}

// ============================================================================
// MODÜL 3: BİRLEŞTİRİCİ & VİDEO+MÜZİK MİKSERİ (merge_mix)
// ============================================================================
async function executeMergeMixJob(job, inputRecords, settings) {
  const submode = String(settings.submode || 'concat_audio');
  job.progress = 8;
  broadcastJobUpdate(job.id);

  // 3A) VİDEO + ARKA PLAN MÜZİĞİ / DUBLAJ MİKSERİ (Auto-Ducking Destekli!)
  if (submode === 'video_audio_mix') {
    if (inputRecords.length < 2) {
      throw new Error('Video + Ses Mikseri için 1 video ve 1 ses dosyası gereklidir.');
    }
    const vidRec = inputRecords[0];
    const audRec = inputRecords[1];
    const vidMedia = vidRec.probe || (await probeMedia(vidRec.path));
    const audMedia = audRec.probe || (await probeMedia(audRec.path));

    if (!vidMedia.hasVideo) throw new Error('İlk dosya geçerli bir video olmalıdır.');
    if (!audMedia.hasAudio) throw new Error('İkinci dosya geçerli bir ses/müzik dosyası olmalıdır.');

    const vidDur = vidMedia.duration || 10;
    job.duration = vidDur;

    const mixMode = String(settings.mixMode || 'mix'); // 'replace' | 'mix'
    const musicOffset = Math.max(0, Number(settings.musicOffset) || 0);
    const musicVol = Math.max(0, Math.min(3, (Number(settings.musicVolume) ?? 40) / 100));
    const videoVol = Math.max(0, Math.min(3, (Number(settings.videoVolume) ?? 100) / 100));
    const fadeOutMusic = settings.fadeOutEnd !== false;

    const args = ['-y', '-i', vidRec.path];
    if (musicOffset > 0.05) args.push('-ss', musicOffset.toFixed(2));
    args.push('-stream_loop', '-1', '-i', audRec.path);

    const fadeClause =
      fadeOutMusic && vidDur > 3
        ? `,afade=t=out:st=${Math.max(0, vidDur - 2.2).toFixed(2)}:d=2.2`
        : '';

    if (mixMode === 'replace' || !vidMedia.hasAudio) {
      args.push(
        '-filter_complex',
        `[1:a]atrim=0:${vidDur.toFixed(3)},asetpts=PTS-STARTPTS,volume=${musicVol.toFixed(2)}${fadeClause}[aout]`,
        '-map', '0:v:0',
        '-map', '[aout]',
        '-c:v', 'copy',
        '-c:a', 'aac',
        '-b:a', '192k',
        '-movflags', '+faststart',
        '-shortest'
      );
    } else if (settings.autoDuck === true) {
      // Yayıncı / YouTuber Otomatik Ses Kısma (Sidechain Auto-Ducking): Konuşma başlayınca müzik otomatik kısılır!
      args.push(
        '-filter_complex',
        `[0:a]aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,volume=${videoVol.toFixed(2)},asplit=2[voice][sc];` +
          `[1:a]atrim=0:${vidDur.toFixed(3)},asetpts=PTS-STARTPTS,aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,volume=${musicVol.toFixed(2)}${fadeClause}[bgm];` +
          `[bgm][sc]sidechaincompress=threshold=0.035:ratio=6:attack=25:release=450[bgmduck];` +
          `[voice][bgmduck]amix=inputs=2:duration=first:dropout_transition=2[aout]`,
        '-map', '0:v:0',
        '-map', '[aout]',
        '-c:v', 'copy',
        '-c:a', 'aac',
        '-b:a', '192k',
        '-movflags', '+faststart'
      );
    } else {
      args.push(
        '-filter_complex',
        `[0:a]aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,volume=${videoVol.toFixed(2)}[va];` +
          `[1:a]atrim=0:${vidDur.toFixed(3)},asetpts=PTS-STARTPTS,aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,volume=${musicVol.toFixed(2)}${fadeClause}[ma];` +
          `[va][ma]amix=inputs=2:duration=first:dropout_transition=2[aout]`,
        '-map', '0:v:0',
        '-map', '[aout]',
        '-c:v', 'copy',
        '-c:a', 'aac',
        '-b:a', '192k',
        '-movflags', '+faststart'
      );
    }

    job.stage = 'Video ve müzik stüdyo miksajı yapılıyor...';
    job.progress = 15;
    broadcastJobUpdate(job.id);
    await spawnFfmpegWithProgress(job, args, vidDur);
    return;
  }

  // 3B) ÇOKLU SES BİRLEŞTİRİCİ (concat_audio)
  if (submode === 'concat_audio') {
    if (inputRecords.length < 2) {
      throw new Error('Birleştirmek için en az 2 ses veya video dosyası ekleyin.');
    }
    const args = ['-y'];
    let totalDur = 0;
    const normFilters = [];
    const concatLabels = [];

    let minClipDur = Infinity;
    for (let i = 0; i < inputRecords.length; i++) {
      const rec = inputRecords[i];
      const m = rec.probe || (await probeMedia(rec.path));
      if (!m.hasAudio) throw new Error(`"${rec.filename}" içinde ses kanalı bulunamadı.`);
      const d = m.duration || 0;
      totalDur += d;
      if (d > 0 && d < minClipDur) minClipDur = d;
      args.push('-i', rec.path);
      normFilters.push(`[${i}:a]aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo[a${i}]`);
      concatLabels.push(`[a${i}]`);
    }

    job.duration = Math.max(1, totalDur);
    const reqCrossfade = Math.max(0, Math.min(5, Number(settings.crossfade) || 0));
    const safeMaxXfade = Number.isFinite(minClipDur) ? Math.max(0, minClipDur - 0.25) : reqCrossfade;
    const crossfade = reqCrossfade > 0 && safeMaxXfade >= 0.2 ? Math.min(reqCrossfade, safeMaxXfade) : 0;

    let finalGraph = '';
    if (crossfade > 0 && inputRecords.length >= 2) {
      let prev = 'a0';
      const xfadeParts = [...normFilters];
      for (let i = 1; i < inputRecords.length; i++) {
        const nextLabel = i === inputRecords.length - 1 ? 'aout' : `ax${i}`;
        xfadeParts.push(`[${prev}][a${i}]acrossfade=d=${crossfade.toFixed(2)}:c1=tri:c2=tri[${nextLabel}]`);
        prev = nextLabel;
      }
      finalGraph = xfadeParts.join(';');
    } else {
      finalGraph = `${normFilters.join(';')};${concatLabels.join('')}concat=n=${inputRecords.length}:v=0:a=1[aout]`;
    }

    args.push('-filter_complex', finalGraph, '-map', '[aout]');

    const outFmt = String(settings.format || 'mp3').toLowerCase();
    if (outFmt === 'wav') {
      args.push('-c:a', 'pcm_s16le');
    } else if (outFmt === 'flac') {
      args.push('-c:a', 'flac');
    } else {
      args.push('-c:a', 'libmp3lame', '-b:a', '320k', '-id3v2_version', '3');
    }

    job.stage = `${inputRecords.length} ses dosyası pürüzsüzce birleştiriliyor...`;
    job.progress = 15;
    broadcastJobUpdate(job.id);
    await spawnFfmpegWithProgress(job, args, job.duration);
    return;
  }

  // 3C) ÇOKLU VİDEO BİRLEŞTİRİCİ (concat_video — Farklı Boyut/FPS Klipleri Otomatik Uyumlar!)
  if (inputRecords.length < 2) {
    throw new Error('Birleştirmek için en az 2 video klip ekleyin.');
  }

  const orient = String(settings.orientation || '16:9'); // '16:9' | '9:16' | '1:1'
  let targetW = 1920;
  let targetH = 1080;
  if (orient === '9:16') {
    targetW = 1080;
    targetH = 1920;
  } else if (orient === '1:1') {
    targetW = 1080;
    targetH = 1080;
  }

  const args = ['-y'];
  let totalDur = 0;
  const filterParts = [];
  const pairLabels = [];

  for (let i = 0; i < inputRecords.length; i++) {
    const rec = inputRecords[i];
    const m = rec.probe || (await probeMedia(rec.path));
    if (!m.hasVideo) throw new Error(`"${rec.filename}" geçerli bir video değil.`);
    const clipDur = Math.max(0.2, m.duration || 5);
    totalDur += clipDur;
    args.push('-i', rec.path);

    filterParts.push(
      `[${i}:v]scale=${targetW}:${targetH}:force_original_aspect_ratio=decrease,` +
        `pad=${targetW}:${targetH}:(ow-iw)/2:(oh-ih)/2:color=#140A26,setsar=1,fps=30,format=yuv420p[v${i}]`
    );

    if (m.hasAudio) {
      filterParts.push(`[${i}:a]aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo[a${i}]`);
    } else {
      filterParts.push(`anullsrc=channel_layout=stereo:sample_rate=44100:d=${clipDur.toFixed(3)}[a${i}]`);
    }
    pairLabels.push(`[v${i}][a${i}]`);
  }

  job.duration = Math.max(1, totalDur);
  filterParts.push(`${pairLabels.join('')}concat=n=${inputRecords.length}:v=1:a=1[vout][aout]`);

  args.push(
    '-filter_complex', filterParts.join(';'),
    '-map', '[vout]',
    '-map', '[aout]',
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-crf', '22',
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    '-b:a', '192k',
    '-movflags', '+faststart'
  );

  job.stage = `${inputRecords.length} video klip 1080p olarak birleştiriliyor...`;
  job.progress = 15;
  broadcastJobUpdate(job.id);
  await spawnFfmpegWithProgress(job, args, job.duration);
}

// ============================================================================
// MODÜL 4: SES DALGASI VİDEOSU ÜRETİCİ (MP3 -> 1080p YouTube/Reels Spectrum)
// ============================================================================
async function executeSpectrumVideoJob(job, audioRecord, settings) {
  const media = audioRecord.probe || (await probeMedia(audioRecord.path));
  if (!media.hasAudio) {
    throw new Error('Spektrum videosu üretmek için geçerli bir ses dosyası yükleyin.');
  }

  const maxDur = Number(settings.maxDuration) || 0;
  const fullDur = media.duration || 30;
  const outDur = maxDur > 0 ? Math.min(fullDur, maxDur) : fullDur;
  job.duration = outDur;

  const aspect = String(settings.aspect || '16:9');
  let outW = 1920;
  let outH = 1080;
  if (aspect === '9:16') {
    outW = 1080;
    outH = 1920;
  } else if (aspect === '1:1') {
    outW = 1080;
    outH = 1080;
  }

  const style = String(settings.style || 'bars'); // 'bars' | 'cline' | 'p2p'
  const theme = String(settings.theme || 'piya_neon');
  let waveColors = '0x38BDF8|0xA855F7|0xFF2E93';
  if (theme === 'gold_fire') waveColors = '0xFFB300|0xFF5722|0xFF2E93';
  else if (theme === 'emerald') waveColors = '0x34D399|0x06B6D4|0x38BDF8';

  let coverPath = null;
  if (settings.coverFileId && uploads.has(settings.coverFileId)) {
    coverPath = uploads.get(settings.coverFileId).path;
  } else if (media.hasVideo || media.hasAttachedPic) {
    const autoCover = path.join(TEMP_DIR, `${job.id}_spec_cover.jpg`);
    const ok = await extractCoverFrame(audioRecord.path, autoCover, media.hasAttachedPic ? 0 : 1);
    if (ok) coverPath = autoCover;
  }

  const tempFiles = [];
  if (coverPath && coverPath.includes('_spec_cover.jpg')) tempFiles.push(coverPath);

  try {
    const args = ['-y'];
    if (maxDur > 0) args.push('-t', outDur.toFixed(2));
    args.push('-i', audioRecord.path);

    if (coverPath && fs.existsSync(coverPath)) {
      args.push('-loop', '1', '-i', coverPath);
    } else {
      args.push('-f', 'lavfi', '-i', `color=c=#140A26:s=${outW}x${outH}:r=30`);
    }

    const waveW = Math.round(outW * 0.84);
    const waveH = aspect === '9:16' ? 340 : 280;
    const waveY = aspect === '9:16' ? outH - waveH - 220 : outH - waveH - 90;

    const graph = [];

    if (coverPath && fs.existsSync(coverPath)) {
      const artSize = aspect === '9:16' ? 460 : aspect === '1:1' ? 360 : 320;
      const artY = aspect === '9:16' ? 280 : 110;
      graph.push(
        `[1:v]scale=${outW}:${outH}:force_original_aspect_ratio=increase,crop=${outW}:${outH},boxblur=28:5,eq=brightness=-0.24:saturation=1.2[bg]`,
        `[1:v]scale=${artSize}:${artSize}:force_original_aspect_ratio=increase,crop=${artSize}:${artSize}[art]`,
        `[bg][art]overlay=(W-w)/2:${artY}[bgart]`
      );
    } else {
      graph.push(`[1:v]format=yuv420p[bgart]`);
    }

    if (style === 'bars') {
      graph.push(
        `[0:a]showfreqs=s=${waveW}x${waveH}:rate=30:mode=bar:ascale=cbrt:fscale=log:colors=${waveColors},format=yuva420p[viz]`
      );
    } else if (style === 'p2p') {
      graph.push(
        `[0:a]showwaves=s=${waveW}x${waveH}:rate=30:mode=p2p:colors=${waveColors},format=yuva420p[viz]`
      );
    } else {
      graph.push(
        `[0:a]showwaves=s=${waveW}x${waveH}:rate=30:mode=cline:colors=${waveColors},format=yuva420p[viz]`
      );
    }

    graph.push(`[bgart][viz]overlay=(W-w)/2:${waveY}[vstage]`);
    let lastLabel = 'vstage';

    const title = String(settings.title || '').trim();
    const artist = String(settings.artist || '').trim();
    const fontPath = resolveSystemFontPath(true);
    const fontClause = fontPath ? `fontfile='${escapeFilterPath(fontPath)}':` : '';

    const textOverlays = [];
    const titleY = aspect === '9:16' ? 810 : aspect === '1:1' ? 510 : 465;

    if (title) {
      const tFile = path.join(TEMP_DIR, `${job.id}_title.txt`);
      fs.writeFileSync(tFile, title, 'utf8');
      tempFiles.push(tFile);
      textOverlays.push(
        `drawtext=${fontClause}textfile='${escapeFilterPath(tFile)}':expansion=none:fontsize=${aspect === '9:16' ? 50 : 44}:fontcolor=white:x=(w-tw)/2:y=${titleY}:shadowcolor=black@0.75:shadowx=2:shadowy=3`
      );
    }
    if (artist) {
      const aFile = path.join(TEMP_DIR, `${job.id}_artist.txt`);
      fs.writeFileSync(aFile, artist, 'utf8');
      tempFiles.push(aFile);
      textOverlays.push(
        `drawtext=${fontClause}textfile='${escapeFilterPath(aFile)}':expansion=none:fontsize=${aspect === '9:16' ? 32 : 28}:fontcolor=0xFF85C0:x=(w-tw)/2:y=${titleY + 62}:shadowcolor=black@0.75:shadowx=2:shadowy=2`
      );
    }

    if (textOverlays.length > 0) {
      graph.push(`[${lastLabel}]${textOverlays.join(',')}[vout]`);
      lastLabel = 'vout';
    }

    args.push(
      '-filter_complex', graph.join(';'),
      '-map', `[${lastLabel}]`,
      '-map', '0:a:0',
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '21',
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      '-b:a', '256k',
      '-movflags', '+faststart',
      '-shortest'
    );

    if (maxDur > 0) args.push('-t', outDur.toFixed(2));

    job.stage = '1080p Ses Dalgası Videosu render ediliyor...';
    job.progress = 15;
    broadcastJobUpdate(job.id);
    await spawnFfmpegWithProgress(job, args, outDur);
  } finally {
    for (const f of tempFiles) safeUnlink(f);
  }
}

// ============================================================================
// MODÜL 5: YÜKSEK ÇÖZÜNÜRLÜKLÜ KARE & YOUTUBE THUMBNAIL YAKALAYICI (frame_capture)
// ============================================================================
async function executeFrameCaptureJob(job, videoRecord, settings) {
  const media = videoRecord.probe || (await probeMedia(videoRecord.path));
  if (!media.hasVideo) throw new Error('Kare yakalamak için geçerli bir video yükleyin.');

  const seekSec = Math.max(0, Math.min(media.duration || 0, Number(settings.timestamp) || 0));
  const tempFiles = [];

  try {
    const vf = [];
    const preset = String(settings.colorPreset || 'none');
    if (preset === 'hdr_vivid') {
      vf.push('eq=contrast=1.14:saturation=1.28:gamma=1.03', 'unsharp=5:5:0.95:5:5:0.0');
    } else if (preset === 'cinematic') {
      vf.push('eq=contrast=1.12:saturation=1.15', 'colorbalance=rs=-0.05:bs=0.06:rh=0.06:bh=-0.04');
    } else if (preset === 'piya_neon') {
      vf.push('eq=contrast=1.16:saturation=1.35', 'colorbalance=rm=0.08:bm=0.12');
    }

    const headline = String(settings.headline || '').trim();
    if (headline) {
      const hFile = path.join(TEMP_DIR, `${job.id}_thumb_h.txt`);
      fs.writeFileSync(hFile, headline, 'utf8');
      tempFiles.push(hFile);
      const fontPath = resolveSystemFontPath(true);
      const fontClause = fontPath ? `fontfile='${escapeFilterPath(fontPath)}':` : '';
      vf.push(
        `drawtext=${fontClause}textfile='${escapeFilterPath(hFile)}':expansion=none:fontsize=64:fontcolor=white:x=(w-tw)/2:y=h-th-64:box=1:boxcolor=0x140A26@0.78:boxborderw=22`
      );
    }

    const args = ['-y', '-ss', seekSec.toFixed(3), '-i', videoRecord.path, '-frames:v', '1'];
    if (vf.length > 0) args.push('-vf', vf.join(','));
    if (job.outputExt === '.jpg') args.push('-q:v', '2');
    args.push(job.outputPath);

    job.stage = 'Yüksek çözünürlüklü kare yakalanıyor...';
    job.progress = 40;
    broadcastJobUpdate(job.id);

    await new Promise((resolve, reject) => {
      execFile('ffmpeg', args, { timeout: 20000 }, (err) => {
        if (err) return reject(new Error('Kare yakalanamadı.'));
        resolve();
      });
    });
  } finally {
    for (const f of tempFiles) safeUnlink(f);
  }
}

// Merkezi İş Yöneticisi
async function runStudioJob(job, settings) {
  try {
    job.status = 'processing';
    job.progress = 5;
    broadcastJobUpdate(job.id);

    const inputRecords = job.inputIds.map((id) => uploads.get(id)).filter(Boolean);
    if (inputRecords.length === 0) {
      throw new Error('İşlenecek kaynak medya dosyası bulunamadı.');
    }

    if (job.jobType === 'audio_master') {
      await executeAudioMasterJob(job, inputRecords[0], settings);
    } else if (job.jobType === 'video_studio') {
      await executeVideoStudioJob(job, inputRecords[0], settings);
    } else if (job.jobType === 'merge_mix') {
      await executeMergeMixJob(job, inputRecords, settings);
    } else if (job.jobType === 'spectrum_video') {
      await executeSpectrumVideoJob(job, inputRecords[0], settings);
    } else if (job.jobType === 'frame_capture') {
      await executeFrameCaptureJob(job, inputRecords[0], settings);
    } else {
      throw new Error(`Bilinmeyen stüdyo modülü: ${job.jobType}`);
    }

    if (!fs.existsSync(job.outputPath)) {
      throw new Error('Çıktı dosyası oluşturulamadı.');
    }

    const outStat = fs.statSync(job.outputPath);
    job.outputSize = outStat.size;

    if (job.mediaKind === 'audio' || job.mediaKind === 'video') {
      try {
        const outP = await probeMedia(job.outputPath);
        if (outP.duration > 0) job.duration = outP.duration;
        job.outputProbe = {
          duration: outP.duration,
          bitRate: outP.bitRate,
          video: outP.video,
          audio: outP.audio,
        };
      } catch (_) {}
    }

    job.progress = 100;
    job.status = 'done';
    job.stage = 'İndirmeye Hazır';
    job.completedAt = Date.now();
    broadcastJobUpdate(job.id);

    if (job.autoCleanupInput) {
      for (const rec of inputRecords) {
        safeUnlink(rec.path);
        uploads.delete(rec.id);
      }
    }
  } catch (err) {
    job.status = 'error';
    job.error = err.message || 'İşlem sırasında beklenmeyen bir hata oluştu.';
    job.stage = 'Hata Oluştu';
    broadcastJobUpdate(job.id);
  }
}

// Sıfır bağımlılıklı hızlı PKZIP oluşturucu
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

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(0, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(size, 18);
    localHeader.writeUInt32LE(size, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, dataBuf);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(0, 10);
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

function readJsonBody(req, maxBytes = 4 * 1024 * 1024) {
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

function resolveOutputFormatSpec(jobType, settings) {
  if (jobType === 'audio_master') {
    const fmt = String(settings.format || 'mp3').toLowerCase();
    const map = { mp3: '.mp3', wav: '.wav', flac: '.flac', m4a: '.m4a', ogg: '.ogg', opus: '.opus' };
    return { ext: map[fmt] || '.mp3', mediaKind: 'audio' };
  }
  if (jobType === 'video_studio') {
    const fmt = String(settings.format || 'mp4').toLowerCase();
    if (fmt === 'gif') return { ext: '.gif', mediaKind: 'image' };
    const map = { mp4: '.mp4', webm: '.webm', mov: '.mov', mkv: '.mkv' };
    return { ext: map[fmt] || '.mp4', mediaKind: 'video' };
  }
  if (jobType === 'merge_mix') {
    const sub = String(settings.submode || 'concat_audio');
    if (sub === 'concat_audio') {
      const fmt = String(settings.format || 'mp3').toLowerCase();
      const map = { mp3: '.mp3', wav: '.wav', flac: '.flac' };
      return { ext: map[fmt] || '.mp3', mediaKind: 'audio' };
    }
    return { ext: '.mp4', mediaKind: 'video' };
  }
  if (jobType === 'spectrum_video') {
    return { ext: '.mp4', mediaKind: 'video' };
  }
  if (jobType === 'frame_capture') {
    const fmt = String(settings.format || 'png').toLowerCase();
    return { ext: fmt === 'jpg' ? '.jpg' : '.png', mediaKind: 'image' };
  }
  return { ext: '.mp3', mediaKind: 'audio' };
}

function streamFileWithRange(req, res, filePath, mimeType) {
  const stat = fs.statSync(filePath);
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
      'Content-Type': mimeType,
      'Cache-Control': 'no-cache',
    });
    fs.createReadStream(filePath, { start, end }).pipe(res);
  } else {
    res.writeHead(200, {
      'Content-Length': total,
      'Accept-Ranges': 'bytes',
      'Content-Type': mimeType,
      'Cache-Control': 'no-cache',
    });
    fs.createReadStream(filePath).pipe(res);
  }
}

// HTTP Sunucusu
const server = http.createServer(async (req, res) => {
  try {
    applySecurityHeaders(res);
    const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = decodeURIComponent(parsedUrl.pathname);

    // 0. Anonim Geri Bildirim & 2FA Korumalı Yönetici Rotaları
    if (pathname.startsWith('/api/feedback') || pathname.startsWith('/api/admin/')) {
      const handled = await handleFeedbackAndAdminRoutes(req, res, pathname, {
        sendJson,
        buildContentDisposition,
        sanitizeDisplayFilename,
      });
      if (handled !== false) return;
    }

    // 1. Sağlık Kontrolü
    if (req.method === 'GET' && pathname === '/api/health') {
      if (!ffmpegCapabilities.checked) await checkFfmpeg();
      return sendJson(res, 200, {
        ok: true,
        app: 'Pi Dönüştürücü Pro Stüdyo',
        version: '2.0.0',
        ffmpegAvailable: ffmpegCapabilities.available,
        ffmpegVersion: ffmpegCapabilities.version,
      });
    }

    // 2. Evrensel Medya / Görsel / Altyazı Yükleyici + Otomatik Medya Röntgeni (ffprobe)
    if (req.method === 'POST' && pathname === '/api/upload') {
      if (!ffmpegCapabilities.checked) await checkFfmpeg();

      let meta = {};
      try {
        const raw = req.headers['x-pi-meta'] || '';
        if (raw) meta = JSON.parse(decodeURIComponent(raw));
      } catch (_) {}

      const fileId = 'upl_' + crypto.randomBytes(8).toString('hex');
      const filename = String(meta.filename || 'medya.mp4');
      const kind = String(meta.kind || 'media'); // 'media' | 'image' | 'subtitle'
      const rawExt = (path.extname(filename) || (kind === 'image' ? '.png' : kind === 'subtitle' ? '.srt' : '.mp4')).toLowerCase();
      const safeExt = rawExt.replace(/[^a-z0-9.]/g, '') || '.bin';
      const destPath = path.join(TEMP_DIR, `${fileId}${safeExt}`);

      const ws = fs.createWriteStream(destPath);
      const MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024;
      let bytes = 0;
      let aborted = false;
      req.on('data', (c) => {
        bytes += c.length;
        if (bytes > MAX_UPLOAD_BYTES && !aborted) {
          aborted = true;
          try { ws.destroy(); } catch (_) {}
          safeUnlink(destPath);
          if (!res.headersSent) sendJson(res, 413, { error: 'Dosya boyutu 2 GB sınırını aşıyor.' });
          req.destroy();
        }
      });
      req.on('aborted', () => {
        aborted = true;
        try { ws.destroy(); } catch (_) {}
        safeUnlink(destPath);
      });
      req.pipe(ws);

      ws.on('finish', async () => {
        if (aborted) return;
        if (bytes === 0) {
          safeUnlink(destPath);
          return sendJson(res, 400, { error: 'Yüklenen dosya boş.' });
        }

        let probe = null;
        if (kind === 'media' && ffmpegCapabilities.available) {
          try {
            probe = await probeMedia(destPath);
          } catch (err) {
            safeUnlink(destPath);
            return sendJson(res, 400, { error: err.message });
          }
        }

        const rec = {
          id: fileId,
          path: destPath,
          filename,
          ext: safeExt,
          kind,
          size: bytes,
          probe,
          createdAt: Date.now(),
        };
        uploads.set(fileId, rec);

        sendJson(res, 200, {
          ok: true,
          fileId,
          filename,
          size: bytes,
          probe: probe
            ? {
                hasAudio: probe.hasAudio,
                hasVideo: probe.hasVideo,
                hasAttachedPic: probe.hasAttachedPic,
                duration: probe.duration,
                bitRate: probe.bitRate,
                formatName: probe.formatName,
                video: probe.video,
                audio: probe.audio,
                tags: probe.tags,
              }
            : null,
        });
      });

      ws.on('error', () => {
        safeUnlink(destPath);
        if (!res.headersSent) sendJson(res, 500, { error: 'Dosya diske kaydedilemedi.' });
      });
      return;
    }

    // 3. Stüdyo İşlemi Başlatma (5 Modül Tek Noktada)
    if (req.method === 'POST' && pathname === '/api/process') {
      if (!ffmpegCapabilities.checked) await checkFfmpeg();
      if (!ffmpegCapabilities.available) {
        return sendJson(res, 503, { error: 'FFmpeg stüdyo motoru bulunamadı.' });
      }

      const body = await readJsonBody(req);
      const jobType = String(body.jobType || 'audio_master');
      const inputIds = Array.isArray(body.inputIds) ? body.inputIds.map(String) : [];
      const settings = body.settings && typeof body.settings === 'object' ? body.settings : {};

      if (inputIds.length === 0 || !inputIds.every((id) => uploads.has(id))) {
        return sendJson(res, 400, { error: 'Kaynak medya dosyası bulunamadı. Lütfen dosyayı yeniden seçin.' });
      }

      const firstRec = uploads.get(inputIds[0]);
      const spec = resolveOutputFormatSpec(jobType, settings);
      const jobId = 'job_' + crypto.randomBytes(8).toString('hex');
      const outputName = sanitizeDisplayFilename(settings.outputName || firstRec.filename, spec.ext);
      const outputPath = path.join(TEMP_DIR, `${jobId}_out${spec.ext}`);

      const totalInSize = inputIds.reduce((acc, id) => acc + (uploads.get(id)?.size || 0), 0);

      const job = {
        id: jobId,
        jobType,
        inputIds,
        status: 'queued',
        progress: 2,
        stage: 'Sıraya alındı...',
        originalName: firstRec.filename,
        outputName,
        outputExt: spec.ext,
        mediaKind: spec.mediaKind,
        outputPath,
        coverPath: null,
        inputSize: totalInSize,
        outputSize: 0,
        duration: firstRec.probe?.duration || 0,
        outputProbe: null,
        createdAt: Date.now(),
        completedAt: null,
        error: null,
        proc: null,
        autoCleanupInput: Boolean(body.autoCleanupInput),
      };

      jobs.set(jobId, job);
      runStudioJob(job, settings);
      return sendJson(res, 200, { ok: true, jobId, job: publicJobView(job) });
    }

    // 4. Tek Adımlı Hızlı Dönüşüm Uyumluluk Uç Noktası (POST /api/convert)
    if (req.method === 'POST' && pathname === '/api/convert') {
      if (!ffmpegCapabilities.checked) await checkFfmpeg();
      if (!ffmpegCapabilities.available) {
        return sendJson(res, 503, { error: 'Sunucu FFmpeg motoru bulunamadı.' });
      }

      let options = {};
      try {
        const rawHeader = req.headers['x-pi-options'] || '';
        if (rawHeader) options = JSON.parse(decodeURIComponent(rawHeader));
      } catch (_) {}

      const fileId = 'upl_' + crypto.randomBytes(8).toString('hex');
      const originalName = String(options.originalName || 'video.mp4');
      const origExt = (path.extname(originalName) || '.mp4').replace(/[^a-zA-Z0-9.]/g, '') || '.mp4';
      const inputPath = path.join(TEMP_DIR, `${fileId}${origExt}`);

      const ws = fs.createWriteStream(inputPath);
      const MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024;
      let bytes = 0;
      let aborted = false;
      req.on('data', (c) => {
        bytes += c.length;
        if (bytes > MAX_UPLOAD_BYTES && !aborted) {
          aborted = true;
          try { ws.destroy(); } catch (_) {}
          safeUnlink(inputPath);
          if (!res.headersSent) sendJson(res, 413, { error: 'Dosya boyutu 2 GB sınırını aşıyor.' });
          req.destroy();
        }
      });
      req.on('aborted', () => {
        aborted = true;
        try { ws.destroy(); } catch (_) {}
        safeUnlink(inputPath);
      });
      ws.on('error', () => {
        aborted = true;
        safeUnlink(inputPath);
        if (!res.headersSent) sendJson(res, 500, { error: 'Dosya diske kaydedilemedi.' });
      });
      req.pipe(ws);

      ws.on('finish', async () => {
        if (aborted) return;
        if (bytes === 0) {
          safeUnlink(inputPath);
          return sendJson(res, 400, { error: 'Yüklenen dosya boş.' });
        }

        let probe = null;
        try {
          probe = await probeMedia(inputPath);
        } catch (err) {
          safeUnlink(inputPath);
          return sendJson(res, 400, { error: err.message });
        }

        uploads.set(fileId, {
          id: fileId,
          path: inputPath,
          filename: originalName,
          ext: origExt,
          kind: 'media',
          size: bytes,
          probe,
          createdAt: Date.now(),
        });

        const spec = resolveOutputFormatSpec('audio_master', options);
        const jobId = 'job_' + crypto.randomBytes(8).toString('hex');
        const outputName = sanitizeDisplayFilename(options.outputName || originalName, spec.ext);
        const outputPath = path.join(TEMP_DIR, `${jobId}_out${spec.ext}`);

        const job = {
          id: jobId,
          jobType: 'audio_master',
          inputIds: [fileId],
          status: 'queued',
          progress: 2,
          stage: 'Başlatılıyor...',
          originalName,
          outputName,
          outputExt: spec.ext,
          mediaKind: spec.mediaKind,
          outputPath,
          coverPath: null,
          inputSize: bytes,
          outputSize: 0,
          duration: probe.duration || 0,
          outputProbe: null,
          createdAt: Date.now(),
          completedAt: null,
          error: null,
          proc: null,
          autoCleanupInput: false,
        };

        jobs.set(jobId, job);
        runStudioJob(job, options);
        sendJson(res, 200, { ok: true, jobId, fileId, job: publicJobView(job) });
      });
      return;
    }

    // 5. İş Durumu (JSON)
    if (req.method === 'GET' && pathname.startsWith('/api/job/')) {
      const jobId = pathname.slice('/api/job/'.length);
      const job = jobs.get(jobId);
      if (!job) return sendJson(res, 404, { error: 'İş kaydı bulunamadı.' });
      return sendJson(res, 200, { ok: true, job: publicJobView(job) });
    }

    // 5b. Aktif İş İptal Etme
    if (req.method === 'POST' && pathname.startsWith('/api/cancel/')) {
      const jobId = pathname.slice('/api/cancel/'.length);
      const job = jobs.get(jobId);
      if (!job) return sendJson(res, 404, { error: 'İş kaydı bulunamadı.' });
      if (job.proc) {
        try { job.proc.kill('SIGTERM'); } catch (_) {}
      }
      if (job.status === 'queued' || job.status === 'processing') {
        job.status = 'error';
        job.error = 'İşlem kullanıcı tarafından iptal edildi.';
        job.stage = 'İptal Edildi';
        broadcastJobUpdate(jobId);
      }
      return sendJson(res, 200, { ok: true, job: publicJobView(job) });
    }

    // 6. Canlı İlerleme (SSE)
    if (req.method === 'GET' && pathname.startsWith('/api/progress/')) {
      const jobId = pathname.slice('/api/progress/'.length);
      const job = jobs.get(jobId);
      if (!job) return sendJson(res, 404, { error: 'İş kaydı bulunamadı.' });

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });
      res.write(`data: ${JSON.stringify(publicJobView(job))}\n\n`);

      if (job.status === 'done' || job.status === 'error') {
        return res.end();
      }
      if (!sseClients.has(jobId)) sseClients.set(jobId, new Set());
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

    // 7. Rahat Direkt İndirme (Tüm Çıktı Formatları + RFC 5987 Türkçe Dosya Adı)
    if (req.method === 'GET' && pathname.startsWith('/api/download/')) {
      const jobId = pathname.slice('/api/download/'.length);
      const job = jobs.get(jobId);
      if (!job || job.status !== 'done' || !fs.existsSync(job.outputPath)) {
        return sendJson(res, 404, { error: 'İndirilecek dosya bulunamadı veya süresi doldu.' });
      }

      const customName = parsedUrl.searchParams.get('filename');
      const finalFilename = sanitizeDisplayFilename(customName || job.outputName, job.outputExt);
      const stat = fs.statSync(job.outputPath);
      const mime = MIME_TYPES[job.outputExt] || 'application/octet-stream';

      res.writeHead(200, {
        'Content-Type': mime,
        'Content-Length': stat.size,
        'Content-Disposition': buildContentDisposition(finalFilename, 'attachment'),
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
      });
      fs.createReadStream(job.outputPath).pipe(res);
      return;
    }

    // 8. Tarayıcı İçi Ön İzleme / Ön Dinleme Akışı (Range 206 Video & Ses Sarma Destekli)
    if (req.method === 'GET' && pathname.startsWith('/api/stream/')) {
      const jobId = pathname.slice('/api/stream/'.length);
      const job = jobs.get(jobId);
      if (!job || job.status !== 'done' || !fs.existsSync(job.outputPath)) {
        return sendJson(res, 404, { error: 'Medya akışı bulunamadı.' });
      }
      const mime = MIME_TYPES[job.outputExt] || 'application/octet-stream';
      streamFileWithRange(req, res, job.outputPath, mime);
      return;
    }

    // 9. Toplu ZIP İndirme (Çoklu Ses / Video / Kare Çıktıları)
    if (req.method === 'POST' && pathname === '/api/download-zip') {
      const body = await readJsonBody(req);
      const items = Array.isArray(body.items) ? body.items : [];
      if (items.length === 0) return sendJson(res, 400, { error: 'ZIP için dosya seçilmedi.' });

      const usedNames = new Set();
      const zipEntries = [];

      for (const item of items) {
        const job = jobs.get(String(item.jobId || ''));
        if (!job || job.status !== 'done' || !fs.existsSync(job.outputPath)) continue;

        let desiredName = sanitizeDisplayFilename(item.filename || job.outputName, job.outputExt);
        if (usedNames.has(desiredName.toLowerCase())) {
          const base = desiredName.slice(0, -job.outputExt.length);
          let counter = 2;
          while (usedNames.has(`${base} (${counter})${job.outputExt}`.toLowerCase())) counter++;
          desiredName = `${base} (${counter})${job.outputExt}`;
        }
        usedNames.add(desiredName.toLowerCase());
        zipEntries.push({ name: desiredName, data: fs.readFileSync(job.outputPath) });
      }

      if (zipEntries.length === 0) {
        return sendJson(res, 404, { error: 'ZIP paketine eklenecek hazır dosya bulunamadı.' });
      }

      const zipBuf = createZipBuffer(zipEntries);
      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Length': zipBuf.length,
        'Content-Disposition': buildContentDisposition('Pi-Studyo-Medya-Paketi.zip', 'attachment'),
        'Cache-Control': 'no-store',
      });
      res.end(zipBuf);
      return;
    }

    // 10. Statik Web Arayüzü (/public)
    const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const safePath = path.normalize(path.join(PUBLIC_DIR, relPath));

    if (safePath !== PUBLIC_DIR && !safePath.startsWith(PUBLIC_DIR + path.sep)) {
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
        'Cache-Control': ext === '.html' || ext === '.js' || ext === '.css' ? 'no-cache' : 'public, max-age=300',
      });
      fs.createReadStream(safePath).pipe(res);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Sayfa bulunamadı');
  } catch (err) {
    if (!res.headersSent) sendJson(res, 500, { error: 'Sunucu hatası oluştu.' });
    else res.end();
  }
});

// Sunucu başlangıcında ve periyodik olarak 3 saatten eski sahipsiz temp dosyalarını temizle
function cleanupOrphanTempFiles() {
  const cutoff = Date.now() - 3 * 60 * 60 * 1000;
  try {
    for (const name of fs.readdirSync(TEMP_DIR)) {
      const full = path.join(TEMP_DIR, name);
      try {
        const st = fs.statSync(full);
        if (st.isFile() && st.mtimeMs < cutoff) safeUnlink(full);
      } catch (_) {}
    }
  } catch (_) {}
}
cleanupOrphanTempFiles();

// Otomatik geçici dosya temizliği (3 saatten eski kayıtlar)
setInterval(() => {
  const cutoff = Date.now() - 3 * 60 * 60 * 1000;
  for (const [id, rec] of uploads.entries()) {
    if (rec.createdAt < cutoff) {
      safeUnlink(rec.path);
      uploads.delete(id);
    }
  }
  for (const [id, job] of jobs.entries()) {
    if (job.createdAt < cutoff) {
      safeUnlink(job.outputPath);
      if (job.coverPath && job.coverPath.includes('_cover.jpg')) safeUnlink(job.coverPath);
      jobs.delete(id);
    }
  }
}, 30 * 60 * 1000).unref();

if (require.main === module) {
  checkFfmpeg().then((caps) => {
    const onListen = () => {
      console.log(`\n✨ Pi Dönüştürücü PRO STÜDYO v2.0 hazır: http://localhost:${PORT}`);
      console.log(
        caps.available
          ? `🚀 Stüdyo Motoru Aktif (${caps.version})`
          : '⚡ Tarayıcı İçi Ses Motoru Aktif (FFmpeg bulunamadı)'
      );
    };
    if (HOST) server.listen(PORT, HOST, onListen);
    else server.listen(PORT, onListen);
  });
}

module.exports = {
  server,
  checkFfmpeg,
  probeMedia,
  runStudioJob,
  createZipBuffer,
  buildContentDisposition,
  sanitizeDisplayFilename,
  uploads,
  jobs,
};
