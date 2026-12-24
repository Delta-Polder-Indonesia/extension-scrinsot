const CONTENT_SCRIPT_FILES = ['overlay.css', 'content.js'];

async function injectSelection(tabId) {
  await chrome.scripting.insertCSS({
    target: { tabId, allFrames: false },
    files: ['overlay.css']
  });

  await chrome.scripting.executeScript({
    target: { tabId, allFrames: false },
    files: ['content.js']
  });

  await chrome.scripting.executeScript({
    target: { tabId, allFrames: false },
    func: () => {
      if (window.__areaScreenshotStart) {
        window.__areaScreenshotStart();
      }
    }
  });
}

async function startCapture(tab) {
  if (!tab || !tab.id) {
    return;
  }

  if (!/^https?:|^file:/.test(tab.url || '')) {
    return;
  }

  try {
    await injectSelection(tab.id);
  } catch (err) {
    console.error('Area Screenshot: gagal menyuntik skrip seleksi.', err);
  }
}

async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs && tabs.length > 0 ? tabs[0] : null;
}

chrome.action.onClicked.addListener(() => {
  getActiveTab().then(startCapture);
});

chrome.commands.onCommand.addListener((command) => {
  if (command === 'capture-area') {
    getActiveTab().then(startCapture);
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== 'string') {
    return false;
  }

  if (message.type === 'CAPTURE_VISIBLE') {
    const tabId = sender.tab && sender.tab.id;

    chrome.tabs
      .captureVisibleTab(sender.tab ? sender.tab.windowId : undefined, {
        format: 'png'
      })
      .then((dataUrl) => {
        sendResponse({ ok: true, dataUrl: dataUrl });
      })
      .catch((err) => {
        sendResponse({ ok: false, error: String(err && err.message ? err.message : err) });
      });

    return true;
  }

  if (message.type === 'DOWNLOAD_PNG') {
    const timestamp = new Date()
      .toISOString()
      .replace(/[:.]/g, '-')
      .replace('T', '_')
      .slice(0, 19);
    const filename = `area-screenshot-${timestamp}.png`;

    chrome.downloads
      .download({
        url: message.dataUrl,
        filename: filename,
        saveAs: false,
        conflictAction: 'uniquify'
      })
      .then((downloadId) => {
        sendResponse({ ok: true, downloadId: downloadId, filename: filename });
      })
      .catch((err) => {
        sendResponse({ ok: false, error: String(err && err.message ? err.message : err) });
      });

    return true;
  }

  return false;
});
