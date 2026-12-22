/**
 * Pi Dönüştürücü PRO STÜDYO 2.0 — İstemci Uygulama Motoru
 * 6 Profesyonel Modül:
 * 1) Ses & MP3 Mastering Stüdyosu (İnteraktif Canvas Waveform, AI Denoise, Sessizlik Kesici, Hız/Pitch, 3-Band EQ, 8D, Vokal Kısıcı)
 * 2) Video Kurgu & Reels Stüdyosu (16:9->9:16 Bulanık Arka Plan, Boyut Sıkıştırma, Renk LUT, Hız, Yazı/Logo Filigran, SRT Altyazı, HD GIF)
 * 3) Birleştirici & Video+Müzik Mikseri (YouTuber Auto-Ducking Konuşma Algılamalı Müzik Kısma + Çoklu Klip/Ses Birleştirme)
 * 4) Spektrum Video Üretici (MP3 + Kapak -> 1080p YouTube / Reels Ses Dalgası Videosu)
 * 5) Thumbnail Kare Yakalayıcı & Medya Teknik Röntgeni (Codec / Bitrate / FPS / Akış Analizi)
 * 6) Canlı Stüdyo Kaydedici (Mikrofon + 1080p Ekran Kaydı -> Tek Tıkla Stüdyoya Aktarım)
 */

(() => {
  const state = {
    activeTab: 'audio',
    autoDownload: false,
    serverFfmpegReady: false,
    supportsSavePicker: typeof window.showSaveFilePicker === 'function',

    // Sekme 1: Ses Kuyruğu & Varsayılanlar
    audioItems: [],
    globalFormat: 'mp3',
    globalBitrate: 320,
    globalPreset: 'clean',
    embedCover: true,
    normalizeAudio: false,
    removeSilence: false,

    // Sekme 2: Video Kurgu Durumu
    vidEditor: {
      file: null,
      upload: null,
      localUrl: '',
      duration: 0,
      logoUpload: null,
      srtUpload: null,
    },

    // Sekme 3: Mikser & Birleştirici
    mixer: {
      submode: 'video_audio_mix',
      videoFile: null,
      videoUpload: null,
      audioFile: null,
      audioUpload: null,
      concatVideoItems: [], // { id, file }
      concatAudioItems: [], // { id, file }
    },

    // Sekme 4: Spektrum Video
    spectrum: {
      audioFile: null,
      audioUpload: null,
      coverFile: null,
      coverUpload: null,
    },

    // Sekme 5: Thumbnail & Röntgen
    toolkit: {
      file: null,
      upload: null,
      localUrl: '',
    },

    // Ortak Tamamlanan Çıktılar Kasası
    vault: [], // { jobId, outputName, outputExt, outputMime, mediaKind, outputSize, moduleLabel }
  };

  const $ = (id) => document.getElementById(id);

  function uid() {
    return 'pi_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  }

  function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    let i = 0;
    let val = bytes;
    while (val >= 1024 && i < units.length - 1) {
      val /= 1024;
      i++;
    }
    return `${val.toFixed(i === 0 ? 0 : val >= 100 ? 0 : 1)} ${units[i]}`;
  }

  function formatTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '00:00';
    const total = Math.floor(sec);
    const hrs = Math.floor(total / 3600);
    const mins = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    if (hrs > 0) {
      return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    }
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }

  function parseTimeInput(str) {
    if (typeof str === 'number') return Math.max(0, str);
    const clean = String(str || '').trim().replace(',', '.');
    if (!clean) return 0;
    if (/^\d+(\.\d+)?$/.test(clean)) return Math.max(0, parseFloat(clean));
    const parts = clean.split(':').map((p) => parseFloat(p));
    if (parts.some((n) => Number.isNaN(n))) return 0;
    if (parts.length === 3) return Math.max(0, parts[0] * 3600 + parts[1] * 60 + parts[2]);
    if (parts.length === 2) return Math.max(0, parts[0] * 60 + parts[1]);
    return 0;
  }

  function sanitizeBaseName(name) {
    const noExt = String(name || 'pi-studyo-cikti').replace(/\.[^/.]+$/, '');
    const cleaned = noExt.replace(/[<>:"/\\|?*\x00-\x1F]/g, ' ').replace(/\s+/g, ' ').trim();
    return cleaned || 'pi-studyo-cikti';
  }

  function guessMetadataFromFilename(baseName) {
    const sepIdx = baseName.indexOf(' - ');
    if (sepIdx > 0 && sepIdx < baseName.length - 3) {
      return {
        artist: baseName.slice(0, sepIdx).trim(),
        title: baseName.slice(sepIdx + 3).trim(),
      };
    }
    return { artist: '', title: baseName };
  }

  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function showToast(message) {
    const container = $('toastContainer');
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateY(8px)';
      el.style.transition = 'all 0.2s ease';
      setTimeout(() => el.remove(), 220);
    }, 3400);
  }

  // ==========================================================================
  // TEMA, SEKME GEZGİNİ & MOTOR KONTROLÜ
  // ==========================================================================
  function switchStudioTab(tabName) {
    state.activeTab = tabName;
    document.querySelectorAll('.studio-tab').forEach((btn) => {
      const active = btn.dataset.tab === tabName;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    document.querySelectorAll('.studio-panel').forEach((panel) => {
      panel.classList.toggle('active', panel.id === `panel-${tabName}`);
    });
  }

  function initThemeAndTabs() {
    const savedTheme = localStorage.getItem('pi_theme') || 'dark';
    applyTheme(savedTheme);

    const savedAutoDl = localStorage.getItem('pi_auto_download') === '1';
    state.autoDownload = savedAutoDl;
    $('autoDownloadToggle').checked = savedAutoDl;

    $('themeToggleBtn').addEventListener('click', () => {
      const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      applyTheme(next);
      localStorage.setItem('pi_theme', next);
    });

    $('autoDownloadToggle').addEventListener('change', (e) => {
      state.autoDownload = e.target.checked;
      localStorage.setItem('pi_auto_download', state.autoDownload ? '1' : '0');
      showToast(
        state.autoDownload
          ? 'Otomatik indirme aktif: Tamamlanan her çıktı anında indirilecek.'
          : 'Otomatik indirme kapatıldı.'
      );
    });

    document.querySelectorAll('.studio-tab').forEach((btn) => {
      btn.addEventListener('click', () => switchStudioTab(btn.dataset.tab));
    });
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    const isLight = theme === 'light';
    $('iconSun').classList.toggle('hidden', isLight);
    $('iconMoon').classList.toggle('hidden', !isLight);
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', isLight ? '#F9F7FC' : '#140A26');
  }

  async function checkEngine() {
    try {
      const res = await fetch('/api/health', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        if (data && data.ffmpegAvailable) {
          state.serverFfmpegReady = true;
          $('engineBadge').classList.remove('offline');
          $('engineBadgeText').textContent = 'FFmpeg Pro Stüdyo Motoru Hazır';
          return;
        }
      }
    } catch (_) {}
    state.serverFfmpegReady = false;
    $('engineBadge').classList.add('offline');
    $('engineBadgeText').textContent = 'Sunucu Motoru Bağlanamadı';
  }

  // ==========================================================================
  // ORTAK SUNUCU YÜKLEME, CANLI SSE İLERLEME VE RAHAT İNDİRME SİSTEMİ
  // ==========================================================================
  function uploadFileToServer(file, kind = 'media', onProgress = null) {
    if (file._cachedUpload && file._cachedUpload.fileId) {
      return Promise.resolve(file._cachedUpload);
    }

    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/upload', true);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.setRequestHeader(
        'X-Pi-Meta',
        encodeURIComponent(JSON.stringify({ filename: file.name || 'medya.bin', kind }))
      );

      xhr.upload.onprogress = (ev) => {
        if (onProgress && ev.lengthComputable && ev.total > 0) {
          onProgress(Math.round((ev.loaded / ev.total) * 100));
        }
      };

      xhr.onload = () => {
        try {
          const data = JSON.parse(xhr.responseText || '{}');
          if (xhr.status >= 200 && xhr.status < 300 && data.fileId) {
            file._cachedUpload = data;
            resolve(data);
          } else {
            reject(new Error(data.error || 'Dosya sunucuya yüklenemedi.'));
          }
        } catch (_) {
          reject(new Error('Sunucudan geçersiz yanıt alındı.'));
        }
      };

      xhr.onerror = () => reject(new Error('Sunucu bağlantısı kurulamadı.'));
      xhr.send(file);
    });
  }

  async function executeServerJob(jobType, inputIds, settings, onStateUpdate) {
    const res = await fetch('/api/process', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobType, inputIds, settings }),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.jobId) {
      throw new Error(data.error || 'Stüdyo işlemi başlatılamadı.');
    }

    const jobId = data.jobId;

    return new Promise((resolve, reject) => {
      let settled = false;
      let es = null;
      let poll = null;

      const cleanup = () => {
        if (es) {
          es.close();
          es = null;
        }
        if (poll) {
          clearInterval(poll);
          poll = null;
        }
      };

      const handle = (job) => {
        if (settled || !job) return;
        if (onStateUpdate) onStateUpdate(job);

        if (job.status === 'done') {
          settled = true;
          cleanup();
          resolve(job);
        } else if (job.status === 'error') {
          settled = true;
          cleanup();
          reject(new Error(job.error || 'İşlem başarısız oldu.'));
        }
      };

      if (typeof window.EventSource === 'function') {
        es = new EventSource(`/api/progress/${encodeURIComponent(jobId)}`);
        es.onmessage = (ev) => {
          try {
            handle(JSON.parse(ev.data));
          } catch (_) {}
        };
        es.onerror = () => {
          if (es) {
            es.close();
            es = null;
          }
        };
      }

      poll = setInterval(async () => {
        if (settled) return;
        try {
          const r = await fetch(`/api/job/${encodeURIComponent(jobId)}`, { cache: 'no-store' });
          if (r.ok) {
            const d = await r.json();
            handle(d.job);
          }
        } catch (_) {}
      }, 650);
    });
  }

  function triggerJobDownload(jobId, desiredFilename, fallbackBlobUrl = '') {
    const a = document.createElement('a');
    if (jobId) {
      a.href = `/api/download/${encodeURIComponent(jobId)}?filename=${encodeURIComponent(desiredFilename)}`;
    } else if (fallbackBlobUrl) {
      a.href = fallbackBlobUrl;
    } else {
      return;
    }
    a.download = desiredFilename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  async function triggerSaveAsForJob(jobId, desiredFilename, mimeType = 'audio/mpeg', ext = '.mp3', clientBlob = null) {
    if (!state.supportsSavePicker) {
      if (clientBlob) {
        const tmpUrl = URL.createObjectURL(clientBlob);
        triggerJobDownload(jobId, desiredFilename, tmpUrl);
        setTimeout(() => URL.revokeObjectURL(tmpUrl), 12000);
      } else {
        triggerJobDownload(jobId, desiredFilename);
      }
      return;
    }
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: desiredFilename,
        types: [
          {
            description: `${ext.toUpperCase().replace('.', '')} Medya Dosyası`,
            accept: { [mimeType]: [ext] },
          },
        ],
      });

      let blob = clientBlob;
      if (!blob && jobId) {
        const r = await fetch(
          `/api/download/${encodeURIComponent(jobId)}?filename=${encodeURIComponent(desiredFilename)}`
        );
        if (!r.ok) throw new Error('Dosya indirilemedi.');
        blob = await r.blob();
      }
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      showToast(`"${handle.name}" seçtiğiniz klasöre kaydedildi!`);
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      triggerJobDownload(jobId, desiredFilename);
    }
  }

  // Tamamlanan Çıktılar Kasası (Outputs Vault)
  function registerCompletedOutput(job, moduleLabel) {
    if (!job || !job.id) return;
    if (state.vault.some((v) => v.jobId === job.id)) return;

    const entry = {
      jobId: job.id,
      outputName: job.outputName,
      outputExt: job.outputExt || '.mp3',
      outputMime: job.outputMime || 'application/octet-stream',
      mediaKind: job.mediaKind || 'audio',
      outputSize: job.outputSize || 0,
      moduleLabel,
    };
    state.vault.unshift(entry);
    renderOutputsVault();

    if (state.autoDownload) {
      triggerJobDownload(entry.jobId, entry.outputName);
      showToast(`"${entry.outputName}" otomatik indiriliyor!`);
    } else {
      showToast(`"${entry.outputName}" hazır! Tek tıkla indirebilirsiniz.`);
    }
  }

  function renderOutputsVault() {
    const count = state.vault.length;
    $('outputsVaultSection').classList.toggle('hidden', count === 0);
    $('vaultQuickBtn').classList.toggle('hidden', count === 0);
    $('vaultCountBadge').textContent = String(count);
    $('vaultZipAllBtn').classList.toggle('hidden', count < 2);

    const list = $('vaultList');
    list.innerHTML = '';

    for (const item of state.vault) {
      const card = document.createElement('div');
      card.className = 'vault-item';
      const icon = item.mediaKind === 'video' ? '🎬' : item.mediaKind === 'image' ? '🖼️' : '🎵';
      card.innerHTML = `
        <div class="vault-item-top">
          <div>
            <div class="vault-name">${icon} ${escapeHtml(item.outputName)}</div>
            <div class="meta-chips">
              <span class="meta-chip">${escapeHtml(item.moduleLabel)}</span>
              <span class="meta-chip chip-ready">${formatBytes(item.outputSize)}</span>
            </div>
          </div>
        </div>
        <div class="download-primary-group">
          <button type="button" class="btn btn-download btn-sm js-v-dl">⬇️ İndir (${escapeHtml(item.outputExt.toUpperCase())})</button>
          <button type="button" class="btn btn-ghost btn-sm js-v-save ${state.supportsSavePicker ? '' : 'hidden'}">📂 Klasör Seç</button>
        </div>
      `;
      card.querySelector('.js-v-dl').addEventListener('click', () => {
        triggerJobDownload(item.jobId, item.outputName);
      });
      card.querySelector('.js-v-save').addEventListener('click', () => {
        triggerSaveAsForJob(item.jobId, item.outputName, item.outputMime, item.outputExt);
      });
      list.appendChild(card);
    }
  }

  // Tekil modüller (Video, Mikser, Spektrum, Thumbnail) için ortak canlı ilerleme + ön izleme + indirme kutusu
  function createLiveFeedbackController(containerEl, moduleLabel) {
    return {
      setProgress(stage, pct) {
        containerEl.innerHTML = `
          <div class="progress-area">
            <div class="progress-meta">
              <span>${escapeHtml(stage || 'İşleniyor...')}</span>
              <span class="progress-pct">%${Math.round(pct || 0)}</span>
            </div>
            <div class="progress-track">
              <div class="progress-fill" style="width:${Math.min(100, Math.max(3, pct || 3))}%"></div>
            </div>
          </div>
        `;
      },
      setError(msg) {
        containerEl.innerHTML = `<div class="error-banner">⚠️ ${escapeHtml(msg)}</div>`;
      },
      setDone(job) {
        registerCompletedOutput(job, moduleLabel);
        const streamUrl = `/api/stream/${encodeURIComponent(job.id)}?t=${Date.now()}`;
        let previewHtml = '';
        if (job.mediaKind === 'video') {
          previewHtml = `<video controls playsinline class="result-video-preview" src="${streamUrl}"></video>`;
        } else if (job.mediaKind === 'image') {
          previewHtml = `<img class="result-img-preview" src="${streamUrl}" alt="Üretilen Çıktı" />`;
        } else {
          previewHtml = `<audio controls class="audio-player-el" src="${streamUrl}"></audio>`;
        }

        const extUpper = (job.outputExt || '').replace('.', '').toUpperCase();
        containerEl.innerHTML = `
          <div class="result-download-bar">
            ${previewHtml}
            <div class="download-buttons-row">
              <div class="download-primary-group">
                <button type="button" class="btn btn-download js-fb-dl">
                  ⬇️ ${escapeHtml(extUpper)} Olarak İndir (${formatBytes(job.outputSize)})
                </button>
                <button type="button" class="btn btn-ghost btn-md js-fb-save ${state.supportsSavePicker ? '' : 'hidden'}">
                  📂 Klasör Seçerek Kaydet
                </button>
              </div>
              <span class="meta-chip chip-ready">✓ ${escapeHtml(job.outputName)}</span>
            </div>
          </div>
        `;

        containerEl.querySelector('.js-fb-dl').addEventListener('click', () => {
          triggerJobDownload(job.id, job.outputName);
        });
        containerEl.querySelector('.js-fb-save').addEventListener('click', () => {
          triggerSaveAsForJob(job.id, job.outputName, job.outputMime, job.outputExt);
        });
      },
    };
  }

  // ==========================================================================
  // SEKME 1: SES DÖNÜŞTÜRÜCÜ & MASTERING STÜDYOSU (CANVAS WAVEFORM DAHİL)
  // ==========================================================================
  function inspectMediaClientQuick(item) {
    return new Promise((resolve) => {
      const isAudioOnly = item.file.type.startsWith('audio/') || /\.(mp3|wav|flac|ogg|opus|aac|m4a)$/i.test(item.file.name);
      if (isAudioOnly) {
        const aud = document.createElement('audio');
        aud.preload = 'metadata';
        const done = () => resolve();
        const t = setTimeout(done, 3500);
        aud.onloadedmetadata = () => {
          clearTimeout(t);
          if (Number.isFinite(aud.duration) && aud.duration > 0) {
            item.duration = aud.duration;
            item.trimEnd = aud.duration;
          }
          done();
        };
        aud.onerror = () => {
          clearTimeout(t);
          done();
        };
        aud.src = item.localObjectUrl;
        return;
      }

      const video = document.createElement('video');
      video.preload = 'metadata';
      video.muted = true;
      video.playsInline = true;
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      const timeout = setTimeout(finish, 4200);

      video.addEventListener('loadedmetadata', () => {
        if (Number.isFinite(video.duration) && video.duration > 0) {
          item.duration = video.duration;
          item.trimEnd = video.duration;
        }
        const seekTo = item.duration > 2 ? Math.min(1.5, item.duration * 0.15) : 0.1;
        item.coverTime = seekTo;
        try {
          video.currentTime = seekTo;
        } catch (_) {
          clearTimeout(timeout);
          finish();
        }
      });

      video.addEventListener('seeked', () => {
        try {
          if (video.videoWidth > 0 && video.videoHeight > 0) {
            const canvas = document.createElement('canvas');
            const scale = Math.min(1, 320 / video.videoWidth);
            canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
            canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
            canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
            item.thumbDataUrl = canvas.toDataURL('image/jpeg', 0.82);
          }
        } catch (_) {}
        clearTimeout(timeout);
        finish();
      });

      video.addEventListener('error', () => {
        clearTimeout(timeout);
        finish();
      });
      video.src = item.localObjectUrl;
    });
  }

  // Gerçek Ses Dalga Formu (Waveform) Çıkarıcı & İnteraktif Kırpma Çizici
  async function computeWaveformPeaks(file, barCount = 140) {
    if (file.size > 180 * 1024 * 1024) {
      return { peaks: generateFallbackPeaks(barCount, file.name), duration: 0 };
    }
    try {
      const buf = await file.arrayBuffer();
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      const ctx = new AudioCtx();
      let decoded;
      try {
        decoded = await ctx.decodeAudioData(buf);
      } finally {
        ctx.close().catch(() => {});
      }
      const ch = decoded.getChannelData(0);
      const step = Math.max(1, Math.floor(ch.length / barCount));
      const peaks = new Float32Array(barCount);
      let maxPeak = 0.01;
      for (let i = 0; i < barCount; i++) {
        let sum = 0;
        const start = i * step;
        const sampleStride = Math.max(1, Math.floor(step / 64));
        let count = 0;
        for (let j = start; j < start + step && j < ch.length; j += sampleStride) {
          const v = Math.abs(ch[j]);
          if (v > sum) sum = v;
          count++;
        }
        peaks[i] = count > 0 ? sum : 0.1;
        if (peaks[i] > maxPeak) maxPeak = peaks[i];
      }
      for (let i = 0; i < barCount; i++) {
        peaks[i] = Math.max(0.08, peaks[i] / maxPeak);
      }
      return { peaks, duration: decoded.duration };
    } catch (_) {
      return { peaks: generateFallbackPeaks(barCount, file.name), duration: 0 };
    }
  }

  function generateFallbackPeaks(barCount, seedStr) {
    const peaks = new Float32Array(barCount);
    let seed = 17;
    for (let i = 0; i < seedStr.length; i++) seed = (seed * 31 + seedStr.charCodeAt(i)) % 9973;
    for (let i = 0; i < barCount; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      peaks[i] = 0.2 + ((seed % 100) / 100) * 0.75;
    }
    return peaks;
  }

  function renderWaveformCanvas(item) {
    if (!item.dom || !item.dom.waveCanvas) return;
    const canvas = item.dom.waveCanvas;
    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    const peaks = item.wavePeaks || generateFallbackPeaks(120, item.originalName);
    const dur = Math.max(0.1, item.duration || 1);
    const startRatio = Math.max(0, Math.min(1, item.trimStart / dur));
    const endRatio = item.trimEnd > item.trimStart ? Math.max(0, Math.min(1, item.trimEnd / dur)) : 1;

    const gradActive = ctx.createLinearGradient(0, 0, w, 0);
    gradActive.addColorStop(0, '#38BDF8');
    gradActive.addColorStop(0.5, '#A855F7');
    gradActive.addColorStop(1, '#FF2E93');

    const barGap = 2;
    const barW = Math.max(2, (w - peaks.length * barGap) / peaks.length);

    // Seçili bölge arka plan vurgusu
    const sx = startRatio * w;
    const ex = endRatio * w;
    ctx.fillStyle = 'rgba(216, 27, 96, 0.12)';
    ctx.fillRect(sx, 0, Math.max(2, ex - sx), h);

    for (let i = 0; i < peaks.length; i++) {
      const ratio = i / peaks.length;
      const inRange = ratio >= startRatio && ratio <= endRatio;
      const bh = Math.max(6, peaks[i] * (h - 14));
      const x = i * (barW + barGap);
      const y = (h - bh) / 2;

      ctx.fillStyle = inRange ? gradActive : 'rgba(143, 126, 179, 0.26)';
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') ctx.roundRect(x, y, barW, bh, 2);
      else ctx.rect(x, y, barW, bh);
      ctx.fill();
    }

    // Başlangıç & Bitiş Tutamaç Çizgileri
    ctx.fillStyle = '#38BDF8';
    ctx.fillRect(Math.max(0, sx - 1.5), 0, 3, h);
    ctx.fillStyle = '#FF2E93';
    ctx.fillRect(Math.min(w - 3, ex - 1.5), 0, 3, h);
  }

  function bindWaveformInteraction(item) {
    const canvas = item.dom.waveCanvas;
    let dragging = null; // 'start' | 'end'

    const posToSec = (clientX) => {
      const rect = canvas.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      return ratio * Math.max(0.1, item.duration || 0);
    };

    const updateHandle = (clientX) => {
      if (!item.duration || item.duration <= 0) return;
      const sec = posToSec(clientX);
      const endCur = item.trimEnd > 0 ? item.trimEnd : item.duration;
      if (!dragging) {
        const distStart = Math.abs(sec - item.trimStart);
        const distEnd = Math.abs(sec - endCur);
        dragging = distStart <= distEnd ? 'start' : 'end';
      }
      if (dragging === 'start') {
        item.trimStart = Math.max(0, Math.min(sec, endCur - 0.3));
      } else {
        item.trimEnd = Math.min(item.duration, Math.max(sec, item.trimStart + 0.3));
      }
      syncAudioCardStudioInputs(item);
      updateAudioCardMetaUI(item);
      renderWaveformCanvas(item);
    };

    canvas.addEventListener('pointerdown', (e) => {
      dragging = null;
      canvas.setPointerCapture(e.pointerId);
      updateHandle(e.clientX);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      updateHandle(e.clientX);
    });
    canvas.addEventListener('pointerup', () => {
      dragging = null;
    });
  }

  async function addFilesToAudioStudio(fileList) {
    const incoming = Array.from(fileList || []);
    if (incoming.length === 0) return;

    const valid = incoming.filter((f) => {
      const ext = (f.name.split('.').pop() || '').toLowerCase();
      return (
        f.type.startsWith('video/') ||
        f.type.startsWith('audio/') ||
        ['mp4', 'mkv', 'mov', 'webm', 'avi', 'm4v', '3gp', 'mp3', 'wav', 'flac', 'm4a', 'aac', 'ogg', 'opus'].includes(ext)
      );
    });

    if (valid.length === 0) {
      showToast('Lütfen geçerli bir video veya ses dosyası seçin.');
      return;
    }

    const added = [];
    for (const file of valid) {
      const baseName = sanitizeBaseName(file.name);
      const guessed = guessMetadataFromFilename(baseName);
      const item = {
        id: uid(),
        file,
        originalName: file.name,
        outputBaseName: baseName,
        inputSize: file.size,
        outputSize: 0,
        duration: 0,
        format: state.globalFormat,
        bitrate: state.globalBitrate,
        preset: state.globalPreset,
        denoise: 'off',
        removeSilence: state.removeSilence,
        speed: 1.0,
        pitch: 0,
        eqBass: 0,
        eqMid: 0,
        eqTreble: 0,
        sampleRate: 44100,
        channels: 2,
        trimStart: 0,
        trimEnd: 0,
        volume: 100,
        normalize: state.normalizeAudio,
        fadeIn: 0,
        fadeOut: 0,
        title: guessed.title,
        artist: guessed.artist,
        album: '',
        embedCover: state.embedCover,
        coverTime: 1.0,
        customCoverFile: null,
        thumbDataUrl: '',
        wavePeaks: null,
        localObjectUrl: URL.createObjectURL(file),
        status: 'idle',
        progress: 0,
        stage: 'Hazır',
        error: null,
        job: null,
        studioOpen: false,
        dom: null,
      };
      state.audioItems.push(item);
      added.push(item);
      $('audioFileList').appendChild(createAudioCardElement(item));
    }

    syncAudioQueueUI();

    for (const item of added) {
      inspectMediaClientQuick(item).then(() => {
        updateAudioCardThumb(item);
        updateAudioCardMetaUI(item);
        syncAudioCardStudioInputs(item);
      });
    }
  }

  function createAudioCardElement(item) {
    const card = document.createElement('article');
    card.className = 'file-card';

    card.innerHTML = `
      <div class="file-card-top">
        <div class="thumb-box">
          <span class="thumb-fallback">🎵</span>
          <img class="thumb-img hidden" alt="Kapak" />
          <span class="duration-chip hidden">00:00</span>
        </div>

        <div class="file-info">
          <div class="filename-input-wrap" title="Çıktı dosya adını düzenleyin">
            <input type="text" class="filename-input" aria-label="Çıktı dosya adı" />
            <span class="ext-badge js-ext-badge">.${escapeHtml(item.format)}</span>
          </div>
          <div class="meta-chips"></div>
        </div>

        <div class="card-right-actions">
          <button type="button" class="btn btn-ghost btn-sm js-studio-btn">
            ✂️ Dalga, Efekt &amp; Mastering
          </button>
          <button type="button" class="btn btn-primary btn-sm js-convert-btn">
            Dönüştür
          </button>
          <button type="button" class="btn btn-subtle btn-sm js-remove-btn" title="Kaldır">✕</button>
        </div>
      </div>

      <!-- Gelişmiş Ses Mastering & Dalga Formu Çekmecesi -->
      <div class="studio-drawer hidden js-studio-drawer">
        <div class="studio-box" style="display:flex;flex-direction:column;gap:10px;">
          <h4 class="studio-title">
            <span>🌊 Ses Dalgası Kırpıcı &amp; Ön İzleme</span>
            <button type="button" class="btn btn-ghost btn-sm js-grab-cover-btn" style="padding:3px 8px;font-size:0.72rem;">
              📸 Bu Kareyi Kapak Yap
            </button>
          </h4>

          <div class="waveform-box">
            <canvas class="waveform-canvas js-wave-canvas" width="540" height="78"></canvas>
            <div class="waveform-hint">
              <span>Sol çizgi (Mavi): Başlangıç</span>
              <span>Fareyle sürükleyerek kırpın</span>
              <span>Sağ çizgi (Pembe): Bitiş</span>
            </div>
          </div>

          <video class="preview-video js-preview-media" controls preload="metadata" style="max-height:155px;border-radius:10px;background:#07030F;"></video>

          <div class="three-col-fields">
            <div class="field-group">
              <label>Başlangıç (dk:sn)</label>
              <div class="inline-row">
                <input type="text" class="studio-input js-trim-start" value="00:00" />
                <button type="button" class="btn btn-ghost btn-sm js-set-start" title="Şu anki konumu başlangıç yap">📍</button>
              </div>
            </div>
            <div class="field-group">
              <label>Bitiş (dk:sn)</label>
              <div class="inline-row">
                <input type="text" class="studio-input js-trim-end" value="00:00" />
                <button type="button" class="btn btn-ghost btn-sm js-set-end" title="Şu anki konumu bitiş yap">🏁</button>
              </div>
            </div>
            <div class="field-group">
              <label>Kırpma</label>
              <button type="button" class="btn btn-subtle btn-sm js-reset-trim" style="width:100%;">Sıfırla</button>
            </div>
          </div>

          <div class="two-col-fields">
            <div class="field-group">
              <label>Şarkı / Kayıt Adı (ID3)</label>
              <input type="text" class="studio-input js-tag-title" />
            </div>
            <div class="field-group">
              <label>Sanatçı / Kanal</label>
              <input type="text" class="studio-input js-tag-artist" />
            </div>
          </div>
        </div>

        <div class="studio-box" style="display:flex;flex-direction:column;gap:9px;">
          <h4 class="studio-title">🎛️ AI Gürültü Silme, Pitch, 3-Band EQ &amp; Efekt</h4>

          <div class="two-col-fields">
            <div class="field-group">
              <label>Stüdyo Efekti</label>
              <select class="studio-select js-preset-sel">
                <option value="clean">✨ Orijinal Temiz</option>
                <option value="podcast">🎙️ Podcast &amp; Seslendirme</option>
                <option value="bass_boost">🔊 Bas Güçlendirici</option>
                <option value="slowed_reverb">🌙 Slowed + Reverb</option>
                <option value="nightcore">⚡ Nightcore</option>
                <option value="surround_8d">🎧 8D Surround</option>
                <option value="vocal_cut">🎤 Vokal Kısıcı (Karaoke)</option>
                <option value="lofi">📻 Lo-Fi Radyo</option>
              </select>
            </div>
            <div class="field-group">
              <label>AI Dip Gürültü Temizleme (Denoise)</label>
              <select class="studio-select js-denoise-sel">
                <option value="off" selected>Kapalı</option>
                <option value="light">Hafif Temizlik (-10 dB)</option>
                <option value="medium">Orta Stüdyo Temizlik (-18 dB)</option>
                <option value="strong">Güçlü Gürültü Silme (-28 dB)</option>
              </select>
            </div>
          </div>

          <div class="three-col-fields">
            <div class="field-group">
              <label>Ses Gücü: <span class="js-vol-lbl">%100</span></label>
              <input type="range" min="30" max="300" step="5" value="100" class="js-vol-rng" />
            </div>
            <div class="field-group">
              <label>Hız: <span class="js-spd-lbl">1.00x</span></label>
              <input type="range" min="0.5" max="2.0" step="0.05" value="1" class="js-spd-rng" />
            </div>
            <div class="field-group">
              <label>Ton (Pitch): <span class="js-pit-lbl">0 st</span></label>
              <input type="range" min="-12" max="12" step="1" value="0" class="js-pit-rng" />
            </div>
          </div>

          <div class="three-col-fields">
            <div class="field-group">
              <label>EQ Bas: <span class="js-bas-lbl">0 dB</span></label>
              <input type="range" min="-12" max="12" step="1" value="0" class="js-bas-rng" />
            </div>
            <div class="field-group">
              <label>EQ Mid: <span class="js-mid-lbl">0 dB</span></label>
              <input type="range" min="-12" max="12" step="1" value="0" class="js-mid-rng" />
            </div>
            <div class="field-group">
              <label>EQ Tiz: <span class="js-trb-lbl">0 dB</span></label>
              <input type="range" min="-12" max="12" step="1" value="0" class="js-trb-rng" />
            </div>
          </div>

          <div class="three-col-fields">
            <div class="field-group">
              <label>Fade In (Giriş)</label>
              <select class="studio-select js-fade-in">
                <option value="0">Kapalı</option>
                <option value="1">1 sn</option>
                <option value="2">2 sn</option>
                <option value="4">4 sn</option>
              </select>
            </div>
            <div class="field-group">
              <label>Fade Out (Çıkış)</label>
              <select class="studio-select js-fade-out">
                <option value="0">Kapalı</option>
                <option value="1">1 sn</option>
                <option value="2">2 sn</option>
                <option value="4">4 sn</option>
              </select>
            </div>
            <div class="field-group">
              <label>Özel Kapak Görseli</label>
              <input type="file" accept="image/*" class="js-cover-inp" hidden />
              <button type="button" class="btn btn-ghost btn-sm js-cover-btn" style="width:100%;">🖼️ Kapak Seç</button>
            </div>
          </div>
        </div>
      </div>

      <div class="progress-area hidden js-progress-area">
        <div class="progress-meta">
          <span class="js-progress-stage">Hazırlanıyor...</span>
          <span class="progress-pct js-progress-pct">%0</span>
        </div>
        <div class="progress-track"><div class="progress-fill js-progress-fill"></div></div>
      </div>

      <div class="error-banner hidden js-error-banner"></div>

      <div class="result-download-bar hidden js-result-bar">
        <audio controls preload="metadata" class="audio-player-el js-audio-player"></audio>
        <div class="download-buttons-row">
          <div class="download-primary-group">
            <button type="button" class="btn btn-download js-dl-btn">⬇️ İndir</button>
            <button type="button" class="btn btn-ghost btn-md js-save-btn ${state.supportsSavePicker ? '' : 'hidden'}">
              📂 Klasör Seçerek Kaydet
            </button>
          </div>
          <button type="button" class="btn btn-ghost btn-sm js-reconvert-btn">🔄 Yeniden İşle</button>
        </div>
      </div>
    `;

    const dom = {
      card,
      thumbImg: card.querySelector('.thumb-img'),
      thumbFallback: card.querySelector('.thumb-fallback'),
      durationChip: card.querySelector('.duration-chip'),
      filenameInput: card.querySelector('.filename-input'),
      extBadge: card.querySelector('.js-ext-badge'),
      metaChips: card.querySelector('.meta-chips'),
      studioBtn: card.querySelector('.js-studio-btn'),
      convertBtn: card.querySelector('.js-convert-btn'),
      removeBtn: card.querySelector('.js-remove-btn'),
      studioDrawer: card.querySelector('.js-studio-drawer'),
      waveCanvas: card.querySelector('.js-wave-canvas'),
      previewMedia: card.querySelector('.js-preview-media'),
      grabCoverBtn: card.querySelector('.js-grab-cover-btn'),
      trimStartInput: card.querySelector('.js-trim-start'),
      trimEndInput: card.querySelector('.js-trim-end'),
      setStartBtn: card.querySelector('.js-set-start'),
      setEndBtn: card.querySelector('.js-set-end'),
      resetTrimBtn: card.querySelector('.js-reset-trim'),
      tagTitle: card.querySelector('.js-tag-title'),
      tagArtist: card.querySelector('.js-tag-artist'),
      presetSel: card.querySelector('.js-preset-sel'),
      denoiseSel: card.querySelector('.js-denoise-sel'),
      volRng: card.querySelector('.js-vol-rng'),
      volLbl: card.querySelector('.js-vol-lbl'),
      spdRng: card.querySelector('.js-spd-rng'),
      spdLbl: card.querySelector('.js-spd-lbl'),
      pitRng: card.querySelector('.js-pit-rng'),
      pitLbl: card.querySelector('.js-pit-lbl'),
      basRng: card.querySelector('.js-bas-rng'),
      basLbl: card.querySelector('.js-bas-lbl'),
      midRng: card.querySelector('.js-mid-rng'),
      midLbl: card.querySelector('.js-mid-lbl'),
      trbRng: card.querySelector('.js-trb-rng'),
      trbLbl: card.querySelector('.js-trb-lbl'),
      fadeInSel: card.querySelector('.js-fade-in'),
      fadeOutSel: card.querySelector('.js-fade-out'),
      coverInp: card.querySelector('.js-cover-inp'),
      coverBtn: card.querySelector('.js-cover-btn'),
      progressArea: card.querySelector('.js-progress-area'),
      progressStage: card.querySelector('.js-progress-stage'),
      progressPct: card.querySelector('.js-progress-pct'),
      progressFill: card.querySelector('.js-progress-fill'),
      errorBanner: card.querySelector('.js-error-banner'),
      resultBar: card.querySelector('.js-result-bar'),
      audioPlayer: card.querySelector('.js-audio-player'),
      dlBtn: card.querySelector('.js-dl-btn'),
      saveBtn: card.querySelector('.js-save-btn'),
      reconvertBtn: card.querySelector('.js-reconvert-btn'),
    };
    item.dom = dom;

    dom.filenameInput.value = item.outputBaseName;
    dom.tagTitle.value = item.title;
    dom.tagArtist.value = item.artist;
    dom.presetSel.value = item.preset;
    updateAudioCardMetaUI(item);
    bindWaveformInteraction(item);

    dom.filenameInput.addEventListener('input', () => {
      item.outputBaseName = sanitizeBaseName(dom.filenameInput.value);
    });
    dom.filenameInput.addEventListener('blur', () => {
      dom.filenameInput.value = item.outputBaseName;
    });

    dom.studioBtn.addEventListener('click', async () => {
      item.studioOpen = !item.studioOpen;
      dom.studioDrawer.classList.toggle('hidden', !item.studioOpen);
      if (item.studioOpen) {
        if (!dom.previewMedia.src) dom.previewMedia.src = item.localObjectUrl;
        if (!item.wavePeaks) {
          const res = await computeWaveformPeaks(item.file, 130);
          item.wavePeaks = res.peaks;
          if (!item.duration && res.duration > 0) {
            item.duration = res.duration;
            item.trimEnd = res.duration;
            syncAudioCardStudioInputs(item);
          }
        }
        renderWaveformCanvas(item);
      }
    });

    dom.grabCoverBtn.addEventListener('click', () => {
      const v = dom.previewMedia;
      if (!v || !v.videoWidth) {
        showToast('Bu dosyada video karesi yok; "Kapak Seç" ile görsel yükleyebilirsiniz.');
        return;
      }
      item.coverTime = v.currentTime;
      item.customCoverFile = null;
      const c = document.createElement('canvas');
      const sc = Math.min(1, 360 / v.videoWidth);
      c.width = Math.max(1, Math.round(v.videoWidth * sc));
      c.height = Math.max(1, Math.round(v.videoHeight * sc));
      c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
      item.thumbDataUrl = c.toDataURL('image/jpeg', 0.85);
      updateAudioCardThumb(item);
      showToast(`Kapak karesi ${formatTime(v.currentTime)} saniyesine ayarlandı.`);
    });

    dom.setStartBtn.addEventListener('click', () => {
      const cur = dom.previewMedia.currentTime || 0;
      const endLim = item.trimEnd > 0 ? item.trimEnd : item.duration || cur + 1;
      item.trimStart = Math.max(0, Math.min(cur, endLim - 0.3));
      syncAudioCardStudioInputs(item);
      updateAudioCardMetaUI(item);
      renderWaveformCanvas(item);
    });

    dom.setEndBtn.addEventListener('click', () => {
      const cur = dom.previewMedia.currentTime || item.duration || 0;
      if (cur > item.trimStart + 0.3) {
        item.trimEnd = cur;
        syncAudioCardStudioInputs(item);
        updateAudioCardMetaUI(item);
        renderWaveformCanvas(item);
      }
    });

    dom.trimStartInput.addEventListener('change', () => {
      const p = parseTimeInput(dom.trimStartInput.value);
      const endLim = item.trimEnd > 0 ? item.trimEnd : item.duration;
      item.trimStart = endLim > 0 ? Math.min(p, Math.max(0, endLim - 0.3)) : p;
      syncAudioCardStudioInputs(item);
      updateAudioCardMetaUI(item);
      renderWaveformCanvas(item);
    });

    dom.trimEndInput.addEventListener('change', () => {
      const p = parseTimeInput(dom.trimEndInput.value);
      const maxD = item.duration > 0 ? item.duration : p;
      item.trimEnd = Math.max(item.trimStart + 0.3, Math.min(p || maxD, maxD));
      syncAudioCardStudioInputs(item);
      updateAudioCardMetaUI(item);
      renderWaveformCanvas(item);
    });

    dom.resetTrimBtn.addEventListener('click', () => {
      item.trimStart = 0;
      item.trimEnd = item.duration || 0;
      syncAudioCardStudioInputs(item);
      updateAudioCardMetaUI(item);
      renderWaveformCanvas(item);
    });

    dom.tagTitle.addEventListener('input', () => (item.title = dom.tagTitle.value));
    dom.tagArtist.addEventListener('input', () => (item.artist = dom.tagArtist.value));
    dom.presetSel.addEventListener('change', () => {
      item.preset = dom.presetSel.value;
      updateAudioCardMetaUI(item);
    });
    dom.denoiseSel.addEventListener('change', () => {
      item.denoise = dom.denoiseSel.value;
      updateAudioCardMetaUI(item);
    });

    dom.volRng.addEventListener('input', () => {
      item.volume = Number(dom.volRng.value);
      dom.volLbl.textContent = `%${item.volume}`;
      updateAudioCardMetaUI(item);
    });
    dom.spdRng.addEventListener('input', () => {
      item.speed = Number(dom.spdRng.value);
      dom.spdLbl.textContent = `${item.speed.toFixed(2)}x`;
      updateAudioCardMetaUI(item);
    });
    dom.pitRng.addEventListener('input', () => {
      item.pitch = Number(dom.pitRng.value);
      dom.pitLbl.textContent = `${item.pitch > 0 ? '+' : ''}${item.pitch} st`;
      updateAudioCardMetaUI(item);
    });
    dom.basRng.addEventListener('input', () => {
      item.eqBass = Number(dom.basRng.value);
      dom.basLbl.textContent = `${item.eqBass > 0 ? '+' : ''}${item.eqBass} dB`;
    });
    dom.midRng.addEventListener('input', () => {
      item.eqMid = Number(dom.midRng.value);
      dom.midLbl.textContent = `${item.eqMid > 0 ? '+' : ''}${item.eqMid} dB`;
    });
    dom.trbRng.addEventListener('input', () => {
      item.eqTreble = Number(dom.trbRng.value);
      dom.trbLbl.textContent = `${item.eqTreble > 0 ? '+' : ''}${item.eqTreble} dB`;
    });
    dom.fadeInSel.addEventListener('change', () => (item.fadeIn = Number(dom.fadeInSel.value)));
    dom.fadeOutSel.addEventListener('change', () => (item.fadeOut = Number(dom.fadeOutSel.value)));

    dom.coverBtn.addEventListener('click', () => dom.coverInp.click());
    dom.coverInp.addEventListener('change', () => {
      const f = dom.coverInp.files && dom.coverInp.files[0];
      if (!f) return;
      item.customCoverFile = f;
      const r = new FileReader();
      r.onload = () => {
        item.thumbDataUrl = String(r.result || '');
        updateAudioCardThumb(item);
        showToast('Özel kapak görseli eklendi.');
      };
      r.readAsDataURL(f);
    });

    dom.convertBtn.addEventListener('click', () => processAudioItem(item));
    dom.reconvertBtn.addEventListener('click', () => {
      dom.audioPlayer.pause();
      processAudioItem(item);
    });

    dom.dlBtn.addEventListener('click', () => {
      if (!item.job) return;
      const fn = `${sanitizeBaseName(dom.filenameInput.value)}.${item.format}`;
      triggerJobDownload(item.job.id, fn);
    });

    dom.saveBtn.addEventListener('click', () => {
      if (!item.job) return;
      const fn = `${sanitizeBaseName(dom.filenameInput.value)}.${item.format}`;
      triggerSaveAsForJob(item.job.id, fn, item.job.outputMime, item.job.outputExt);
    });

    dom.removeBtn.addEventListener('click', () => {
      const idx = state.audioItems.findIndex((x) => x.id === item.id);
      if (idx !== -1) state.audioItems.splice(idx, 1);
      if (item.localObjectUrl) URL.revokeObjectURL(item.localObjectUrl);
      card.remove();
      syncAudioQueueUI();
    });

    return card;
  }

  function syncAudioCardStudioInputs(item) {
    if (!item.dom) return;
    item.dom.trimStartInput.value = formatTime(item.trimStart);
    item.dom.trimEndInput.value = formatTime(item.trimEnd || item.duration || 0);
    item.dom.presetSel.value = item.preset;
  }

  function updateAudioCardThumb(item) {
    if (!item.dom) return;
    if (item.thumbDataUrl) {
      item.dom.thumbImg.src = item.thumbDataUrl;
      item.dom.thumbImg.classList.remove('hidden');
      item.dom.thumbFallback.classList.add('hidden');
    }
    if (item.duration > 0) {
      item.dom.durationChip.textContent = formatTime(item.duration);
      item.dom.durationChip.classList.remove('hidden');
    }
  }

  const PRESET_NAMES = {
    clean: 'Temiz',
    podcast: '🎙️ Podcast',
    bass_boost: '🔊 Bass Boost',
    slowed_reverb: '🌙 Slowed+Reverb',
    nightcore: '⚡ Nightcore',
    surround_8d: '🎧 8D Ses',
    vocal_cut: '🎤 Vokal Kısıcı',
    lofi: '📻 Lo-Fi',
  };

  function updateAudioCardMetaUI(item) {
    if (!item.dom) return;
    item.dom.extBadge.textContent = `.${item.format}`;
    const chips = [];
    chips.push(`<span class="meta-chip">📦 ${formatBytes(item.inputSize)}</span>`);
    const fmtLabel =
      item.format === 'wav' || item.format === 'flac'
        ? `${item.format.toUpperCase()} Kayıpsız`
        : `${item.format.toUpperCase()} • ${item.bitrate}k`;
    chips.push(`<span class="meta-chip">🎧 ${fmtLabel}</span>`);

    if (item.preset !== 'clean') {
      chips.push(`<span class="meta-chip">${PRESET_NAMES[item.preset] || item.preset}</span>`);
    }
    if (item.denoise !== 'off') {
      chips.push(`<span class="meta-chip">🛡️ AI Gürültü Sil</span>`);
    }
    if (item.normalize) {
      chips.push(`<span class="meta-chip">🔊 LUFS</span>`);
    }
    if (item.removeSilence) {
      chips.push(`<span class="meta-chip">✂️ Sessizlik Kes</span>`);
    }
    if (item.trimStart > 0.2 || (item.duration > 0 && item.trimEnd > 0 && item.trimEnd < item.duration - 0.4)) {
      chips.push(`<span class="meta-chip">✂️ ${formatTime(item.trimStart)}–${formatTime(item.trimEnd)}</span>`);
    }
    if (item.pitch !== 0) {
      chips.push(`<span class="meta-chip">🎼 ${item.pitch > 0 ? '+' : ''}${item.pitch} st</span>`);
    }
    if (Math.abs(item.speed - 1) >= 0.02) {
      chips.push(`<span class="meta-chip">⏩ ${item.speed.toFixed(2)}x</span>`);
    }
    if (item.status === 'done' && item.outputSize > 0) {
      chips.push(`<span class="meta-chip chip-ready">✓ Hazır (${formatBytes(item.outputSize)})</span>`);
    }
    item.dom.metaChips.innerHTML = chips.join('');
  }

  function updateAudioCardStatusUI(item) {
    if (!item.dom) return;
    const d = item.dom;
    d.card.classList.toggle('status-done', item.status === 'done');
    const busy = item.status === 'converting';

    d.progressArea.classList.toggle('hidden', !busy);
    if (busy) {
      d.progressStage.textContent = item.stage;
      d.progressPct.textContent = `%${Math.round(item.progress)}`;
      d.progressFill.style.width = `${Math.min(100, Math.max(3, item.progress))}%`;
    }

    d.convertBtn.classList.toggle('hidden', item.status === 'done');
    d.convertBtn.disabled = busy;
    d.convertBtn.textContent = busy ? 'İşleniyor...' : `${item.format.toUpperCase()}'e Çevir`;

    if (item.status === 'error' && item.error) {
      d.errorBanner.textContent = `⚠️ ${item.error}`;
      d.errorBanner.classList.remove('hidden');
    } else {
      d.errorBanner.classList.add('hidden');
    }

    if (item.status === 'done' && item.job) {
      d.resultBar.classList.remove('hidden');
      d.dlBtn.textContent = `⬇️ ${item.format.toUpperCase()} Olarak İndir (${formatBytes(item.outputSize)})`;
      const streamUrl = `/api/stream/${encodeURIComponent(item.job.id)}?t=${item.job.completedAt || 1}`;
      if (d.audioPlayer.getAttribute('data-src') !== streamUrl) {
        d.audioPlayer.setAttribute('data-src', streamUrl);
        d.audioPlayer.src = streamUrl;
      }
    } else {
      d.resultBar.classList.add('hidden');
    }

    updateAudioCardMetaUI(item);
    syncAudioQueueUI();
  }

  function syncAudioQueueUI() {
    const total = state.audioItems.length;
    const done = state.audioItems.filter((x) => x.status === 'done').length;
    const busy = state.audioItems.filter((x) => x.status === 'converting').length;
    const pending = state.audioItems.filter((x) => x.status === 'idle' || x.status === 'error').length;

    $('audioQueueHeader').classList.toggle('hidden', total === 0);
    $('audioDropZone').classList.toggle('compact', total > 0);
    $('audioQueueCount').textContent = `${total} Dosya`;
    $('audioQueueStatus').textContent =
      busy > 0 ? `${busy} dosya işleniyor...` : done === total && total > 0 ? 'Tüm dosyalar indirmeye hazır!' : `${done} hazır, ${pending} bekliyor`;

    $('audioConvertAllBtn').disabled = busy > 0 || pending === 0;
    $('audioConvertAllText').textContent = pending > 1 ? `Tümünü İşle & Dönüştür (${pending})` : 'İşle & Dönüştür';
    $('audioDownloadZipBtn').classList.toggle('hidden', done < 2);
  }

  async function processAudioItem(item) {
    if (item.status === 'converting') return;
    item.status = 'converting';
    item.progress = 2;
    item.error = null;
    item.stage = 'Dosya stüdyoya aktarılıyor...';
    updateAudioCardStatusUI(item);

    try {
      const up = await uploadFileToServer(item.file, 'media', (pct) => {
        item.progress = Math.max(2, Math.round(pct * 0.14));
        updateAudioCardStatusUI(item);
      });

      let coverFileId = '';
      if (item.customCoverFile) {
        const covUp = await uploadFileToServer(item.customCoverFile, 'image');
        coverFileId = covUp.fileId;
      }

      const outName = `${sanitizeBaseName(item.dom ? item.dom.filenameInput.value : item.outputBaseName)}.${item.format}`;
      const job = await executeServerJob(
        'audio_master',
        [up.fileId],
        {
          outputName: outName,
          format: item.format,
          bitrate: item.bitrate,
          sampleRate: item.sampleRate,
          channels: item.channels,
          preset: item.preset,
          denoise: item.denoise,
          removeSilence: item.removeSilence,
          speed: item.speed,
          pitch: item.pitch,
          eqBass: item.eqBass,
          eqMid: item.eqMid,
          eqTreble: item.eqTreble,
          trimStart: item.trimStart,
          trimEnd: item.duration > 0 && item.trimEnd > 0 && item.trimEnd < item.duration - 0.15 ? item.trimEnd : 0,
          volume: item.volume,
          normalize: item.normalize,
          fadeIn: item.fadeIn,
          fadeOut: item.fadeOut,
          title: item.title,
          artist: item.artist,
          embedCover: item.embedCover,
          coverTime: item.coverTime,
          coverFileId,
        },
        (liveJob) => {
          item.progress = Math.max(item.progress, liveJob.progress || 15);
          item.stage = liveJob.stage || 'Mastering yapılıyor...';
          updateAudioCardStatusUI(item);
        }
      );

      item.job = job;
      item.outputSize = job.outputSize || 0;
      item.status = 'done';
      item.progress = 100;
      updateAudioCardStatusUI(item);
      registerCompletedOutput(job, 'Ses Stüdyosu');
    } catch (err) {
      item.status = 'error';
      item.error = err.message || 'Ses işleme başarısız.';
      updateAudioCardStatusUI(item);
    }
  }

  function initAudioStudioBindings() {
    $('audioGlobalFormat').addEventListener('change', (e) => {
      state.globalFormat = e.target.value;
      const lossless = state.globalFormat === 'wav' || state.globalFormat === 'flac';
      $('audioBitrateGroup').style.opacity = lossless ? '0.45' : '1';
      document.querySelectorAll('#audioBitrateGroup .seg-btn').forEach((b) => {
        b.disabled = lossless;
      });
      for (const item of state.audioItems) {
        if (item.status === 'idle' || item.status === 'error') {
          item.format = state.globalFormat;
          updateAudioCardStatusUI(item);
        }
      }
    });

    document.querySelectorAll('#audioBitrateGroup .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const kbps = Number(btn.dataset.bitrate) || 320;
        state.globalBitrate = kbps;
        document.querySelectorAll('#audioBitrateGroup .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
        for (const item of state.audioItems) {
          if (item.status === 'idle' || item.status === 'error') {
            item.bitrate = kbps;
            updateAudioCardMetaUI(item);
          }
        }
      });
    });

    document.querySelectorAll('#audioGlobalPresets .preset-pill').forEach((pill) => {
      pill.addEventListener('click', () => {
        state.globalPreset = pill.dataset.preset;
        document.querySelectorAll('#audioGlobalPresets .preset-pill').forEach((p) => p.classList.toggle('active', p === pill));
        for (const item of state.audioItems) {
          if (item.status === 'idle' || item.status === 'error') {
            item.preset = state.globalPreset;
            syncAudioCardStudioInputs(item);
            updateAudioCardMetaUI(item);
          }
        }
      });
    });

    $('globalCoverCheck').addEventListener('change', (e) => {
      state.embedCover = e.target.checked;
      state.audioItems.forEach((i) => {
        if (i.status === 'idle' || i.status === 'error') i.embedCover = state.embedCover;
      });
    });
    $('globalNormalizeCheck').addEventListener('change', (e) => {
      state.normalizeAudio = e.target.checked;
      state.audioItems.forEach((i) => {
        if (i.status === 'idle' || i.status === 'error') {
          i.normalize = state.normalizeAudio;
          updateAudioCardMetaUI(i);
        }
      });
    });
    $('globalSilenceCheck').addEventListener('change', (e) => {
      state.removeSilence = e.target.checked;
      state.audioItems.forEach((i) => {
        if (i.status === 'idle' || i.status === 'error') {
          i.removeSilence = state.removeSilence;
          updateAudioCardMetaUI(i);
        }
      });
    });

    const inp = $('audioFileInput');
    $('audioSelectBtn').addEventListener('click', (e) => { e.stopPropagation(); inp.click(); });
    $('audioDropZone').addEventListener('click', () => inp.click());
    $('audioDropZone').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); inp.click(); }
    });
    $('audioAddMoreBtn').addEventListener('click', () => inp.click());
    inp.addEventListener('change', () => {
      if (inp.files && inp.files.length) {
        addFilesToAudioStudio(inp.files);
        inp.value = '';
      }
    });

    $('audioConvertAllBtn').addEventListener('click', async () => {
      const pending = state.audioItems.filter((x) => x.status === 'idle' || x.status === 'error');
      for (const item of pending) await processAudioItem(item);
    });

    $('audioDownloadZipBtn').addEventListener('click', () => {
      const items = state.audioItems
        .filter((x) => x.status === 'done' && x.job)
        .map((x) => ({
          jobId: x.job.id,
          filename: `${sanitizeBaseName(x.dom.filenameInput.value)}.${x.format}`,
        }));
      downloadItemsAsZip(items, 'Pi-Ses-Studyo-Paketi.zip');
    });

    $('audioClearBtn').addEventListener('click', () => {
      state.audioItems.forEach((i) => i.localObjectUrl && URL.revokeObjectURL(i.localObjectUrl));
      state.audioItems = [];
      $('audioFileList').innerHTML = '';
      syncAudioQueueUI();
    });
  }

  async function downloadItemsAsZip(items, zipFilename) {
    if (!items.length) return;
    try {
      const r = await fetch('/api/download-zip', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items }),
      });
      if (!r.ok) throw new Error('ZIP paketi oluşturulamadı.');
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = zipFilename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 12000);
      showToast(`${items.length} dosya tek ZIP paketinde indiriliyor!`);
    } catch (err) {
      showToast(err.message || 'ZIP indirme hatası.');
    }
  }

  // ==========================================================================
  // SEKME 2: VİDEO KURGU & REELS 9:16 STÜDYOSU
  // ==========================================================================
  async function loadVideoIntoEditor(file) {
    if (!file) return;
    switchStudioTab('video');
    if (state.vidEditor.localUrl) URL.revokeObjectURL(state.vidEditor.localUrl);

    state.vidEditor.file = file;
    state.vidEditor.upload = null;
    state.vidEditor.logoUpload = null;
    state.vidEditor.srtUpload = null;
    $('vidLogoBtn').textContent = '🖼️ Logo Görseli Seç (Yok)';
    $('vidLogoClearBtn').classList.add('hidden');
    $('vidSrtBtn').textContent = '💬 .SRT Altyazı Seç (Yok)';
    $('vidSrtClearBtn').classList.add('hidden');
    state.vidEditor.localUrl = URL.createObjectURL(file);

    $('videoEmptyDrop').classList.add('hidden');
    $('videoWorkspace').classList.remove('hidden');
    $('vidLoadedName').textContent = file.name;
    $('vidOutputName').value = sanitizeBaseName(file.name) + '-kurgu';
    $('vidJobFeedback').innerHTML = '';

    const mon = $('vidMonitor');
    mon.src = state.vidEditor.localUrl;
    mon.onloadedmetadata = () => {
      const dur = Number.isFinite(mon.duration) ? mon.duration : 0;
      state.vidEditor.duration = dur;
      $('vidTrimStart').value = '00:00';
      $('vidTrimEnd').value = formatTime(dur);
      $('vidLoadedBadges').innerHTML = `
        <span class="meta-chip">📦 ${formatBytes(file.size)}</span>
        <span class="meta-chip">📐 ${mon.videoWidth}x${mon.videoHeight}</span>
        <span class="meta-chip">⏱️ ${formatTime(dur)}</span>
      `;
    };
  }

  function initVideoStudioBindings() {
    const inp = $('videoFileInput');
    $('videoSelectBtn').addEventListener('click', (e) => { e.stopPropagation(); inp.click(); });
    $('videoEmptyDrop').addEventListener('click', () => inp.click());
    $('videoEmptyDrop').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); inp.click(); }
    });
    $('vidChangeFileBtn').addEventListener('click', () => inp.click());
    inp.addEventListener('change', () => {
      if (inp.files && inp.files[0]) {
        loadVideoIntoEditor(inp.files[0]);
        inp.value = '';
      }
    });

    $('vidFormat').addEventListener('change', (e) => {
      $('vidExtLabel').textContent = `.${e.target.value}`;
    });

    $('vidSat').addEventListener('input', (e) => {
      $('vidSatVal').textContent = `${Number(e.target.value).toFixed(2)}x`;
    });
    $('vidSharp').addEventListener('input', (e) => {
      $('vidSharpVal').textContent = e.target.value;
    });

    $('vidMarkStartBtn').addEventListener('click', () => {
      $('vidTrimStart').value = formatTime($('vidMonitor').currentTime || 0);
    });
    $('vidMarkEndBtn').addEventListener('click', () => {
      $('vidTrimEnd').value = formatTime($('vidMonitor').currentTime || state.vidEditor.duration || 0);
    });
    $('vidResetTrimBtn').addEventListener('click', () => {
      $('vidTrimStart').value = '00:00';
      $('vidTrimEnd').value = formatTime(state.vidEditor.duration || 0);
    });

    const logoInp = $('vidLogoInput');
    $('vidLogoBtn').addEventListener('click', () => logoInp.click());
    $('vidLogoClearBtn').addEventListener('click', () => {
      state.vidEditor.logoUpload = null;
      logoInp.value = '';
      $('vidLogoBtn').textContent = '🖼️ Logo Görseli Seç (Yok)';
      $('vidLogoClearBtn').classList.add('hidden');
    });
    logoInp.addEventListener('change', async () => {
      const f = logoInp.files && logoInp.files[0];
      if (!f) return;
      try {
        $('vidLogoBtn').textContent = '⏳ Logo yükleniyor...';
        state.vidEditor.logoUpload = await uploadFileToServer(f, 'image');
        $('vidLogoBtn').textContent = `✓ Logo: ${f.name.slice(0, 18)}`;
        $('vidLogoClearBtn').classList.remove('hidden');
      } catch (err) {
        showToast(err.message);
        $('vidLogoBtn').textContent = '🖼️ Logo Görseli Seç (Yok)';
        $('vidLogoClearBtn').classList.add('hidden');
      }
    });

    const srtInp = $('vidSrtInput');
    $('vidSrtBtn').addEventListener('click', () => srtInp.click());
    $('vidSrtClearBtn').addEventListener('click', () => {
      state.vidEditor.srtUpload = null;
      srtInp.value = '';
      $('vidSrtBtn').textContent = '💬 .SRT Altyazı Seç (Yok)';
      $('vidSrtClearBtn').classList.add('hidden');
    });
    srtInp.addEventListener('change', async () => {
      const f = srtInp.files && srtInp.files[0];
      if (!f) return;
      try {
        $('vidSrtBtn').textContent = '⏳ Altyazı yükleniyor...';
        state.vidEditor.srtUpload = await uploadFileToServer(f, 'subtitle');
        $('vidSrtBtn').textContent = `✓ SRT: ${f.name.slice(0, 18)}`;
        $('vidSrtClearBtn').classList.remove('hidden');
      } catch (err) {
        showToast(err.message);
        $('vidSrtBtn').textContent = '💬 .SRT Altyazı Seç (Yok)';
        $('vidSrtClearBtn').classList.add('hidden');
      }
    });

    $('vidRenderBtn').addEventListener('click', async () => {
      if (!state.vidEditor.file) return;
      const btn = $('vidRenderBtn');
      const fb = createLiveFeedbackController($('vidJobFeedback'), 'Video Kurgu');
      btn.disabled = true;

      try {
        fb.setProgress('Video stüdyo motoruna aktarılıyor...', 4);
        const up = await uploadFileToServer(state.vidEditor.file, 'media', (p) => {
          fb.setProgress('Video aktarılıyor...', Math.max(3, Math.round(p * 0.14)));
        });

        const fmt = $('vidFormat').value;
        const trimStart = parseTimeInput($('vidTrimStart').value);
        const trimEndParsed = parseTimeInput($('vidTrimEnd').value);
        const dur = up.probe?.duration || state.vidEditor.duration || 0;
        const trimEnd = dur > 0 && trimEndParsed > trimStart && trimEndParsed < dur - 0.15 ? trimEndParsed : 0;

        const job = await executeServerJob(
          'video_studio',
          [up.fileId],
          {
            outputName: `${sanitizeBaseName($('vidOutputName').value)}.${fmt}`,
            format: fmt,
            aspectMode: $('vidAspect').value,
            resolution: Number($('vidResolution').value),
            fps: Number($('vidFps').value),
            crf: Number($('vidCrf').value),
            colorPreset: $('vidColorPreset').value,
            speed: Number($('vidSpeed').value),
            rotate: Number($('vidRotate').value),
            saturation: Number($('vidSat').value),
            sharpen: Number($('vidSharp').value),
            hflip: $('vidHflip').checked,
            muteAudio: $('vidMute').checked,
            denoiseAudio: $('vidDenoise').checked,
            normalizeAudio: $('vidNorm').checked,
            trimStart,
            trimEnd,
            watermarkText: $('vidWatermarkText').value,
            watermarkPos: $('vidWatermarkPos').value,
            logoFileId: state.vidEditor.logoUpload?.fileId || '',
            subtitleFileId: state.vidEditor.srtUpload?.fileId || '',
          },
          (j) => fb.setProgress(j.stage, j.progress)
        );

        fb.setDone(job);
      } catch (err) {
        fb.setError(err.message);
      } finally {
        btn.disabled = false;
      }
    });
  }

  // ==========================================================================
  // SEKME 3: BİRLEŞTİRİCİ & VİDEO + MÜZİK (AUTO-DUCKING) MİKSERİ
  // ==========================================================================
  function initMixerBindings() {
    document.querySelectorAll('.submode-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.mixmode;
        state.mixer.submode = mode;
        document.querySelectorAll('.submode-btn').forEach((b) => b.classList.toggle('active', b === btn));

        const isMix = mode === 'video_audio_mix';
        $('mixSubVideoAudio').classList.toggle('hidden', !isMix);
        $('mixSubConcat').classList.toggle('hidden', isMix);

        if (!isMix) {
          const isVid = mode === 'concat_video';
          $('concatVideoOrientWrap').classList.toggle('hidden', !isVid);
          $('concatAudioOptsWrap').classList.toggle('hidden', isVid);
          $('concatAudioFmtWrap').classList.toggle('hidden', isVid);
          $('concatExtBadge').textContent = isVid ? '.mp4' : `.${$('concatAudioFmt').value}`;
          $('concatFilesInput').accept = isVid ? 'video/*,.mp4,.mov,.mkv,.webm' : 'audio/*,video/*,.mp3,.wav,.flac,.m4a,.mp4';
          renderConcatList();
        }
      });
    });

    $('concatAudioFmt').addEventListener('change', (e) => {
      if (state.mixer.submode === 'concat_audio') {
        $('concatExtBadge').textContent = `.${e.target.value}`;
      }
    });

    $('mixVidVol').addEventListener('input', (e) => ($('mixVidVolVal').textContent = `%${e.target.value}`));
    $('mixAudVol').addEventListener('input', (e) => ($('mixAudVolVal').textContent = `%${e.target.value}`));

    $('mixVidBtn').addEventListener('click', () => $('mixVidInput').click());
    $('mixVidInput').addEventListener('change', () => {
      const f = $('mixVidInput').files && $('mixVidInput').files[0];
      if (!f) return;
      state.mixer.videoFile = f;
      $('mixVidInfo').textContent = `✓ ${f.name} (${formatBytes(f.size)})`;
      $('mixOutName').value = sanitizeBaseName(f.name) + '-muzikli';
    });

    $('mixAudBtn').addEventListener('click', () => $('mixAudInput').click());
    $('mixAudInput').addEventListener('change', () => {
      const f = $('mixAudInput').files && $('mixAudInput').files[0];
      if (!f) return;
      state.mixer.audioFile = f;
      $('mixAudInfo').textContent = `✓ ${f.name} (${formatBytes(f.size)})`;
    });

    $('mixRunBtn').addEventListener('click', async () => {
      if (!state.mixer.videoFile || !state.mixer.audioFile) {
        showToast('Lütfen hem kaynak videoyu hem de eklenecek müzik/ses dosyasını seçin.');
        return;
      }
      const btn = $('mixRunBtn');
      const fb = createLiveFeedbackController($('mixJobFeedback'), 'Video+Müzik Mikser');
      btn.disabled = true;

      try {
        fb.setProgress('Video ve müzik dosyaları yükleniyor...', 6);
        const vUp = await uploadFileToServer(state.mixer.videoFile, 'media');
        const aUp = await uploadFileToServer(state.mixer.audioFile, 'media');

        const job = await executeServerJob(
          'merge_mix',
          [vUp.fileId, aUp.fileId],
          {
            submode: 'video_audio_mix',
            outputName: `${sanitizeBaseName($('mixOutName').value)}.mp4`,
            mixMode: $('mixBehavior').value,
            videoVolume: Number($('mixVidVol').value),
            musicVolume: Number($('mixAudVol').value),
            autoDuck: $('mixAutoDuck').checked,
            fadeOutEnd: $('mixFadeEnd').checked,
          },
          (j) => fb.setProgress(j.stage, j.progress)
        );
        fb.setDone(job);
      } catch (err) {
        fb.setError(err.message);
      } finally {
        btn.disabled = false;
      }
    });

    // Çoklu Klip / Ses Birleştirici Listesi
    $('concatAddBtn').addEventListener('click', () => $('concatFilesInput').click());
    $('concatFilesInput').addEventListener('change', () => {
      const files = Array.from($('concatFilesInput').files || []);
      const list = getActiveConcatList();
      for (const f of files) {
        list.push({ id: uid(), file: f });
      }
      $('concatFilesInput').value = '';
      renderConcatList();
    });

    $('concatRunBtn').addEventListener('click', async () => {
      const list = getActiveConcatList();
      if (list.length < 2) {
        showToast('Birleştirmek için en az 2 dosya eklemelisiniz.');
        return;
      }
      const btn = $('concatRunBtn');
      const fb = createLiveFeedbackController($('concatJobFeedback'), 'Medya Birleştirici');
      btn.disabled = true;

      try {
        const ids = [];
        for (let i = 0; i < list.length; i++) {
          fb.setProgress(`Dosyalar hazırlanıyor (${i + 1}/${list.length})...`, 5 + i * 3);
          const up = await uploadFileToServer(list[i].file, 'media');
          ids.push(up.fileId);
        }

        const isVid = state.mixer.submode === 'concat_video';
        const fmt = isVid ? 'mp4' : $('concatAudioFmt').value;
        const job = await executeServerJob(
          'merge_mix',
          ids,
          {
            submode: state.mixer.submode,
            outputName: `${sanitizeBaseName($('concatOutName').value)}.${fmt}`,
            orientation: $('concatVideoOrient').value,
            crossfade: Number($('concatCrossfade').value),
            format: fmt,
          },
          (j) => fb.setProgress(j.stage, j.progress)
        );
        fb.setDone(job);
      } catch (err) {
        fb.setError(err.message);
      } finally {
        btn.disabled = false;
      }
    });
  }

  function getActiveConcatList() {
    return state.mixer.submode === 'concat_video'
      ? state.mixer.concatVideoItems
      : state.mixer.concatAudioItems;
  }

  function renderConcatList() {
    const box = $('concatList');
    const list = getActiveConcatList();
    if (list.length === 0) {
      box.innerHTML = '<p class="empty-hint">En az 2 dosya ekleyin; eklediğiniz sırayla tek bir dosyada birleştirilir.</p>';
      return;
    }
    box.innerHTML = '';
    list.forEach((entry, idx) => {
      const row = document.createElement('div');
      row.className = 'concat-row';
      row.innerHTML = `
        <span>#${idx + 1} • ${escapeHtml(entry.file.name)} <small style="color:var(--text-muted)">(${formatBytes(entry.file.size)})</small></span>
        <div class="inline-row">
          <button type="button" class="btn btn-ghost btn-sm js-up" ${idx === 0 ? 'disabled' : ''}>↑</button>
          <button type="button" class="btn btn-ghost btn-sm js-dn" ${idx === list.length - 1 ? 'disabled' : ''}>↓</button>
          <button type="button" class="btn btn-subtle btn-sm js-del">✕</button>
        </div>
      `;
      row.querySelector('.js-up').addEventListener('click', () => {
        const tmp = list[idx - 1];
        list[idx - 1] = entry;
        list[idx] = tmp;
        renderConcatList();
      });
      row.querySelector('.js-dn').addEventListener('click', () => {
        const tmp = list[idx + 1];
        list[idx + 1] = entry;
        list[idx] = tmp;
        renderConcatList();
      });
      row.querySelector('.js-del').addEventListener('click', () => {
        list.splice(idx, 1);
        renderConcatList();
      });
      box.appendChild(row);
    });
  }

  // ==========================================================================
  // SEKME 4: 1080p SPEKTRUM VİDEO ÜRETİCİ
  // ==========================================================================
  function initSpectrumBindings() {
    $('specAudBtn').addEventListener('click', () => $('specAudInput').click());
    $('specAudInput').addEventListener('change', () => {
      const f = $('specAudInput').files && $('specAudInput').files[0];
      if (!f) return;
      state.spectrum.audioFile = f;
      $('specAudInfo').textContent = `✓ ${f.name} (${formatBytes(f.size)})`;
      const base = sanitizeBaseName(f.name);
      const g = guessMetadataFromFilename(base);
      if (!$('specTitle').value) $('specTitle').value = g.title;
      if (!$('specArtist').value && g.artist) $('specArtist').value = g.artist;
      $('specOutName').value = `${base}-spektrum`;
    });

    $('specImgBtn').addEventListener('click', () => $('specImgInput').click());
    $('specImgInput').addEventListener('change', () => {
      const f = $('specImgInput').files && $('specImgInput').files[0];
      if (!f) return;
      state.spectrum.coverFile = f;
      $('specImgInfo').textContent = `✓ Kapak: ${f.name}`;
    });

    $('specRunBtn').addEventListener('click', async () => {
      if (!state.spectrum.audioFile) {
        showToast('Lütfen önce bir ses veya müzik dosyası seçin.');
        return;
      }
      const btn = $('specRunBtn');
      const fb = createLiveFeedbackController($('specJobFeedback'), 'Spektrum Video');
      btn.disabled = true;

      try {
        fb.setProgress('Ses ve kapak görseli yükleniyor...', 6);
        const aUp = await uploadFileToServer(state.spectrum.audioFile, 'media');
        let covId = '';
        if (state.spectrum.coverFile) {
          const cUp = await uploadFileToServer(state.spectrum.coverFile, 'image');
          covId = cUp.fileId;
        }

        const job = await executeServerJob(
          'spectrum_video',
          [aUp.fileId],
          {
            outputName: `${sanitizeBaseName($('specOutName').value)}.mp4`,
            aspect: $('specAspect').value,
            style: $('specStyle').value,
            theme: $('specTheme').value,
            title: $('specTitle').value,
            artist: $('specArtist').value,
            coverFileId: covId,
          },
          (j) => fb.setProgress(j.stage, j.progress)
        );
        fb.setDone(job);
      } catch (err) {
        fb.setError(err.message);
      } finally {
        btn.disabled = false;
      }
    });
  }

  // ==========================================================================
  // SEKME 5: THUMBNAIL YAKALAYICI & MEDYA TEKNİK RÖNTGENİ
  // ==========================================================================
  async function loadFileIntoToolkit(file) {
    if (!file) return;
    switchStudioTab('toolkit');
    if (state.toolkit.localUrl) URL.revokeObjectURL(state.toolkit.localUrl);
    state.toolkit.file = file;
    state.toolkit.localUrl = URL.createObjectURL(file);

    $('toolEmptyDrop').classList.add('hidden');
    $('toolWorkspace').classList.remove('hidden');
    $('toolLoadedName').textContent = file.name;
    $('toolJobFeedback').innerHTML = '';
    $('xrayGrid').innerHTML = '<div class="xray-item"><small>Analiz</small><strong>Röntgen çekiliyor...</strong></div>';

    const vid = $('toolVideo');
    const aud = $('toolAudio');
    vid.src = state.toolkit.localUrl;
    aud.src = state.toolkit.localUrl;

    try {
      const up = await uploadFileToServer(file, 'media');
      state.toolkit.upload = up;
      const p = up.probe || {};
      $('toolVideoWrap').classList.toggle('hidden', !p.hasVideo);
      $('toolCaptureCard').classList.toggle('hidden', !p.hasVideo);
      $('toolAudioWrap').classList.toggle('hidden', p.hasVideo || !p.hasAudio);

      const cells = [
        ['Dosya Boyutu', formatBytes(file.size)],
        ['Toplam Süre', formatTime(p.duration || 0)],
        ['Konteyner Formatı', (p.formatName || '-').toUpperCase()],
        ['Toplam Bit Hızı', p.bitRate ? `${Math.round(p.bitRate / 1000)} kbps` : '-'],
      ];
      if (p.video) {
        cells.push(
          ['Video Codec', (p.video.codec || '-').toUpperCase()],
          ['Çözünürlük', `${p.video.width} × ${p.video.height}`],
          ['Kare Hızı (FPS)', `${p.video.fps || '-'} FPS`],
          ['Renk / Piksel', p.video.pixFmt || '-']
        );
      }
      if (p.audio) {
        cells.push(
          ['Ses Codec', (p.audio.codec || '-').toUpperCase()],
          ['Örnekleme Hızı', p.audio.sampleRate ? `${p.audio.sampleRate} Hz` : '-'],
          ['Ses Kanalı', p.audio.channels === 2 ? '2 (Stereo)' : p.audio.channels === 1 ? '1 (Mono)' : String(p.audio.channels)],
          ['Ses Bit Hızı', p.audio.bitRate ? `${Math.round(p.audio.bitRate / 1000)} kbps` : '-']
        );
      }

      $('xrayGrid').innerHTML = cells
        .map(([k, v]) => `<div class="xray-item"><small>${escapeHtml(k)}</small><strong>${escapeHtml(v)}</strong></div>`)
        .join('');
    } catch (err) {
      $('xrayGrid').innerHTML = `<div class="error-banner">${escapeHtml(err.message)}</div>`;
    }
  }

  function initToolkitBindings() {
    const inp = $('toolFileInput');
    $('toolSelectBtn').addEventListener('click', (e) => { e.stopPropagation(); inp.click(); });
    $('toolEmptyDrop').addEventListener('click', () => inp.click());
    $('toolEmptyDrop').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); inp.click(); }
    });
    $('toolChangeBtn').addEventListener('click', () => inp.click());
    inp.addEventListener('change', () => {
      if (inp.files && inp.files[0]) {
        loadFileIntoToolkit(inp.files[0]);
        inp.value = '';
      }
    });

    $('toolCaptureBtn').addEventListener('click', async () => {
      if (!state.toolkit.upload || !state.toolkit.upload.probe?.hasVideo) {
        showToast('Thumbnail yakalamak için görüntülü bir video yükleyin.');
        return;
      }
      const btn = $('toolCaptureBtn');
      const fb = createLiveFeedbackController($('toolJobFeedback'), 'Thumbnail Kare');
      const fmt = $('toolImgFmt').value;
      const ts = $('toolVideo').currentTime || 0;
      btn.disabled = true;

      try {
        fb.setProgress('Yüksek çözünürlüklü kare işleniyor...', 35);
        const job = await executeServerJob(
          'frame_capture',
          [state.toolkit.upload.fileId],
          {
            outputName: `${sanitizeBaseName(state.toolkit.file.name)}-kapak-${Math.floor(ts)}sn.${fmt}`,
            format: fmt,
            timestamp: ts,
            colorPreset: $('toolColor').value,
            headline: $('toolHeadline').value,
          },
          (j) => fb.setProgress(j.stage, j.progress)
        );
        fb.setDone(job);
      } catch (err) {
        fb.setError(err.message);
      } finally {
        btn.disabled = false;
      }
    });
  }

  // ==========================================================================
  // SEKME 6: CANLI STÜDYO KAYDEDİCİ (MİKROFON & 1080p EKRAN KAYDI)
  // ==========================================================================
  function initLiveRecorderBindings() {
    // A) Mikrofon Kaydedici
    let micRecorder = null;
    let micStream = null;
    let micChunks = [];
    let micFile = null;
    let micTimerId = null;
    let micAnimId = null;
    let micAudioCtx = null;

    const canvas = $('micWaveCanvas');
    const cctx = canvas.getContext('2d');

    $('micStartBtn').addEventListener('click', async () => {
      try {
        micStream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        }).catch(() => navigator.mediaDevices.getUserMedia({ audio: true }));

        micChunks = [];
        micRecorder = new MediaRecorder(micStream);
        micRecorder.ondataavailable = (e) => { if (e.data && e.data.size > 0) micChunks.push(e.data); };

        const startedAt = Date.now();
        $('micStartBtn').classList.add('hidden');
        $('micStopBtn').classList.remove('hidden');
        $('micResultBox').classList.add('hidden');

        micTimerId = setInterval(() => {
          $('micTimer').textContent = formatTime((Date.now() - startedAt) / 1000);
        }, 250);

        // Canlı Neon Osiloskop Çizimi
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        micAudioCtx = new AudioCtx();
        const src = micAudioCtx.createMediaStreamSource(micStream);
        const analyser = micAudioCtx.createAnalyser();
        analyser.fftSize = 256;
        src.connect(analyser);
        const dataArr = new Uint8Array(analyser.frequencyBinCount);

        const drawLive = () => {
          micAnimId = requestAnimationFrame(drawLive);
          analyser.getByteFrequencyData(dataArr);
          cctx.clearRect(0, 0, canvas.width, canvas.height);
          const grad = cctx.createLinearGradient(0, 0, canvas.width, 0);
          grad.addColorStop(0, '#38BDF8');
          grad.addColorStop(0.5, '#A855F7');
          grad.addColorStop(1, '#FF2E93');
          cctx.fillStyle = grad;

          const bars = 64;
          const bw = (canvas.width - bars * 2) / bars;
          for (let i = 0; i < bars; i++) {
            const v = dataArr[i] / 255;
            const bh = Math.max(4, v * (canvas.height - 14));
            cctx.fillRect(i * (bw + 2), (canvas.height - bh) / 2, bw, bh);
          }
        };
        drawLive();

        micRecorder.onstop = () => {
          clearInterval(micTimerId);
          cancelAnimationFrame(micAnimId);
          if (micAudioCtx) micAudioCtx.close().catch(() => {});
          micStream.getTracks().forEach((t) => t.stop());

          const blob = new Blob(micChunks, { type: micRecorder.mimeType || 'audio/webm' });
          micFile = new File([blob], `mikrofon-kaydi-${Date.now()}.webm`, { type: blob.type });
          $('micPreviewAudio').src = URL.createObjectURL(blob);
          $('micResultBox').classList.remove('hidden');
          $('micStartBtn').classList.remove('hidden');
          $('micStopBtn').classList.add('hidden');
        };

        micRecorder.start();
      } catch (_) {
        showToast('Mikrofon izni alınamadı veya bağlı mikrofon bulunamadı.');
      }
    });

    $('micStopBtn').addEventListener('click', () => {
      if (micRecorder && micRecorder.state !== 'inactive') micRecorder.stop();
    });

    $('micSendToStudioBtn').addEventListener('click', () => {
      if (!micFile) return;
      state.globalPreset = 'podcast';
      document.querySelectorAll('#audioGlobalPresets .preset-pill').forEach((p) => {
        p.classList.toggle('active', p.dataset.preset === 'podcast');
      });
      switchStudioTab('audio');
      addFilesToAudioStudio([micFile]);
      showToast('Mikrofon kaydı Podcast Mastering moduyla Ses Stüdyosuna aktarıldı!');
    });

    $('micDirectDlBtn').addEventListener('click', () => {
      if (!micFile) return;
      const u = URL.createObjectURL(micFile);
      triggerJobDownload('', micFile.name, u);
      setTimeout(() => URL.revokeObjectURL(u), 12000);
    });

    // B) 1080p Ekran & Sistem Sesi Kaydedici
    let scrRecorder = null;
    let scrStream = null;
    let scrChunks = [];
    let scrFile = null;
    let scrTimerId = null;

    $('scrStartBtn').addEventListener('click', async () => {
      try {
        scrStream = await navigator.mediaDevices.getDisplayMedia({
          video: { frameRate: 30 },
          audio: true,
        });
        scrChunks = [];
        scrRecorder = new MediaRecorder(scrStream);
        scrRecorder.ondataavailable = (e) => { if (e.data && e.data.size > 0) scrChunks.push(e.data); };

        const liveVid = $('scrLiveVideo');
        liveVid.srcObject = scrStream;
        liveVid.play().catch(() => {});
        $('scrPlaceholder').classList.add('hidden');
        $('scrStartBtn').classList.add('hidden');
        $('scrStopBtn').classList.remove('hidden');
        $('scrResultBox').classList.add('hidden');

        const startedAt = Date.now();
        scrTimerId = setInterval(() => {
          $('scrTimer').textContent = formatTime((Date.now() - startedAt) / 1000);
        }, 250);

        scrStream.getVideoTracks()[0].onended = () => {
          if (scrRecorder && scrRecorder.state !== 'inactive') scrRecorder.stop();
        };

        scrRecorder.onstop = () => {
          clearInterval(scrTimerId);
          liveVid.srcObject = null;
          $('scrPlaceholder').classList.remove('hidden');
          scrStream.getTracks().forEach((t) => t.stop());

          const blob = new Blob(scrChunks, { type: scrRecorder.mimeType || 'video/webm' });
          scrFile = new File([blob], `ekran-kaydi-${Date.now()}.webm`, { type: blob.type });
          $('scrResultBox').classList.remove('hidden');
          $('scrStartBtn').classList.remove('hidden');
          $('scrStopBtn').classList.add('hidden');
        };

        scrRecorder.start();
      } catch (_) {
        showToast('Ekran paylaşımı iptal edildi.');
      }
    });

    $('scrStopBtn').addEventListener('click', () => {
      if (scrRecorder && scrRecorder.state !== 'inactive') scrRecorder.stop();
    });

    $('scrSendToVideoBtn').addEventListener('click', () => {
      if (scrFile) loadVideoIntoEditor(scrFile);
    });
    $('scrSendToAudioBtn').addEventListener('click', () => {
      if (!scrFile) return;
      switchStudioTab('audio');
      addFilesToAudioStudio([scrFile]);
    });
    $('scrDirectDlBtn').addEventListener('click', () => {
      if (!scrFile) return;
      const u = URL.createObjectURL(scrFile);
      triggerJobDownload('', scrFile.name, u);
      setTimeout(() => URL.revokeObjectURL(u), 12000);
    });
  }

  // ==========================================================================
  // EVRENSEL PENCERE SÜRÜKLE-BIRAK & ÇIKTILAR KASASI BAĞLANTILARI
  // ==========================================================================
  function initGlobalDragAndVault() {
    $('vaultZipAllBtn').addEventListener('click', () => {
      const items = state.vault.map((v) => ({ jobId: v.jobId, filename: v.outputName }));
      downloadItemsAsZip(items, 'Pi-Studyo-Tum-Ciktilar.zip');
    });

    $('vaultClearBtn').addEventListener('click', () => {
      state.vault = [];
      renderOutputsVault();
    });

    let dragDepth = 0;
    const overlay = $('globalDropOverlay');

    window.addEventListener('dragenter', (e) => {
      if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
      e.preventDefault();
      dragDepth++;
      overlay.classList.add('visible');
    });

    window.addEventListener('dragover', (e) => {
      if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
      e.preventDefault();
    });

    window.addEventListener('dragleave', (e) => {
      if (!e.dataTransfer) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) overlay.classList.remove('visible');
    });

    window.addEventListener('drop', (e) => {
      e.preventDefault();
      dragDepth = 0;
      overlay.classList.remove('visible');
      const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
      if (!files.length) return;

      if (state.activeTab === 'video') {
        loadVideoIntoEditor(files[0]);
      } else if (state.activeTab === 'toolkit') {
        loadFileIntoToolkit(files[0]);
      } else if (state.activeTab === 'spectrum') {
        for (const f of files) {
          if (f.type.startsWith('image/')) {
            state.spectrum.coverFile = f;
            $('specImgInfo').textContent = `✓ Kapak: ${f.name}`;
          } else {
            state.spectrum.audioFile = f;
            $('specAudInfo').textContent = `✓ ${f.name} (${formatBytes(f.size)})`;
            const base = sanitizeBaseName(f.name);
            const g = guessMetadataFromFilename(base);
            if (!$('specTitle').value) $('specTitle').value = g.title;
            if (!$('specArtist').value && g.artist) $('specArtist').value = g.artist;
            $('specOutName').value = `${base}-spektrum`;
          }
        }
      } else if (state.activeTab === 'mixer') {
        if (state.mixer.submode === 'video_audio_mix') {
          for (const f of files) {
            if (f.type.startsWith('audio/') || /\.(mp3|wav|flac|m4a|ogg|opus)$/i.test(f.name)) {
              state.mixer.audioFile = f;
              $('mixAudInfo').textContent = `✓ ${f.name} (${formatBytes(f.size)})`;
            } else if (!state.mixer.videoFile) {
              state.mixer.videoFile = f;
              $('mixVidInfo').textContent = `✓ ${f.name} (${formatBytes(f.size)})`;
              $('mixOutName').value = sanitizeBaseName(f.name) + '-muzikli';
            } else {
              state.mixer.audioFile = f;
              $('mixAudInfo').textContent = `✓ ${f.name} (${formatBytes(f.size)})`;
            }
          }
        } else {
          const list = getActiveConcatList();
          files.forEach((f) => list.push({ id: uid(), file: f }));
          renderConcatList();
        }
      } else {
        addFilesToAudioStudio(files);
      }
    });

    window.addEventListener('paste', (e) => {
      const tag = (document.activeElement && document.activeElement.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      const files = e.clipboardData && e.clipboardData.files;
      if (files && files.length > 0) {
        if (state.activeTab === 'video') loadVideoIntoEditor(files[0]);
        else if (state.activeTab === 'toolkit') loadFileIntoToolkit(files[0]);
        else addFilesToAudioStudio(files);
      }
    });
  }

  // ==========================================================================
  // ADIM ADIM HIZLI KULLANIM KILAVUZU (İLERİ, GERİ, ANLADIM, BİR DAHA GÖSTERME)
  // ==========================================================================
  const GUIDE_STORAGE_KEY = 'pi_guide_hide';
  const GUIDE_STEPS = [
    {
      emoji: '✨',
      tab: null,
      title: "Pi Dönüştürücü Pro Stüdyo'ya Hoş Geldiniz",
      desc: '6 profesyonel video ve ses aracını tek ekranda, reklamsız ve yüksek hızda kullanabilirsiniz.',
      bullets: [
        'Dosyalarınızı ekranın herhangi bir yerine sürükleyip bırakın veya Ctrl+V ile yapıştırın.',
        'Üst çubuktan Gece / Gündüz temasını değiştirebilir ve "Otomatik İndir" modunu açabilirsiniz.',
        'Üstteki 6 sekmeden yapmak istediğiniz işleme tek tıkla geçin.',
      ],
      tip: '💡 İpucu: Kılavuzu kapatsanız bile en üstteki küçük "📖 Kılavuz" butonundan istediğiniz zaman yeniden açabilirsiniz.',
    },
    {
      emoji: '🎵',
      tab: 'audio',
      title: '1. Ses & MP3 Mastering Stüdyosu',
      desc: 'Videoları MP3/WAV/FLAC/M4A/OGG/OPUS formatlarına çevirin ve tek tıkla stüdyo kalitesinde düzenleyin.',
      bullets: [
        'Tek tık efektler: Podcast, Bas Güçlendirici, Slowed + Reverb, Nightcore, 8D ve Vokal Kısıcı.',
        'Kart üzerindeki "Dalga, Efekt & Mastering" çekmecesinde ses dalgası üzerinden sürükleyerek kırpın.',
        'AI dip gürültü silme, sessizlik kesme, hız/pitch, 3-Band EQ ve kapak gömme desteklenir.',
      ],
      tip: '💡 İpucu: Birden fazla dosya ekleyip tek seferde "Tümünü İşle & Dönüştür" ve toplu ZIP indirme yapabilirsiniz.',
    },
    {
      emoji: '🎬',
      tab: 'video',
      title: '2. Video Kurgu & Reels 9:16 Stüdyosu',
      desc: 'Yatay videoları saniyeler içinde TikTok/Reels dikey formatına çevirin, sıkıştırın ve renklendirin.',
      bullets: [
        '9:16 Bulanık Arka Plan, 9:16 Kırpma, 1:1 Instagram veya 16:9 Sinema kadrajı seçin.',
        'Discord ve WhatsApp için CRF sıkıştırma ile boyutu kalite kaybı olmadan küçültün.',
        'Renk filtreleri (LUT), slow-mo/hızlı oynatma, yazı/PNG logo filigranı, .SRT altyazı ve HD GIF üretin.',
      ],
      tip: '💡 İpucu: "📍 Buradan" ve "🏁 Buraya" butonlarıyla videonun izlediğiniz karesinden milimetrik kesim yapın.',
    },
    {
      emoji: '🔀',
      tab: 'mixer',
      title: '3. Birleştirici & Video + Müzik Mikseri',
      desc: 'Videolarınıza akıllı arka plan müziği ekleyin veya birden çok video/ses klibini tek dosyada birleştirin.',
      bullets: [
        'YouTuber Auto-Ducking: Videodaki konuşma başlayınca müzik otomatik kısılır, susunca yükselir.',
        'Çoklu Video Birleştirici: Farklı boyut ve FPS klipleri otomatik 1080p tek videoda toplar.',
        'Çoklu Ses Birleştirici: Şarkılar arası 1.5 sn veya 3 sn DJ crossfade geçişiyle birleştirir.',
      ],
      tip: '💡 İpucu: Birleştirme listesinde ↑ ve ↓ oklarıyla kliplerin sırasını anında değiştirebilirsiniz.',
    },
    {
      emoji: '📊',
      tab: 'spectrum',
      title: '4. 1080p Spektrum Video Üretici',
      desc: 'MP3 veya ses kayıtlarınızı YouTube, Reels ve Instagram için canlı ses dalgalı videolara dönüştürün.',
      bullets: [
        'Ses dosyanızı ve isteğe bağlı albüm kapağınızı seçin.',
        '16:9 YouTube, 9:16 Reels veya 1:1 Instagram boyutunu ve neon renk temasını belirleyin.',
        'Şarkı adı ve sanatçı bilgisini ekleyip 1080p MP4 videosunu tek tıkla üretin.',
      ],
      tip: '💡 İpucu: Kapak görseli yüklemezseniz otomatik olarak Piya Gece Neon atmosferi uygulanır.',
    },
    {
      emoji: '📸',
      tab: 'toolkit',
      title: '5. Thumbnail Yakalayıcı & Medya Röntgeni',
      desc: 'Videonun istediğiniz anından başlıklı kapak fotoğrafı alın ve teknik akış bilgilerini inceleyin.',
      bullets: [
        'Videoyu istediğiniz saniyede durdurun, başlık ve HDR canlılık filtresi ekleyip PNG/JPG indirin.',
        'Medya Röntgeni ile Codec, çözünürlük, FPS, bit hızı ve ses kanalı verilerini anında görün.',
      ],
      tip: '💡 İpucu: Yalnızca ses dosyası yüklerseniz röntgen analizi ve ses ön dinleme otomatik açılır.',
    },
    {
      emoji: '🎙️',
      tab: 'recorder',
      title: '6. Canlı Kayıt & ⬇️ Çıktılarım Kasası',
      desc: 'Tarayıcıdan doğrudan mikrofon veya 1080p ekran kaydı alın; tüm çıktılarınızı tek kasadan yönetin.',
      bullets: [
        'Mikrofon kaydını tek tıkla Podcast Mastering modunda Ses Stüdyosuna aktarın.',
        '1080p Ekran Kaydını doğrudan Video Kurguya gönderip kırpın veya GIF yapın.',
        'Ürettiğiniz tüm dosyalar sayfa altındaki "Çıktılarım" kasasında toplanır; tek tek veya ZIP olarak indirebilirsiniz.',
      ],
      tip: '🎉 Her şey hazır! "Anladım" ile hemen başlayabilir veya bu tarayıcıda bir daha açılmaması için alttaki butona tıklayabilirsiniz.',
    },
  ];

  function initGuideSystem() {
    const modal = $('guideModal');
    const openBtn = $('guideOpenBtn');
    const closeX = $('guideCloseX');
    const prevBtn = $('guidePrevBtn');
    const nextBtn = $('guideNextBtn');
    const okBtn = $('guideOkBtn');
    const dontShowBtn = $('guideDontShowBtn');
    const stepBadge = $('guideStepBadge');
    const dotsWrap = $('guideDots');
    const emojiEl = $('guideEmoji');
    const titleEl = $('guideTitle');
    const descEl = $('guideDesc');
    const bulletsEl = $('guideBullets');
    const tipEl = $('guideTip');

    let currentStep = 0;

    function renderStep(idx) {
      currentStep = Math.max(0, Math.min(GUIDE_STEPS.length - 1, idx));
      const step = GUIDE_STEPS[currentStep];

      stepBadge.textContent = `Adım ${currentStep + 1} / ${GUIDE_STEPS.length}`;
      emojiEl.textContent = step.emoji;
      titleEl.textContent = step.title;
      descEl.textContent = step.desc;
      bulletsEl.innerHTML = step.bullets.map((b) => `<li>${escapeHtml(b)}</li>`).join('');
      tipEl.textContent = step.tip;

      dotsWrap.innerHTML = GUIDE_STEPS.map(
        (_, i) =>
          `<button type="button" class="guide-dot ${i === currentStep ? 'active' : ''}" data-step="${i}" aria-label="Adım ${i + 1}"></button>`
      ).join('');
      dotsWrap.querySelectorAll('.guide-dot').forEach((dot) => {
        dot.addEventListener('click', () => renderStep(Number(dot.dataset.step)));
      });

      prevBtn.disabled = currentStep === 0;
      nextBtn.disabled = currentStep === GUIDE_STEPS.length - 1;

      if (step.tab) {
        switchStudioTab(step.tab);
      }
    }

    function openGuide(startIndex = 0) {
      renderStep(startIndex);
      modal.classList.remove('hidden');
      modal.setAttribute('aria-hidden', 'false');
    }

    function closeGuide() {
      modal.classList.add('hidden');
      modal.setAttribute('aria-hidden', 'true');
    }

    openBtn.addEventListener('click', () => openGuide(0));
    closeX.addEventListener('click', closeGuide);
    okBtn.addEventListener('click', closeGuide);

    prevBtn.addEventListener('click', () => {
      if (currentStep > 0) renderStep(currentStep - 1);
    });

    nextBtn.addEventListener('click', () => {
      if (currentStep < GUIDE_STEPS.length - 1) renderStep(currentStep + 1);
    });

    dontShowBtn.addEventListener('click', () => {
      try {
        localStorage.setItem(GUIDE_STORAGE_KEY, '1');
      } catch (_) {}
      closeGuide();
      showToast('Kılavuz gizlendi. İstediğiniz zaman üstteki "Kılavuz" butonundan açabilirsiniz.');
    });

    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeGuide();
    });

    window.addEventListener('keydown', (e) => {
      if (modal.classList.contains('hidden')) return;
      if (e.key === 'Escape') {
        closeGuide();
      } else if (e.key === 'ArrowRight' && currentStep < GUIDE_STEPS.length - 1) {
        renderStep(currentStep + 1);
      } else if (e.key === 'ArrowLeft' && currentStep > 0) {
        renderStep(currentStep - 1);
      }
    });

    let hideGuide = false;
    try {
      hideGuide = localStorage.getItem(GUIDE_STORAGE_KEY) === '1';
    } catch (_) {}
    if (!hideGuide) {
      openGuide(0);
    }
  }

  // ==========================================================================
  // ANONİM GERİ BİLDİRİM KUTUSU + 10 SN GİZLİ LOGO KİLİDİ + 2FA ADMİN PANELİ
  // ==========================================================================
  function initFeedbackAndSecretAdmin() {
    // --- A) Sitenin En Altındaki Küçük Geri Bildirim Bağlantısı & Penceresi ---
    const fbModal = $('feedbackModal');
    const fbOpenLink = $('feedbackOpenLink');
    const fbCloseX = $('fbCloseX');
    const fbCancelBtn = $('fbCancelBtn');
    const fbForm = $('feedbackForm');
    const fbMsgInput = $('fbMessageInput');
    const fbCharCount = $('fbCharCount');
    const fbFileInput = $('fbFileInput');
    const fbAttachBtn = $('fbAttachBtn');
    const fbFileChip = $('fbFileChip');
    const fbFileChipName = $('fbFileChipName');
    const fbFileRemoveBtn = $('fbFileRemoveBtn');
    const fbStatusBanner = $('fbStatusBanner');
    const fbSubmitBtn = $('fbSubmitBtn');
    const fbHpInput = $('fbHpInput');

    let selectedFbFile = null;

    function openFeedbackModal() {
      fbStatusBanner.classList.add('hidden');
      fbModal.classList.remove('hidden');
      fbModal.setAttribute('aria-hidden', 'false');
      setTimeout(() => fbMsgInput.focus(), 60);
    }

    function closeFeedbackModal() {
      fbModal.classList.add('hidden');
      fbModal.setAttribute('aria-hidden', 'true');
    }

    function clearFbFile() {
      selectedFbFile = null;
      fbFileInput.value = '';
      fbFileChip.classList.add('hidden');
      fbFileChipName.textContent = '';
    }

    fbOpenLink.addEventListener('click', openFeedbackModal);
    fbCloseX.addEventListener('click', closeFeedbackModal);
    fbCancelBtn.addEventListener('click', closeFeedbackModal);
    fbModal.addEventListener('click', (e) => {
      if (e.target === fbModal) closeFeedbackModal();
    });

    fbMsgInput.addEventListener('input', () => {
      fbCharCount.textContent = `${fbMsgInput.value.length} / 5000`;
    });

    fbAttachBtn.addEventListener('click', () => fbFileInput.click());
    fbFileRemoveBtn.addEventListener('click', clearFbFile);

    fbFileInput.addEventListener('change', () => {
      const f = fbFileInput.files && fbFileInput.files[0];
      if (!f) return;
      if (f.size > 15 * 1024 * 1024) {
        fbFileInput.value = '';
        fbStatusBanner.textContent = '⚠️ Ek dosya boyutu en fazla 15 MB olabilir.';
        fbStatusBanner.classList.remove('hidden');
        return;
      }
      fbStatusBanner.classList.add('hidden');
      selectedFbFile = f;
      fbFileChipName.textContent = `📎 ${f.name} (${formatBytes(f.size)})`;
      fbFileChip.classList.remove('hidden');
    });

    fbForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const msg = fbMsgInput.value.trim();
      if (msg.length < 2) {
        fbStatusBanner.textContent = '⚠️ Lütfen göndermek istediğiniz mesajı yazın.';
        fbStatusBanner.classList.remove('hidden');
        return;
      }

      fbSubmitBtn.disabled = true;
      fbAttachBtn.disabled = true;
      fbStatusBanner.classList.add('hidden');

      try {
        let attachmentToken = '';
        if (selectedFbFile) {
          fbSubmitBtn.textContent = 'Dosya yükleniyor...';
          const upRes = await fetch('/api/feedback/attachment', {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
              'Content-Type': 'application/octet-stream',
              'X-Feedback-File': encodeURIComponent(
                JSON.stringify({ filename: selectedFbFile.name, mime: selectedFbFile.type || '' })
              ),
            },
            body: selectedFbFile,
          });
          const upJson = await upRes.json().catch(() => ({}));
          if (!upRes.ok || !upJson.attachmentToken) {
            throw new Error(upJson.error || 'Ek dosya yüklenemedi.');
          }
          attachmentToken = upJson.attachmentToken;
        }

        fbSubmitBtn.textContent = 'Gönderiliyor...';
        const res = await fetch('/api/feedback', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: msg,
            attachmentToken,
            pageTab: state.activeTab,
            websiteUrl: fbHpInput.value,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.error || 'Geri bildirim gönderilemedi.');
        }

        fbMsgInput.value = '';
        fbCharCount.textContent = '0 / 5000';
        clearFbFile();
        closeFeedbackModal();
        showToast('Geri bildiriminiz iletildi. Teşekkür ederiz!');
      } catch (err) {
        fbStatusBanner.textContent = `⚠️ ${err.message || 'Bir hata oluştu.'}`;
        fbStatusBanner.classList.remove('hidden');
      } finally {
        fbSubmitBtn.disabled = false;
        fbAttachBtn.disabled = false;
        fbSubmitBtn.textContent = 'Gönder';
      }
    });

    // --- B) Sol Üst Piya Logosuna 10 Saniye Kesintisiz Basılı Tutma Kilidi ---
    const brandHomeLink = $('brandHomeLink');
    const logoHoldEl = $('piyaSecretLogoHold');
    const SECRET_HOLD_MS = 10000; // Tam 10 saniye
    let holdTimer = null;
    let glowTimer = null;
    let holdPointerId = null;
    let startX = 0;
    let startY = 0;
    let suppressNextBrandClick = false;

    function cancelSecretHold() {
      if (holdTimer) {
        clearTimeout(holdTimer);
        holdTimer = null;
      }
      if (glowTimer) {
        clearTimeout(glowTimer);
        glowTimer = null;
      }
      holdPointerId = null;
      logoHoldEl.classList.remove('secret-holding');
    }

    logoHoldEl.addEventListener('dragstart', (e) => e.preventDefault());
    brandHomeLink.addEventListener('dragstart', (e) => e.preventDefault());

    logoHoldEl.addEventListener('contextmenu', (e) => {
      if (holdTimer) e.preventDefault();
    });

    brandHomeLink.addEventListener('click', (e) => {
      if (suppressNextBrandClick) {
        e.preventDefault();
        e.stopPropagation();
        suppressNextBrandClick = false;
      }
    });

    logoHoldEl.addEventListener('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      cancelSecretHold();
      holdPointerId = e.pointerId;
      startX = e.clientX;
      startY = e.clientY;

      // İlk 3.5 sn hiçbir görsel ipucu verme (rastgele tıklayanlar fark etmesin)
      glowTimer = setTimeout(() => {
        logoHoldEl.classList.add('secret-holding');
      }, 3500);

      holdTimer = setTimeout(() => {
        cancelSecretHold();
        suppressNextBrandClick = true;
        if (navigator.vibrate) {
          try { navigator.vibrate(45); } catch (_) {}
        }
        openAdminAuthModal();
      }, SECRET_HOLD_MS);
    });

    logoHoldEl.addEventListener('pointermove', (e) => {
      if (holdPointerId === null || e.pointerId !== holdPointerId) return;
      if (Math.hypot(e.clientX - startX, e.clientY - startY) > 24) {
        cancelSecretHold();
      }
    });

    ['pointerup', 'pointercancel', 'pointerleave'].forEach((evName) => {
      logoHoldEl.addEventListener(evName, cancelSecretHold);
    });

    // --- C) 2 Aşamalı (E-posta + Şifre + Tek Kullanımlık Kod) Yönetici Girişi ---
    const authModal = $('adminAuthModal');
    const authCloseX = $('adminAuthCloseX');
    const step1Form = $('adminStep1Form');
    const step2Form = $('adminStep2Form');
    const emailInp = $('adminEmailInput');
    const passInp = $('adminPassInput');
    const togglePassBtn = $('adminTogglePassBtn');
    const step1Err = $('adminStep1Error');
    const step1Cancel = $('adminStep1CancelBtn');
    const step1Submit = $('adminStep1SubmitBtn');

    const otpInp = $('adminOtpInput');
    const otpHint = $('adminOtpSentHint');
    const otpTimerEl = $('adminOtpTimer');
    const step2Err = $('adminStep2Error');
    const step2Back = $('adminStep2BackBtn');
    const step2Submit = $('adminStep2SubmitBtn');

    let activeChallengeId = '';
    let otpCountdownId = null;

    // Bellek içi CSRF anahtarı (Asla localStorage/sessionStorage'a yazılmaz!)
    let adminCsrfToken = '';
    let adminSessionIdleTimer = null;
    let adminRemainingSec = 0;
    let cachedFeedbacks = [];
    let cachedAuditLog = [];
    let activeAdminFilter = 'all';
    const previewBlobUrls = [];

    function clearOtpCountdown() {
      if (otpCountdownId) {
        clearInterval(otpCountdownId);
        otpCountdownId = null;
      }
    }

    function openAdminAuthModal() {
      // Aktif oturum zaten açıksa doğrudan paneli göster
      if (adminCsrfToken) {
        openAdminPanel();
        return;
      }
      activeChallengeId = '';
      clearOtpCountdown();
      emailInp.value = '';
      passInp.value = '';
      passInp.type = 'password';
      otpInp.value = '';
      step1Err.classList.add('hidden');
      step2Err.classList.add('hidden');
      step1Form.classList.remove('hidden');
      step2Form.classList.add('hidden');
      authModal.classList.remove('hidden');
      authModal.setAttribute('aria-hidden', 'false');
      setTimeout(() => emailInp.focus(), 60);
    }

    function closeAdminAuthModal() {
      clearOtpCountdown();
      passInp.value = '';
      otpInp.value = '';
      authModal.classList.add('hidden');
      authModal.setAttribute('aria-hidden', 'true');
    }

    authCloseX.addEventListener('click', closeAdminAuthModal);
    step1Cancel.addEventListener('click', closeAdminAuthModal);

    togglePassBtn.addEventListener('click', () => {
      passInp.type = passInp.type === 'password' ? 'text' : 'password';
    });

    step2Back.addEventListener('click', () => {
      clearOtpCountdown();
      activeChallengeId = '';
      otpInp.value = '';
      step2Err.classList.add('hidden');
      step2Form.classList.add('hidden');
      step1Form.classList.remove('hidden');
    });

    step1Form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = emailInp.value.trim();
      const password = passInp.value;
      if (!email || !password) {
        step1Err.textContent = '⚠️ Lütfen e-posta ve yönetici şifrenizi girin.';
        step1Err.classList.remove('hidden');
        return;
      }

      step1Submit.disabled = true;
      step1Submit.textContent = 'Giriş yapılıyor...';
      step1Err.classList.add('hidden');

      try {
        const res = await fetch('/api/admin/login', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password }),
        });
        const data = await res.json().catch(() => ({}));
        passInp.value = ''; // Bellekte şifre bırakma

        if (!res.ok) {
          throw new Error(data.error || 'Kimlik doğrulaması başarısız.');
        }

        // Doğrudan şifreli tek aşamalı giriş — anında Yönetici Panelini aç!
        if (data.csrfToken) {
          adminCsrfToken = data.csrfToken;
          activeChallengeId = '';
          closeAdminAuthModal();
          startAdminSessionCountdown(Number(data.idleTimeoutSec) || 1800);
          openAdminPanel();
          return;
        }

        if (!data.challengeId) {
          throw new Error(data.error || 'Kimlik doğrulaması başarısız.');
        }

        activeChallengeId = data.challengeId;
        otpHint.textContent = `${data.maskedEmail || 'Yönetici e-posta'} adresinize doğrulama kodu gönderildi.`;
        step1Form.classList.add('hidden');
        step2Form.classList.remove('hidden');
        otpInp.value = '';
        otpInp.focus();

        let rem = Number(data.expiresInSec) || 300;
        otpTimerEl.textContent = formatTime(rem);
        clearOtpCountdown();
        otpCountdownId = setInterval(() => {
          rem -= 1;
          if (rem <= 0) {
            clearOtpCountdown();
            otpTimerEl.textContent = 'Süre Doldu';
          } else {
            otpTimerEl.textContent = formatTime(rem);
          }
        }, 1000);
      } catch (err) {
        step1Err.textContent = `⚠️ ${err.message}`;
        step1Err.classList.remove('hidden');
      } finally {
        step1Submit.disabled = false;
        step1Submit.textContent = 'Giriş Yap ve Paneli Aç →';
      }
    });

    step2Form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const code = otpInp.value.trim();
      if (!code || !activeChallengeId) {
        step2Err.textContent = '⚠️ Lütfen e-postanıza gelen kodu girin.';
        step2Err.classList.remove('hidden');
        return;
      }

      step2Submit.disabled = true;
      step2Submit.textContent = 'Kontrol ediliyor...';
      step2Err.classList.add('hidden');

      try {
        const res = await fetch('/api/admin/verify-otp', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ challengeId: activeChallengeId, code }),
        });
        const data = await res.json().catch(() => ({}));
        otpInp.value = '';

        if (!res.ok || !data.csrfToken) {
          throw new Error(data.error || 'Doğrulama kodu geçersiz.');
        }

        adminCsrfToken = data.csrfToken;
        activeChallengeId = '';
        closeAdminAuthModal();
        startAdminSessionCountdown(Number(data.idleTimeoutSec) || 1800);
        openAdminPanel();
      } catch (err) {
        step2Err.textContent = `⚠️ ${err.message}`;
        step2Err.classList.remove('hidden');
      } finally {
        step2Submit.disabled = false;
        step2Submit.textContent = 'Doğrula ve Paneli Aç';
      }
    });

    // --- D) Yönetici Paneli & Geri Bildirim Yönetimi ---
    const panelModal = $('adminPanelModal');
    const sessionBadge = $('adminSessionBadge');
    const setupWarning = $('adminSetupWarning');
    const refreshBtn = $('adminRefreshBtn');
    const logoutBtn = $('adminLogoutBtn');
    const searchInp = $('adminSearchInput');
    const listEl = $('adminFeedbackList');
    const secLogEl = $('adminSecurityLogBox');

    function revokePreviewBlobs() {
      while (previewBlobUrls.length) {
        URL.revokeObjectURL(previewBlobUrls.pop());
      }
    }

    function startAdminSessionCountdown(sec) {
      adminRemainingSec = sec;
      if (adminSessionIdleTimer) clearInterval(adminSessionIdleTimer);
      adminSessionIdleTimer = setInterval(() => {
        adminRemainingSec -= 1;
        if (adminRemainingSec <= 0) {
          forceLockAdminPanel('Hareketsizlik nedeniyle yönetici oturumu otomatik kilitlendi.');
        } else {
          sessionBadge.textContent = `🔒 Otomatik Kilit: ${formatTime(adminRemainingSec)}`;
        }
      }, 1000);
    }

    function forceLockAdminPanel(reasonMsg = '') {
      if (adminSessionIdleTimer) {
        clearInterval(adminSessionIdleTimer);
        adminSessionIdleTimer = null;
      }
      adminCsrfToken = '';
      cachedFeedbacks = [];
      cachedAuditLog = [];
      revokePreviewBlobs();
      listEl.innerHTML = '';
      secLogEl.innerHTML = '';
      panelModal.classList.add('hidden');
      panelModal.setAttribute('aria-hidden', 'true');
      if (reasonMsg) showToast(reasonMsg);
    }

    function openAdminPanel() {
      panelModal.classList.remove('hidden');
      panelModal.setAttribute('aria-hidden', 'false');
      fetchAdminFeedbacks();
    }

    async function adminApiFetch(url, options = {}) {
      const headers = {
        ...(options.headers || {}),
        'X-Pi-Csrf': adminCsrfToken,
      };
      const res = await fetch(url, {
        ...options,
        credentials: 'same-origin',
        headers,
      });
      if (res.status === 401 || res.status === 403) {
        forceLockAdminPanel('Yönetici oturumu sona erdi. Lütfen yeniden giriş yapın.');
        throw new Error('Oturum sona erdi.');
      }
      adminRemainingSec = 1800; // Etkinlikte 30 dk sayacı tazele
      return res;
    }

    async function fetchAdminFeedbacks() {
      listEl.innerHTML = '<p class="empty-hint">Geri bildirimler güvenli bağlantı üzerinden yükleniyor...</p>';
      try {
        const res = await adminApiFetch('/api/admin/feedbacks', { method: 'GET' });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Veriler alınamadı.');

        setupWarning.classList.toggle('hidden', !data.setupRequired);
        cachedFeedbacks = Array.isArray(data.feedbacks) ? data.feedbacks : [];
        cachedAuditLog = Array.isArray(data.auditLog) ? data.auditLog : [];
        updateAdminStats();
        renderAdminView();
      } catch (err) {
        if (adminCsrfToken) {
          listEl.innerHTML = `<div class="error-banner">⚠️ ${escapeHtml(err.message)}</div>`;
        }
      }
    }

    function updateAdminStats() {
      $('admStatTotal').textContent = String(cachedFeedbacks.length);
      $('admStatUnread').textContent = String(cachedFeedbacks.filter((f) => !f.is_read).length);
      $('admStatFiles').textContent = String(cachedFeedbacks.filter((f) => Boolean(f.attachment_path)).length);
    }

    function renderAdminView() {
      revokePreviewBlobs();

      if (activeAdminFilter === 'security') {
        listEl.classList.add('hidden');
        secLogEl.classList.remove('hidden');
        secLogEl.innerHTML = '';
        if (!cachedAuditLog.length) {
          secLogEl.innerHTML = '<p class="empty-hint">Henüz güvenlik olayı kaydı bulunmuyor.</p>';
          return;
        }
        for (const ev of cachedAuditLog) {
          const row = document.createElement('div');
          row.className = 'admin-fb-card';
          const dt = ev.time ? new Date(ev.time).toLocaleString('tr-TR') : '';
          row.innerHTML = `
            <div class="admin-fb-top">
              <span class="meta-chip">${escapeHtml(ev.type)}</span>
              <small style="color:var(--text-muted);">${escapeHtml(dt)} • IP: ${escapeHtml(ev.ip || '-')}</small>
            </div>
          `;
          const p = document.createElement('p');
          p.className = 'admin-fb-msg';
          p.textContent = ev.detail || '';
          row.appendChild(p);
          secLogEl.appendChild(row);
        }
        return;
      }

      secLogEl.classList.add('hidden');
      listEl.classList.remove('hidden');
      listEl.innerHTML = '';

      const q = searchInp.value.trim().toLowerCase();
      const filtered = cachedFeedbacks.filter((item) => {
        if (activeAdminFilter === 'unread' && item.is_read) return false;
        if (activeAdminFilter === 'files' && !item.attachment_path) return false;
        if (q) {
          const hay = `${item.message || ''} ${item.attachment_name || ''}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

      if (!filtered.length) {
        listEl.innerHTML = '<p class="empty-hint">Bu filtreye uygun geri bildirim bulunmuyor.</p>';
        return;
      }

      for (const fb of filtered) {
        const card = document.createElement('article');
        card.className = `admin-fb-card ${fb.is_read ? '' : 'unread'}`;

        const top = document.createElement('div');
        top.className = 'admin-fb-top';

        const chipsWrap = document.createElement('div');
        chipsWrap.className = 'meta-chips';
        chipsWrap.style.marginTop = '0';

        const dateStr = fb.created_at ? new Date(fb.created_at).toLocaleString('tr-TR') : '';
        chipsWrap.innerHTML = `
          ${fb.is_read ? '<span class="meta-chip">Okundu</span>' : '<span class="meta-chip" style="background:rgba(255,46,147,0.22);color:#FF85C0;border-color:rgba(255,46,147,0.45);">YENİ</span>'}
          <span class="meta-chip">🕒 ${escapeHtml(dateStr)}</span>
          ${fb.client_hint ? `<span class="meta-chip">💻 ${escapeHtml(fb.client_hint)}</span>` : ''}
          ${fb.page_tab ? `<span class="meta-chip">📌 Sekme: ${escapeHtml(fb.page_tab)}</span>` : ''}
        `;

        const actionsWrap = document.createElement('div');
        actionsWrap.className = 'inline-row';

        const toggleReadBtn = document.createElement('button');
        toggleReadBtn.type = 'button';
        toggleReadBtn.className = 'btn btn-ghost btn-sm';
        toggleReadBtn.textContent = fb.is_read ? 'Okunmadı Yap' : '✓ Okundu İşaretle';
        toggleReadBtn.addEventListener('click', async () => {
          toggleReadBtn.disabled = true;
          try {
            const r = await adminApiFetch(`/api/admin/feedbacks/${encodeURIComponent(fb.id)}`, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ is_read: !fb.is_read }),
            });
            if (r.ok) {
              fb.is_read = !fb.is_read;
              updateAdminStats();
              renderAdminView();
            }
          } catch (_) {}
        });

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn btn-subtle btn-sm';
        delBtn.textContent = '🗑️ Sil';
        delBtn.addEventListener('click', async () => {
          if (!window.confirm('Bu geri bildirimi (ve varsa ek dosyasını) kalıcı olarak silmek istiyor musunuz?')) {
            return;
          }
          delBtn.disabled = true;
          try {
            const r = await adminApiFetch(`/api/admin/feedbacks/${encodeURIComponent(fb.id)}`, {
              method: 'DELETE',
            });
            if (r.ok) {
              cachedFeedbacks = cachedFeedbacks.filter((x) => x.id !== fb.id);
              updateAdminStats();
              renderAdminView();
              showToast('Geri bildirim silindi.');
            }
          } catch (_) {}
        });

        actionsWrap.append(toggleReadBtn, delBtn);
        top.append(chipsWrap, actionsWrap);

        // XSS Korumalı Mesaj Metni (textContent)
        const msgP = document.createElement('p');
        msgP.className = 'admin-fb-msg';
        msgP.textContent = fb.message || '';

        card.append(top, msgP);

        // Varsa Ek Dosya Kutusu
        if (fb.attachment_path) {
          const attBox = document.createElement('div');
          attBox.className = 'admin-fb-attachment';

          const attRow = document.createElement('div');
          attRow.className = 'admin-fb-top';

          const attLabel = document.createElement('span');
          attLabel.style.fontSize = '0.82rem';
          attLabel.style.fontWeight = '700';
          attLabel.textContent = `📎 ${fb.attachment_name || 'ek-dosya'} (${formatBytes(fb.attachment_size || 0)})`;

          const attBtns = document.createElement('div');
          attBtns.className = 'inline-row';

          const isSafeImg = /\.(png|jpe?g|webp|gif|bmp)$/i.test(fb.attachment_name || fb.attachment_path);
          if (isSafeImg) {
            const prevBtn = document.createElement('button');
            prevBtn.type = 'button';
            prevBtn.className = 'btn btn-ghost btn-sm';
            prevBtn.textContent = '👁️ Ön İzle';
            prevBtn.addEventListener('click', async () => {
              prevBtn.disabled = true;
              try {
                const r = await adminApiFetch(`/api/admin/feedback-file/${encodeURIComponent(fb.id)}`);
                if (!r.ok) throw new Error('Görsel alınamadı.');
                const blob = await r.blob();
                const bUrl = URL.createObjectURL(blob);
                previewBlobUrls.push(bUrl);
                const img = document.createElement('img');
                img.className = 'admin-att-preview-img';
                img.src = bUrl;
                img.alt = 'Ek görsel';
                attBox.appendChild(img);
                prevBtn.remove();
              } catch (err) {
                prevBtn.disabled = false;
                showToast(err.message || 'Ön izleme başarısız.');
              }
            });
            attBtns.appendChild(prevBtn);
          }

          const dlAttBtn = document.createElement('button');
          dlAttBtn.type = 'button';
          dlAttBtn.className = 'btn btn-download btn-sm';
          dlAttBtn.textContent = '⬇️ Dosyayı İndir';
          dlAttBtn.addEventListener('click', async () => {
            dlAttBtn.disabled = true;
            try {
              const r = await adminApiFetch(`/api/admin/feedback-file/${encodeURIComponent(fb.id)}`);
              if (!r.ok) throw new Error('Dosya indirilemedi.');
              const blob = await r.blob();
              const bUrl = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = bUrl;
              a.download = fb.attachment_name || 'geri-bildirim-eki';
              document.body.appendChild(a);
              a.click();
              a.remove();
              setTimeout(() => URL.revokeObjectURL(bUrl), 12000);
            } catch (err) {
              showToast(err.message || 'İndirme hatası.');
            } finally {
              dlAttBtn.disabled = false;
            }
          });

          attBtns.appendChild(dlAttBtn);
          attRow.append(attLabel, attBtns);
          attBox.appendChild(attRow);
          card.appendChild(attBox);
        }

        listEl.appendChild(card);
      }
    }

    document.querySelectorAll('.js-adm-filter').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeAdminFilter = btn.dataset.filter;
        document.querySelectorAll('.js-adm-filter').forEach((b) => b.classList.toggle('active', b === btn));
        renderAdminView();
      });
    });

    searchInp.addEventListener('input', renderAdminView);
    refreshBtn.addEventListener('click', fetchAdminFeedbacks);

    logoutBtn.addEventListener('click', async () => {
      try {
        await fetch('/api/admin/logout', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'X-Pi-Csrf': adminCsrfToken },
        });
      } catch (_) {}
      forceLockAdminPanel('Yönetici oturumu güvenli şekilde kapatıldı.');
    });

    // E-postadaki "Oturum aç" bağlantısına tıklandığında (Site URL ayarlandıysa) URL hash'ini otomatik yakalayıp doğrula
    if (window.location.hash && window.location.hash.includes('access_token=')) {
      const fullCallbackUrl = window.location.href;
      try {
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
      } catch (_) {}

      (async () => {
        try {
          const res = await fetch('/api/admin/verify-otp', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ challengeId: activeChallengeId || '', code: fullCallbackUrl }),
          });
          const data = await res.json().catch(() => ({}));
          if (res.ok && data.csrfToken) {
            adminCsrfToken = data.csrfToken;
            activeChallengeId = '';
            closeAdminAuthModal();
            startAdminSessionCountdown(Number(data.idleTimeoutSec) || 1800);
            openAdminPanel();
          } else if (data.error) {
            showToast(data.error);
          }
        } catch (_) {}
      })();
    }
  }

  // Tüm Sistemleri Başlat
  initThemeAndTabs();
  initAudioStudioBindings();
  initVideoStudioBindings();
  initMixerBindings();
  initSpectrumBindings();
  initToolkitBindings();
  initLiveRecorderBindings();
  initGlobalDragAndVault();
  initGuideSystem();
  initFeedbackAndSecretAdmin();
  checkEngine();
})();
