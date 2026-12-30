/* ==========================================================================
   ULTRON — 3-Tier Voice & Metallic Robotic Presence Engine
   Tier 1: Built-in Web Speech API (deep male auto-pick, pitch/rate tuned)
           + Web Audio API sub-harmonic metallic presence bed
   Tier 2: Custom Neural TTS (ElevenLabs / OpenAI-compatible / Kokoro / Edge-TTS)
           piped through real-time Web Audio bass + robotic resonator FX
   Tier 3: Web Speech Recognition (continuous hands-free Voice Call loop)
   ========================================================================== */

import { formatForSpeech } from './persona.js';

let audioCtx = null;
let humNodes = null;
let activeAudioEl = null;
let activeRecognition = null;
let isSpeakingNow = false;
let callVibrationInterval = null;
let ringSynthInterval = null;

function getAudioContext() {
  if (!audioCtx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC) audioCtx = new AC();
  }
  if (audioCtx && audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

/**
 * Starts a subtle dark metallic sub-harmonic bed while browser TTS speaks
 * to give the built-in voice a distinctly Ultron-like synthetic presence.
 */
function startRoboticPresence(intensity = 0.55) {
  stopRoboticPresence();
  const ctx = getAudioContext();
  if (!ctx || intensity <= 0) return;

  try {
    const now = ctx.currentTime;
    const master = ctx.createGain();
    master.gain.setValueAtTime(0.0001, now);
    master.gain.exponentialRampToValueAtTime(0.032 * intensity, now + 0.18);

    const osc1 = ctx.createOscillator();
    osc1.type = 'sawtooth';
    osc1.frequency.setValueAtTime(58, now);

    const osc2 = ctx.createOscillator();
    osc2.type = 'triangle';
    osc2.frequency.setValueAtTime(116.5, now);

    const lfo = ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.setValueAtTime(3.2, now);
    const lfoGain = ctx.createGain();
    lfoGain.gain.setValueAtTime(0.008 * intensity, now);
    lfo.connect(lfoGain);
    lfoGain.connect(master.gain);

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(180, now);
    filter.Q.setValueAtTime(2.6, now);

    osc1.connect(filter);
    osc2.connect(filter);
    filter.connect(master);
    master.connect(ctx.destination);

    osc1.start(now);
    osc2.start(now);
    lfo.start(now);

    humNodes = { master, osc1, osc2, lfo };
  } catch {
    // Ignore audio context blocks
  }
}

function stopRoboticPresence() {
  if (!humNodes) return;
  try {
    const ctx = getAudioContext();
    const now = ctx ? ctx.currentTime : 0;
    if (humNodes.master && ctx) {
      humNodes.master.gain.cancelScheduledValues(now);
      humNodes.master.gain.setTargetAtTime(0.0001, now, 0.08);
    }
    const nodes = humNodes;
    setTimeout(() => {
      try { nodes.osc1.stop(); nodes.osc2.stop(); nodes.lfo.stop(); } catch {}
    }, 260);
  } catch {}
  humNodes = null;
}

/**
 * Play a crisp low metallic wake chime when Ultron activates or a call connects.
 */
export function playUltronChime(type = 'connect') {
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    if (type === 'connect') {
      osc.frequency.setValueAtTime(110, now);
      osc.frequency.exponentialRampToValueAtTime(220, now + 0.14);
    } else if (type === 'end') {
      osc.frequency.setValueAtTime(196, now);
      osc.frequency.exponentialRampToValueAtTime(72, now + 0.2);
    } else {
      osc.frequency.setValueAtTime(132, now);
      osc.frequency.exponentialRampToValueAtTime(98, now + 0.24);
    }
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.08, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.28);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.3);
  } catch {}
}

/**
 * Lists available English voices, sorted to put deep/male neural voices first.
 */
export function getAvailableVoices() {
  if (!('speechSynthesis' in window)) return [];
  const all = window.speechSynthesis.getVoices() || [];
  const en = all.filter((v) => /^en/i.test(v.lang));
  return en.length ? en : all;
}

export function pickBestUltronVoice(voices, preferredName = '') {
  if (!voices.length) return null;
  if (preferredName) {
    const exact = voices.find((v) => v.name === preferredName);
    if (exact) return exact;
  }
  const preferredKeywords = [
    /google uk english male/i,
    /daniel/i,
    /arthur/i,
    /microsoft george/i,
    /microsoft david/i,
    /microsoft mark/i,
    /ryan/i,
    /oliver/i,
    /aaron/i,
    /alex/i,
    /fred/i,
    /reed/i,
    /rocko/i,
    /male/i
  ];
  for (const rx of preferredKeywords) {
    const match = voices.find((v) => rx.test(v.name));
    if (match) return match;
  }
  return voices[0];
}

export function stopSpeaking() {
  isSpeakingNow = false;
  stopRoboticPresence();
  if ('speechSynthesis' in window) {
    try { window.speechSynthesis.cancel(); } catch {}
  }
  if (activeAudioEl) {
    try {
      activeAudioEl.pause();
      activeAudioEl.src = '';
    } catch {}
    activeAudioEl = null;
  }
}

export function isSpeaking() {
  return isSpeakingNow;
}

let kokoroInstance = null;
let kokoroLoadingPromise = null;

export function isKokoroReady() {
  return Boolean(kokoroInstance);
}

/**
 * Lazy-loads Kokoro-82M directly in the browser (free, cached, zero server).
 */
export async function loadKokoroTTS(onProgress) {
  if (kokoroInstance) return kokoroInstance;
  if (kokoroLoadingPromise) return kokoroLoadingPromise;

  kokoroLoadingPromise = (async () => {
    onProgress?.('Loading Kokoro engine...');
    const mod = await import('https://esm.sh/kokoro-js@1.2.1');
    const KokoroTTS = mod.KokoroTTS;
    if (!KokoroTTS) throw new Error('KokoroTTS export missing.');

    const modelId = 'onnx-community/Kokoro-82M-v1.0-ONNX';
    const hasWebGPU = typeof navigator !== 'undefined' && 'gpu' in navigator;

    const progress_callback = (info) => {
      if (info?.status === 'progress' && typeof info.progress === 'number') {
        onProgress?.(`Downloading Kokoro: ${Math.round(info.progress)}%`);
      } else if (info?.status === 'ready') {
        onProgress?.('Kokoro ready');
      }
    };

    try {
      kokoroInstance = await KokoroTTS.from_pretrained(modelId, {
        dtype: 'q8',
        device: hasWebGPU ? 'webgpu' : 'wasm',
        progress_callback
      });
    } catch {
      onProgress?.('Retrying on CPU (WASM)...');
      kokoroInstance = await KokoroTTS.from_pretrained(modelId, {
        dtype: 'q8',
        device: 'wasm',
        progress_callback
      });
    }
    onProgress?.('Kokoro ready (cached on device)');
    return kokoroInstance;
  })().catch((err) => {
    kokoroLoadingPromise = null;
    throw err;
  });

  return kokoroLoadingPromise;
}

/**
 * Speaks text as Ultron using the configured TTS tier.
 */
export async function speakAsUltron(rawText, settings, { onStart, onEnd, onStatus } = {}) {
  stopSpeaking();
  const text = formatForSpeech(rawText, settings?.userName || 'Banyu');
  if (!text) {
    onEnd?.();
    return;
  }

  // Tier 2A: Kokoro-82M On-Device Neural TTS (100% Free, Zero Server)
  if (settings.ttsProvider === 'kokoro') {
    try {
      const tts = await loadKokoroTTS(onStatus);
      onStatus?.('Generating voice...');
      const voice = settings.kokoroVoice || 'am_onyx';
      const audioObj = await tts.generate(text, { voice });
      const blob = audioObj.toBlob();
      await playAudioBlob(blob, settings, { onStart, onEnd });
      return;
    } catch (err) {
      console.warn('Kokoro TTS failed, falling back to browser voice:', err);
      onStatus?.(`Kokoro unavailable: ${err.message}. Using phone voice.`);
    }
  }

  // Tier 2B: ElevenLabs
  if (settings.ttsProvider === 'elevenlabs' && settings.elevenLabsKey?.trim() && settings.elevenLabsVoiceId?.trim()) {
    try {
      await speakNeuralAudio({
        url: `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(settings.elevenLabsVoiceId.trim())}`,
        headers: {
          'Content-Type': 'application/json',
          'xi-api-key': settings.elevenLabsKey.trim()
        },
        body: {
          text,
          model_id: 'eleven_multilingual_v2',
          voice_settings: { stability: 0.48, similarity_boost: 0.78, style: 0.35 }
        },
        settings,
        onStart,
        onEnd
      });
      return;
    } catch (err) {
      console.warn('ElevenLabs TTS failed, falling back to browser voice:', err);
    }
  }

  // Tier 2: OpenAI-compatible / Edge-TTS / Kokoro HTTP endpoint
  if (settings.ttsProvider === 'openai_compat' && settings.customTtsUrl?.trim()) {
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (settings.customTtsKey?.trim()) {
        headers.Authorization = `Bearer ${settings.customTtsKey.trim()}`;
      }
      await speakNeuralAudio({
        url: settings.customTtsUrl.trim(),
        headers,
        body: {
          model: 'tts-1',
          voice: settings.customTtsVoice || 'en-US-ChristopherNeural',
          input: text,
          speed: settings.voiceRate || 0.92
        },
        settings,
        onStart,
        onEnd
      });
      return;
    } catch (err) {
      console.warn('Custom TTS failed, falling back to browser voice:', err);
    }
  }

  // Tier 1: Built-in Web Speech API + subtle robotic harmonic presence
  if (!('speechSynthesis' in window)) {
    onEnd?.();
    return;
  }

  return new Promise((resolve) => {
    const utter = new SpeechSynthesisUtterance(text);
    const voices = getAvailableVoices();
    const chosen = pickBestUltronVoice(voices, settings.voiceName);
    if (chosen) utter.voice = chosen;

    utter.lang = chosen?.lang || 'en-US';
    utter.pitch = Math.max(0.4, Math.min(1.4, Number(settings.voicePitch) || 0.68));
    utter.rate = Math.max(0.65, Math.min(1.3, Number(settings.voiceRate) || 0.90));
    utter.volume = Math.max(0.1, Math.min(1.0, Number(settings.voiceVolume) || 1.0));

    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      isSpeakingNow = false;
      stopRoboticPresence();
      onEnd?.();
      resolve();
    };

    utter.onstart = () => {
      isSpeakingNow = true;
      if (settings.roboticPresence) {
        startRoboticPresence(settings.roboticIntensity ?? 0.55);
      }
      onStart?.();
    };
    utter.onend = finish;
    utter.onerror = finish;

    window.speechSynthesis.speak(utter);
  });
}

/**
 * Plays neural TTS audio piped through real-time Web Audio robotic resonator FX.
 */
async function speakNeuralAudio({ url, headers, body, settings, onStart, onEnd }) {
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body)
  });
  if (!res.ok) throw new Error(`TTS HTTP ${res.status}`);
  const blob = await res.blob();
  return playAudioBlob(blob, settings, { onStart, onEnd });
}

async function playAudioBlob(blob, settings, { onStart, onEnd } = {}) {
  const objUrl = URL.createObjectURL(blob);

  return new Promise((resolve, reject) => {
    const audio = new Audio(objUrl);
    activeAudioEl = audio;

    if (settings.roboticPresence) {
      const ctx = getAudioContext();
      if (ctx) {
        try {
          const src = ctx.createMediaElementSource(audio);
          const bass = ctx.createBiquadFilter();
          bass.type = 'lowshelf';
          bass.frequency.value = 180;
          bass.gain.value = 5 * (settings.roboticIntensity ?? 0.55);

          // Subtle ring modulation for metallic Ultron timbre
          const ringGain = ctx.createGain();
          const modOsc = ctx.createOscillator();
          modOsc.frequency.value = 34;
          const modDepth = ctx.createGain();
          modDepth.gain.value = 0.16 * (settings.roboticIntensity ?? 0.55);
          ringGain.gain.value = 1.0;

          modOsc.connect(modDepth);
          modDepth.connect(ringGain.gain);
          modOsc.start();

          // Short metallic slapback delay
          const delay = ctx.createDelay();
          delay.delayTime.value = 0.022;
          const delayGain = ctx.createGain();
          delayGain.gain.value = 0.18 * (settings.roboticIntensity ?? 0.55);

          src.connect(bass);
          bass.connect(ringGain);
          ringGain.connect(ctx.destination);
          ringGain.connect(delay);
          delay.connect(delayGain);
          delayGain.connect(ctx.destination);

          audio.addEventListener('ended', () => {
            try { modOsc.stop(); } catch {}
          }, { once: true });
        } catch {
          // Fallback to clean playback
        }
      }
    }

    audio.onplay = () => {
      isSpeakingNow = true;
      onStart?.();
    };
    audio.onended = () => {
      isSpeakingNow = false;
      URL.revokeObjectURL(objUrl);
      activeAudioEl = null;
      onEnd?.();
      resolve();
    };
    audio.onerror = (e) => {
      isSpeakingNow = false;
      URL.revokeObjectURL(objUrl);
      activeAudioEl = null;
      onEnd?.();
      reject(e);
    };
    audio.play().catch(reject);
  });
}

/**
 * Starts speech-to-text recognition.
 */
export function startListening({ onResult, onInterim, onEnd, onError }) {
  stopListening();
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    onError?.('Voice recognition is not supported on this browser. Try Chrome or Safari.');
    return null;
  }
  const rec = new SR();
  rec.lang = 'en-US';
  rec.interimResults = true;
  rec.maxAlternatives = 1;
  rec.continuous = false;

  let finalTranscript = '';

  rec.onresult = (e) => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const piece = e.results[i][0].transcript;
      if (e.results[i].isFinal) {
        finalTranscript += piece + ' ';
      } else {
        interim += piece;
      }
    }
    if (interim) onInterim?.(interim.trim());
    if (finalTranscript.trim()) {
      onResult?.(finalTranscript.trim());
      finalTranscript = '';
    }
  };

  rec.onerror = (e) => {
    if (e.error !== 'no-speech' && e.error !== 'aborted') {
      onError?.(e.error || 'mic-error');
    }
  };

  rec.onend = () => {
    if (activeRecognition === rec) activeRecognition = null;
    onEnd?.();
  };

  activeRecognition = rec;
  try {
    rec.start();
  } catch (err) {
    onError?.(err.message);
  }
  return rec;
}

export function isListening() {
  return Boolean(activeRecognition);
}

export function stopListening() {
  if (activeRecognition) {
    try { activeRecognition.abort(); } catch {}
    activeRecognition = null;
  }
}

/**
 * Incoming call vibration (and optional synth ring pulse if not silent).
 */
export function startIncomingCallAlert(silent = true) {
  stopIncomingCallAlert();
  const vibratePulse = () => {
    if ('vibrate' in navigator) {
      navigator.vibrate([420, 180, 420, 180, 620]);
    }
  };
  vibratePulse();
  callVibrationInterval = setInterval(vibratePulse, 2600);

  if (!silent) {
    const ring = () => playUltronChime('connect');
    ring();
    ringSynthInterval = setInterval(ring, 2400);
  }
}

export function stopIncomingCallAlert() {
  if (callVibrationInterval) {
    clearInterval(callVibrationInterval);
    callVibrationInterval = null;
  }
  if (ringSynthInterval) {
    clearInterval(ringSynthInterval);
    ringSynthInterval = null;
  }
  if ('vibrate' in navigator) {
    try { navigator.vibrate(0); } catch {}
  }
}
