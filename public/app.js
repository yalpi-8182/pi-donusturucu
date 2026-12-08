/**
 * Pi Dönüştürücü — İstemci Uygulama Mantığı
 * Özellikler:
 * - Çoklu MP4 Sürükle-Bırak & Yapıştırma
 * - Otomatik Video Kare Kapağı & Süre Analizi
 * - Ses Kırpma (Başlangıç/Bitiş), Ses Güçlendirme (%50-%200), Akıllı Ses Dengeleme, Fade In/Out
 * - ID3 Şarkı Adı, Sanatçı, Albüm & Özel Kapak Fotoğrafı Gömmeli 128-320 kbps MP3 Dönüşümü
 * - Canlı İlerleme (Yükleme + FFmpeg SSE) & Ön Dinleme Oynatıcısı
 * - Tek Tıkla Direkt İndirme, Klasör Seçerek Kaydet (Farklı Kaydet), Otomatik İndir ve Toplu ZIP İndirme
 */

(() => {
  const state = {
    items: [], // Dosya kuyruğu
    globalBitrate: 320,
    embedCover: true,
    normalizeAudio: false,
    autoDownload: false,
    serverFfmpegReady: false,
    supportsSavePicker: typeof window.showSaveFilePicker === 'function',
  };

  // DOM Referansları
  const els = {
    html: document.documentElement,
    themeToggleBtn: document.getElementById('themeToggleBtn'),
    iconSun: document.getElementById('iconSun'),
    iconMoon: document.getElementById('iconMoon'),
    engineBadgeText: document.getElementById('engineBadgeText'),
    autoDownloadToggle: document.getElementById('autoDownloadToggle'),
    globalCoverCheck: document.getElementById('globalCoverCheck'),
    globalNormalizeCheck: document.getElementById('globalNormalizeCheck'),
    segButtons: Array.from(document.querySelectorAll('.seg-btn')),
    dropZone: document.getElementById('dropZone'),
    fileInput: document.getElementById('fileInput'),
    selectFilesBtn: document.getElementById('selectFilesBtn'),
    addMoreBtn: document.getElementById('addMoreBtn'),
    convertAllBtn: document.getElementById('convertAllBtn'),
    convertAllBtnText: document.getElementById('convertAllBtnText'),
    downloadZipBtn: document.getElementById('downloadZipBtn'),
    clearAllBtn: document.getElementById('clearAllBtn'),
    queueHeader: document.getElementById('queueHeader'),
    queueCountBadge: document.getElementById('queueCountBadge'),
    queueStatusSummary: document.getElementById('queueStatusSummary'),
    fileList: document.getElementById('fileList'),
    globalDropOverlay: document.getElementById('globalDropOverlay'),
    toastContainer: document.getElementById('toastContainer'),
  };

  // Yardımcı Fonksiyonlar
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
    const noExt = String(name || 'pi-ses').replace(/\.[^/.]+$/, '');
    const cleaned = noExt.replace(/[<>:"/\\|?*\x00-\x1F]/g, ' ').replace(/\s+/g, ' ').trim();
    return cleaned || 'pi-donusturucu-ses';
  }

  function guessMetadataFromFilename(baseName) {
    const sepIdx = baseName.indexOf(' - ');
    if (sepIdx > 0 && sepIdx < baseName.length - 3) {
      return {
        artist: baseName.slice(0, sepIdx).trim(),
        title: baseName.slice(sepIdx + 3).trim(),
      };
    }
    return {
      artist: '',
      title: baseName,
    };
  }

  function showToast(message) {
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = message;
    els.toastContainer.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateY(8px)';
      el.style.transition = 'all 0.2s ease';
      setTimeout(() => el.remove(), 220);
    }, 3200);
  }

  // Tema Yönetimi (Piya Koyu Neon / Piya Açık Mod)
  function initThemeAndPrefs() {
    const savedTheme = localStorage.getItem('pi_theme') || 'dark';
    applyTheme(savedTheme);

    const savedAutoDl = localStorage.getItem('pi_auto_download') === '1';
    state.autoDownload = savedAutoDl;
    els.autoDownloadToggle.checked = savedAutoDl;

    els.themeToggleBtn.addEventListener('click', () => {
      const next = els.html.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      applyTheme(next);
      localStorage.setItem('pi_theme', next);
    });

    els.autoDownloadToggle.addEventListener('change', () => {
      state.autoDownload = els.autoDownloadToggle.checked;
      localStorage.setItem('pi_auto_download', state.autoDownload ? '1' : '0');
      showToast(
        state.autoDownload
          ? 'Otomatik indirme açıldı: Dönüşen MP3 anında indirilecek.'
          : 'Otomatik indirme kapatıldı.'
      );
    });

    els.globalCoverCheck.addEventListener('change', () => {
      state.embedCover = els.globalCoverCheck.checked;
      for (const item of state.items) {
        if (item.status === 'idle') item.embedCover = state.embedCover;
      }
    });

    els.globalNormalizeCheck.addEventListener('change', () => {
      state.normalizeAudio = els.globalNormalizeCheck.checked;
      for (const item of state.items) {
        if (item.status === 'idle') item.normalize = state.normalizeAudio;
      }
    });

    els.segButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const kbps = Number(btn.dataset.bitrate) || 320;
        state.globalBitrate = kbps;
        els.segButtons.forEach((b) => b.classList.toggle('active', b === btn));

        for (const item of state.items) {
          if (item.status === 'idle' || item.status === 'error') {
            item.bitrate = kbps;
            updateCardMetaUI(item);
          }
        }
      });
    });
  }

  function applyTheme(theme) {
    els.html.setAttribute('data-theme', theme);
    const isLight = theme === 'light';
    els.iconSun.classList.toggle('hidden', isLight);
    els.iconMoon.classList.toggle('hidden', !isLight);
  }

  // Motor Sağlık Kontrolü
  async function checkEngine() {
    try {
      const res = await fetch('/api/health', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        if (data && data.ffmpegAvailable) {
          state.serverFfmpegReady = true;
          els.engineBadgeText.textContent = 'Stüdyo Ses Motoru Hazır';
          return;
        }
      }
    } catch (_) {}
    state.serverFfmpegReady = false;
    els.engineBadgeText.textContent = 'Tarayıcı İçi Ses Motoru Aktif';
  }

  // Video Önizleme Karesi ve Süresini Tarayıcıda Hızla Çıkar
  function inspectVideoFileClient(item) {
    return new Promise((resolve) => {
      const url = item.localObjectUrl;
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

      const timeout = setTimeout(finish, 4500);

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
            const ctx = canvas.getContext('2d');
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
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

      video.src = url;
    });
  }

  // Dosya Ekleme Akışı
  async function addFiles(fileList) {
    const incoming = Array.from(fileList || []);
    if (incoming.length === 0) return;

    const validFiles = incoming.filter((f) => {
      const ext = (f.name.split('.').pop() || '').toLowerCase();
      const allowedExts = ['mp4', 'm4v', 'mov', 'webm', 'mkv', 'avi', '3gp', 'mpeg', 'mpg', 'ts'];
      return f.type.startsWith('video/') || allowedExts.includes(ext) || f.type === 'audio/mp4';
    });

    if (validFiles.length === 0) {
      showToast('Lütfen geçerli bir MP4 veya video dosyası seçin.');
      return;
    }

    const newItems = [];
    for (const file of validFiles) {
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
        bitrate: state.globalBitrate,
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
        localObjectUrl: URL.createObjectURL(file),
        status: 'idle', // idle | converting | done | error
        progress: 0,
        stage: 'Dönüştürmeye hazır',
        error: null,
        jobId: null,
        clientBlob: null,
        clientBlobUrl: null,
        studioOpen: false,
        dom: null,
      };

      state.items.push(item);
      newItems.push(item);
      const cardEl = createCardElement(item);
      els.fileList.appendChild(cardEl);
    }

    syncGlobalQueueUI();

    // Arka planda küçük resim ve süre bilgilerini yakala
    for (const item of newItems) {
      inspectVideoFileClient(item).then(() => {
        updateCardThumbAndDuration(item);
        updateCardMetaUI(item);
        syncStudioInputs(item);
      });
    }
  }

  // Kart DOM Oluşturucu
  function createCardElement(item) {
    const card = document.createElement('article');
    card.className = 'file-card';
    card.id = `card_${item.id}`;

    card.innerHTML = `
      <div class="file-card-top">
        <div class="thumb-box">
          <span class="thumb-fallback">🎵</span>
          <img class="thumb-img hidden" alt="Video önizleme" />
          <span class="duration-chip hidden">00:00</span>
        </div>

        <div class="file-info">
          <div class="filename-edit-row">
            <div class="filename-input-wrap" title="İndirilecek MP3 dosyasının adını buradan değiştirebilirsiniz">
              <input type="text" class="filename-input" aria-label="Çıktı MP3 dosya adı" />
              <span class="ext-badge">.mp3</span>
            </div>
          </div>

          <div class="meta-chips"></div>
        </div>

        <div class="card-right-actions">
          <button type="button" class="btn btn-ghost btn-sm js-studio-btn" title="Ses kırpma, ses yükseltme ve şarkı etiketlerini düzenle">
            ✂️ Ayarlar &amp; Kırp
          </button>
          <button type="button" class="btn btn-primary btn-sm js-convert-btn">
            MP3'e Çevir
          </button>
          <button type="button" class="btn btn-subtle btn-sm js-remove-btn" title="Listeden Kaldır" aria-label="Dosyayı Kaldır">
            ✕
          </button>
        </div>
      </div>

      <!-- Gelişmiş Stüdyo Çekmecesi -->
      <div class="studio-drawer hidden js-studio-drawer">
        <div class="studio-box">
          <h4 class="studio-title">
            <span>🎬 Video Ön İzleme &amp; Ses Kırpma</span>
            <button type="button" class="btn btn-ghost btn-sm js-grab-cover-btn" style="padding:4px 9px;font-size:0.73rem;">
              📸 Bu Kareyi Kapak Yap
            </button>
          </h4>
          <video class="preview-video js-preview-video" controls preload="metadata"></video>
          <div class="trim-inputs-row">
            <div class="field-group">
              <label>Başlangıç (dk:sn)</label>
              <div style="display:flex;gap:5px;">
                <input type="text" class="studio-input js-trim-start" value="00:00" />
                <button type="button" class="btn btn-ghost btn-sm js-set-start-btn" title="Videonun şu anki saniyesini başlangıç yap" style="padding:6px 8px;">📍</button>
              </div>
            </div>
            <div class="field-group">
              <label>Bitiş (dk:sn)</label>
              <div style="display:flex;gap:5px;">
                <input type="text" class="studio-input js-trim-end" value="00:00" />
                <button type="button" class="btn btn-ghost btn-sm js-set-end-btn" title="Videonun şu anki saniyesini bitiş yap" style="padding:6px 8px;">🏁</button>
              </div>
            </div>
            <button type="button" class="btn btn-subtle btn-sm js-reset-trim-btn" title="Kırpmayı Sıfırla">
              Sıfırla
            </button>
          </div>
        </div>

        <div class="studio-box">
          <h4 class="studio-title">
            <span>🎛️ Ses Seviyesi, Efekt &amp; MP3 Etiketleri</span>
          </h4>

          <div class="field-group">
            <label>Ses Güçlendirme (Volume: %50 – %200)</label>
            <div class="slider-row">
              <input type="range" min="50" max="200" step="5" value="100" class="js-vol-slider" />
              <span class="slider-val js-vol-val">%100</span>
            </div>
          </div>

          <div class="two-col-fields">
            <div class="field-group">
              <label>Yumuşak Giriş (Fade In)</label>
              <select class="studio-select js-fade-in">
                <option value="0">Kapalı</option>
                <option value="1">1 Saniye</option>
                <option value="2">2 Saniye</option>
                <option value="3">3 Saniye</option>
                <option value="5">5 Saniye</option>
              </select>
            </div>
            <div class="field-group">
              <label>Yumuşak Çıkış (Fade Out)</label>
              <select class="studio-select js-fade-out">
                <option value="0">Kapalı</option>
                <option value="1">1 Saniye</option>
                <option value="2">2 Saniye</option>
                <option value="3">3 Saniye</option>
                <option value="5">5 Saniye</option>
              </select>
            </div>
          </div>

          <div class="two-col-fields">
            <div class="field-group">
              <label>Şarkı / Kayıt Adı (ID3)</label>
              <input type="text" class="studio-input js-tag-title" placeholder="Şarkı adı" />
            </div>
            <div class="field-group">
              <label>Sanatçı / Konuşmacı</label>
              <input type="text" class="studio-input js-tag-artist" placeholder="Sanatçı adı" />
            </div>
          </div>

          <div class="two-col-fields">
            <div class="field-group">
              <label>Kanal &amp; Örnekleme</label>
              <select class="studio-select js-channel-rate">
                <option value="2_44100">Stereo • 44.1 kHz (CD)</option>
                <option value="2_48000">Stereo • 48 kHz (Stüdyo)</option>
                <option value="1_44100">Mono • 44.1 kHz (Konuşma)</option>
              </select>
            </div>
            <div class="field-group">
              <label>Özel Kapak Görseli</label>
              <input type="file" accept="image/*" class="js-custom-cover-input" hidden />
              <button type="button" class="btn btn-ghost btn-sm js-pick-cover-btn" style="width:100%;">
                🖼️ Görsel Seç
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- Canlı Dönüşüm İlerleme Çubuğu -->
      <div class="progress-area hidden js-progress-area">
        <div class="progress-meta">
          <span class="js-progress-stage">Hazırlanıyor...</span>
          <span class="progress-pct js-progress-pct">%0</span>
        </div>
        <div class="progress-track">
          <div class="progress-fill js-progress-fill"></div>
        </div>
      </div>

      <!-- Hata Mesajı -->
      <div class="error-banner hidden js-error-banner"></div>

      <!-- Dönüşüm Tamamlandığında Açılan Konforlu İndirme & Ön Dinleme Barı -->
      <div class="result-download-bar hidden js-result-bar">
        <div class="audio-preview-row">
          <span class="audio-preview-label">🎧 Ön Dinleme:</span>
          <audio controls preload="metadata" class="audio-player-el js-audio-player"></audio>
        </div>

        <div class="download-buttons-row">
          <div class="download-primary-group">
            <button type="button" class="btn btn-download js-download-btn">
              <svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
                <polyline points="7 10 12 15 17 10"></polyline>
                <line x1="12" y1="15" x2="12" y2="3"></line>
              </svg>
              <span class="js-download-btn-text">MP3 Olarak İndir</span>
            </button>

            <button type="button" class="btn btn-ghost btn-md js-save-as-btn ${state.supportsSavePicker ? '' : 'hidden'}" title="İstediğiniz klasörü (Masaüstü, Müzikler vb.) seçerek kaydedin">
              📂 Klasör Seçerek Kaydet
            </button>
          </div>

          <button type="button" class="btn btn-ghost btn-sm js-reconvert-btn" title="Ayarları değiştirip tekrar MP3 üret">
            🔄 Yeniden Dönüştür
          </button>
        </div>
      </div>
    `;

    const dom = {
      card,
      thumbImg: card.querySelector('.thumb-img'),
      thumbFallback: card.querySelector('.thumb-fallback'),
      durationChip: card.querySelector('.duration-chip'),
      filenameInput: card.querySelector('.filename-input'),
      metaChips: card.querySelector('.meta-chips'),
      studioBtn: card.querySelector('.js-studio-btn'),
      convertBtn: card.querySelector('.js-convert-btn'),
      removeBtn: card.querySelector('.js-remove-btn'),
      studioDrawer: card.querySelector('.js-studio-drawer'),
      previewVideo: card.querySelector('.js-preview-video'),
      grabCoverBtn: card.querySelector('.js-grab-cover-btn'),
      trimStartInput: card.querySelector('.js-trim-start'),
      trimEndInput: card.querySelector('.js-trim-end'),
      setStartBtn: card.querySelector('.js-set-start-btn'),
      setEndBtn: card.querySelector('.js-set-end-btn'),
      resetTrimBtn: card.querySelector('.js-reset-trim-btn'),
      volSlider: card.querySelector('.js-vol-slider'),
      volVal: card.querySelector('.js-vol-val'),
      fadeInSelect: card.querySelector('.js-fade-in'),
      fadeOutSelect: card.querySelector('.js-fade-out'),
      tagTitle: card.querySelector('.js-tag-title'),
      tagArtist: card.querySelector('.js-tag-artist'),
      channelRateSelect: card.querySelector('.js-channel-rate'),
      customCoverInput: card.querySelector('.js-custom-cover-input'),
      pickCoverBtn: card.querySelector('.js-pick-cover-btn'),
      progressArea: card.querySelector('.js-progress-area'),
      progressStage: card.querySelector('.js-progress-stage'),
      progressPct: card.querySelector('.js-progress-pct'),
      progressFill: card.querySelector('.js-progress-fill'),
      errorBanner: card.querySelector('.js-error-banner'),
      resultBar: card.querySelector('.js-result-bar'),
      audioPlayer: card.querySelector('.js-audio-player'),
      downloadBtn: card.querySelector('.js-download-btn'),
      downloadBtnText: card.querySelector('.js-download-btn-text'),
      saveAsBtn: card.querySelector('.js-save-as-btn'),
      reconvertBtn: card.querySelector('.js-reconvert-btn'),
    };
    item.dom = dom;

    // Başlangıç Değerleri
    dom.filenameInput.value = item.outputBaseName;
    dom.tagTitle.value = item.title;
    dom.tagArtist.value = item.artist;
    updateCardMetaUI(item);

    // Olay Dinleyicileri
    dom.filenameInput.addEventListener('input', () => {
      item.outputBaseName = sanitizeBaseName(dom.filenameInput.value);
    });

    dom.filenameInput.addEventListener('blur', () => {
      dom.filenameInput.value = item.outputBaseName;
    });

    dom.studioBtn.addEventListener('click', () => {
      item.studioOpen = !item.studioOpen;
      dom.studioDrawer.classList.toggle('hidden', !item.studioOpen);
      if (item.studioOpen && !dom.previewVideo.src) {
        dom.previewVideo.src = item.localObjectUrl;
      }
    });

    dom.grabCoverBtn.addEventListener('click', () => {
      const v = dom.previewVideo;
      if (!v || v.readyState < 2 || v.videoWidth === 0) {
        showToast('Önce videoyu oynatıp istediğiniz karede duraklatın.');
        return;
      }
      item.coverTime = v.currentTime;
      item.customCoverFile = null;
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 360 / v.videoWidth);
      canvas.width = Math.max(1, Math.round(v.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(v.videoHeight * scale));
      canvas.getContext('2d').drawImage(v, 0, 0, canvas.width, canvas.height);
      item.thumbDataUrl = canvas.toDataURL('image/jpeg', 0.85);
      updateCardThumbAndDuration(item);
      showToast(`Kapak karesi ${formatTime(v.currentTime)} anına ayarlandı.`);
    });

    dom.setStartBtn.addEventListener('click', () => {
      const cur = dom.previewVideo.currentTime || 0;
      item.trimStart = Math.max(0, Math.min(cur, (item.trimEnd || item.duration || cur) - 0.2));
      dom.trimStartInput.value = formatTime(item.trimStart);
      updateCardMetaUI(item);
    });

    dom.setEndBtn.addEventListener('click', () => {
      const cur = dom.previewVideo.currentTime || item.duration || 0;
      if (cur > item.trimStart + 0.2) {
        item.trimEnd = cur;
        dom.trimEndInput.value = formatTime(item.trimEnd);
        updateCardMetaUI(item);
      }
    });

    dom.trimStartInput.addEventListener('change', () => {
      const parsed = parseTimeInput(dom.trimStartInput.value);
      const maxEnd = item.trimEnd > 0 ? item.trimEnd : item.duration;
      item.trimStart = maxEnd > 0 ? Math.min(parsed, Math.max(0, maxEnd - 0.5)) : parsed;
      dom.trimStartInput.value = formatTime(item.trimStart);
      updateCardMetaUI(item);
    });

    dom.trimEndInput.addEventListener('change', () => {
      const parsed = parseTimeInput(dom.trimEndInput.value);
      const maxDur = item.duration > 0 ? item.duration : parsed;
      item.trimEnd = Math.max(item.trimStart + 0.5, Math.min(parsed || maxDur, maxDur));
      dom.trimEndInput.value = formatTime(item.trimEnd);
      updateCardMetaUI(item);
    });

    dom.resetTrimBtn.addEventListener('click', () => {
      item.trimStart = 0;
      item.trimEnd = item.duration || 0;
      syncStudioInputs(item);
      updateCardMetaUI(item);
    });

    dom.volSlider.addEventListener('input', () => {
      item.volume = Number(dom.volSlider.value) || 100;
      dom.volVal.textContent = `%${item.volume}`;
      updateCardMetaUI(item);
    });

    dom.fadeInSelect.addEventListener('change', () => {
      item.fadeIn = Number(dom.fadeInSelect.value) || 0;
    });

    dom.fadeOutSelect.addEventListener('change', () => {
      item.fadeOut = Number(dom.fadeOutSelect.value) || 0;
    });

    dom.tagTitle.addEventListener('input', () => {
      item.title = dom.tagTitle.value;
    });

    dom.tagArtist.addEventListener('input', () => {
      item.artist = dom.tagArtist.value;
    });

    dom.channelRateSelect.addEventListener('change', () => {
      const [ch, sr] = dom.channelRateSelect.value.split('_').map(Number);
      item.channels = ch || 2;
      item.sampleRate = sr || 44100;
    });

    dom.pickCoverBtn.addEventListener('click', () => {
      dom.customCoverInput.click();
    });

    dom.customCoverInput.addEventListener('change', () => {
      const f = dom.customCoverInput.files && dom.customCoverInput.files[0];
      if (!f) return;
      item.customCoverFile = f;
      const reader = new FileReader();
      reader.onload = () => {
        item.thumbDataUrl = String(reader.result || '');
        updateCardThumbAndDuration(item);
        showToast('Özel kapak görseli seçildi.');
      };
      reader.readAsDataURL(f);
    });

    dom.convertBtn.addEventListener('click', () => {
      convertSingleItem(item);
    });

    dom.reconvertBtn.addEventListener('click', () => {
      dom.audioPlayer.pause();
      convertSingleItem(item);
    });

    dom.downloadBtn.addEventListener('click', () => {
      triggerDirectDownload(item);
    });

    dom.saveAsBtn.addEventListener('click', () => {
      triggerSaveAsPicker(item);
    });

    dom.removeBtn.addEventListener('click', () => {
      removeItem(item.id);
    });

    return card;
  }

  function syncStudioInputs(item) {
    if (!item.dom) return;
    item.dom.trimStartInput.value = formatTime(item.trimStart);
    item.dom.trimEndInput.value = formatTime(item.trimEnd || item.duration || 0);
  }

  function updateCardThumbAndDuration(item) {
    if (!item.dom) return;
    const { thumbImg, thumbFallback, durationChip } = item.dom;
    if (item.thumbDataUrl) {
      thumbImg.src = item.thumbDataUrl;
      thumbImg.classList.remove('hidden');
      thumbFallback.classList.add('hidden');
    }
    if (item.duration > 0) {
      durationChip.textContent = formatTime(item.duration);
      durationChip.classList.remove('hidden');
    }
  }

  function updateCardMetaUI(item) {
    if (!item.dom) return;
    const chips = [];
    chips.push(`<span class="meta-chip">📦 ${formatBytes(item.inputSize)}</span>`);
    chips.push(`<span class="meta-chip">🎧 ${item.bitrate} kbps</span>`);

    const isTrimmed =
      item.trimStart > 0.2 ||
      (item.duration > 0 && item.trimEnd > 0 && item.trimEnd < item.duration - 0.4);
    if (isTrimmed) {
      chips.push(
        `<span class="meta-chip chip-trim">✂️ ${formatTime(item.trimStart)} – ${formatTime(item.trimEnd)}</span>`
      );
    }

    if (item.volume !== 100) {
      chips.push(`<span class="meta-chip">🔊 %${item.volume}</span>`);
    }

    if (item.status === 'done' && item.outputSize > 0) {
      chips.push(`<span class="meta-chip chip-ready">✓ MP3 Hazır (${formatBytes(item.outputSize)})</span>`);
    }

    item.dom.metaChips.innerHTML = chips.join('');
  }

  function updateCardStatusUI(item) {
    if (!item.dom) return;
    const d = item.dom;

    d.card.classList.toggle('status-done', item.status === 'done');
    d.card.classList.toggle('status-error', item.status === 'error');

    const isConverting = item.status === 'converting';
    d.progressArea.classList.toggle('hidden', !isConverting);
    if (isConverting) {
      d.progressStage.textContent = item.stage || 'Dönüştürülüyor...';
      d.progressPct.textContent = `%${Math.round(item.progress)}`;
      d.progressFill.style.width = `${Math.min(100, Math.max(2, item.progress))}%`;
    }

    d.convertBtn.classList.toggle('hidden', item.status === 'done');
    d.convertBtn.disabled = isConverting;
    d.convertBtn.textContent = isConverting ? 'Dönüştürülüyor...' : "MP3'e Çevir";

    if (item.status === 'error' && item.error) {
      d.errorBanner.textContent = `⚠️ ${item.error}`;
      d.errorBanner.classList.remove('hidden');
    } else {
      d.errorBanner.classList.add('hidden');
    }

    if (item.status === 'done') {
      d.resultBar.classList.remove('hidden');
      const sizeStr = item.outputSize > 0 ? ` (${formatBytes(item.outputSize)})` : '';
      d.downloadBtnText.textContent = `MP3 Olarak İndir${sizeStr}`;

      const streamSrc = item.jobId
        ? `/api/stream/${encodeURIComponent(item.jobId)}`
        : item.clientBlobUrl || '';
      if (streamSrc && d.audioPlayer.getAttribute('data-src') !== streamSrc) {
        d.audioPlayer.setAttribute('data-src', streamSrc);
        d.audioPlayer.src = streamSrc;
      }
    } else {
      d.resultBar.classList.add('hidden');
    }

    updateCardMetaUI(item);
    syncGlobalQueueUI();
  }

  function syncGlobalQueueUI() {
    const total = state.items.length;
    const doneCount = state.items.filter((i) => i.status === 'done').length;
    const convertingCount = state.items.filter((i) => i.status === 'converting').length;
    const pendingCount = state.items.filter((i) => i.status === 'idle' || i.status === 'error').length;

    els.queueHeader.classList.toggle('hidden', total === 0);
    els.dropZone.classList.toggle('compact', total > 0);
    els.queueCountBadge.textContent = `${total} Dosya`;

    if (convertingCount > 0) {
      els.queueStatusSummary.textContent = `${convertingCount} dosya dönüştürülüyor...`;
    } else if (doneCount === total && total > 0) {
      els.queueStatusSummary.textContent = `Tüm dosyalar (${doneCount}) MP3 olarak indirmeye hazır!`;
    } else if (doneCount > 0) {
      els.queueStatusSummary.textContent = `${doneCount} hazır, ${pendingCount} bekliyor`;
    } else {
      els.queueStatusSummary.textContent = 'Dönüştürmeye hazır';
    }

    els.convertAllBtn.disabled = convertingCount > 0 || pendingCount === 0;
    els.convertAllBtnText.textContent =
      pendingCount > 1 ? `Tümünü MP3'e Dönüştür (${pendingCount})` : "MP3'e Dönüştür";

    // 2 veya daha fazla dosya hazır olduğunda Toplu ZIP İndirme butonunu göster
    const zipReadyCount = state.items.filter((i) => i.status === 'done' && i.jobId).length;
    els.downloadZipBtn.classList.toggle('hidden', zipReadyCount < 2);
  }

  function removeItem(id) {
    const idx = state.items.findIndex((i) => i.id === id);
    if (idx === -1) return;
    const [removed] = state.items.splice(idx, 1);
    if (removed.localObjectUrl) URL.revokeObjectURL(removed.localObjectUrl);
    if (removed.clientBlobUrl) URL.revokeObjectURL(removed.clientBlobUrl);
    if (removed.dom && removed.dom.card) removed.dom.card.remove();
    syncGlobalQueueUI();
  }

  // Sunucu FFmpeg Motoru ile Dönüştürme
  async function convertViaServer(item) {
    let coverToken = '';
    if (item.customCoverFile) {
      item.stage = 'Özel kapak görseli yükleniyor...';
      item.progress = 3;
      updateCardStatusUI(item);

      const tokenCandidate = uid();
      const covRes = await fetch(`/api/cover/${tokenCandidate}`, {
        method: 'POST',
        body: item.customCoverFile,
      });
      if (covRes.ok) {
        coverToken = tokenCandidate;
      }
    }

    const options = {
      originalName: item.originalName,
      outputName: `${item.outputBaseName}.mp3`,
      bitrate: item.bitrate,
      sampleRate: item.sampleRate,
      channels: item.channels,
      trimStart: item.trimStart,
      trimEnd:
        item.duration > 0 && item.trimEnd > 0 && item.trimEnd < item.duration - 0.15
          ? item.trimEnd
          : 0,
      volume: item.volume,
      normalize: item.normalize,
      fadeIn: item.fadeIn,
      fadeOut: item.fadeOut,
      title: item.title,
      artist: item.artist,
      album: item.album,
      embedCover: item.embedCover,
      extractCover: item.embedCover && !coverToken,
      coverTime: item.coverTime,
      coverToken,
    };

    // XMLHttpRequest ile gerçek yükleme ilerlemesini (Upload Progress) göster
    const uploadResult = await new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/convert', true);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.setRequestHeader('X-Pi-Options', encodeURIComponent(JSON.stringify(options)));

      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && ev.total > 0) {
          const uploadPct = Math.round((ev.loaded / ev.total) * 14);
          item.progress = Math.max(2, uploadPct);
          item.stage = 'Dosya aktarılıyor...';
          updateCardStatusUI(item);
        }
      };

      xhr.onload = () => {
        try {
          const body = JSON.parse(xhr.responseText || '{}');
          if (xhr.status >= 200 && xhr.status < 300 && body.jobId) {
            resolve(body);
          } else {
            reject(new Error(body.error || 'Sunucu dönüşümü başlatılamadı.'));
          }
        } catch (_) {
          reject(new Error('Sunucudan geçersiz yanıt alındı.'));
        }
      };

      xhr.onerror = () => reject(new Error('Sunucu bağlantısı kurulamadı.'));
      xhr.send(item.file);
    });

    const jobId = uploadResult.jobId;
    item.jobId = jobId;

    // SSE + Yedek Sorgulama ile FFmpeg Canlı İlerlemesini Takip Et
    await new Promise((resolve, reject) => {
      let finished = false;
      let es = null;
      let pollTimer = null;

      const cleanup = () => {
        if (es) {
          es.close();
          es = null;
        }
        if (pollTimer) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
      };

      const handleJobState = (job) => {
        if (finished || !job) return;
        item.progress = job.progress || item.progress;
        item.stage = job.stage || item.stage;

        if (job.status === 'done') {
          finished = true;
          item.outputSize = job.outputSize || 0;
          if (job.duration > 0) item.duration = job.duration;
          cleanup();
          resolve();
          return;
        }
        if (job.status === 'error') {
          finished = true;
          cleanup();
          reject(new Error(job.error || 'Dönüştürme başarısız oldu.'));
          return;
        }
        updateCardStatusUI(item);
      };

      if (typeof window.EventSource === 'function') {
        es = new EventSource(`/api/progress/${encodeURIComponent(jobId)}`);
        es.onmessage = (ev) => {
          try {
            handleJobState(JSON.parse(ev.data));
          } catch (_) {}
        };
        es.onerror = () => {
          if (es) {
            es.close();
            es = null;
          }
        };
      }

      // Yedek durum kontrolü (SSE kesilse bile %100 tamamlanmasını garanti eder)
      pollTimer = setInterval(async () => {
        if (finished) return;
        try {
          const r = await fetch(`/api/job/${encodeURIComponent(jobId)}`, { cache: 'no-store' });
          if (r.ok) {
            const d = await r.json();
            handleJobState(d.job);
          }
        } catch (_) {}
      }, 650);
    });
  }

  // Statik/Sunucusuz Yedek: Tarayıcı İçi Web Audio + LAME MP3 Kodlayıcı
  let lameLoadedPromise = null;
  function ensureLameJsLoaded() {
    if (window.lamejs) return Promise.resolve(window.lamejs);
    if (lameLoadedPromise) return lameLoadedPromise;
    lameLoadedPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://cdn.jsdelivr.net/npm/lamejs@1.2.1/lame.min.js';
      script.onload = () => (window.lamejs ? resolve(window.lamejs) : reject(new Error('Kodlayıcı yüklenemedi')));
      script.onerror = () => reject(new Error('Tarayıcı MP3 kodlayıcısı yüklenemedi.'));
      document.head.appendChild(script);
    });
    return lameLoadedPromise;
  }

  async function convertViaBrowserFallback(item) {
    item.stage = 'Ses verisi tarayıcıda çözümleniyor...';
    item.progress = 10;
    updateCardStatusUI(item);

    const lame = await ensureLameJsLoaded();
    const arrayBuf = await item.file.arrayBuffer();
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const audioCtx = new AudioCtx();
    let decoded;
    try {
      decoded = await audioCtx.decodeAudioData(arrayBuf);
    } finally {
      audioCtx.close().catch(() => {});
    }

    const sr = decoded.sampleRate;
    const startSample = Math.floor(Math.max(0, item.trimStart) * sr);
    const endSec = item.trimEnd > item.trimStart ? Math.min(decoded.duration, item.trimEnd) : decoded.duration;
    const endSample = Math.min(decoded.length, Math.floor(endSec * sr));
    const totalSamples = Math.max(1, endSample - startSample);

    const outChannels = item.channels === 1 ? 1 : Math.min(2, decoded.numberOfChannels);
    const leftF32 = decoded.getChannelData(0).subarray(startSample, endSample);
    const rightF32 =
      outChannels === 2 && decoded.numberOfChannels > 1
        ? decoded.getChannelData(1).subarray(startSample, endSample)
        : leftF32;

    const gain = (item.volume || 100) / 100;
    const leftInt16 = new Int16Array(totalSamples);
    const rightInt16 = outChannels === 2 ? new Int16Array(totalSamples) : null;

    for (let i = 0; i < totalSamples; i++) {
      const l = Math.max(-1, Math.min(1, leftF32[i] * gain));
      leftInt16[i] = l < 0 ? l * 0x8000 : l * 0x7fff;
      if (rightInt16) {
        const r = Math.max(-1, Math.min(1, rightF32[i] * gain));
        rightInt16[i] = r < 0 ? r * 0x8000 : r * 0x7fff;
      }
    }

    item.stage = `MP3 kodlanıyor (${item.bitrate} kbps)...`;
    const encoder = new lame.Mp3Encoder(outChannels, sr, item.bitrate);
    const mp3Chunks = [];
    const blockSize = 1152 * 32;

    for (let i = 0; i < totalSamples; i += blockSize) {
      const lChunk = leftInt16.subarray(i, i + blockSize);
      const buf =
        outChannels === 2
          ? encoder.encodeBuffer(lChunk, rightInt16.subarray(i, i + blockSize))
          : encoder.encodeBuffer(lChunk);
      if (buf.length > 0) mp3Chunks.push(new Uint8Array(buf));

      item.progress = Math.round(20 + (i / totalSamples) * 76);
      updateCardStatusUI(item);
      await new Promise((r) => setTimeout(r, 0));
    }

    const tail = encoder.flush();
    if (tail.length > 0) mp3Chunks.push(new Uint8Array(tail));

    const blob = new Blob(mp3Chunks, { type: 'audio/mpeg' });
    if (item.clientBlobUrl) URL.revokeObjectURL(item.clientBlobUrl);
    item.clientBlob = blob;
    item.clientBlobUrl = URL.createObjectURL(blob);
    item.outputSize = blob.size;
  }

  // Tekil Dosya Dönüştürme Akışı
  async function convertSingleItem(item) {
    if (item.status === 'converting') return;

    item.status = 'converting';
    item.progress = 2;
    item.error = null;
    item.stage = 'Başlatılıyor...';
    updateCardStatusUI(item);

    try {
      if (state.serverFfmpegReady) {
        await convertViaServer(item);
      } else {
        await convertViaBrowserFallback(item);
      }

      item.status = 'done';
      item.progress = 100;
      item.stage = 'İndirmeye Hazır';
      updateCardStatusUI(item);

      if (state.autoDownload) {
        triggerDirectDownload(item);
        showToast(`"${item.outputBaseName}.mp3" otomatik indiriliyor!`);
      } else {
        showToast(`"${item.outputBaseName}.mp3" başarıyla dönüştürüldü!`);
      }
    } catch (err) {
      item.status = 'error';
      item.error = err.message || 'Dönüştürme sırasında hata oluştu.';
      updateCardStatusUI(item);
    }
  }

  // Tüm Bekleyen Dosyaları Sırayla Dönüştür
  async function convertAllPending() {
    const queue = state.items.filter((i) => i.status === 'idle' || i.status === 'error');
    for (const item of queue) {
      await convertSingleItem(item);
    }
  }

  // 1. Tek Tıkla Rahat Direkt İndirme
  function getCleanMp3Name(item) {
    const raw = item.dom ? item.dom.filenameInput.value : item.outputBaseName;
    item.outputBaseName = sanitizeBaseName(raw);
    if (item.dom) item.dom.filenameInput.value = item.outputBaseName;
    return `${item.outputBaseName}.mp3`;
  }

  function triggerDirectDownload(item) {
    if (item.status !== 'done') return;
    const filename = getCleanMp3Name(item);

    const a = document.createElement('a');
    if (item.jobId) {
      a.href = `/api/download/${encodeURIComponent(item.jobId)}?filename=${encodeURIComponent(filename)}`;
    } else if (item.clientBlobUrl) {
      a.href = item.clientBlobUrl;
    } else {
      return;
    }
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  // 2. Klasör Seçerek Kaydet (Farklı Kaydet — Windows/Chrome/Edge File System Access API)
  async function triggerSaveAsPicker(item) {
    if (item.status !== 'done') return;
    if (!state.supportsSavePicker) {
      triggerDirectDownload(item);
      return;
    }

    const filename = getCleanMp3Name(item);
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: filename,
        types: [
          {
            description: 'MP3 Ses Dosyası',
            accept: { 'audio/mpeg': ['.mp3'] },
          },
        ],
      });

      let blobToWrite = item.clientBlob;
      if (!blobToWrite && item.jobId) {
        const res = await fetch(
          `/api/download/${encodeURIComponent(item.jobId)}?filename=${encodeURIComponent(filename)}`
        );
        if (!res.ok) throw new Error('MP3 verisi alınamadı.');
        blobToWrite = await res.blob();
      }

      const writable = await handle.createWritable();
      await writable.write(blobToWrite);
      await writable.close();
      showToast(`"${handle.name}" seçtiğiniz klasöre kaydedildi!`);
    } catch (err) {
      if (err && err.name === 'AbortError') return; // Kullanıcı pencereyi kapattı
      triggerDirectDownload(item);
    }
  }

  // 3. Çoklu Dosyaları Tek Tıkla ZIP Olarak İndirme
  async function downloadAllAsZip() {
    const readyItems = state.items.filter((i) => i.status === 'done' && i.jobId);
    if (readyItems.length === 0) return;

    els.downloadZipBtn.disabled = true;
    try {
      const payload = {
        items: readyItems.map((i) => ({
          jobId: i.jobId,
          filename: getCleanMp3Name(i),
        })),
      };

      const res = await fetch('/api/download-zip', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        throw new Error('ZIP paketi oluşturulamadı.');
      }

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'Pi-Donusturucu-MP3-Paket.zip';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 15000);
      showToast(`${readyItems.length} adet MP3 tek ZIP paketinde indiriliyor!`);
    } catch (err) {
      showToast(err.message || 'Toplu indirme sırasında hata oluştu.');
    } finally {
      els.downloadZipBtn.disabled = false;
    }
  }

  // Yükleme, Sürükle-Bırak ve Yapıştırma Etkileşimleri
  function bindUploadInteractions() {
    els.selectFilesBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      els.fileInput.click();
    });

    els.dropZone.addEventListener('click', () => {
      els.fileInput.click();
    });

    els.dropZone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        els.fileInput.click();
      }
    });

    els.addMoreBtn.addEventListener('click', () => {
      els.fileInput.click();
    });

    els.fileInput.addEventListener('change', () => {
      if (els.fileInput.files && els.fileInput.files.length > 0) {
        addFiles(els.fileInput.files);
        els.fileInput.value = '';
      }
    });

    els.convertAllBtn.addEventListener('click', () => {
      convertAllPending();
    });

    els.downloadZipBtn.addEventListener('click', () => {
      downloadAllAsZip();
    });

    els.clearAllBtn.addEventListener('click', () => {
      for (const item of state.items) {
        if (item.localObjectUrl) URL.revokeObjectURL(item.localObjectUrl);
        if (item.clientBlobUrl) URL.revokeObjectURL(item.clientBlobUrl);
      }
      state.items = [];
      els.fileList.innerHTML = '';
      syncGlobalQueueUI();
    });

    // Tam pencere sürükle-bırak algılayıcısı
    let dragDepth = 0;
    window.addEventListener('dragenter', (e) => {
      if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
      e.preventDefault();
      dragDepth++;
      els.globalDropOverlay.classList.add('visible');
      els.dropZone.classList.add('drag-over');
    });

    window.addEventListener('dragover', (e) => {
      if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
      e.preventDefault();
    });

    window.addEventListener('dragleave', (e) => {
      if (!e.dataTransfer) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) {
        els.globalDropOverlay.classList.remove('visible');
        els.dropZone.classList.remove('drag-over');
      }
    });

    window.addEventListener('drop', (e) => {
      e.preventDefault();
      dragDepth = 0;
      els.globalDropOverlay.classList.remove('visible');
      els.dropZone.classList.remove('drag-over');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        addFiles(e.dataTransfer.files);
      }
    });

    // Ctrl+V ile panodan video dosyası yapıştırma
    window.addEventListener('paste', (e) => {
      const tag = (document.activeElement && document.activeElement.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      const files = e.clipboardData && e.clipboardData.files;
      if (files && files.length > 0) {
        addFiles(files);
      }
    });
  }

  // Başlat
  initThemeAndPrefs();
  bindUploadInteractions();
  checkEngine();
})();
