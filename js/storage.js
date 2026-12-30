/* ==========================================================================
   ULTRON — Local-First Storage (IndexedDB + localStorage)
   100% free, private, on-device persistence.
   ========================================================================== */

const DB_NAME = 'ultron_core_db';
const DB_VERSION = 1;
const SETTINGS_KEY = 'ultron_settings_v1';

export const DEFAULT_SETTINGS = {
  userName: 'Banyu',
  provider: 'gemini', // 'gemini' | 'groq' | 'openrouter'
  apiKey: '',
  geminiModel: 'gemini-3.5-flash-lite',
  groqKey: '',
  groqModel: 'openai/gpt-oss-120b',
  openrouterKey: '',
  openrouterModel: 'meta-llama/llama-3.3-70b-instruct:free',
  webSearch: false,
  autoSpeakChat: false,
  // Voice Engine
  voiceName: '',
  voicePitch: 0.68,
  voiceRate: 0.90,
  voiceVolume: 1.0,
  roboticPresence: true,
  roboticIntensity: 0.55,
  // Custom Neural TTS slot (Kokoro On-Device / ElevenLabs / OpenAI-compatible / Edge-TTS)
  ttsProvider: 'browser', // 'browser' | 'kokoro' | 'elevenlabs' | 'openai_compat'
  kokoroVoice: 'am_onyx',
  elevenLabsKey: '',
  elevenLabsVoiceId: '',
  customTtsUrl: '',
  customTtsKey: '',
  customTtsVoice: 'en-US-ChristopherNeural',
  // Call & Briefing
  silentCallMode: true,
  morningBriefingEnabled: true,
  morningBriefingTime: '07:00',
  lastBriefingDate: '',
  shockNewsCallEnabled: true,
  newsTopics: ['tech', 'world', 'finance'],
  // Custom persona override (optional addendum)
  customPersonaNotes: ''
};

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains('messages')) {
        const s = db.createObjectStore('messages', { keyPath: 'id' });
        s.createIndex('createdAt', 'createdAt');
      }
      if (!db.objectStoreNames.contains('tasks')) {
        db.createObjectStore('tasks', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('memories')) {
        db.createObjectStore('memories', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('documents')) {
        db.createObjectStore('documents', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('news')) {
        db.createObjectStore('news', { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

export function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const merged = { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
    if (merged.geminiModel === 'gemini-2.5-flash') {
      merged.geminiModel = 'gemini-3.5-flash-lite';
      saveSettings(merged);
    }
    return merged;
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

export async function dbGetAll(storeName) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

export async function dbPut(storeName, item) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const req = tx.objectStore(storeName).put(item);
    req.onsuccess = () => resolve(item);
    req.onerror = () => reject(req.error);
  });
}

export async function dbDelete(storeName, id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const req = tx.objectStore(storeName).delete(id);
    req.onsuccess = () => resolve(true);
    req.onerror = () => reject(req.error);
  });
}

export async function dbClear(storeName) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const req = tx.objectStore(storeName).clear();
    req.onsuccess = () => resolve(true);
    req.onerror = () => reject(req.error);
  });
}

export function uid(prefix = 'id') {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export async function exportAllData() {
  const [messages, tasks, memories, documents] = await Promise.all([
    dbGetAll('messages'),
    dbGetAll('tasks'),
    dbGetAll('memories'),
    dbGetAll('documents')
  ]);
  const settings = { ...loadSettings() };
  // Avoid leaking API keys unnecessarily if user shares export? Keep full backup note.
  return {
    exportedAt: new Date().toISOString(),
    settings,
    messages,
    tasks,
    memories,
    documents
  };
}
