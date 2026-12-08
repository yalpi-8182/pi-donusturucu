/**
 * Pi Dönüştürücü — Uçtan Uca (E2E) Doğrulama Testi
 * Gerçek MP4 üretimi -> FFmpeg 320kbps MP3 Dönüşümü -> Ses Kırpma -> Video Kapağı Gömmeli ID3 -> RFC 5987 Başlık -> PKZIP Paketleme
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const {
  checkFfmpeg,
  runConversionJob,
  createZipBuffer,
  buildContentDisposition,
  sanitizeDisplayFilename,
  jobs,
} = require('./server');

const TMP_DIR = path.join(__dirname, 'temp');
const TMP_MP4 = path.join(TMP_DIR, 'test_sample_input.mp4');
const TMP_OUT_MP3 = path.join(TMP_DIR, 'test_sample_output.mp3');

function assert(cond, msg) {
  if (!cond) {
    throw new Error(`DOĞRULAMA HATASI: ${msg}`);
  }
}

(async () => {
  try {
    if (!fs.existsSync(TMP_DIR)) {
      fs.mkdirSync(TMP_DIR, { recursive: true });
    }

    console.log('1) Statik dosyaların varlığı kontrol ediliyor...');
    for (const rel of ['public/index.html', 'public/styles.css', 'public/app.js', 'public/assets/logo.svg']) {
      const full = path.join(__dirname, rel);
      assert(fs.existsSync(full) && fs.statSync(full).size > 200, `Eksik statik dosya: ${rel}`);
    }

    console.log('2) FFmpeg motoru ve örnek 5sn MP4 üretimi doğrulanıyor...');
    const caps = await checkFfmpeg();
    assert(caps.available === true, 'FFmpeg bulunamadı');

    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-f', 'lavfi', '-i', 'color=c=#6A1B9A:s=640x360:d=5',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=5',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '128k',
        TMP_MP4,
      ],
      { stdio: 'ignore' }
    );
    assert(fs.existsSync(TMP_MP4) && fs.statSync(TMP_MP4).size > 1000, 'MP4 test videosu oluşturulamadı');

    console.log('3) Türkçe karakterli dosya adı ve RFC 5987 Content-Disposition başlığı doğrulanıyor...');
    const cleanName = sanitizeDisplayFilename('Piya Müzik - Özel Şarkı (ğüşiöçİĞÜŞÖÇ)?.mp4', '.mp3');
    assert(cleanName === 'Piya Müzik - Özel Şarkı (ğüşiöçİĞÜŞÖÇ).mp3', `Beklenmeyen dosya adı: ${cleanName}`);
    const cd = buildContentDisposition(cleanName, 'attachment');
    assert(cd.includes('filename="Piya Muzik - Ozel Sarki (gusiocIGUSOC).mp3"'), 'ASCII yedek başlığı hatalı');
    assert(cd.includes("filename*=UTF-8''"), 'RFC 5987 UTF-8 başlığı eksik');

    console.log('4) MP4 -> 320 kbps MP3 + Ses Kırpma (0.5s-3.5s) + Ses Yükseltme + Fade + Video Kapağı + ID3 çalıştırılıyor...');
    const job = {
      id: 'e2etest1',
      status: 'uploading',
      progress: 0,
      stage: '',
      originalName: 'Piya Müzik - Özel Şarkı.mp4',
      outputName: cleanName,
      inputPath: TMP_MP4,
      outputPath: TMP_OUT_MP3,
      coverPath: null,
      inputSize: fs.statSync(TMP_MP4).size,
      outputSize: 0,
      duration: 0,
      bitrate: 320,
      sampleRate: 44100,
      channels: 2,
      createdAt: Date.now(),
    };
    jobs.set(job.id, job);

    await runConversionJob(job, {
      trimStart: 0.5,
      trimEnd: 3.5,
      volume: 130,
      normalize: true,
      fadeIn: 1,
      fadeOut: 1,
      title: 'Özel Şarkı ğüşiöç',
      artist: 'Piya Sanatçı',
      album: 'Pi Dönüştürücü Albümü',
      embedCover: true,
      extractCover: true,
      coverTime: 1.2,
    });

    assert(job.status === 'done', `Dönüşüm başarısız: ${job.error}`);
    assert(fs.existsSync(TMP_OUT_MP3) && job.outputSize > 10000, 'Çıktı MP3 dosyası geçersiz boyutta');

    console.log('5) Üretilen MP3 dosyasının iç yapısı ffprobe ile denetleniyor...');
    const probeRaw = execFileSync(
      'ffprobe',
      ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', TMP_OUT_MP3],
      { encoding: 'utf8' }
    );
    const probe = JSON.parse(probeRaw);
    const audioStream = probe.streams.find((s) => s.codec_type === 'audio');
    const coverStream = probe.streams.find((s) => s.codec_type === 'video' && s.codec_name === 'mjpeg');

    assert(Boolean(audioStream) && audioStream.codec_name === 'mp3', 'Ses akışı MP3 değil!');
    assert(Boolean(coverStream), 'Video karesi MP3 kapak görseli olarak gömülmedi!');
    const dur = parseFloat(probe.format.duration);
    assert(dur >= 2.7 && dur <= 3.3, `Kırpılan süre (~3.0s) beklenen aralıkta değil: ${dur}s`);
    assert(probe.format.tags.artist === 'Piya Sanatçı', 'ID3 Sanatçı etiketi eşleşmedi');
    assert(probe.format.tags.title === 'Özel Şarkı ğüşiöç', 'ID3 Türkçe Şarkı Adı etiketi eşleşmedi');

    console.log('6) Toplu ZIP arşivleyici doğrulanıyor...');
    const mp3Bytes = fs.readFileSync(TMP_OUT_MP3);
    const zipBuf = createZipBuffer([{ name: cleanName, data: mp3Bytes }]);
    assert(zipBuf.readUInt32LE(0) === 0x04034b50, 'ZIP imzası hatalı');
    assert(zipBuf.length > mp3Bytes.length, 'ZIP boyutu beklenenden küçük');

    safeCleanup(job);
    console.log('\n✅ TÜM DÖNÜŞÜM, KIRPMA, KAPAK GÖMME, TÜRKÇE İNDİRME VE ZIP TESTLERİ (%100) BAŞARILI!');
  } catch (err) {
    console.error('\n❌ TEST BAŞARISIZ:', err.message);
    process.exit(1);
  }
})();

function safeCleanup(job) {
  for (const p of [TMP_MP4, TMP_OUT_MP3, job && job.coverPath]) {
    if (p && fs.existsSync(p)) {
      try { fs.unlinkSync(p); } catch (_) {}
    }
  }
}
