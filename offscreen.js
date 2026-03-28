'use strict';

let audioContext   = null;
let mediaStream    = null;
let audioPlayback  = null;
let rafId          = null;

// Notify background we are ready to receive START_CAPTURE
chrome.runtime.sendMessage({ type: 'OFFSCREEN_READY' }).catch(() => {});

chrome.runtime.onMessage.addListener((message) => {
  if (message.type === 'START_CAPTURE') {
    startCapture(message.streamId);
  } else if (message.type === 'STOP_CAPTURE') {
    stopCapture();
  }
});

async function startCapture(streamId) {
  if (audioContext) stopCapture();

  try {
    mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        mandatory: {
          chromeMediaSource: 'tab',
          chromeMediaSourceId: streamId
        }
      },
      video: false
    });
  } catch (err) {
    console.error('[AudioAnalyzer Offscreen] getUserMedia failed:', err);
    return;
  }

  // ── Play back so the user still hears the tab audio ──────────────────────
  // tabCapture redirects the tab's audio output into the stream;
  // without replaying it here the tab goes silent.
  audioPlayback = document.createElement('audio');
  audioPlayback.srcObject = mediaStream;
  audioPlayback.volume = 1;
  await audioPlayback.play().catch(e => {
    console.error('[AudioAnalyzer] Playback failed:', e);
  });

  // ── Web Audio analysis ────────────────────────────────────────────────────
  audioContext = new AudioContext();
  await audioContext.resume();

  const source   = audioContext.createMediaStreamSource(mediaStream);
  const splitter = audioContext.createChannelSplitter(2);
  source.connect(splitter);

  // Mono detection
  const track  = mediaStream.getAudioTracks()[0];
  const isMono = ((track?.getSettings()?.channelCount) ?? 2) < 2;

  const analyserL = audioContext.createAnalyser();
  const analyserR = audioContext.createAnalyser();
  analyserL.fftSize = 2048;
  analyserR.fftSize = 2048;
  analyserL.smoothingTimeConstant = 0;
  analyserR.smoothingTimeConstant = 0;

  splitter.connect(analyserL, 0);
  splitter.connect(analyserR, isMono ? 0 : 1);

  const bufLen   = analyserL.frequencyBinCount; // 1024
  const dataL    = new Float32Array(bufLen);
  const dataR    = new Float32Array(bufLen);
  const phaseStep = Math.max(1, Math.floor(bufLen / 128));

  function analyze() {
    analyserL.getFloatTimeDomainData(dataL);
    analyserR.getFloatTimeDomainData(dataR);

    // ── Peak dB ────────────────────────────────────────────────────────────
    let peakL = 1e-10, peakR = 1e-10;
    for (let i = 0; i < bufLen; i++) {
      const aL = Math.abs(dataL[i]);
      const aR = Math.abs(dataR[i]);
      if (aL > peakL) peakL = aL;
      if (aR > peakR) peakR = aR;
    }
    const dbL = 20 * Math.log10(peakL);
    const dbR = 20 * Math.log10(peakR);

    // ── Phase / Goniometer samples ─────────────────────────────────────────
    const phaseData = [];
    for (let i = 0; i < bufLen; i += phaseStep) {
      phaseData.push(dataL[i], dataR[i]);
    }

    // ── Stereo correlation (-1 … +1) ──────────────────────────────────────
    let sumLR = 0, sumLL = 0, sumRR = 0;
    for (let i = 0; i < bufLen; i++) {
      sumLR += dataL[i] * dataR[i];
      sumLL += dataL[i] * dataL[i];
      sumRR += dataR[i] * dataR[i];
    }
    const denom = Math.sqrt(sumLL * sumRR);
    const corr  = denom > 1e-10 ? Math.max(-1, Math.min(1, sumLR / denom)) : 0;

    chrome.runtime.sendMessage({
      type: 'AUDIO_DATA',
      dbL,
      dbR,
      phaseData,
      corr
    }).catch(() => {});

    rafId = requestAnimationFrame(analyze);
  }

  rafId = requestAnimationFrame(analyze);
}

function stopCapture() {
  if (rafId)          { cancelAnimationFrame(rafId); rafId = null; }
  if (audioPlayback)  { audioPlayback.srcObject = null; audioPlayback = null; }
  if (audioContext)   { audioContext.close().catch(() => {}); audioContext = null; }
  if (mediaStream)    { mediaStream.getTracks().forEach(t => t.stop()); mediaStream = null; }
}
