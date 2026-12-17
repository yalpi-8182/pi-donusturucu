/**
 * Pi Stüdyo — çok kanallı video/ses kurgusunu FFmpeg filter_complex grafiğine çevirir.
 * Klipler kare hassas trim ile kesilir, üst üste binen sesler karıştırılır,
 * görüntü siyah tuval üzerine zaman ofsetiyle yerleştirilir.
 */

const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');

const studioMedia = new Map();

const FORMAT_SPECS = {
  mp4: { ext: '.mp4', mime: 'video/mp4', video: true },
  mp3: { ext: '.mp3', mime: 'audio/mpeg', video: false },
  wav: { ext: '.wav', mime: 'audio/wav', video: false },
  flac: { ext: '.flac', mime: 'audio/flac', video: false },
  m4a: { ext: '.m4a', mime: 'audio/mp4', video: false },
};

function clamp(n, min, max) {
  const x = Number(n);
  if (!Number.isFinite(x)) return min;
  return Math.min(max, Math.max(min, x));
}

function even(n, fallback) {
  let x = Math.round(Number(n));
  if (!Number.isFinite(x)) x = fallback;
  x = Math.min(3840, Math.max(160, x));
  if (x % 2) x -= 1;
  return x;
}

function probeStudio(filePath) {
  return new Promise((resolve, reject) => {
    execFile(
      'ffprobe',
      ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', filePath],
      { timeout: 30000, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout) => {
        if (err) {
          reject(new Error('Dosya okunamadı. Video veya ses dosyası olduğundan emin olun.'));
          return;
        }
        try {
          const parsed = JSON.parse(stdout || '{}');
          const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
          const videos = streams.filter(
            (s) => s.codec_type === 'video' && !(s.disposition && Number(s.disposition.attached_pic) === 1)
          );
          const audios = streams.filter((s) => s.codec_type === 'audio');
          resolve({
            duration: parseFloat(parsed.format?.duration) || 0,
            hasAudio: audios.length > 0,
            hasVideo: videos.length > 0,
            width: Number(videos[0]?.width) || 0,
            height: Number(videos[0]?.height) || 0,
          });
        } catch (_) {
          reject(new Error('Medya bilgisi çözümlenemedi.'));
        }
      }
    );
  });
}

function clipSpeed(clip) {
  return clamp(clip.speed, 0.25, 4);
}

function clipLength(clip) {
  const speed = clipSpeed(clip);
  const src = Math.max(0.05, (Number(clip.outPoint) || 0) - (Number(clip.inPoint) || 0));
  return src / speed;
}

function trackAudible(track, soloOn) {
  if (!track || track.muted) return false;
  if (soloOn && !track.solo) return false;
  return true;
}

function atempoChain(speed) {
  const filters = [];
  let s = speed;
  if (Math.abs(s - 1) < 0.015) return filters;
  while (s > 2.0001) {
    filters.push('atempo=2');
    s /= 2;
  }
  while (s < 0.4999) {
    filters.push('atempo=0.5');
    s /= 0.5;
  }
  filters.push(`atempo=${clamp(s, 0.5, 2).toFixed(4)}`);
  return filters;
}

function quoteFilter(value) {
  const escaped = String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  return `'${escaped}'`;
}

function findFont() {
  const candidates = [
    'C:/Windows/Fonts/segoeui.ttf',
    'C:/Windows/Fonts/arial.ttf',
    'C:/Windows/Fonts/calibri.ttf',
    '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
    '/Library/Fonts/Arial.ttf',
  ];
  return candidates.find((file) => fs.existsSync(file)) || null;
}

function cleanMeta(value) {
  return String(value || '')
    .replace(/[\r\n=]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
}

function normalizeEdit(body) {
  const srcTracks = Array.isArray(body.tracks) ? body.tracks.slice(0, 10) : [];
  const tracks = srcTracks.map((track, index) => {
    const type = track.type === 'video' ? 'video' : 'audio';
    const clips = (Array.isArray(track.clips) ? track.clips : []).slice(0, 24).map((clip) => ({
      mediaId: String(clip.mediaId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48),
      timelineStart: Math.max(0, Number(clip.timelineStart) || 0),
      inPoint: Math.max(0, Number(clip.inPoint) || 0),
      outPoint: Math.max(0.05, Number(clip.outPoint) || 0.05),
      speed: clipSpeed(clip),
      volume: clamp(clip.volume, 0, 300),
      pan: clamp(clip.pan, -1, 1),
      fadeIn: clamp(clip.fadeIn, 0, 20),
      fadeOut: clamp(clip.fadeOut, 0, 20),
      eqLow: clamp(clip.eqLow, -12, 12),
      eqMid: clamp(clip.eqMid, -12, 12),
      eqHigh: clamp(clip.eqHigh, -12, 12),
      highpass: clamp(clip.highpass, 0, 400),
      gate: Boolean(clip.gate),
      compressor: Boolean(clip.compressor),
      brightness: clamp(clip.brightness, -0.4, 0.4),
      contrast: clamp(clip.contrast == null ? 1 : clip.contrast, 0.3, 2),
      saturation: clamp(clip.saturation == null ? 1 : clip.saturation, 0, 3),
      warmth: clamp(clip.warmth, -1, 1),
      sharpen: Boolean(clip.sharpen),
      rotate: [0, 90, 180, 270].includes(Number(clip.rotate)) ? Number(clip.rotate) : 0,
      flipH: Boolean(clip.flipH),
      flipV: Boolean(clip.flipV),
      fit: clip.fit === 'cover' ? 'cover' : 'contain',
      text: String(clip.text || '').replace(/[%\r\n]/g, ' ').trim().slice(0, 90),
      textPlace: ['top', 'center', 'lower'].includes(clip.textPlace) ? clip.textPlace : 'lower',
      textSize: Math.round(clamp(clip.textSize == null ? 42 : clip.textSize, 14, 120)),
      audioEnabled: clip.audioEnabled !== false,
    })).filter((clip) => clip.mediaId && clip.outPoint > clip.inPoint + 0.04);

    return {
      type,
      name: String(track.name || (type === 'video' ? `V${index + 1}` : `A${index + 1}`)).slice(0, 40),
      volume: clamp(track.volume == null ? 100 : track.volume, 0, 200),
      muted: Boolean(track.muted),
      solo: Boolean(track.solo),
      clips,
    };
  });

  const clipCount = tracks.reduce((sum, track) => sum + track.clips.length, 0);
  if (clipCount === 0) {
    throw new Error('Zaman çizelgesinde dışa aktarılacak klip yok.');
  }
  if (clipCount > 48) {
    throw new Error('Tek dışa aktarmada en fazla 48 klip kullanılabilir.');
  }

  const exp = body.exportSettings || {};
  const format = FORMAT_SPECS[exp.format] ? exp.format : 'mp4';
  const loudnessRaw = exp.loudness == null || exp.loudness === 'off' ? null : Number(exp.loudness);
  const loudness = [-14, -16, -23].includes(loudnessRaw) ? loudnessRaw : null;

  let rangeIn = body.rangeIn == null ? null : Number(body.rangeIn);
  let rangeOut = body.rangeOut == null ? null : Number(body.rangeOut);
  if (!(Number.isFinite(rangeIn) && Number.isFinite(rangeOut) && rangeOut > rangeIn + 0.05)) {
    rangeIn = null;
    rangeOut = null;
  }

  const markers = (Array.isArray(body.markers) ? body.markers : []).slice(0, 40).map((marker) => ({
    time: Math.max(0, Number(marker.time) || 0),
    label: cleanMeta(marker.label || 'İşaret').slice(0, 40),
  }));

  return {
    projectName: cleanMeta(body.projectName || 'Pi Stüdyo'),
    tracks,
    rangeIn,
    rangeOut,
    markers,
    exportSettings: {
      format,
      width: even(exp.width, 1920),
      height: even(exp.height, 1080),
      fps: [24, 25, 30, 50, 60].includes(Number(exp.fps)) ? Number(exp.fps) : 30,
      crf: Math.round(clamp(exp.crf == null ? 18 : exp.crf, 14, 30)),
      audioBitrate: [96, 128, 160, 192, 256, 320].includes(Number(exp.audioBitrate))
        ? Number(exp.audioBitrate)
        : 192,
      sampleRate: Number(exp.sampleRate) === 44100 ? 44100 : 48000,
      channels: Number(exp.channels) === 1 ? 1 : 2,
      loudness,
    },
  };
}

function timelineEnd(edit) {
  let end = 0.25;
  for (const track of edit.tracks) {
    for (const clip of track.clips) {
      end = Math.max(end, clip.timelineStart + clipLength(clip));
    }
  }
  return end;
}

function buildPlan(editInput, mediaList, outputPath, options = {}) {
  const edit = editInput.tracks && editInput.exportSettings ? editInput : normalizeEdit(editInput);
  const allowText = options.allowText !== false;
  const byId = new Map(mediaList.map((item) => [item.id, item]));
  const usedIds = [];
  for (const track of edit.tracks) {
    for (const clip of track.clips) {
      if (!byId.has(clip.mediaId)) {
        throw new Error('Kliplerden biri sunucudaki medyayla eşleşmiyor. Dosyayı yeniden ekleyin.');
      }
      if (!usedIds.includes(clip.mediaId)) usedIds.push(clip.mediaId);
    }
  }

  const spec = FORMAT_SPECS[edit.exportSettings.format];
  const soloOn = edit.tracks.some((track) => track.solo);
  const videoJobs = [];
  const audioJobs = [];

  edit.tracks.forEach((track, trackIndex) => {
    if (!trackAudible(track, soloOn)) return;
    track.clips.forEach((clip, clipIndex) => {
      const media = byId.get(clip.mediaId);
      const record = { clip, media, track, trackIndex, clipIndex };
      if (spec.video && track.type === 'video' && media.hasVideo) videoJobs.push(record);
      const wantAudio = media.hasAudio && (track.type === 'audio' || clip.audioEnabled !== false);
      if (wantAudio) audioJobs.push(record);
    });
  });

  if (!spec.video && audioJobs.length === 0) {
    throw new Error('Ses çıktısı için zaman çizelgesinde duyulabilir bir ses klibi yok.');
  }
  if (spec.video && videoJobs.length === 0 && audioJobs.length === 0) {
    throw new Error('Dışa aktarılacak görüntü veya ses bulunamadı.');
  }

  videoJobs.sort((a, b) => a.clip.timelineStart - b.clip.timelineStart || a.trackIndex - b.trackIndex);
  audioJobs.sort((a, b) => a.clip.timelineStart - b.clip.timelineStart || a.trackIndex - b.trackIndex);

  const fullDur = Math.min(4 * 60 * 60, timelineEnd(edit));
  let outDur = fullDur;
  let rangeIn = edit.rangeIn;
  let rangeOut = edit.rangeOut;
  if (rangeIn != null && rangeOut > rangeIn + 0.05) {
    rangeIn = clamp(rangeIn, 0, fullDur - 0.05);
    rangeOut = clamp(rangeOut, rangeIn + 0.05, fullDur);
    outDur = rangeOut - rangeIn;
  } else {
    rangeIn = null;
    rangeOut = null;
  }

  const { width, height, fps, sampleRate, channels } = edit.exportSettings;
  const layout = channels === 1 ? 'mono' : 'stereo';
  const parts = [];
  const vNeed = new Map();
  const aNeed = new Map();

  for (const job of videoJobs) vNeed.set(job.media.id, (vNeed.get(job.media.id) || 0) + 1);
  for (const job of audioJobs) aNeed.set(job.media.id, (aNeed.get(job.media.id) || 0) + 1);

  const inputIndex = new Map(usedIds.map((id, index) => [id, index]));
  const takeVideo = new Map();
  const takeAudio = new Map();

  for (const [id, count] of vNeed) {
    const idx = inputIndex.get(id);
    if (count === 1) {
      takeVideo.set(id, [`[${idx}:v]`]);
    } else {
      const outs = Array.from({ length: count }, (_, n) => `[sv${idx}_${n}]`);
      parts.push(`[${idx}:v]split=${count}${outs.join('')}`);
      takeVideo.set(id, outs.slice());
    }
  }
  for (const [id, count] of aNeed) {
    const idx = inputIndex.get(id);
    if (count === 1) {
      takeAudio.set(id, [`[${idx}:a]`]);
    } else {
      const outs = Array.from({ length: count }, (_, n) => `[sa${idx}_${n}]`);
      parts.push(`[${idx}:a]asplit=${count}${outs.join('')}`);
      takeAudio.set(id, outs.slice());
    }
  }

  let usedText = false;
  const font = allowText ? findFont() : null;

  if (spec.video) {
    parts.push(
      `color=c=black:size=${width}x${height}:rate=${fps}:duration=${fullDur.toFixed(3)}[base]`
    );
    let base = '[base]';
    videoJobs.forEach((job, index) => {
      const src = takeVideo.get(job.media.id).shift();
      const chain = videoChain(job, width, height, fps, font);
      if (chain.usedText) usedText = true;
      const label = `[v${index}]`;
      parts.push(`${src}${chain.filters.join(',')}${label}`);
      const next = `[ov${index}]`;
      parts.push(`${base}${label}overlay=eof_action=pass:repeatlast=0${next}`);
      base = next;
    });
    if (rangeIn != null) {
      parts.push(`${base}trim=start=${rangeIn.toFixed(3)}:end=${rangeOut.toFixed(3)},setpts=PTS-STARTPTS[vout]`);
    } else {
      parts.push(`${base}null[vout]`);
    }
  }

  const audioLabels = [];
  audioJobs.forEach((job, index) => {
    const src = takeAudio.get(job.media.id).shift();
    const filters = audioChain(job, sampleRate);
    const label = `[a${index}]`;
    parts.push(`${src}${filters.join(',')}${label}`);
    audioLabels.push(label);
  });

  let audioRef = null;
  if (audioLabels.length === 1) {
    audioRef = audioLabels[0];
  } else if (audioLabels.length > 1) {
    parts.push(
      `${audioLabels.join('')}amix=inputs=${audioLabels.length}:duration=longest:dropout_transition=0:normalize=0[amix]`
    );
    audioRef = '[amix]';
  } else if (spec.video) {
    parts.push(
      `anullsrc=channel_layout=${layout}:sample_rate=${sampleRate},atrim=end=${outDur.toFixed(3)},asetpts=PTS-STARTPTS[asil]`
    );
    audioRef = '[asil]';
  }

  if (audioRef && rangeIn != null && audioLabels.length > 0) {
    parts.push(
      `${audioRef}atrim=start=${rangeIn.toFixed(3)}:end=${rangeOut.toFixed(3)},asetpts=PTS-STARTPTS[arange]`
    );
    audioRef = '[arange]';
  }

  if (audioRef && edit.exportSettings.loudness && outDur >= 3) {
    const target = edit.exportSettings.loudness;
    parts.push(`${audioRef}loudnorm=I=${target}:TP=-1.5:LRA=11[aln]`);
    audioRef = '[aln]';
  }
  if (audioRef) {
    parts.push(`${audioRef}alimiter=limit=0.97,aformat=sample_rates=${sampleRate}:channel_layouts=${layout}[aout]`);
  }

  const graph = parts.join(';');
  const args = ['-y'];
  for (const id of usedIds) args.push('-i', byId.get(id).path);
  args.push('-filter_complex', graph);
  if (spec.video) args.push('-map', '[vout]');
  if (audioRef) args.push('-map', '[aout]');
  args.push('-t', outDur.toFixed(3));

  if (spec.video) {
    args.push(
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', String(edit.exportSettings.crf),
      '-pix_fmt', 'yuv420p',
      '-r', String(fps),
      '-movflags', '+faststart'
    );
  }

  if (audioRef) {
    if (spec.ext === '.mp3') {
      args.push('-c:a', 'libmp3lame', '-b:a', `${edit.exportSettings.audioBitrate}k`);
    } else if (spec.ext === '.wav') {
      args.push('-c:a', 'pcm_s16le');
    } else if (spec.ext === '.flac') {
      args.push('-c:a', 'flac', '-compression_level', '5');
    } else {
      args.push('-c:a', 'aac', '-b:a', `${edit.exportSettings.audioBitrate}k`);
    }
    args.push('-ar', String(sampleRate), '-ac', String(channels));
  }

  const title = edit.projectName || 'Pi Stüdyo';
  args.push('-metadata', `title=${title}`, '-metadata', 'encoded_by=Pi Stüdyo');
  if (edit.markers.length) {
    const note = edit.markers
      .map((marker) => `${marker.time.toFixed(2)} ${marker.label}`)
      .join(' | ')
      .slice(0, 220);
    args.push('-metadata', `comment=${note}`);
  }
  args.push('-progress', 'pipe:1', '-nostats', outputPath);

  return {
    args,
    duration: outDur,
    contentType: spec.mime,
    ext: spec.ext,
    usedText,
    outputPath,
  };
}

function videoChain(job, width, height, fps, font) {
  const { clip } = job;
  const speed = clipSpeed(clip);
  const length = clipLength(clip);
  const filters = [
    `trim=start=${clip.inPoint.toFixed(3)}:end=${clip.outPoint.toFixed(3)}`,
    'setpts=PTS-STARTPTS',
  ];
  if (Math.abs(speed - 1) >= 0.015) filters.push(`setpts=PTS/${speed.toFixed(4)}`);
  filters.push(`fps=${fps}`);
  if (clip.rotate === 90) filters.push('transpose=1');
  if (clip.rotate === 270) filters.push('transpose=2');
  if (clip.rotate === 180) filters.push('hflip', 'vflip');
  if (clip.flipH) filters.push('hflip');
  if (clip.flipV) filters.push('vflip');

  if (clip.fit === 'cover') {
    filters.push(
      `scale=${width}:${height}:force_original_aspect_ratio=increase`,
      `crop=${width}:${height}`
    );
  } else {
    filters.push(
      `scale=${width}:${height}:force_original_aspect_ratio=decrease`,
      `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black`
    );
  }

  filters.push(
    `eq=brightness=${clip.brightness.toFixed(3)}:contrast=${clip.contrast.toFixed(3)}:saturation=${clip.saturation.toFixed(3)}`
  );
  if (Math.abs(clip.warmth) > 0.02) {
    filters.push(
      `colorbalance=rm=${(clip.warmth * 0.16).toFixed(3)}:bm=${(-clip.warmth * 0.16).toFixed(3)}`
    );
  }
  if (clip.sharpen) filters.push('unsharp=5:5:0.55:5:5:0');

  let usedText = false;
  if (font && clip.text) {
    const y = clip.textPlace === 'top' ? '46' : clip.textPlace === 'center' ? '(h-text_h)/2' : 'h-text_h-48';
    filters.push(
      `drawtext=fontfile=${quoteFilter(font)}:text=${quoteFilter(clip.text)}:fontsize=${clip.textSize}:fontcolor=white:borderw=2:bordercolor=black:box=1:boxcolor=black@0.45:boxborderw=14:x=(w-text_w)/2:y=${y}`
    );
    usedText = true;
  }

  const fadeIn = Math.min(clip.fadeIn, length / 2);
  const fadeOut = Math.min(clip.fadeOut, length / 2);
  if (fadeIn > 0.02) filters.push(`fade=t=in:st=0:d=${fadeIn.toFixed(2)}`);
  if (fadeOut > 0.02 && length > fadeOut + 0.05) {
    filters.push(`fade=t=out:st=${Math.max(0, length - fadeOut).toFixed(2)}:d=${fadeOut.toFixed(2)}`);
  }
  filters.push(`setpts=PTS+${clip.timelineStart.toFixed(3)}/TB`);
  return { filters, usedText };
}

function audioChain(job, sampleRate) {
  const { clip, track } = job;
  const speed = clipSpeed(clip);
  const length = clipLength(clip);
  const gain = clamp((clip.volume / 100) * (track.volume / 100), 0, 4);
  const filters = [
    `atrim=start=${clip.inPoint.toFixed(3)}:end=${clip.outPoint.toFixed(3)}`,
    'asetpts=PTS-STARTPTS',
    ...atempoChain(speed),
    `aformat=sample_rates=${sampleRate}:channel_layouts=stereo`,
    `volume=${gain.toFixed(3)}`,
  ];

  if (Math.abs(clip.pan) > 0.02) {
    const left = clip.pan > 0 ? 1 - clip.pan : 1;
    const right = clip.pan < 0 ? 1 + clip.pan : 1;
    filters.push(`pan=stereo|c0=${left.toFixed(3)}*c0|c1=${right.toFixed(3)}*c1`);
  }
  if (clip.highpass >= 30) filters.push(`highpass=f=${Math.round(clip.highpass)}`);
  if (Math.abs(clip.eqLow) >= 0.4) filters.push(`equalizer=f=90:t=q:w=0.8:g=${clip.eqLow.toFixed(2)}`);
  if (Math.abs(clip.eqMid) >= 0.4) filters.push(`equalizer=f=1000:t=q:w=1:g=${clip.eqMid.toFixed(2)}`);
  if (Math.abs(clip.eqHigh) >= 0.4) filters.push(`equalizer=f=8000:t=q:w=0.8:g=${clip.eqHigh.toFixed(2)}`);
  if (clip.gate) filters.push('agate=threshold=0.02:ratio=2:attack=8:release=180');
  if (clip.compressor) filters.push('acompressor=threshold=-18dB:ratio=3:attack=12:release=180:makeup=2');

  const fadeIn = Math.min(clip.fadeIn, length / 2);
  const fadeOut = Math.min(clip.fadeOut, length / 2);
  if (fadeIn > 0.02) filters.push(`afade=t=in:st=0:d=${fadeIn.toFixed(2)}`);
  if (fadeOut > 0.02 && length > fadeOut + 0.05) {
    filters.push(`afade=t=out:st=${Math.max(0, length - fadeOut).toFixed(2)}:d=${fadeOut.toFixed(2)}`);
  }

  const delay = Math.round(clip.timelineStart * 1000);
  if (delay > 8) filters.push(`adelay=${delay}|${delay}`);
  return filters;
}

function summarizeFfmpeg(log) {
  const lines = String(log || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const interesting = lines.filter((line) => /error|invalid|matches no|no such|failed|cannot/i.test(line));
  return (interesting[interesting.length - 1] || lines[lines.length - 1] || 'Dışa aktarma başarısız oldu.').slice(0, 320);
}

function runFfmpeg(args, job) {
  return new Promise((resolve, reject) => {
    const proc = spawn('ffmpeg', args, { windowsHide: true });
    job.proc = proc;
    let stderr = '';
    let stdout = '';

    proc.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
      const lines = stdout.split(/\r?\n/);
      stdout = lines.pop() || '';
      for (const line of lines) {
        if (!line.startsWith('out_time_ms=') && !line.startsWith('out_time_us=')) continue;
        const raw = parseInt(line.split('=')[1], 10);
        if (!Number.isFinite(raw) || !(job.duration > 0)) continue;
        const seconds = line.startsWith('out_time_us=') ? raw / 1_000_000 : raw / 1_000_000;
        const ratio = Math.min(1, Math.max(0, seconds / job.duration));
        const pct = Math.min(98, Math.round(8 + ratio * 90));
        if (pct > job.progress) {
          job.progress = pct;
          job.onProgress && job.onProgress();
        }
      }
    });

    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
      if (stderr.length > 8000) stderr = stderr.slice(-8000);
    });

    proc.on('error', (err) => reject(new Error(`FFmpeg çalıştırılamadı: ${err.message}`)));
    proc.on('close', (code) => {
      job.proc = null;
      if (code !== 0) reject(new Error(summarizeFfmpeg(stderr)));
      else resolve();
    });
  });
}

async function renderPlan(edit, mediaList, outputPath, job) {
  const first = buildPlan(edit, mediaList, outputPath, { allowText: true });
  job.duration = first.duration;
  job.contentType = first.contentType;
  try {
    await runFfmpeg(first.args, job);
    return first;
  } catch (err) {
    if (!first.usedText || !/drawtext|fontfile|font /i.test(err.message)) throw err;
    job.stage = 'Yazı filtresi atlandı, yeniden kodlanıyor...';
    job.onProgress && job.onProgress();
    const second = buildPlan(edit, mediaList, outputPath, { allowText: false });
    job.duration = second.duration;
    await runFfmpeg(second.args, job);
    return second;
  }
}

function publicMedia(item) {
  return {
    id: item.id,
    name: item.name,
    duration: item.duration,
    hasAudio: item.hasAudio,
    hasVideo: item.hasVideo,
    width: item.width,
    height: item.height,
    size: item.size,
  };
}

async function handleStudio(req, res, ctx) {
  const pathname = ctx.pathname || '';

  if (req.method === 'POST' && pathname === '/api/studio/ingest') {
    await ingestMedia(req, res, ctx);
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/studio/render') {
    await startRender(req, res, ctx);
    return true;
  }

  if (req.method === 'POST' && pathname.startsWith('/api/studio/cancel/')) {
    const jobId = pathname.slice('/api/studio/cancel/'.length).replace(/[^a-zA-Z0-9_-]/g, '');
    const job = ctx.jobs.get(jobId);
    if (job && job.proc) {
      try { job.proc.kill('SIGTERM'); } catch (_) {}
    }
    if (job && job.status === 'processing') {
      job.status = 'error';
      job.error = 'Dışa aktarma iptal edildi.';
      job.stage = 'İptal edildi';
      ctx.broadcastJobUpdate(jobId);
    }
    ctx.sendJson(res, 200, { ok: true });
    return true;
  }

  return false;
}

function ingestMedia(req, res, ctx) {
  const id = String(req.headers['x-pi-media-id'] || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
  if (!id) {
    ctx.sendJson(res, 400, { error: 'Medya kimliği eksik.' });
    return Promise.resolve();
  }

  let originalName = 'medya.mp4';
  try {
    originalName = decodeURIComponent(String(req.headers['x-pi-filename'] || originalName));
  } catch (_) {}

  let ext = path.extname(originalName).toLowerCase().replace(/[^a-z0-9.]/g, '');
  if (!/^\.[a-z0-9]{1,5}$/.test(ext)) ext = '.mp4';
  const dest = path.join(ctx.TEMP_DIR, `studio_${id}${ext}`);
  const previous = studioMedia.get(id);
  if (previous && previous.path !== dest) {
    try { fs.unlinkSync(previous.path); } catch (_) {}
  }

  return new Promise((resolve) => {
    const writeStream = fs.createWriteStream(dest);
    let size = 0;
    let rejected = false;
    const fail = (status, message) => {
      if (rejected || res.headersSent) return;
      rejected = true;
      try { writeStream.destroy(); } catch (_) {}
      try { fs.unlinkSync(dest); } catch (_) {}
      ctx.sendJson(res, status, { error: message });
      resolve();
    };

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 2 * 1024 * 1024 * 1024) fail(413, 'Dosya 2 GB sınırını aşıyor.');
    });
    req.on('aborted', () => {
      try { writeStream.destroy(); } catch (_) {}
      try { fs.unlinkSync(dest); } catch (_) {}
      resolve();
    });
    req.pipe(writeStream);

    writeStream.on('error', () => fail(500, 'Dosya diske yazılamadı.'));
    writeStream.on('finish', async () => {
      if (rejected) return;
      if (size <= 0) return fail(400, 'Yüklenen dosya boş.');
      try {
        const meta = await probeStudio(dest);
        if (!meta.hasAudio && !meta.hasVideo) {
          throw new Error('Bu dosyada görüntü veya ses akışı yok.');
        }
        const item = {
          id,
          path: dest,
          name: path.basename(originalName).slice(0, 180),
          createdAt: Date.now(),
          size,
          ...meta,
        };
        studioMedia.set(id, item);
        ctx.sendJson(res, 200, { ok: true, media: publicMedia(item) });
      } catch (err) {
        fail(400, err.message || 'Medya incelenemedi.');
        return;
      }
      resolve();
    });
  });
}

async function startRender(req, res, ctx) {
  if (!ctx.ffmpegCapabilities.checked) await ctx.checkFfmpeg();
  if (!ctx.ffmpegCapabilities.available) {
    ctx.sendJson(res, 503, { error: 'FFmpeg bulunamadı. Stüdyo dışa aktarması için FFmpeg gerekli.' });
    return;
  }

  let body;
  try {
    body = await ctx.readJsonBody(req, 4 * 1024 * 1024);
  } catch (err) {
    ctx.sendJson(res, 400, { error: err.message || 'Geçersiz istek.' });
    return;
  }

  let edit;
  try {
    edit = normalizeEdit(body);
  } catch (err) {
    ctx.sendJson(res, 400, { error: err.message });
    return;
  }

  const ids = [];
  for (const track of edit.tracks) {
    for (const clip of track.clips) {
      if (!ids.includes(clip.mediaId)) ids.push(clip.mediaId);
    }
  }
  const missing = ids.filter((id) => !studioMedia.has(id));
  if (missing.length) {
    ctx.sendJson(res, 409, { error: 'Bazı medya dosyaları sunucuda yok. Yeniden yükleyin.', missing });
    return;
  }

  const mediaList = ids.map((id) => studioMedia.get(id));
  let plan;
  try {
    const spec = FORMAT_SPECS[edit.exportSettings.format];
    const jobPreviewPath = path.join(ctx.TEMP_DIR, 'plan-probe.bin');
    plan = buildPlan(edit, mediaList, jobPreviewPath);
    plan.ext = spec.ext;
  } catch (err) {
    ctx.sendJson(res, 400, { error: err.message });
    return;
  }

  const jobId = require('crypto').randomBytes(9).toString('hex');
  const outputNameBase = edit.projectName || 'pi-studio';
  const outputPath = path.join(ctx.TEMP_DIR, `${jobId}_studio${plan.ext}`);
  const job = {
    id: jobId,
    kind: 'studio',
    status: 'processing',
    progress: 2,
    stage: 'Kurgu grafiği hazırlanıyor...',
    originalName: outputNameBase,
    outputName: outputNameBase + plan.ext,
    inputPath: null,
    outputPath,
    coverPath: null,
    inputSize: 0,
    outputSize: 0,
    duration: plan.duration,
    bitrate: edit.exportSettings.audioBitrate,
    sampleRate: edit.exportSettings.sampleRate,
    channels: edit.exportSettings.channels,
    contentType: plan.contentType,
    mediaIds: ids,
    createdAt: Date.now(),
    completedAt: null,
    error: null,
    proc: null,
  };
  ctx.jobs.set(jobId, job);
  ctx.sendJson(res, 200, { ok: true, jobId, job: ctx.publicJobView(job) });

  job.onProgress = () => ctx.broadcastJobUpdate(jobId);
  try {
    job.stage = 'Kodlanıyor...';
    ctx.broadcastJobUpdate(jobId);
    await renderPlan(edit, mediaList, outputPath, job);
    const stat = fs.statSync(outputPath);
    job.outputSize = stat.size;
    job.progress = 100;
    job.status = 'done';
    job.stage = 'İndirmeye hazır';
    job.completedAt = Date.now();
    ctx.broadcastJobUpdate(jobId);
  } catch (err) {
    job.status = 'error';
    job.error = err.message || 'Dışa aktarma başarısız oldu.';
    job.stage = 'Hata oluştu';
    ctx.broadcastJobUpdate(jobId);
    try { fs.unlinkSync(outputPath); } catch (_) {}
  }
}

function sweepStudioMedia(cutoff) {
  for (const [id, item] of studioMedia) {
    if (item.createdAt < cutoff) {
      try { fs.unlinkSync(item.path); } catch (_) {}
      studioMedia.delete(id);
    }
  }
}

module.exports = {
  handleStudio,
  buildPlan,
  normalizeEdit,
  renderPlan,
  sweepStudioMedia,
  probeStudio,
  FORMAT_SPECS,
};
