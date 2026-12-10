const state = {
  items: [],
  activeId: null,
  settings: {
    format: 'auto',
    quality: 82,
    targetSizeKB: null,
    scale: 1,
    maxWidth: null,
    coverPreset: 'none',
    watermark: { enabled: false, text: 'SlimShade 瘦影', pos: 'br', opacity: 45 },
    naming: '{name}_slim.{ext}'
  },
  floatingOpen: false,
  theme: 'light',
  accent: 'green'
};

let nextItemId = 1;
let toastTimer = null;
const el = (id) => document.getElementById(id);

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / Math.pow(1024, i);
  return `${val >= 100 || i === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[i]}`;
}

function showToast(msg) {
  const t = el('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 2400);
}

function savePrefs() {
  const prefs = { theme: state.theme, accent: state.accent };
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    chrome.storage.local.set({ slimshade_prefs: prefs });
  } else {
    try { localStorage.setItem('slimshade_prefs', JSON.stringify(prefs)); } catch {}
  }
}

function applyTheme() {
  document.documentElement.classList.toggle('dark', state.theme === 'dark');
  document.documentElement.setAttribute('data-accent', state.accent);
  document.querySelectorAll('[data-set-accent]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.setAccent === state.accent);
  });
}

function loadPrefs() {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    chrome.storage.local.get(['slimshade_prefs'], (res) => {
      const p = res?.slimshade_prefs;
      if (p?.theme === 'dark') state.theme = 'dark';
      if (['green', 'blue', 'violet'].includes(p?.accent)) state.accent = p.accent;
      applyTheme();
    });
  } else {
    applyTheme();
  }
}

function dataURLToBlob(dataURL) {
  const [header, base64] = dataURL.split(',');
  const mime = header.match(/:(.*?);/)[1];
  const bin = atob(base64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: mime });
}

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

async function createZipBlob(files) {
  const encoder = new TextEncoder();
  const localParts = [], centralParts = [];
  let offset = 0;
  for (const file of files) {
    const nameBytes = encoder.encode(file.name);
    const data = new Uint8Array(await file.blob.arrayBuffer());
    const crc = crc32(data);
    const lh = new ArrayBuffer(30 + nameBytes.length);
    const lv = new DataView(lh);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(6, 0x0800, true);
    lv.setUint32(14, crc, true); lv.setUint32(18, data.length, true); lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    new Uint8Array(lh, 30).set(nameBytes);
    localParts.push(lh, data);

    const ch = new ArrayBuffer(46 + nameBytes.length);
    const cv = new DataView(ch);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0x0800, true);
    cv.setUint32(16, crc, true); cv.setUint32(20, data.length, true); cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true); cv.setUint32(42, offset, true);
    new Uint8Array(ch, 46).set(nameBytes);
    centralParts.push(ch);
    offset += 30 + nameBytes.length + data.length;
  }
  const centralSize = centralParts.reduce((s, p) => s + p.byteLength, 0);
  const eocd = new ArrayBuffer(22);
  const ev = new DataView(eocd);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, files.length, true); ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true); ev.setUint32(16, offset, true);
  return new Blob([...localParts, ...centralParts, eocd], { type: 'application/zip' });
}

function canvasToBlob(canvas, mime, quality) {
  return new Promise((resolve) => canvas.toBlob(resolve, mime, quality));
}

function detectTransparency(canvas) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const { width, height } = canvas;
  const step = Math.max(1, Math.floor(Math.min(width, height) / 64));
  const data = ctx.getImageData(0, 0, width, height).data;
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      if (data[(y * width + x) * 4 + 3] < 250) return true;
    }
  }
  return false;
}

function computeTargetRect(srcW, srcH, settings) {
  let sx = 0, sy = 0, sw = srcW, sh = srcH;
  if (settings.coverPreset && settings.coverPreset !== 'none') {
    const [rw, rh] = settings.coverPreset.split(':').map(Number);
    const targetRatio = rw / rh, srcRatio = srcW / srcH;
    if (srcRatio > targetRatio) {
      sw = Math.round(srcH * targetRatio);
      sx = Math.round((srcW - sw) / 2);
    } else if (srcRatio < targetRatio) {
      sh = Math.round(srcW / targetRatio);
      sy = Math.round((srcH - sh) / 2);
    }
  }
  let dw = Math.max(1, Math.round(sw * settings.scale));
  let dh = Math.max(1, Math.round(sh * settings.scale));
  if (settings.maxWidth && dw > settings.maxWidth) {
    const ratio = settings.maxWidth / dw;
    dw = settings.maxWidth;
    dh = Math.max(1, Math.round(dh * ratio));
  }
  return { sx, sy, sw, sh, dw, dh };
}

function drawWatermark(ctx, w, h, wm) {
  if (!wm.enabled || !wm.text.trim()) return;
  ctx.save();
  const alpha = Math.max(0.05, Math.min(1, wm.opacity / 100));
  const fontSize = Math.max(14, Math.round(Math.min(w, h) * 0.045));
  ctx.font = `600 ${fontSize}px sans-serif`;
  ctx.fillStyle = `rgba(255,255,255,${alpha})`;
  ctx.strokeStyle = `rgba(0,0,0,${alpha * 0.45})`;
  ctx.lineWidth = Math.max(1, fontSize * 0.08);
  if (wm.pos === 'br') {
    ctx.textAlign = 'right'; ctx.textBaseline = 'bottom';
    const pad = Math.round(fontSize * 0.7);
    ctx.strokeText(wm.text, w - pad, h - pad);
    ctx.fillText(wm.text, w - pad, h - pad);
  } else if (wm.pos === 'center') {
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.strokeText(wm.text, w / 2, h / 2);
    ctx.fillText(wm.text, w / 2, h / 2);
  } else {
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.translate(w / 2, h / 2); ctx.rotate(-Math.PI / 6);
    const sx = Math.max(140, fontSize * 6), sy = Math.max(100, fontSize * 4);
    for (let y = -h; y <= h; y += sy) {
      for (let x = -w; x <= w; x += sx) {
        ctx.strokeText(wm.text, x, y); ctx.fillText(wm.text, x, y);
      }
    }
  }
  ctx.restore();
}

async function encodeWithTargetSize(canvas, mime, baseQuality, targetKB) {
  if (!targetKB || mime === 'image/png') return canvasToBlob(canvas, mime, baseQuality);
  const targetBytes = targetKB * 1024;
  let low = 0.08, high = 0.96, best = await canvasToBlob(canvas, mime, baseQuality);
  if (best && best.size <= targetBytes) return best;
  for (let i = 0; i < 6; i++) {
    const mid = (low + high) / 2;
    const b = await canvasToBlob(canvas, mime, mid);
    if (!b) break;
    if (b.size <= targetBytes) { best = b; low = mid; } else { high = mid; }
  }
  return best;
}

async function compressItem(item) {
  if (!item.imgElement) return;
  const { sx, sy, sw, sh, dw, dh } = computeTargetRect(item.width, item.height, state.settings);
  const canvas = document.createElement('canvas');
  canvas.width = dw; canvas.height = dh;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(item.imgElement, sx, sy, sw, sh, 0, 0, dw, dh);
  drawWatermark(ctx, dw, dh, state.settings.watermark);

  const q = state.settings.quality / 100;
  const candidates = [];
  if (state.settings.format === 'auto') {
    const mimes = item.hasAlpha ? ['image/webp', 'image/png'] : ['image/webp', 'image/jpeg', 'image/png'];
    for (const mime of mimes) {
      const blob = await encodeWithTargetSize(canvas, mime, q, state.settings.targetSizeKB);
      if (blob && blob.size > 0) candidates.push({ ext: mime.split('/')[1], blob });
    }
    candidates.sort((a, b) => a.blob.size - b.blob.size);
  } else {
    const mime = `image/${state.settings.format}`;
    const blob = await encodeWithTargetSize(canvas, mime, q, state.settings.targetSizeKB);
    if (blob) candidates.push({ ext: state.settings.format, blob });
  }
  const winner = candidates[0];
  if (!winner) return;
  if (item.compressedUrl) URL.revokeObjectURL(item.compressedUrl);
  item.compressedBlob = winner.blob;
  item.compressedUrl = URL.createObjectURL(winner.blob);
  item.outWidth = dw; item.outHeight = dh; item.outFormat = winner.ext;
  item.candidates = candidates.map(c => ({ ext: c.ext, size: c.blob.size }));
}

function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

async function addImageFromBlob(name, blob) {
  const origUrl = URL.createObjectURL(blob);
  const img = await loadImageElement(origUrl);
  const probe = document.createElement('canvas');
  probe.width = Math.min(img.naturalWidth, 256); probe.height = Math.min(img.naturalHeight, 256);
  probe.getContext('2d').drawImage(img, 0, 0, probe.width, probe.height);
  const item = {
    id: nextItemId++, name, originalSize: blob.size, originalUrl: origUrl,
    imgElement: img, width: img.naturalWidth, height: img.naturalHeight,
    hasAlpha: detectTransparency(probe),
    compressedBlob: null, compressedUrl: null,
    outWidth: img.naturalWidth, outHeight: img.naturalHeight, outFormat: 'webp', candidates: []
  };
  await compressItem(item);
  state.items.unshift(item);
  state.activeId = item.id;
  renderAll();
}

async function handleFiles(fileList) {
  const files = Array.from(fileList).filter(f => f.type.startsWith('image/'));
  if (!files.length) return showToast('请选择有效的图片文件');
  for (const f of files) await addImageFromBlob(f.name, f);
  showToast(`已压缩 ${files.length} 张图片`);
}

async function seedDemoOrSrc() {
  const params = new URLSearchParams(window.location.search);
  const srcUrl = params.get('src');
  if (srcUrl) {
    try {
      const resp = await fetch(srcUrl);
      const blob = await resp.blob();
      const rawName = srcUrl.split('/').pop().split('?')[0] || 'web_image.png';
      await addImageFromBlob(rawName, blob);
      showToast('已导入网页图片');
      return;
    } catch {
      showToast('目标图片受跨域限制，请直接拖入或复制粘贴');
    }
  }

  const c1 = document.createElement('canvas');
  c1.width = 960; c1.height = 600;
  const g1 = c1.getContext('2d');
  const sky = g1.createLinearGradient(0, 0, 960, 600);
  sky.addColorStop(0, '#0f172a'); sky.addColorStop(0.5, '#0284c7'); sky.addColorStop(1, '#10b981');
  g1.fillStyle = sky; g1.fillRect(0, 0, 960, 600);
  g1.fillStyle = 'rgba(255,255,255,0.95)'; g1.font = 'bold 44px sans-serif';
  g1.fillText('SlimShade 瘦影 · 示例图片', 56, 110);
  await addImageFromBlob('demo_cover.png', dataURLToBlob(c1.toDataURL('image/png')));
}

function getActiveItem() {
  return state.items.find(i => i.id === state.activeId) || null;
}

function buildOutputFilename(item) {
  const dot = item.name.lastIndexOf('.');
  const base = dot > 0 ? item.name.slice(0, dot) : item.name;
  const ext = item.outFormat === 'jpeg' ? 'jpg' : item.outFormat;
  return state.settings.naming.replace('{name}', base).replace('{w}', item.outWidth).replace('{h}', item.outHeight).replace('{ext}', ext);
}

function renderAll() {
  const item = getActiveItem();
  if (!item) {
    el('emptyState').classList.remove('hidden');
    el('compareContainer').classList.add('hidden');
    el('activeFileName').textContent = '未选择图片';
    el('statOriginalSize').textContent = '—';
    el('statCompressedSize').textContent = '—';
    el('statSavings').textContent = '—';
  } else {
    el('emptyState').classList.add('hidden');
    el('compareContainer').classList.remove('hidden');
    el('activeFileName').textContent = item.name;
    el('activeFormatBadge').textContent = item.outFormat.toUpperCase();
    el('activeAlphaBadge').classList.toggle('hidden', !item.hasAlpha);
    const cSize = item.compressedBlob ? item.compressedBlob.size : 0;
    const pct = item.originalSize > 0 ? ((item.originalSize - cSize) / item.originalSize) * 100 : 0;
    el('statOriginalSize').textContent = formatBytes(item.originalSize);
    el('statCompressedSize').textContent = formatBytes(cSize);
    el('statSavings').textContent = pct >= 0 ? `-${pct.toFixed(1)}%` : `+${Math.abs(pct).toFixed(1)}%`;
    el('statDimensions').textContent = `${item.outWidth}×${item.outHeight}`;
    el('originalImg').src = item.originalUrl;
    el('compressedImg').src = item.compressedUrl || item.originalUrl;
    el('compressedLabel').textContent = `压缩后 (${item.outFormat.toUpperCase()})`;
    el('autoCandidateInfo').textContent = state.settings.format === 'auto' && item.candidates.length > 1
      ? '候选对比: ' + item.candidates.map(c => `${c.ext.toUpperCase()} ${formatBytes(c.size)}`).join(' · ')
      : `当前固定输出: ${state.settings.format.toUpperCase()}`;
  }

  el('queueCount').textContent = state.items.length;
  el('queueList').innerHTML = state.items.length ? state.items.map(it => {
    const cSize = it.compressedBlob ? it.compressedBlob.size : 0;
    const pct = it.originalSize > 0 ? ((it.originalSize - cSize) / it.originalSize) * 100 : 0;
    return `<div data-select-id="${it.id}" class="queue-item ${it.id === state.activeId ? 'active' : ''}">
      <div style="display:flex;align-items:center;gap:10px;min-width:0;">
        <img src="${it.compressedUrl || it.originalUrl}" class="queue-thumb checkerboard" alt="" />
        <div style="min-width:0;">
          <div style="font-size:12px;font-weight:600;">${it.name}</div>
          <div style="font-size:11px;color:var(--text-muted);">${formatBytes(it.originalSize)} → <strong class="accent-text">${formatBytes(cSize)}</strong> (${it.outFormat.toUpperCase()})</div>
        </div>
      </div>
      <div style="display:flex;align-items:center;gap:6px;">
        <strong class="accent-text" style="font-size:11px;">-${pct.toFixed(0)}%</strong>
        <button type="button" data-dl-id="${it.id}" class="btn btn-outline btn-sm">下载</button>
        <button type="button" data-del-id="${it.id}" class="btn btn-outline btn-sm">✕</button>
      </div>
    </div>`;
  }).join('') : '<div style="padding:20px;text-align:center;font-size:12px;color:var(--text-muted);">队列为空</div>';

  document.querySelectorAll('[data-format]').forEach(b => b.classList.toggle('active', b.dataset.format === state.settings.format));
  document.querySelectorAll('.scale-btn').forEach(b => b.classList.toggle('active', Number(b.dataset.scale) === state.settings.scale));
  el('qualityVal').textContent = `${state.settings.quality}%`;
  el('qualityRange').value = state.settings.quality;
  el('scaleVal').textContent = `${Math.round(state.settings.scale * 100)}%`;
  el('watermarkControls').style.opacity = state.settings.watermark.enabled ? '1' : '0.5';
  el('watermarkControls').style.pointerEvents = state.settings.watermark.enabled ? 'auto' : 'none';
  el('watermarkOpacityVal').textContent = `${state.settings.watermark.opacity}%`;

  el('floatingWin').classList.toggle('hidden', !state.floatingOpen);
  if (item) {
    el('floatingImg').src = item.compressedUrl || item.originalUrl;
    const cSize = item.compressedBlob ? item.compressedBlob.size : 0;
    const pct = item.originalSize > 0 ? ((item.originalSize - cSize) / item.originalSize) * 100 : 0;
    el('floatingSizes').textContent = `${formatBytes(item.originalSize)} → ${formatBytes(cSize)}`;
    el('floatingSavings').textContent = `节省 ${pct.toFixed(1)}% · ${item.outFormat.toUpperCase()}`;
  }
}

async function recompressActive() {
  const item = getActiveItem();
  if (item) { await compressItem(item); renderAll(); }
}

function downloadItem(item) {
  if (!item?.compressedBlob) return;
  const a = document.createElement('a');
  a.href = item.compressedUrl; a.download = buildOutputFilename(item);
  a.click();
}

function setupEvents() {
  el('fileInput').addEventListener('change', (e) => { if (e.target.files.length) handleFiles(e.target.files); e.target.value = ''; });
  const dz = el('dropZone');
  dz.addEventListener('dragover', (e) => { e.preventDefault(); el('dragOverlay').classList.remove('hidden'); });
  dz.addEventListener('dragleave', (e) => { if (!dz.contains(e.relatedTarget)) el('dragOverlay').classList.add('hidden'); });
  dz.addEventListener('drop', (e) => { e.preventDefault(); el('dragOverlay').classList.add('hidden'); if (e.dataTransfer.files.length) handleFiles(e.dataTransfer.files); });
  window.addEventListener('paste', (e) => {
    const files = [];
    for (const it of (e.clipboardData?.items || [])) if (it.type.startsWith('image/')) { const f = it.getAsFile(); if (f) files.push(f); }
    if (files.length) handleFiles(files);
  });

  let dragSplit = false;
  el('splitLine').addEventListener('mousedown', (e) => { dragSplit = true; e.preventDefault(); });
  window.addEventListener('mousemove', (e) => {
    if (!dragSplit) return;
    const rect = el('compareContainer').getBoundingClientRect();
    const pct = Math.max(2, Math.min(98, ((e.clientX - rect.left) / rect.width) * 100));
    el('originalOverlay').style.clipPath = `inset(0 ${100 - pct}% 0 0)`;
    el('splitLine').style.left = `${pct}%`;
  });
  window.addEventListener('mouseup', () => { dragSplit = false; });

  el('queueList').addEventListener('click', (e) => {
    const del = e.target.closest('[data-del-id]');
    if (del) {
      const id = Number(del.dataset.delId);
      state.items = state.items.filter(i => i.id !== id);
      if (state.activeId === id) state.activeId = state.items[0]?.id || null;
      return renderAll();
    }
    const dl = e.target.closest('[data-dl-id]');
    if (dl) return downloadItem(state.items.find(i => i.id === Number(dl.dataset.dlId)));
    const row = e.target.closest('[data-select-id]');
    if (row) { state.activeId = Number(row.dataset.selectId); renderAll(); }
  });

  document.addEventListener('click', (e) => {
    const fmt = e.target.closest('[data-format]');
    if (fmt) { state.settings.format = fmt.dataset.format; recompressActive(); }
  });
  el('qualityRange').addEventListener('input', (e) => { state.settings.quality = Number(e.target.value); el('qualityVal').textContent = `${state.settings.quality}%`; });
  el('qualityRange').addEventListener('change', recompressActive);
  el('targetSizeInput').addEventListener('change', (e) => { state.settings.targetSizeKB = Number(e.target.value) > 0 ? Number(e.target.value) : null; recompressActive(); });
  el('clearTargetSizeBtn').addEventListener('click', () => { el('targetSizeInput').value = ''; state.settings.targetSizeKB = null; recompressActive(); });
  document.querySelectorAll('.scale-btn').forEach(b => b.addEventListener('click', () => { state.settings.scale = Number(b.dataset.scale); recompressActive(); }));
  el('maxWidthInput').addEventListener('change', (e) => { state.settings.maxWidth = Number(e.target.value) >= 16 ? Number(e.target.value) : null; recompressActive(); });
  el('coverPresetSelect').addEventListener('change', (e) => { state.settings.coverPreset = e.target.value; recompressActive(); });
  el('watermarkToggle').addEventListener('change', (e) => { state.settings.watermark.enabled = e.target.checked; recompressActive(); });
  el('watermarkText').addEventListener('input', (e) => { state.settings.watermark.text = e.target.value; });
  el('watermarkText').addEventListener('change', recompressActive);
  el('watermarkPos').addEventListener('change', (e) => { state.settings.watermark.pos = e.target.value; recompressActive(); });
  el('watermarkOpacity').addEventListener('input', (e) => { state.settings.watermark.opacity = Number(e.target.value); el('watermarkOpacityVal').textContent = `${state.settings.watermark.opacity}%`; });
  el('watermarkOpacity').addEventListener('change', recompressActive);
  el('namingPattern').addEventListener('change', (e) => { state.settings.naming = e.target.value; });

  el('downloadSingleBtn').addEventListener('click', () => downloadItem(getActiveItem()));
  el('shrinkMoreBtn').addEventListener('click', async () => { state.settings.quality = Math.max(15, state.settings.quality - 15); await recompressActive(); });
  el('copyImageBtn').addEventListener('click', async () => {
    const item = getActiveItem();
    if (!item?.compressedUrl) return;
    try {
      const img = await loadImageElement(item.compressedUrl);
      const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
      c.getContext('2d').drawImage(img, 0, 0);
      const png = await canvasToBlob(c, 'image/png', 1);
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
      showToast('已复制到剪贴板');
    } catch { showToast('复制失败，请使用下载'); }
  });
  el('recompressAllBtn').addEventListener('click', async () => {
    for (const it of state.items) await compressItem(it);
    renderAll(); showToast('已应用到全部图片');
  });
  el('clearQueueBtn').addEventListener('click', () => { state.items = []; state.activeId = null; renderAll(); });
  el('downloadZipBtn').addEventListener('click', async () => {
    if (!state.items.length) return showToast('队列为空');
    const files = state.items.filter(i => i.compressedBlob).map(i => ({ name: buildOutputFilename(i), blob: i.compressedBlob }));
    const zip = await createZipBlob(files);
    const url = URL.createObjectURL(zip);
    const a = document.createElement('a'); a.href = url; a.download = `SlimShade_Batch_${Date.now()}.zip`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  el('toggleThemeBtn').addEventListener('click', () => { state.theme = state.theme === 'dark' ? 'light' : 'dark'; applyTheme(); savePrefs(); });
  document.querySelectorAll('[data-set-accent]').forEach(b => b.addEventListener('click', () => { state.accent = b.dataset.setAccent; applyTheme(); savePrefs(); }));
  el('toggleFloatingBtn').addEventListener('click', () => { state.floatingOpen = !state.floatingOpen; renderAll(); });
  el('closeFloatingBtn').addEventListener('click', () => { state.floatingOpen = false; renderAll(); });

  const fWin = el('floatingWin');
  let dragWin = false, sx = 0, sy = 0, ol = 0, ot = 0;
  el('floatingHeader').addEventListener('mousedown', (e) => {
    if (e.target.closest('button')) return;
    dragWin = true; const r = fWin.getBoundingClientRect();
    fWin.style.right = 'auto'; fWin.style.bottom = 'auto'; fWin.style.left = `${r.left}px`; fWin.style.top = `${r.top}px`;
    sx = e.clientX; sy = e.clientY; ol = r.left; ot = r.top;
  });
  window.addEventListener('mousemove', (e) => { if (dragWin) { fWin.style.left = `${ol + e.clientX - sx}px`; fWin.style.top = `${ot + e.clientY - sy}px`; } });
  window.addEventListener('mouseup', () => { dragWin = false; });
}

window.addEventListener('DOMContentLoaded', () => {
  loadPrefs();
  setupEvents();
  seedDemoOrSrc();
});
