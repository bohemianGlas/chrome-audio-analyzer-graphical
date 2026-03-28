'use strict';

const OFFSCREEN_URL = 'offscreen.html';

let isCapturing = false;
let currentTabId = null;
let pendingStreamId = null;
let offscreenReady = false;

// Toggle on toolbar icon click
chrome.action.onClicked.addListener(async (tab) => {
  if (isCapturing && currentTabId === tab.id) {
    await stopCapture(true);
  } else {
    if (isCapturing) {
      await stopCapture(false);
    }
    await startCapture(tab);
  }
});

async function startCapture(tab) {
  currentTabId = tab.id;
  offscreenReady = false;
  pendingStreamId = null;

  // Create offscreen document if it doesn't exist
  const existing = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT']
  }).catch(() => []);

  if (existing.length === 0) {
    await chrome.offscreen.createDocument({
      url: chrome.runtime.getURL(OFFSCREEN_URL),
      reasons: ['USER_MEDIA', 'AUDIO_PLAYBACK'],
      justification: 'Capture, play back, and analyze tab audio in real time'
    });
  }

  // Get stream ID for tab audio capture
  chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id }, (streamId) => {
    if (chrome.runtime.lastError) {
      console.error('[AudioAnalyzer] tabCapture error:', chrome.runtime.lastError.message);
      return;
    }
    if (offscreenReady) {
      chrome.runtime.sendMessage({ type: 'START_CAPTURE', streamId }).catch(() => {});
    } else {
      pendingStreamId = streamId;
    }
  });

  // Show overlay in the tab
  try {
    await chrome.tabs.sendMessage(tab.id, { type: 'SHOW_OVERLAY' });
  } catch (e) {
    // Content script may not be ready yet; try injecting manually
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ['content.js']
      });
      await chrome.tabs.sendMessage(tab.id, { type: 'SHOW_OVERLAY' });
    } catch (e2) {
      console.warn('[AudioAnalyzer] Could not inject content script:', e2.message);
    }
  }

  isCapturing = true;
}

async function stopCapture(hideOverlay) {
  isCapturing = false;
  const tabId = currentTabId;
  currentTabId = null;
  pendingStreamId = null;
  offscreenReady = false;

  // Stop audio processing in offscreen
  chrome.runtime.sendMessage({ type: 'STOP_CAPTURE' }).catch(() => {});

  // Close offscreen document
  try {
    await chrome.offscreen.closeDocument();
  } catch (e) {}

  // Hide overlay
  if (hideOverlay && tabId) {
    chrome.tabs.sendMessage(tabId, { type: 'HIDE_OVERLAY' }).catch(() => {});
  }
}

// Message router
chrome.runtime.onMessage.addListener((message, sender) => {
  switch (message.type) {
    case 'OFFSCREEN_READY':
      offscreenReady = true;
      if (pendingStreamId) {
        chrome.runtime.sendMessage({
          type: 'START_CAPTURE',
          streamId: pendingStreamId
        }).catch(() => {});
        pendingStreamId = null;
      }
      break;

    case 'AUDIO_DATA':
      // Forward audio analysis data to the active tab
      if (currentTabId) {
        chrome.tabs.sendMessage(currentTabId, message).catch(() => {});
      }
      break;

    case 'USER_CLOSED_OVERLAY':
      // User clicked the close button in the overlay
      stopCapture(false);
      break;
  }
  return false;
});
