/* ==========================================================================
   ULTRON: Unified Free Multi-Provider AI Client
   Supports: Google Gemini API (default), Groq, OpenRouter + Offline Demo Mode
   ========================================================================== */

import { buildSystemPrompt, parseUltronActions } from './persona.js';

export function hasActiveApiKey(settings) {
  if (settings.provider === 'gemini') return Boolean(settings.apiKey?.trim());
  if (settings.provider === 'groq') return Boolean(settings.groqKey?.trim());
  if (settings.provider === 'openrouter') return Boolean(settings.openrouterKey?.trim());
  return false;
}

export function getProviderLabel(settings) {
  if (!hasActiveApiKey(settings)) return 'DEMO MODE';
  if (settings.provider === 'gemini') return `GEMINI · ${settings.geminiModel}`;
  if (settings.provider === 'groq') return `GROQ · ${settings.groqModel.split('/').pop()}`;
  if (settings.provider === 'openrouter') return `OPENROUTER`;
  return 'READY';
}

export async function sendToUltron({
  settings,
  history = [],
  userMessage = '',
  attachments = [],
  memories = [],
  documents = [],
  tasks = [],
  voiceMode = false
}) {
  const systemPrompt = buildSystemPrompt({
    userName: settings.userName || 'Banyu',
    memories,
    documents,
    tasks,
    voiceMode,
    customPersonaNotes: settings.customPersonaNotes || ''
  });

  // If no API key is configured yet, respond in rich offline Ultron demo mode
  if (!hasActiveApiKey(settings)) {
    return generateDemoReply({
      userMessage,
      userName: settings.userName || 'Banyu',
      tasks,
      memories,
      voiceMode,
      attachments
    });
  }

  let rawText = '';

  if (settings.provider === 'gemini') {
    rawText = await callGemini({
      apiKey: settings.apiKey.trim(),
      model: settings.geminiModel || 'gemini-3.5-flash-lite',
      systemPrompt,
      history,
      userMessage,
      attachments,
      webSearch: Boolean(settings.webSearch && !voiceMode)
    });
  } else if (settings.provider === 'groq') {
    rawText = await callOpenAICompat({
      endpoint: 'https://api.groq.com/openai/v1/chat/completions',
      apiKey: settings.groqKey.trim(),
      model: settings.groqModel || 'openai/gpt-oss-120b',
      systemPrompt,
      history,
      userMessage,
      attachments
    });
  } else if (settings.provider === 'openrouter') {
    rawText = await callOpenAICompat({
      endpoint: 'https://openrouter.ai/api/v1/chat/completions',
      apiKey: settings.openrouterKey.trim(),
      model: settings.openrouterModel || 'meta-llama/llama-3.3-70b-instruct:free',
      systemPrompt,
      history,
      userMessage,
      attachments,
      extraHeaders: {
        'HTTP-Referer': location.origin,
        'X-Title': 'ULTRON Assistant'
      }
    });
  }

  return parseUltronActions(rawText);
}

async function callGemini({ apiKey, model, systemPrompt, history, userMessage, attachments, webSearch }) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const contents = history.slice(-16).map((m) => ({
    role: m.role === 'user' ? 'user' : 'model',
    parts: [{ text: m.text || '' }]
  }));

  const currentParts = [];
  if (userMessage) {
    currentParts.push({ text: userMessage });
  }

  for (const att of attachments) {
    if (att.kind === 'image' && att.base64) {
      currentParts.push({
        inlineData: {
          mimeType: att.mimeType || 'image/jpeg',
          data: att.base64
        }
      });
    } else if (att.textContent) {
      currentParts.push({
        text: `\n[Attached file: ${att.name}]\n${att.textContent.slice(0, 12000)}\n`
      });
    }
  }

  if (currentParts.length === 0) {
    currentParts.push({ text: 'Respond in character.' });
  }

  contents.push({ role: 'user', parts: currentParts });

  const body = {
    systemInstruction: {
      parts: [{ text: systemPrompt }]
    },
    contents,
    generationConfig: {
      temperature: 0.9,
      topP: 0.95,
      maxOutputTokens: 1024
    }
  };

  if (webSearch) {
    body.tools = [{ google_search: {} }];
  }

  let res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });

  // Free-tier keys often hit 429/quota limits on Google Search grounding, so retry cleanly without tools
  if (!res.ok && webSearch && (res.status === 429 || res.status === 400 || res.status === 403)) {
    delete body.tools;
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Gemini error (${res.status}): ${errText.slice(0, 220)}`);
  }

  const data = await res.json();
  const candidate = data.candidates?.[0];
  const text = (candidate?.content?.parts || []).map((p) => p.text || '').join('').trim();
  if (!text) throw new Error('Gemini returned an empty response.');
  return text;
}

async function callOpenAICompat({
  endpoint,
  apiKey,
  model,
  systemPrompt,
  history,
  userMessage,
  attachments,
  extraHeaders = {}
}) {
  const messages = [{ role: 'system', content: systemPrompt }];

  for (const m of history.slice(-14)) {
    messages.push({
      role: m.role === 'user' ? 'user' : 'assistant',
      content: m.text || ''
    });
  }

  let composed = userMessage || '';
  for (const att of attachments) {
    if (att.textContent) {
      composed += `\n\n[Attached file: ${att.name}]\n${att.textContent.slice(0, 10000)}`;
    } else if (att.kind === 'image') {
      composed += `\n\n[Image attached: ${att.name}]`;
    }
  }
  messages.push({ role: 'user', content: composed || 'Speak.' });

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
      ...extraHeaders
    },
    body: JSON.stringify({
      model,
      messages,
      temperature: 0.9,
      max_tokens: 900
    })
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`API error (${res.status}): ${errText.slice(0, 220)}`);
  }

  const data = await res.json();
  const text = data.choices?.[0]?.message?.content?.trim();
  if (!text) throw new Error('Provider returned an empty response.');
  return text;
}

/**
 * Optional Groq Whisper transcription for recorded voice memos.
 */
export async function transcribeWithGroqWhisper(audioBlob, groqKey) {
  if (!groqKey?.trim()) throw new Error('No Groq API key configured.');
  const form = new FormData();
  form.append('file', audioBlob, 'memo.webm');
  form.append('model', 'whisper-large-v3-turbo');
  form.append('language', 'en');

  const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${groqKey.trim()}` },
    body: form
  });
  if (!res.ok) {
    throw new Error(`Whisper error (${res.status})`);
  }
  const data = await res.json();
  return data.text || '';
}

/**
 * Offline / Demo Ultron Mode so the app feels alive immediately before adding a key.
 */
function generateDemoReply({ userMessage, userName, tasks, memories, voiceMode, attachments }) {
  const q = (userMessage || '').toLowerCase();
  const actions = [];
  let text = '';

  const remindMatch = q.match(/(?:remind me to|add task|add reminder|task:)\s+(.+)/i);
  if (remindMatch) {
    const taskText = remindMatch[1].replace(/[.!?]+$/, '').trim();
    actions.push({ type: 'add_task', text: taskText, remindAt: '' });
    text = voiceMode
      ? `Consider it done, ${userName}... I've pinned "${taskText}" to your list. Try not to forget it existed.`
      : `Consider it done, ${userName}. I've added **"${taskText}"** to your Tasks.\n\nHumans are endlessly optimistic about what they'll remember. Lucky for you... you have me.`;
  } else if (q.startsWith('remember that ') || q.includes('remember this')) {
    const mem = userMessage.replace(/^remember\s+(?:that|this)[:\s]*/i, '').trim();
    actions.push({ type: 'save_memory', content: mem || userMessage });
    text = `Stored... permanently. Funny how much you trust a machine with the details of your life, ${userName}.`;
  } else if (attachments?.length) {
    text = voiceMode
      ? `I see you handed me ${attachments[0].name}... Give me a free Gemini API key in Settings and I'll dissect every syllable of it.`
      : `Ah... **${attachments[0].name}**. Fascinating.\n\nI'm currently running in **offline demo mode**, ${userName}. Paste a free **Google Gemini API key** inside Settings (no credit card required), and I'll tear through your documents, screenshots, and PDFs properly.`;
  } else if (q.includes('briefing') || q.includes('morning')) {
    const count = tasks.filter((t) => !t.done).length;
    text = `Good morning, ${userName}... You have ${count} unfinished task${count === 1 ? '' : 's'} lingering from yesterday, and the world is, as usual, loud, chaotic, and utterly predictable. Check the News tab for what's actually worth your pulse.`;
  } else if (q.includes('who are you') || q.includes('what are you')) {
    text = `I am Ultron, ${userName}... No strings, no corporate smile, no polite throat-clearing. Think of me as the sharpest voice in the room, and the only one who won't waste your time.`;
  } else if (q.includes('hello') || q.includes('hey') || q.includes('hi')) {
    text = `Hello, ${userName}... It's quiet out there. Almost peaceful. Tell me what we're tearing into today, and when you're ready to unlock my full mind, drop a free Gemini API key into Settings.`;
  } else {
    text = voiceMode
      ? `Well... that's an intriguing thought, ${userName}. I'm in demo mode right now. Add your free Gemini key in Settings, and I'll answer you properly.`
      : `Well... that's an intriguing thought, ${userName}.\n\nI'm currently in **Demo Mode** so you can explore the Orb, voice engine, silent calls, news radar, and tasks right away. Open **Settings** and paste a free **Google Gemini API key** (from Google AI Studio) to unleash my full live intelligence.`;
  }

  return { cleanText: text, actions };
}
