(() => {
  'use strict';

  if (window.__areaScreenshotContentLoaded) {
    return;
  }
  window.__areaScreenshotContentLoaded = true;

  const MIN_SIZE = 10;
  const PANEL_WIDTH = 320;

  let active = false;
  let overlay = null;
  let selectionBox = null;
  let dimensionLabel = null;
  let previewPanel = null;
  let startX = 0;
  let startY = 0;
  let currentX = 0;
  let currentY = 0;
  let dragging = false;
  let lastDataUrl = null;
  let onKeyDownListener = null;

  function createEl(tag, className, parent) {
    const el = document.createElement(tag);
    if (className) {
      el.className = className;
    }
    if (parent) {
      parent.appendChild(el);
    }
    return el;
  }

  function ensureRoot() {
    let root = document.getElementById('area-ss-root');
    if (root) {
      root.remove();
    }
    root = createEl('div', 'area-ss-root', document.documentElement);
    root.id = 'area-ss-root';
    return root;
  }

  function removePreviewPanel() {
    if (previewPanel) {
      previewPanel.remove();
      previewPanel = null;
    }
    if (lastDataUrl) {
      lastDataUrl = null;
    }
  }

  function teardownOverlay() {
    if (overlay) {
      overlay.remove();
      overlay = null;
    }
    selectionBox = null;
    dimensionLabel = null;
    dragging = false;
    active = false;
  }

  function cleanupAll() {
    teardownOverlay();
    removePreviewPanel();
    const root = document.getElementById('area-ss-root');
    if (root) {
      root.remove();
    }
    if (onKeyDownListener) {
      document.removeEventListener('keydown', onKeyDownListener, true);
      onKeyDownListener = null;
    }
    window.removeEventListener('scroll', onViewportChange, true);
    window.removeEventListener('resize', onViewportChange, true);
  }

  function onViewportChange() {
    if (active && overlay) {
      overlay.style.width = `${document.documentElement.clientWidth}px`;
      overlay.style.height = `${document.documentElement.clientHeight}px`;
    }
  }

  function clamp(value, min, max) {
    return Math.min(Math.max(value, min), max);
  }

  function getSelectionRect() {
    const docWidth = document.documentElement.clientWidth;
    const docHeight = document.documentElement.clientHeight;

    const x = clamp(Math.min(startX, currentX), 0, docWidth);
    const y = clamp(Math.min(startY, currentY), 0, docHeight);
    const x2 = clamp(Math.max(startX, currentX), 0, docWidth);
    const y2 = clamp(Math.max(startY, currentY), 0, docHeight);

    return {
      x: x,
      y: y,
      width: x2 - x,
      height: y2 - y
    };
  }

  function updateSelectionUI(rect) {
    if (!selectionBox || !dimensionLabel) {
      return;
    }

    selectionBox.style.left = `${rect.x}px`;
    selectionBox.style.top = `${rect.y}px`;
    selectionBox.style.width = `${rect.width}px`;
    selectionBox.style.height = `${rect.height}px`;
    selectionBox.classList.add('area-ss-selection-box--visible');

    dimensionLabel.textContent = `${Math.round(rect.width)} x ${Math.round(rect.height)} px`;
    dimensionLabel.classList.add('area-ss-dimension-label--visible');

    const labelWidth = dimensionLabel.offsetWidth || 96;
    const labelHeight = dimensionLabel.offsetHeight || 20;
    let labelX = rect.x;
    let labelY = rect.y - labelHeight - 6;

    if (labelY < 4) {
      labelY = rect.y + 6;
    }
    if (labelX + labelWidth + 6 > document.documentElement.clientWidth) {
      labelX = Math.max(4, rect.x + rect.width - labelWidth);
    }

    dimensionLabel.style.left = `${labelX}px`;
    dimensionLabel.style.top = `${labelY}px`;
  }

  function hideSelectionUI() {
    if (selectionBox) {
      selectionBox.classList.remove('area-ss-selection-box--visible');
    }
    if (dimensionLabel) {
      dimensionLabel.classList.remove('area-ss-dimension-label--visible');
    }
  }

  function showSelectionUI() {
    if (selectionBox) {
      selectionBox.classList.add('area-ss-selection-box--visible');
    }
    if (dimensionLabel) {
      dimensionLabel.classList.add('area-ss-dimension-label--visible');
    }
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }

  async function cropDataUrl(sourceDataUrl, rect) {
    const dpr = window.devicePixelRatio || 1;
    const sx = Math.round(rect.x * dpr);
    const sy = Math.round(rect.y * dpr);
    const sw = Math.round(rect.width * dpr);
    const sh = Math.round(rect.height * dpr);

    const image = new Image();
    image.src = sourceDataUrl;
    await image.decode();

    const canvas = document.createElement('canvas');
    canvas.width = sw;
    canvas.height = sh;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas 2D context tidak tersedia.');
    }
    ctx.drawImage(image, sx, sy, sw, sh, 0, 0, sw, sh);

    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob((b) => {
        if (b) {
          resolve(b);
        } else {
          reject(new Error('Gagal membuat Blob dari canvas.'));
        }
      }, 'image/png');
    });

    return blobToDataUrl(blob);
  }

  function requestCapture() {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({ type: 'CAPTURE_VISIBLE' }, (response) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        if (!response || !response.ok || !response.dataUrl) {
          reject(new Error((response && response.error) || 'Gagal mengambil tangkapan layar.'));
          return;
        }
        resolve(response.dataUrl);
      });
    });
  }

  function requestDownload(dataUrl) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({ type: 'DOWNLOAD_PNG', dataUrl: dataUrl }, (response) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        if (!response || !response.ok) {
          reject(new Error((response && response.error) || 'Gagal mengunduh gambar.'));
          return;
        }
        resolve(response);
      });
    });
  }

  function buildButton(parent, id, labelText, iconSvg) {
    const btn = createEl('button', 'area-ss-btn', parent);
    btn.type = 'button';
    btn.id = id;
    const iconWrap = createEl('span', 'area-ss-btn__icon', btn);
    iconWrap.innerHTML = iconSvg;
    const text = createEl('span', 'area-ss-btn__text', btn);
    text.textContent = labelText;
    return btn;
  }

  function showPreviewPanel(dataUrl) {
    removePreviewPanel();

    const root = document.getElementById('area-ss-root');
    if (!root) {
      return;
    }

    const panel = createEl('div', 'area-ss-panel', root);
    panel.id = 'area-ss-preview-panel';

    const header = createEl('div', 'area-ss-panel__header', panel);
    const title = createEl('span', 'area-ss-panel__title', header);
    title.textContent = 'Pratinjau Area';
    const status = createEl('span', 'area-ss-panel__status', header);
    status.id = 'area-ss-panel-status';

    const previewWrap = createEl('div', 'area-ss-panel__preview-wrap', panel);
    const img = createEl('img', 'area-ss-panel__preview-img', previewWrap);
    img.src = dataUrl;
    img.alt = 'Hasil tangkapan area';

    const footer = createEl('div', 'area-ss-panel__footer', panel);

    const iconCopy =
      '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>';
    const iconDownload =
      '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>';
    const iconClose =
      '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>';

    const copyBtn = buildButton(footer, 'area-ss-btn-copy', 'Salin', iconCopy);
    const downloadBtn = buildButton(footer, 'area-ss-btn-download', 'Unduh', iconDownload);
    const closeBtn = buildButton(footer, 'area-ss-btn-close', 'Tutup', iconClose);

    function setStatus(text, isError) {
      status.textContent = text || '';
      status.classList.toggle('area-ss-panel__status--error', Boolean(isError));
    }

    copyBtn.addEventListener('click', async () => {
      copyBtn.disabled = true;
      setStatus('Menyalin...', false);
      try {
        const blob = await (await fetch(dataUrl)).blob();
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        setStatus('Tersalin ke clipboard.', false);
      } catch (err) {
        setStatus('Gagal menyalin.', true);
      } finally {
        copyBtn.disabled = false;
      }
    });

    downloadBtn.addEventListener('click', async () => {
      downloadBtn.disabled = true;
      setStatus('Mengunduh...', false);
      try {
        await requestDownload(dataUrl);
        setStatus('File PNG diunduh.', false);
      } catch (err) {
        setStatus('Gagal mengunduh.', true);
      } finally {
        downloadBtn.disabled = false;
      }
    });

    closeBtn.addEventListener('click', () => {
      cleanupAll();
    });

    previewPanel = panel;
    closeBtn.focus();
  }

  async function finishSelection(rect) {
    if (rect.width < MIN_SIZE || rect.height < MIN_SIZE) {
      teardownOverlay();
      return;
    }

    hideSelectionUI();
    if (overlay) {
      overlay.style.display = 'none';
    }

    let fullDataUrl;
    try {
      fullDataUrl = await requestCapture();
    } catch (err) {
      teardownOverlay();
      return;
    }

    let croppedDataUrl;
    try {
      croppedDataUrl = await cropDataUrl(fullDataUrl, rect);
    } catch (err) {
      teardownOverlay();
      return;
    }

    lastDataUrl = croppedDataUrl;
    teardownOverlay();
    showPreviewPanel(croppedDataUrl);
  }

  function onMouseDown(event) {
    if (!active || event.button !== 0) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();

    dragging = true;
    startX = event.clientX;
    startY = event.clientY;
    currentX = startX;
    currentY = startY;

    updateSelectionUI(getSelectionRect());
  }

  function onMouseMove(event) {
    if (!active || !dragging) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();

    currentX = event.clientX;
    currentY = event.clientY;
    updateSelectionUI(getSelectionRect());
  }

  function onMouseUp(event) {
    if (!active || !dragging) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();

    dragging = false;
    currentX = event.clientX;
    currentY = event.clientY;

    const rect = getSelectionRect();
    finishSelection(rect);
  }

  function onKeyDown(event) {
    if (!active && !previewPanel) {
      return;
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cleanupAll();
    }
  }

  function bindGlobalHandlers() {
    if (!onKeyDownListener) {
      onKeyDownListener = onKeyDown;
      document.addEventListener('keydown', onKeyDownListener, true);
      window.addEventListener('scroll', onViewportChange, true);
      window.addEventListener('resize', onViewportChange, true);
    }
  }

  function startSelection() {
    cleanupAll();

    const root = ensureRoot();
    active = true;

    overlay = createEl('div', 'area-ss-overlay', root);
    overlay.style.width = `${document.documentElement.clientWidth}px`;
    overlay.style.height = `${document.documentElement.clientHeight}px`;

    selectionBox = createEl('div', 'area-ss-selection-box', overlay);
    dimensionLabel = createEl('div', 'area-ss-dimension-label', overlay);

    overlay.addEventListener('mousedown', onMouseDown, true);
    overlay.addEventListener('mousemove', onMouseMove, true);
    overlay.addEventListener('mouseup', onMouseUp, true);
    overlay.addEventListener(
      'contextmenu',
      (event) => {
        event.preventDefault();
        event.stopPropagation();
        cleanupAll();
      },
      true
    );

    bindGlobalHandlers();
  }

  window.__areaScreenshotStart = startSelection;
})();
