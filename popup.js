const el = (id) => document.getElementById(id);

let currentResult = null;
let toastTimer = null;

function showToast(msg) {
  const t = el('popupToast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 2000);
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / Math.pow(1024, i);
  return `${val >= 100 || i === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[i]}`;
}

function canvasToBlob(canvas, mime, quality) {
  return new Promise((resolve) => canvas.toBlob(resolve, mime, quality));
}

function detectAlpha(canvas) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const { width, height } = canvas;
  const data = ctx.getImageData(0, 0, width, height).data;
  const step = Math.max(1, Math.floor(Math.min(width, height) / 48));
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      if (data[(y * width + x) * 4 + 3] < 250) return true;
    }
  }
  return false;
}

async function compressFile(file) {
  const url = URL.createObjectURL(file);
  const img = new Image();
  await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });

  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  canvas.getContext('2d').drawImage(img, 0, 0);
  URL.revokeObjectURL(url);

  const hasAlpha = detectAlpha(canvas);
  const mimes = hasAlpha ? ['image/webp', 'image/png'] : ['image/webp', 'image/jpeg', 'image/png'];
  const candidates = [];
  for (const mime of mimes) {
    const blob = await canvasToBlob(canvas, mime, 0.82);
    if (blob && blob.size > 0) candidates.push({ mime, ext: mime.split('/')[1], blob });
  }
  candidates.sort((a, b) => a.blob.size - b.blob.size);
  const best = candidates[0];
  if (!best) return;

  if (currentResult?.url) URL.revokeObjectURL(currentResult.url);
  const outUrl = URL.createObjectURL(best.blob);
  const dot = file.name.lastIndexOf('.');
  const base = dot > 0 ? file.name.slice(0, dot) : file.name;
  const ext = best.ext === 'jpeg' ? 'jpg' : best.ext;

  currentResult = {
    name: `${base}_slim.${ext}`,
    blob: best.blob,
    url: outUrl
  };

  const pct = file.size > 0 ? ((file.size - best.blob.size) / file.size) * 100 : 0;
  el('popupEmpty').classList.add('hidden');
  el('popupResult').classList.remove('hidden');
  el('popupPreviewImg').src = outUrl;
  el('popupSizeText').textContent = `${formatBytes(file.size)} → ${formatBytes(best.blob.size)} (${best.ext.toUpperCase()})`;
  el('popupSaveText').textContent = `节省 ${pct.toFixed(1)}%`;
}

el('openWorkbenchBtn').addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('workbench.html') });
});

el('popupFileInput').addEventListener('change', (e) => {
  if (e.target.files[0]) compressFile(e.target.files[0]);
});

el('popupDrop').addEventListener('dragover', (e) => e.preventDefault());
el('popupDrop').addEventListener('drop', (e) => {
  e.preventDefault();
  const f = Array.from(e.dataTransfer.files).find(x => x.type.startsWith('image/'));
  if (f) compressFile(f);
});

window.addEventListener('paste', (e) => {
  const items = e.clipboardData?.items || [];
  for (const it of items) {
    if (it.type.startsWith('image/')) {
      const f = it.getAsFile();
      if (f) { compressFile(f); break; }
    }
  }
});

el('popupDownloadBtn').addEventListener('click', (e) => {
  e.preventDefault();
  e.stopPropagation();
  if (!currentResult) return;
  const a = document.createElement('a');
  a.href = currentResult.url;
  a.download = currentResult.name;
  a.click();
});

el('popupCopyBtn').addEventListener('click', async (e) => {
  e.preventDefault();
  e.stopPropagation();
  if (!currentResult) return;
  try {
    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = currentResult.url; });
    const c = document.createElement('canvas');
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    c.getContext('2d').drawImage(img, 0, 0);
    const pngBlob = await canvasToBlob(c, 'image/png', 1);
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
    showToast('已复制到剪贴板');
  } catch {
    showToast('复制失败，请使用下载');
  }
});
