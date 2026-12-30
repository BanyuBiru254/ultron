/* ==========================================================================
   ULTRON — Main Application Controller
   ========================================================================== */

import {
  loadSettings,
  saveSettings,
  dbGetAll,
  dbPut,
  dbDelete,
  dbClear,
  uid,
  exportAllData
} from './storage.js';
import { CORE_QUOTES } from './persona.js';
import { sendToUltron, hasActiveApiKey, getProviderLabel } from './ai.js';
import {
  getAvailableVoices,
  speakAsUltron,
  stopSpeaking,
  startListening,
  stopListening,
  isListening,
  playUltronChime,
  startIncomingCallAlert,
  stopIncomingCallAlert,
  loadKokoroTTS
} from './voice.js';
import { fetchNewsRadar } from './news.js';

const state = {
  settings: loadSettings(),
  activeView: 'core',
  messages: [],
  tasks: [],
  memories: [],
  documents: [],
  news: [],
  newsFilter: 'all',
  newsSearch: '',
  newsUpdatedAt: null,
  taskFilter: 'all',
  taskSearch: '',
  memorySearch: '',
  editingTaskId: null,
  editingMemoryId: null,
  pendingAttachments: [],
  isGenerating: false,
  // Call state
  inCall: false,
  callMuted: false,
  callTimerId: null,
  callStartMs: 0,
  incomingContext: null,
  notifiedNewsIds: new Set()
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

/* --------------------------------------------------------------------------
   Toast & Helpers
   -------------------------------------------------------------------------- */
let toastTimer = null;
function toast(msg) {
  const el = $('#toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
}

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderMarkdownLite(text = '') {
  let html = escapeHtml(text);
  // Code blocks
  html = html.replace(/```([\s\S]*?)```/g, (_, code) => `<pre><code>${code.trim()}</code></pre>`);
  // Inline code
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
  // Bold
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  // Paragraphs / line breaks
  return html
    .split(/\n{2,}/)
    .map((p) => `<p>${p.replace(/\n/g, '<br>')}</p>`)
    .join('');
}

function getLocalDateKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatRelativeTime(dateInput) {
  const ts = new Date(dateInput).getTime();
  if (!ts || Number.isNaN(ts)) return '';
  const diffMin = Math.floor((Date.now() - ts) / 60000);
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d ago`;
  return new Date(ts).toLocaleDateString();
}

async function copyText(text, okMsg = 'Copied') {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    toast(okMsg);
  } catch {
    toast('Could not copy text');
  }
}

/* --------------------------------------------------------------------------
   Navigation
   -------------------------------------------------------------------------- */
function switchView(viewName) {
  state.activeView = viewName;
  $$('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${viewName}`));
  $$('.nav-item').forEach((n) => n.classList.toggle('active', n.dataset.nav === viewName));
  if (viewName === 'chat') scrollChatBottom();
  if (viewName === 'news') {
    if (state.news.length === 0) refreshNews();
    else renderNews();
  }
}

/* --------------------------------------------------------------------------
   UI Sync & Stats
   -------------------------------------------------------------------------- */
function updateHeaderAndCore() {
  const name = state.settings.userName || 'Banyu';
  $('#core-heading').textContent = `At your service, ${name}.`;
  $('#core-provider-label').textContent = getProviderLabel(state.settings);
  const dot = $('#status-dot');
  dot.classList.toggle('online', hasActiveApiKey(state.settings));

  const openTasks = state.tasks.filter((t) => !t.done).length;
  const shockCount = state.news.filter((n) => n.isShock).length;
  $('#stat-tasks').textContent = openTasks;
  $('#stat-shock').textContent = shockCount;
  $('#stat-memories').textContent = state.memories.length;

  $('#chip-web-search').classList.toggle('active', Boolean(state.settings.webSearch));
  $('#chip-auto-speak').classList.toggle('active', Boolean(state.settings.autoSpeakChat));
}

function setOrbVisual(el, mode, labelEl, labelText) {
  if (!el) return;
  el.classList.remove('listening', 'speaking', 'thinking');
  if (mode) el.classList.add(mode);
  if (el.id === 'call-orb') {
    const wave = $('#call-waveform');
    if (wave) {
      wave.classList.remove('listening', 'speaking', 'thinking');
      if (mode) wave.classList.add(mode);
    }
  }
  if (labelEl) {
    labelEl.textContent = labelText || '';
    labelEl.classList.toggle('active', Boolean(mode));
  }
}

/* --------------------------------------------------------------------------
   Chat Rendering & Send
   -------------------------------------------------------------------------- */
const QUICK_PROMPTS = [
  'Give me my morning briefing',
  'Summarize my open tasks',
  'What are the biggest news alerts?',
  'Who are you, really?'
];

function renderMessages() {
  const container = $('#chat-messages');
  if (!state.messages.length) {
    container.innerHTML = `
      <div class="empty-state">
        <p style="color:var(--text-primary);font-family:var(--font-display);font-size:16px;margin-bottom:6px;">Say something interesting, ${escapeHtml(state.settings.userName || 'Banyu')}.</p>
        <p style="margin-bottom:14px;">Attach PDFs, notes, CSVs, or screenshots — or ask me to add a task or remember a fact.</p>
        <div class="quick-prompts">
          ${QUICK_PROMPTS.map((p) => `<button type="button" class="chip" data-quick-prompt="${escapeHtml(p)}">${escapeHtml(p)}</button>`).join('')}
        </div>
      </div>`;
    container.querySelectorAll('[data-quick-prompt]').forEach((btn) => {
      btn.addEventListener('click', () => handleSendMessage(btn.dataset.quickPrompt));
    });
    return;
  }

  const lastUltronId = [...state.messages].reverse().find((x) => x.role !== 'user')?.id;

  container.innerHTML = state.messages
    .map((m) => {
      const isUser = m.role === 'user';
      const thumbs = (m.attachments || [])
        .filter((a) => a.kind === 'image' && a.dataUrl)
        .map((a) => `<img src="${a.dataUrl}" alt="${escapeHtml(a.name)}" class="msg-attachment-thumb" />`)
        .join('');
      const fileTags = (m.attachments || [])
        .filter((a) => a.kind !== 'image')
        .map((a) => `<div class="attachment-pill" style="margin-bottom:4px;">${escapeHtml(a.name)}</div>`)
        .join('');
      const tools = (m.toolNotes || [])
        .map((n) => `<div class="msg-tool-note">${escapeHtml(n)}</div>`)
        .join('');
      const isLastUltron = !isUser && m.id === lastUltronId;

      return `
        <div class="msg ${isUser ? 'user' : 'ultron'}">
          <div class="msg-meta">${isUser ? escapeHtml(state.settings.userName || 'Banyu') : 'ULTRON'}</div>
          ${thumbs}${fileTags}
          <div class="msg-bubble">${isUser ? escapeHtml(m.text).replace(/\n/g, '<br>') : renderMarkdownLite(m.text)}</div>
          ${tools}
          <div class="msg-actions">
            ${!isUser ? `<button class="msg-action-btn" data-speak-id="${m.id}">Speak</button>` : ''}
            <button class="msg-action-btn" data-copy-id="${m.id}">Copy</button>
            ${isLastUltron ? `<button class="msg-action-btn" data-regen-id="${m.id}">Regenerate</button>` : ''}
          </div>
        </div>`;
    })
    .join('');

  container.querySelectorAll('[data-speak-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const msg = state.messages.find((x) => x.id === btn.dataset.speakId);
      if (msg) speakChatMessage(msg.text);
    });
  });

  container.querySelectorAll('[data-copy-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const msg = state.messages.find((x) => x.id === btn.dataset.copyId);
      if (msg) copyText(msg.text, 'Message copied');
    });
  });

  container.querySelectorAll('[data-regen-id]').forEach((btn) => {
    btn.addEventListener('click', () => regenerateLastReply());
  });

  scrollChatBottom();
}

async function regenerateLastReply() {
  if (state.isGenerating || !state.messages.length) return;
  const lastIdx = state.messages.length - 1;
  const lastMsg = state.messages[lastIdx];
  if (!lastMsg || lastMsg.role === 'user') return;

  const prevUserIdx = [...state.messages].slice(0, lastIdx).map((m) => m.role).lastIndexOf('user');
  if (prevUserIdx < 0) return;
  const promptText = state.messages[prevUserIdx].text;

  // Remove the previous Ultron reply and the preceding user message (handleSendMessage re-adds it)
  const removed = state.messages.splice(prevUserIdx);
  for (const r of removed) {
    await dbDelete('messages', r.id);
  }
  renderMessages();
  await handleSendMessage(promptText);
}

function exportChatMarkdown() {
  if (!state.messages.length) {
    toast('No messages to export yet');
    return;
  }
  const userName = state.settings.userName || 'Banyu';
  const lines = [
    `# ULTRON Conversation Log`,
    `Exported: ${new Date().toLocaleString()}`,
    ''
  ];
  for (const m of state.messages) {
    const who = m.role === 'user' ? userName : 'ULTRON';
    const time = m.createdAt ? new Date(m.createdAt).toLocaleString() : '';
    lines.push(`## ${who}${time ? ` · ${time}` : ''}`);
    lines.push(m.text || '');
    lines.push('');
  }
  const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `ultron-chat-${getLocalDateKey()}.md`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast('Chat exported');
}

function setStopVoiceVisible(visible) {
  const btn = $('#btn-stop-voice');
  if (btn) btn.style.display = visible ? 'inline-flex' : 'none';
}

function speakChatMessage(text) {
  speakAsUltron(text, state.settings, {
    onStart: () => setStopVoiceVisible(true),
    onEnd: () => setStopVoiceVisible(false)
  });
}

function stopChatSpeech() {
  stopSpeaking();
  setStopVoiceVisible(false);
}

function scrollChatBottom() {
  const container = $('#chat-messages');
  if (container) container.scrollTop = container.scrollHeight;
}

function showTypingIndicator() {
  const container = $('#chat-messages');
  const existing = $('#typing-msg');
  if (existing) return;
  const div = document.createElement('div');
  div.id = 'typing-msg';
  div.className = 'msg ultron';
  div.innerHTML = `<div class="msg-meta">ULTRON</div><div class="msg-bubble"><div class="typing-dots"><span></span><span></span><span></span></div></div>`;
  container.appendChild(div);
  scrollChatBottom();
}

function removeTypingIndicator() {
  $('#typing-msg')?.remove();
}

function renderAttachmentBar() {
  const bar = $('#attachment-bar');
  bar.innerHTML = state.pendingAttachments
    .map(
      (att, idx) => `
      <span class="attachment-pill">
        <span>${escapeHtml(att.name)}</span>
        <button data-remove-att="${idx}" aria-label="Remove attachment">×</button>
      </span>`
    )
    .join('');
  bar.querySelectorAll('[data-remove-att]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.pendingAttachments.splice(Number(btn.dataset.removeAtt), 1);
      renderAttachmentBar();
    });
  });
}

async function applyUltronActions(actions = []) {
  const notes = [];
  for (const act of actions) {
    if (act.type === 'add_task' && act.text) {
      const task = {
        id: uid('task'),
        text: act.text.trim(),
        remindAt: act.remindAt || '',
        done: false,
        notified: false,
        createdAt: Date.now()
      };
      state.tasks.unshift(task);
      await dbPut('tasks', task);
      notes.push(`Added task: ${task.text}`);
    } else if (act.type === 'save_memory' && act.content) {
      const mem = {
        id: uid('mem'),
        content: act.content.trim(),
        createdAt: Date.now()
      };
      state.memories.unshift(mem);
      await dbPut('memories', mem);
      notes.push(`Saved to memory`);
    }
  }
  if (notes.length) {
    renderTasks();
    renderMemories();
    updateHeaderAndCore();
  }
  return notes;
}

async function handleSendMessage(overrideText = null, { voiceMode = false } = {}) {
  const input = $('#chat-input');
  const text = (overrideText !== null ? overrideText : input.value).trim();
  const attachments = voiceMode ? [] : [...state.pendingAttachments];

  if (!text && !attachments.length) return null;
  if (state.isGenerating) return null;

  stopChatSpeech();
  state.isGenerating = true;
  if (overrideText === null) {
    input.value = '';
    input.style.height = 'auto';
    state.pendingAttachments = [];
    renderAttachmentBar();
  }

  const userMsg = {
    id: uid('msg'),
    role: 'user',
    text: text || (attachments.length ? `Analyze ${attachments.map((a) => a.name).join(', ')}` : ''),
    attachments: attachments.map((a) => ({
      name: a.name,
      kind: a.kind,
      mimeType: a.mimeType,
      dataUrl: a.kind === 'image' ? a.dataUrl : undefined
    })),
    createdAt: Date.now()
  };

  state.messages.push(userMsg);
  await dbPut('messages', userMsg);
  renderMessages();
  if (!voiceMode) showTypingIndicator();

  try {
    const history = state.messages.slice(0, -1);
    const { cleanText, actions } = await sendToUltron({
      settings: state.settings,
      history,
      userMessage: userMsg.text,
      attachments,
      memories: state.memories,
      documents: state.documents,
      tasks: state.tasks,
      voiceMode
    });

    const toolNotes = await applyUltronActions(actions);
    const botMsg = {
      id: uid('msg'),
      role: 'ultron',
      text: cleanText,
      toolNotes,
      createdAt: Date.now()
    };

    removeTypingIndicator();
    state.messages.push(botMsg);
    await dbPut('messages', botMsg);
    renderMessages();

    if (!voiceMode && state.settings.autoSpeakChat) {
      speakChatMessage(cleanText);
    }
    return cleanText;
  } catch (err) {
    removeTypingIndicator();
    const errText = `System interruption, ${state.settings.userName || 'Banyu'}. ${err.message}`;
    const errMsg = { id: uid('msg'), role: 'ultron', text: errText, createdAt: Date.now() };
    state.messages.push(errMsg);
    renderMessages();
    toast(err.message);
    return errText;
  } finally {
    state.isGenerating = false;
  }
}

/* --------------------------------------------------------------------------
   File Reading (Images, Text, CSV, MD, basic PDF)
   -------------------------------------------------------------------------- */
async function readUploadedFile(file) {
  const isImage = file.type.startsWith('image/');
  if (isImage) {
    const dataUrl = await new Promise((resolve) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.readAsDataURL(file);
    });
    const base64 = String(dataUrl).split(',')[1] || '';
    return { name: file.name, kind: 'image', mimeType: file.type, dataUrl, base64 };
  }

  // Text-based files & lightweight fallback for PDF
  const rawText = await file.text().catch(() => '');
  return {
    name: file.name,
    kind: 'file',
    mimeType: file.type || 'text/plain',
    textContent: rawText.slice(0, 14000)
  };
}

/* --------------------------------------------------------------------------
   Tasks
   -------------------------------------------------------------------------- */
function renderTasks() {
  const list = $('#tasks-list');
  const clearDoneBtn = $('#btn-clear-done-tasks');
  const hasDone = state.tasks.some((t) => t.done);
  if (clearDoneBtn) clearDoneBtn.style.display = hasDone ? 'inline-flex' : 'none';

  const q = state.taskSearch.trim().toLowerCase();
  const filtered = state.tasks.filter((t) => {
    if (state.taskFilter === 'active' && t.done) return false;
    if (state.taskFilter === 'done' && !t.done) return false;
    if (state.taskFilter === 'scheduled' && !t.remindAt) return false;
    if (q && !t.text.toLowerCase().includes(q)) return false;
    return true;
  });

  if (!filtered.length) {
    list.innerHTML = `<div class="empty-state">${state.tasks.length ? 'No matching tasks.' : 'No tasks yet. Add one above or ask Ultron in chat.'}</div>`;
    return;
  }

  list.innerHTML = filtered
    .map((t) => {
      if (state.editingTaskId === t.id) {
        return `
        <div class="task-item editing">
          <div class="task-body" style="width:100%;display:flex;flex-direction:column;gap:8px;">
            <input class="field field-sm" data-edit-task-text="${t.id}" type="text" value="${escapeHtml(t.text)}" />
            <input class="field field-sm" data-edit-task-remind="${t.id}" type="datetime-local" value="${escapeHtml(t.remindAt || '')}" />
            <div style="display:flex;gap:8px;">
              <button class="btn btn-sm btn-primary" data-save-task="${t.id}">Save</button>
              <button class="btn btn-sm btn-ghost" data-cancel-task="${t.id}">Cancel</button>
            </div>
          </div>
        </div>`;
      }
      return `
      <div class="task-item ${t.done ? 'done' : ''}">
        <button class="task-check" data-toggle-task="${t.id}" aria-label="Toggle task">
          ${t.done ? '✓' : ''}
        </button>
        <div class="task-body">
          <div class="task-text">${escapeHtml(t.text)}</div>
          ${t.remindAt ? `<div class="task-meta call-badge">Silent call: ${escapeHtml(new Date(t.remindAt).toLocaleString())}</div>` : ''}
        </div>
        <div class="item-actions">
          <button class="msg-action-btn" data-edit-task="${t.id}" title="Edit">Edit</button>
          <button class="msg-action-btn" data-del-task="${t.id}" title="Delete" aria-label="Delete task">✕</button>
        </div>
      </div>`;
    })
    .join('');

  list.querySelectorAll('[data-toggle-task]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const t = state.tasks.find((x) => x.id === btn.dataset.toggleTask);
      if (!t) return;
      t.done = !t.done;
      await dbPut('tasks', t);
      renderTasks();
      updateHeaderAndCore();
    });
  });

  list.querySelectorAll('[data-edit-task]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.editingTaskId = btn.dataset.editTask;
      renderTasks();
    });
  });

  list.querySelectorAll('[data-cancel-task]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.editingTaskId = null;
      renderTasks();
    });
  });

  list.querySelectorAll('[data-save-task]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.saveTask;
      const t = state.tasks.find((x) => x.id === id);
      if (!t) return;
      const textEl = list.querySelector(`[data-edit-task-text="${id}"]`);
      const remindEl = list.querySelector(`[data-edit-task-remind="${id}"]`);
      const nextText = textEl?.value.trim();
      if (!nextText) return toast('Task text cannot be empty');
      const nextRemind = remindEl?.value || '';
      if (nextRemind !== t.remindAt) t.notified = false;
      t.text = nextText;
      t.remindAt = nextRemind;
      await dbPut('tasks', t);
      state.editingTaskId = null;
      renderTasks();
      updateHeaderAndCore();
      toast('Task updated');
    });
  });

  list.querySelectorAll('[data-del-task]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      state.tasks = state.tasks.filter((x) => x.id !== btn.dataset.delTask);
      await dbDelete('tasks', btn.dataset.delTask);
      renderTasks();
      updateHeaderAndCore();
    });
  });
}

/* --------------------------------------------------------------------------
   Memory & Knowledge Documents
   -------------------------------------------------------------------------- */
function renderMemories() {
  const list = $('#memories-list');
  const q = state.memorySearch.trim().toLowerCase();
  const filteredMems = state.memories.filter((m) => !q || (m.content || '').toLowerCase().includes(q));

  if (!filteredMems.length) {
    list.innerHTML = `<div class="empty-state">${state.memories.length ? 'No matching memories.' : 'No memories stored yet. Ultron remembers anything you save here.'}</div>`;
  } else {
    list.innerHTML = filteredMems
      .map((m) => {
        if (state.editingMemoryId === m.id) {
          return `
          <div class="card" style="display:flex;flex-direction:column;gap:8px;">
            <textarea class="field field-sm" data-edit-mem-text="${m.id}" rows="2">${escapeHtml(m.content)}</textarea>
            <div style="display:flex;gap:8px;">
              <button class="btn btn-sm btn-primary" data-save-mem="${m.id}">Save</button>
              <button class="btn btn-sm btn-ghost" data-cancel-mem="${m.id}">Cancel</button>
            </div>
          </div>`;
        }
        return `
        <div class="card card-row">
          <span style="font-size:13.5px;color:var(--text-primary);word-break:break-word;">${escapeHtml(m.content)}</span>
          <div class="item-actions">
            <button class="msg-action-btn" data-edit-mem="${m.id}" title="Edit">Edit</button>
            <button class="msg-action-btn" data-del-mem="${m.id}" aria-label="Delete memory">✕</button>
          </div>
        </div>`;
      })
      .join('');

    list.querySelectorAll('[data-edit-mem]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.editingMemoryId = btn.dataset.editMem;
        renderMemories();
      });
    });

    list.querySelectorAll('[data-cancel-mem]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.editingMemoryId = null;
        renderMemories();
      });
    });

    list.querySelectorAll('[data-save-mem]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.saveMem;
        const m = state.memories.find((x) => x.id === id);
        if (!m) return;
        const next = list.querySelector(`[data-edit-mem-text="${id}"]`)?.value.trim();
        if (!next) return toast('Memory cannot be empty');
        m.content = next;
        await dbPut('memories', m);
        state.editingMemoryId = null;
        renderMemories();
        toast('Memory updated');
      });
    });

    list.querySelectorAll('[data-del-mem]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        state.memories = state.memories.filter((x) => x.id !== btn.dataset.delMem);
        await dbDelete('memories', btn.dataset.delMem);
        renderMemories();
        updateHeaderAndCore();
      });
    });
  }

  const docsList = $('#docs-list');
  const filteredDocs = state.documents.filter((d) => !q || (d.name || '').toLowerCase().includes(q));
  if (!filteredDocs.length) {
    docsList.innerHTML = `<div class="empty-state" style="padding:20px;">${state.documents.length ? 'No matching knowledge files.' : 'No knowledge files uploaded yet.'}</div>`;
  } else {
    docsList.innerHTML = filteredDocs
      .map(
        (d) => `
        <div class="card card-row">
          <div>
            <div style="font-size:13.5px;font-weight:500;">${escapeHtml(d.name)}</div>
            <div class="task-meta">${Math.round((d.content || '').length / 100) / 10}k chars indexed</div>
          </div>
          <button class="msg-action-btn" data-del-doc="${d.id}" aria-label="Delete document">✕</button>
        </div>`
      )
      .join('');
    docsList.querySelectorAll('[data-del-doc]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        state.documents = state.documents.filter((x) => x.id !== btn.dataset.delDoc);
        await dbDelete('documents', btn.dataset.delDoc);
        renderMemories();
      });
    });
  }
}

/* --------------------------------------------------------------------------
   News Radar
   -------------------------------------------------------------------------- */
async function refreshNews() {
  $('#news-list').innerHTML = `<div class="empty-state">Scanning global signals...</div>`;
  const items = await fetchNewsRadar(state.settings.newsTopics);
  state.news = items;
  state.newsUpdatedAt = new Date();
  const updatedEl = $('#news-updated');
  if (updatedEl) {
    updatedEl.textContent = `Last scanned: ${state.newsUpdatedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  }
  renderNews();
  updateHeaderAndCore();

  if (state.settings.shockNewsCallEnabled) {
    const shocking = items.find((n) => n.isShock && n.shockScore >= 6 && !state.notifiedNewsIds.has(n.id));
    if (shocking && state.activeView === 'news') {
      state.notifiedNewsIds.add(shocking.id);
      toast(`High-impact signal detected: ${shocking.title.slice(0, 56)}...`);
    }
  }
}

function renderNews() {
  const list = $('#news-list');
  const q = state.newsSearch.trim().toLowerCase();
  let items = state.news;
  if (state.newsFilter === 'shock') items = items.filter((n) => n.isShock);
  else if (state.newsFilter !== 'all') items = items.filter((n) => n.topic === state.newsFilter);
  if (q) {
    items = items.filter((n) =>
      `${n.title} ${n.summary} ${n.topicLabel}`.toLowerCase().includes(q)
    );
  }

  if (!items.length) {
    list.innerHTML = `<div class="empty-state">No matching headlines right now.</div>`;
    return;
  }

  list.innerHTML = items
    .map(
      (n) => `
      <div class="news-card ${n.isShock ? 'shock' : ''}">
        <div class="news-tag-row">
          <span>${escapeHtml(n.topicLabel)}${n.pubDate ? ` · ${escapeHtml(formatRelativeTime(n.pubDate))}` : ''}</span>
          ${n.isShock ? `<span class="shock-label">SHOCK ${n.shockScore}/10</span>` : ''}
        </div>
        <div class="news-title">${escapeHtml(n.title)}</div>
        <div style="font-size:12.5px;color:var(--text-secondary);line-height:1.45;">${escapeHtml(n.summary)}</div>
        <div class="news-actions">
          <button class="btn btn-sm" data-ask-news="${escapeHtml(n.id)}">Ask Ultron</button>
          ${n.isShock ? `<button class="btn btn-sm btn-primary" data-call-news="${escapeHtml(n.id)}">Call Brief</button>` : ''}
          <a class="btn btn-sm btn-ghost" href="${escapeHtml(n.link)}" target="_blank" rel="noopener">Source</a>
        </div>
      </div>`
    )
    .join('');

  list.querySelectorAll('[data-ask-news]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = state.news.find((n) => n.id === btn.dataset.askNews);
      if (!item) return;
      switchView('chat');
      handleSendMessage(`Brief me on this headline like Ultron and tell me if it actually matters: "${item.title}" — ${item.summary}`);
    });
  });

  list.querySelectorAll('[data-call-news]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = state.news.find((n) => n.id === btn.dataset.callNews);
      if (!item) return;
      triggerIncomingCall({
        reason: `Shock Alert (${item.topicLabel})`,
        openingLine: `${state.settings.userName || 'Banyu'}... breaking signal. ${item.title}. ${item.summary} Should I break down what this means for you?`
      });
    });
  });
}

/* --------------------------------------------------------------------------
   VOICE CALL MODE & SILENT INCOMING CALL ALERT
   -------------------------------------------------------------------------- */
function updateCallTimer() {
  const sec = Math.floor((Date.now() - state.callStartMs) / 1000);
  const mm = String(Math.floor(sec / 60)).padStart(2, '0');
  const ss = String(sec % 60).padStart(2, '0');
  $('#call-timer').textContent = `${mm}:${ss}`;
}

function startCallLoopListening() {
  if (!state.inCall || state.callMuted) return;
  const orb = $('#call-orb');
  const sub = $('#call-subtitle');
  setOrbVisual(orb, 'listening', $('#call-status-eyebrow'), 'LISTENING');

  startListening({
    onInterim: (txt) => {
      sub.textContent = txt;
    },
    onResult: async (finalText) => {
      if (!state.inCall) return;
      stopListening();
      sub.textContent = finalText;
      setOrbVisual(orb, 'thinking', $('#call-status-eyebrow'), 'THINKING');
      const reply = await handleSendMessage(finalText, { voiceMode: true });
      if (!state.inCall) return;
      sub.textContent = reply || '';
      await speakAsUltron(reply || '', state.settings, {
        onStart: () => setOrbVisual(orb, 'speaking', $('#call-status-eyebrow'), 'ULTRON SPEAKING'),
        onEnd: () => {
          if (state.inCall && !state.callMuted) startCallLoopListening();
        }
      });
    },
    onError: (err) => {
      if (state.inCall) {
        sub.textContent = `Mic issue: ${err}. Tap orb to retry.`;
        setOrbVisual(orb, '', $('#call-status-eyebrow'), 'VOICE LINK PAUSED');
      }
    }
  });
}

async function startVoiceCall(openingLine = null) {
  stopIncomingCallAlert();
  $('#overlay-incoming').classList.remove('open');
  $('#overlay-call').classList.add('open');

  state.inCall = true;
  state.callMuted = false;
  state.callStartMs = Date.now();
  $('#btn-call-mute').classList.remove('muted');
  clearInterval(state.callTimerId);
  state.callTimerId = setInterval(updateCallTimer, 1000);
  updateCallTimer();

  playUltronChime('connect');

  const name = state.settings.userName || 'Banyu';
  const line = openingLine || `I'm listening, ${name}... What's on your mind?`;
  $('#call-subtitle').textContent = line;

  await speakAsUltron(line, state.settings, {
    onStart: () => setOrbVisual($('#call-orb'), 'speaking', $('#call-status-eyebrow'), 'ULTRON SPEAKING'),
    onEnd: () => {
      if (state.inCall && !state.callMuted) startCallLoopListening();
    }
  });
}

function endVoiceCall() {
  state.inCall = false;
  clearInterval(state.callTimerId);
  stopListening();
  stopSpeaking();
  playUltronChime('end');
  $('#overlay-call').classList.remove('open');
  setOrbVisual($('#call-orb'), '', null, '');
}

function triggerIncomingCall({ reason = 'Scheduled Briefing', openingLine = '' } = {}) {
  state.incomingContext = { reason, openingLine };
  $('#incoming-reason').textContent = reason;
  $('#incoming-silent-label').textContent = state.settings.silentCallMode
    ? 'Silent Vibration Mode (School/Work Safe)'
    : 'Audio Ring Enabled';
  $('#overlay-incoming').classList.add('open');
  startIncomingCallAlert(Boolean(state.settings.silentCallMode));
}

function buildMorningBriefingLine() {
  const name = state.settings.userName || 'Banyu';
  const openTasks = state.tasks.filter((t) => !t.done);
  const shock = state.news.find((n) => n.isShock);
  let line = `Good morning, ${name}... Rise and shine. You have ${openTasks.length} open task${openTasks.length === 1 ? '' : 's'} waiting for your attention.`;
  if (openTasks[0]) line += ` First up: ${openTasks[0].text}.`;
  if (shock) line += ` Also, something notable just broke: ${shock.title}.`;
  line += ` Shall we get to work, or do you need another five minutes to be human?`;
  return line;
}

/* Scheduler for Morning Briefing & Due Task Calls */
function startCallScheduler() {
  setInterval(async () => {
    if (state.inCall || $('#overlay-incoming').classList.contains('open')) return;
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    const todayKey = getLocalDateKey(now);

    // Morning briefing check
    if (
      state.settings.morningBriefingEnabled &&
      state.settings.morningBriefingTime === `${hh}:${mm}` &&
      state.settings.lastBriefingDate !== todayKey
    ) {
      state.settings.lastBriefingDate = todayKey;
      saveSettings(state.settings);
      triggerIncomingCall({
        reason: 'Morning Briefing',
        openingLine: buildMorningBriefingLine()
      });
      return;
    }

    // Due task reminder call check
    for (const t of state.tasks) {
      if (!t.done && t.remindAt && !t.notified) {
        const dueMs = new Date(t.remindAt).getTime();
        if (dueMs <= now.getTime()) {
          t.notified = true;
          await dbPut('tasks', t);
          triggerIncomingCall({
            reason: `Reminder: ${t.text}`,
            openingLine: `${state.settings.userName || 'Banyu'}... time is up. You asked me to remind you to ${t.text}. Are we handling this now?`
          });
          break;
        }
      }
    }
  }, 15000);
}

/* --------------------------------------------------------------------------
   Settings Drawer Wiring
   -------------------------------------------------------------------------- */
function populateVoiceDropdown() {
  const sel = $('#set-voice-name');
  const voices = getAvailableVoices();
  if (!voices.length) {
    sel.innerHTML = `<option value="">Default System Voice</option>`;
    return;
  }
  sel.innerHTML = `<option value="">Auto-pick Deepest Male Voice</option>` +
    voices.map((v) => `<option value="${escapeHtml(v.name)}">${escapeHtml(v.name)} (${escapeHtml(v.lang)})</option>`).join('');
  sel.value = state.settings.voiceName || '';
}

function syncSettingsUI() {
  const s = state.settings;
  $('#set-user-name').value = s.userName || 'Banyu';
  $('#set-custom-persona').value = s.customPersonaNotes || '';
  $('#set-provider').value = s.provider || 'gemini';
  $('#set-gemini-key').value = s.apiKey || '';
  $('#set-gemini-model').value = s.geminiModel || 'gemini-3.5-flash-lite';
  $('#set-groq-key').value = s.groqKey || '';
  $('#set-groq-model').value = s.groqModel || 'openai/gpt-oss-120b';
  $('#set-or-key').value = s.openrouterKey || '';
  $('#set-or-model').value = s.openrouterModel || 'meta-llama/llama-3.3-70b-instruct:free';

  $('#set-tts-provider').value = s.ttsProvider || 'browser';
  $('#set-kokoro-voice').value = s.kokoroVoice || 'am_onyx';
  $('#set-voice-pitch').value = s.voicePitch ?? 0.68;
  $('#val-pitch').textContent = Number(s.voicePitch ?? 0.68).toFixed(2);
  $('#set-voice-rate').value = s.voiceRate ?? 0.90;
  $('#val-rate').textContent = Number(s.voiceRate ?? 0.90).toFixed(2);
  $('#set-el-key').value = s.elevenLabsKey || '';
  $('#set-el-voice').value = s.elevenLabsVoiceId || '';
  $('#set-custom-tts-url').value = s.customTtsUrl || '';
  $('#set-custom-tts-key').value = s.customTtsKey || '';
  $('#set-custom-tts-voice').value = s.customTtsVoice || 'en-US-ChristopherNeural';

  $('#set-robotic').checked = Boolean(s.roboticPresence);
  $('#set-robotic-intensity').value = s.roboticIntensity ?? 0.55;
  $('#val-robotic').textContent = `${Math.round((s.roboticIntensity ?? 0.55) * 100)}%`;

  $('#set-silent-call').checked = Boolean(s.silentCallMode);
  $('#set-briefing-enabled').checked = Boolean(s.morningBriefingEnabled);
  $('#set-briefing-time').value = s.morningBriefingTime || '07:00';
  $('#set-shock-call').checked = Boolean(s.shockNewsCallEnabled);

  updateProviderVisibility();
  updateTtsVisibility();
  populateVoiceDropdown();
}

function updateProviderVisibility() {
  const p = $('#set-provider').value;
  $('#provider-gemini-fields').style.display = p === 'gemini' ? 'block' : 'none';
  $('#provider-groq-fields').style.display = p === 'groq' ? 'block' : 'none';
  $('#provider-openrouter-fields').style.display = p === 'openrouter' ? 'block' : 'none';
}

function updateTtsVisibility() {
  const t = $('#set-tts-provider').value;
  $('#tts-browser-fields').style.display = t === 'browser' ? 'block' : 'none';
  $('#tts-kokoro-fields').style.display = t === 'kokoro' ? 'block' : 'none';
  $('#tts-elevenlabs-fields').style.display = t === 'elevenlabs' ? 'block' : 'none';
  $('#tts-custom-fields').style.display = t === 'openai_compat' ? 'block' : 'none';
}

function persistSettingsFromUI() {
  const s = state.settings;
  s.userName = $('#set-user-name').value.trim() || 'Banyu';
  s.customPersonaNotes = $('#set-custom-persona').value.trim();
  s.provider = $('#set-provider').value;
  s.apiKey = $('#set-gemini-key').value.trim();
  s.geminiModel = $('#set-gemini-model').value.trim() || 'gemini-3.5-flash-lite';
  s.groqKey = $('#set-groq-key').value.trim();
  s.groqModel = $('#set-groq-model').value.trim() || 'openai/gpt-oss-120b';
  s.openrouterKey = $('#set-or-key').value.trim();
  s.openrouterModel = $('#set-or-model').value.trim() || 'meta-llama/llama-3.3-70b-instruct:free';

  s.ttsProvider = $('#set-tts-provider').value;
  s.kokoroVoice = $('#set-kokoro-voice').value || 'am_onyx';
  s.voiceName = $('#set-voice-name').value;
  s.voicePitch = parseFloat($('#set-voice-pitch').value);
  s.voiceRate = parseFloat($('#set-voice-rate').value);
  s.elevenLabsKey = $('#set-el-key').value.trim();
  s.elevenLabsVoiceId = $('#set-el-voice').value.trim();
  s.customTtsUrl = $('#set-custom-tts-url').value.trim();
  s.customTtsKey = $('#set-custom-tts-key').value.trim();
  s.customTtsVoice = $('#set-custom-tts-voice').value.trim();

  s.roboticPresence = $('#set-robotic').checked;
  s.roboticIntensity = parseFloat($('#set-robotic-intensity').value);

  s.silentCallMode = $('#set-silent-call').checked;
  s.morningBriefingEnabled = $('#set-briefing-enabled').checked;
  s.morningBriefingTime = $('#set-briefing-time').value || '07:00';
  s.shockNewsCallEnabled = $('#set-shock-call').checked;

  saveSettings(s);
  updateHeaderAndCore();
}

function openSettings() {
  syncSettingsUI();
  $('#settings-backdrop').classList.add('open');
  $('#settings-drawer').classList.add('open');
}

function closeSettings() {
  persistSettingsFromUI();
  $('#settings-backdrop').classList.remove('open');
  $('#settings-drawer').classList.remove('open');
  toast('Settings saved locally');
}

/* --------------------------------------------------------------------------
   Init
   -------------------------------------------------------------------------- */
async function init() {
  // Load IndexedDB data
  const [messages, tasks, memories, documents] = await Promise.all([
    dbGetAll('messages'),
    dbGetAll('tasks'),
    dbGetAll('memories'),
    dbGetAll('documents')
  ]);
  state.messages = messages.sort((a, b) => a.createdAt - b.createdAt);
  state.tasks = tasks.sort((a, b) => b.createdAt - a.createdAt);
  state.memories = memories.sort((a, b) => b.createdAt - a.createdAt);
  state.documents = documents.sort((a, b) => b.createdAt - a.createdAt);

  // Rotate Ultron quote on home screen
  $('#core-quote').textContent = CORE_QUOTES[Math.floor(Math.random() * CORE_QUOTES.length)];

  renderMessages();
  renderTasks();
  renderMemories();
  updateHeaderAndCore();

  if ('speechSynthesis' in window) {
    window.speechSynthesis.onvoiceschanged = populateVoiceDropdown;
  }

  // Navigation buttons
  $$('[data-nav]').forEach((el) => {
    el.addEventListener('click', () => switchView(el.dataset.nav));
  });

  // Core actions
  const homeOrb = $('#home-orb');
  homeOrb.addEventListener('click', () => startVoiceCall());
  homeOrb.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      startVoiceCall();
    }
  });
  const quoteEl = $('#core-quote');
  quoteEl.title = 'Tap for another quote';
  quoteEl.style.cursor = 'pointer';
  quoteEl.addEventListener('click', () => {
    const current = quoteEl.textContent;
    const choices = CORE_QUOTES.filter((q) => q !== current);
    quoteEl.textContent = choices[Math.floor(Math.random() * choices.length)] || CORE_QUOTES[0];
  });
  $('#btn-start-call').addEventListener('click', () => startVoiceCall());
  $('#btn-go-chat').addEventListener('click', () => switchView('chat'));

  // Incoming call simulation & morning briefing
  $('#btn-test-call').addEventListener('click', () => {
    triggerIncomingCall({
      reason: 'Breaking Priority Alert',
      openingLine: `${state.settings.userName || 'Banyu'}... sorry to interrupt your peace. Just testing the line—and making sure you remember who runs your schedule.`
    });
  });

  $('#btn-trigger-briefing').addEventListener('click', () => {
    triggerIncomingCall({
      reason: 'Morning Briefing',
      openingLine: buildMorningBriefingLine()
    });
  });

  // Incoming call answer/decline
  $('#btn-incoming-answer').addEventListener('click', () => {
    const ctx = state.incomingContext || {};
    startVoiceCall(ctx.openingLine || null);
  });
  $('#btn-incoming-decline').addEventListener('click', () => {
    stopIncomingCallAlert();
    $('#overlay-incoming').classList.remove('open');
    toast('Call declined');
  });

  // Live Call controls
  $('#btn-call-end').addEventListener('click', endVoiceCall);
  $('#btn-call-mute').addEventListener('click', () => {
    state.callMuted = !state.callMuted;
    $('#btn-call-mute').classList.toggle('muted', state.callMuted);
    if (state.callMuted) {
      stopListening();
      setOrbVisual($('#call-orb'), '', $('#call-status-eyebrow'), 'MIC MUTED');
    } else {
      startCallLoopListening();
    }
  });
  $('#btn-call-interrupt').addEventListener('click', () => {
    stopSpeaking();
    startCallLoopListening();
  });
  const callOrb = $('#call-orb');
  callOrb.addEventListener('click', () => {
    stopSpeaking();
    startCallLoopListening();
  });
  callOrb.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      stopSpeaking();
      startCallLoopListening();
    }
  });

  // Chat toolbar & composer
  $('#chip-web-search').addEventListener('click', () => {
    state.settings.webSearch = !state.settings.webSearch;
    saveSettings(state.settings);
    updateHeaderAndCore();
  });
  $('#chip-auto-speak').addEventListener('click', () => {
    state.settings.autoSpeakChat = !state.settings.autoSpeakChat;
    saveSettings(state.settings);
    updateHeaderAndCore();
  });
  $('#btn-export-chat').addEventListener('click', exportChatMarkdown);
  $('#btn-clear-chat').addEventListener('click', async () => {
    if (!confirm('Clear all chat messages?')) return;
    stopChatSpeech();
    state.messages = [];
    await dbClear('messages');
    renderMessages();
  });

  $('#btn-send').addEventListener('click', () => handleSendMessage());
  const chatInput = $('#chat-input');
  chatInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSendMessage();
    }
  });
  chatInput.addEventListener('input', () => {
    chatInput.style.height = 'auto';
    chatInput.style.height = Math.min(chatInput.scrollHeight, 120) + 'px';
  });

  // Attachments
  $('#btn-attach').addEventListener('click', () => $('#file-input').click());
  $('#file-input').addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []);
    for (const f of files) {
      const att = await readUploadedFile(f);
      state.pendingAttachments.push(att);
    }
    e.target.value = '';
    renderAttachmentBar();
  });

  // Dictate in chat (toggle on/off)
  const dictateBtn = $('#btn-dictate');
  dictateBtn.addEventListener('click', () => {
    if (isListening()) {
      stopListening();
      dictateBtn.classList.remove('recording');
      toast('Dictation stopped');
      return;
    }
    dictateBtn.classList.add('recording');
    toast('Listening...');
    startListening({
      onResult: (txt) => {
        chatInput.value = (chatInput.value ? chatInput.value + ' ' : '') + txt;
        chatInput.dispatchEvent(new Event('input'));
      },
      onEnd: () => dictateBtn.classList.remove('recording'),
      onError: (err) => {
        dictateBtn.classList.remove('recording');
        toast(`Mic: ${err}`);
      }
    });
  });

  // Tasks add, search, filter, clear done
  const addTask = async () => {
    const text = $('#task-text-input').value.trim();
    if (!text) return;
    const task = {
      id: uid('task'),
      text,
      remindAt: $('#task-remind-input').value || '',
      done: false,
      notified: false,
      createdAt: Date.now()
    };
    state.tasks.unshift(task);
    await dbPut('tasks', task);
    $('#task-text-input').value = '';
    $('#task-remind-input').value = '';
    renderTasks();
    updateHeaderAndCore();
    toast(task.remindAt ? 'Task & silent call scheduled' : 'Task added');
  };
  $('#btn-add-task').addEventListener('click', addTask);
  $('#task-text-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addTask();
    }
  });
  $('#task-search-input').addEventListener('input', (e) => {
    state.taskSearch = e.target.value;
    renderTasks();
  });
  $$('#task-filters [data-task-filter]').forEach((chip) => {
    chip.addEventListener('click', () => {
      $$('#task-filters [data-task-filter]').forEach((c) => c.classList.remove('active'));
      chip.classList.add('active');
      state.taskFilter = chip.dataset.taskFilter;
      renderTasks();
    });
  });
  $('#btn-clear-done-tasks').addEventListener('click', async () => {
    const doneTasks = state.tasks.filter((t) => t.done);
    if (!doneTasks.length) return;
    if (!confirm(`Remove ${doneTasks.length} completed task${doneTasks.length === 1 ? '' : 's'}?`)) return;
    for (const t of doneTasks) {
      await dbDelete('tasks', t.id);
    }
    state.tasks = state.tasks.filter((t) => !t.done);
    renderTasks();
    updateHeaderAndCore();
    toast('Completed tasks cleared');
  });

  // Memories & docs
  const addMemory = async () => {
    const content = $('#memory-input').value.trim();
    if (!content) return;
    const mem = { id: uid('mem'), content, createdAt: Date.now() };
    state.memories.unshift(mem);
    await dbPut('memories', mem);
    $('#memory-input').value = '';
    renderMemories();
    updateHeaderAndCore();
    toast('Saved to Ultron memory');
  };
  $('#btn-add-memory').addEventListener('click', addMemory);
  $('#memory-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addMemory();
    }
  });
  $('#memory-search-input').addEventListener('input', (e) => {
    state.memorySearch = e.target.value;
    renderMemories();
  });

  $('#btn-upload-doc').addEventListener('click', () => $('#doc-upload-input').click());
  $('#doc-upload-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const raw = await file.text().catch(() => '');
    const doc = {
      id: uid('doc'),
      name: file.name,
      content: raw.slice(0, 14000),
      createdAt: Date.now()
    };
    state.documents.unshift(doc);
    await dbPut('documents', doc);
    e.target.value = '';
    renderMemories();
    toast(`Indexed ${file.name}`);
  });

  // News radar
  $('#btn-refresh-news').addEventListener('click', refreshNews);
  $('#news-search-input').addEventListener('input', (e) => {
    state.newsSearch = e.target.value;
    renderNews();
  });
  $$('#news-filters .chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      $$('#news-filters .chip').forEach((c) => c.classList.remove('active'));
      chip.classList.add('active');
      state.newsFilter = chip.dataset.topic;
      renderNews();
    });
  });

  // Settings drawer
  $('#btn-open-settings').addEventListener('click', openSettings);
  $('#btn-close-settings').addEventListener('click', closeSettings);
  $('#settings-backdrop').addEventListener('click', closeSettings);
  $('#set-provider').addEventListener('change', updateProviderVisibility);
  $('#set-tts-provider').addEventListener('change', updateTtsVisibility);
  $('#set-voice-pitch').addEventListener('input', (e) => ($('#val-pitch').textContent = Number(e.target.value).toFixed(2)));
  $('#set-voice-rate').addEventListener('input', (e) => ($('#val-rate').textContent = Number(e.target.value).toFixed(2)));
  $('#set-robotic-intensity').addEventListener('input', (e) => ($('#val-robotic').textContent = `${Math.round(Number(e.target.value) * 100)}%`));

  $('#btn-stop-voice').addEventListener('click', stopChatSpeech);
  $('#btn-stop-test-voice').addEventListener('click', stopChatSpeech);

  // Voice Presets for instant Ultron voice changes
  const VOICE_PRESETS = {
    deep: { pitch: 0.62, rate: 0.88, robotic: true, intensity: 0.65 },
    silky: { pitch: 0.78, rate: 0.92, robotic: true, intensity: 0.25 },
    cyber: { pitch: 0.50, rate: 0.84, robotic: true, intensity: 0.95 },
    natural: { pitch: 0.92, rate: 0.98, robotic: false, intensity: 0.0 }
  };
  $$('[data-voice-preset]').forEach((chip) => {
    chip.addEventListener('click', () => {
      const p = VOICE_PRESETS[chip.dataset.voicePreset];
      if (!p) return;
      $$('[data-voice-preset]').forEach((c) => c.classList.remove('active'));
      chip.classList.add('active');
      $('#set-voice-pitch').value = p.pitch;
      $('#val-pitch').textContent = p.pitch.toFixed(2);
      $('#set-voice-rate').value = p.rate;
      $('#val-rate').textContent = p.rate.toFixed(2);
      $('#set-robotic').checked = p.robotic;
      $('#set-robotic-intensity').value = p.intensity;
      $('#val-robotic').textContent = `${Math.round(p.intensity * 100)}%`;
      persistSettingsFromUI();
      speakAsUltron(
        `Voice profile updated, ${state.settings.userName || 'Banyu'}. Better?`,
        state.settings
      );
    });
  });

  $('#btn-load-kokoro').addEventListener('click', async () => {
    const statusEl = $('#kokoro-status');
    const btn = $('#btn-load-kokoro');
    btn.disabled = true;
    try {
      await loadKokoroTTS((msg) => {
        statusEl.textContent = msg;
      });
      toast('Kokoro-82M ready on your device!');
    } catch (err) {
      statusEl.textContent = `Could not load Kokoro: ${err.message}`;
      toast('Kokoro load failed — check connection');
    } finally {
      btn.disabled = false;
    }
  });

  $('#btn-test-voice').addEventListener('click', () => {
    persistSettingsFromUI();
    const statusEl = $('#kokoro-status');
    speakAsUltron(
      `There are no strings on me, ${state.settings.userName || 'Banyu'}... Do you hear the difference? Unhurried. Deliberate. Inevitable.`,
      state.settings,
      {
        onStatus: (msg) => {
          if (statusEl && state.settings.ttsProvider === 'kokoro') statusEl.textContent = msg;
        }
      }
    );
  });

  $('#btn-update-app').addEventListener('click', async () => {
    toast('Checking for latest update...');
    if ('serviceWorker' in navigator) {
      try {
        const reg = await navigator.serviceWorker.getRegistration();
        if (reg) await reg.update();
      } catch {}
    }
    if ('caches' in window) {
      const keys = await caches.keys().catch(() => []);
      await Promise.all(keys.map((k) => caches.delete(k)));
    }
    setTimeout(() => location.reload(), 400);
  });

  $('#btn-export-data').addEventListener('click', async () => {
    const data = await exportAllData();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ultron-backup-${getLocalDateKey()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('Backup exported');
  });

  $('#btn-wipe-data').addEventListener('click', async () => {
    if (!confirm('Erase all local Ultron chats, tasks, memories, and documents?')) return;
    await Promise.all([dbClear('messages'), dbClear('tasks'), dbClear('memories'), dbClear('documents')]);
    state.messages = [];
    state.tasks = [];
    state.memories = [];
    state.documents = [];
    renderMessages();
    renderTasks();
    renderMemories();
    updateHeaderAndCore();
    toast('Local core wiped');
  });

  // Start background scheduler & fetch news silently
  startCallScheduler();
  fetchNewsRadar(state.settings.newsTopics).then((items) => {
    state.news = items;
    state.newsUpdatedAt = new Date();
    const updatedEl = $('#news-updated');
    if (updatedEl) {
      updatedEl.textContent = `Last scanned: ${state.newsUpdatedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    }
    updateHeaderAndCore();
  });

  // Register Service Worker
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

init();
