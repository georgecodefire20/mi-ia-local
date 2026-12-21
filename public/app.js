'use strict';

const MAX_AUDIO_SECONDS = 180;
const $ = (id) => document.getElementById(id);
const el = {
  main: $('main'), sidebar: $('sidebar'), scrim: $('scrim'), thread: $('thread'), chatList: $('chatList'),
  chatTitle: $('chatTitle'), search: $('search'), statusDot: $('statusDot'), statusText: $('statusText'),
  composer: $('composer'), input: $('input'), modelSelect: $('modelSelect'), sendBtn: $('sendBtn'), micBtn: $('micBtn'),
  attachBtn: $('attachBtn'), fileInput: $('fileInput'), attachment: $('attachment'), attachmentName: $('attachmentName'),
  removeAttachment: $('removeAttachment'), writeRow: $('writeRow'), recordRow: $('recordRow'), meter: $('meter'),
  recordTime: $('recordTime'), cancelRecord: $('cancelRecord'), finishRecord: $('finishRecord'), toast: $('toast'),
  dialog: $('dialog'), dialogForm: $('dialogForm'), dialogTitle: $('dialogTitle'), dialogText: $('dialogText'),
  dialogInput: $('dialogInput'), dialogOk: $('dialogOk'),
  imageAttachment: $('imageAttachment'), imageThumb: $('imageThumb'), imageName: $('imageName'), removeImage: $('removeImage'),
  docAttachment: $('docAttachment'), docName: $('docName'), removeDoc: $('removeDoc'),
};
const MAX_IMAGE_SIDE = 1280;
const MAX_DOC_BYTES = 15 * 1024 * 1024;

const state = {
  status: null,
  conversations: [],
  currentId: null,
  messages: [],
  model: null,
  live: null,
  pendingAudio: null,
  pendingImage: null,
  pendingDocument: null,
  recorder: null,
  preparingAudio: false,
};

function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') node.className = value;
    else if (key === 'html') node.innerHTML = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (value !== undefined && value !== null) node.setAttribute(key, value);
  }
  node.append(...children.filter((child) => child !== null && child !== undefined));
  return node;
}

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

function esc(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function inlineMd(source) {
  const codes = [];
  let text = esc(source).replace(/`([^`\n]+)`/g, (_, code) => {
    codes.push(`<code>${code}</code>`);
    return `\u0001${codes.length - 1}\u0001`;
  });
  text = text
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/\*\*([^*\n]+(?:\*[^*\n]+)*)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*\w])\*([^*\s][^*\n]*?)\*(?!\w)/g, '$1<em>$2</em>');
  return text.replace(/\u0001(\d+)\u0001/g, (_, i) => codes[Number(i)]);
}

function renderMarkdown(source) {
  const blocks = [];
  const text = source.replace(/\r/g, '').replace(/```[\w+.-]*[ \t]*\n?([\s\S]*?)(?:```|$)/g, (_, code) => {
    blocks.push(`<pre><code>${esc(code.replace(/\n$/, ''))}</code></pre>`);
    return `\n\u0000${blocks.length - 1}\u0000\n`;
  });
  const lines = text.split('\n');
  const out = [];
  const isTableRow = (line) => /^\s*\|.*\|\s*$/.test(line);
  const isDivider = (line) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);
  const cells = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map((c) => inlineMd(c.trim()));

  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    let m;
    if (!line.trim()) { i += 1; continue; }
    if ((m = line.match(/^\u0000(\d+)\u0000$/))) { out.push(blocks[Number(m[1])]); i += 1; continue; }
    if ((m = line.match(/^(#{1,4})\s+(.+)$/))) { out.push(`<h${m[1].length}>${inlineMd(m[2])}</h${m[1].length}>`); i += 1; continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push('<hr>'); i += 1; continue; }
    if (isTableRow(line) && i + 1 < lines.length && isDivider(lines[i + 1])) {
      const head = cells(line).map((c) => `<th>${c}</th>`).join('');
      const rows = [];
      i += 2;
      while (i < lines.length && isTableRow(lines[i])) {
        rows.push(`<tr>${cells(lines[i]).map((c) => `<td>${c}</td>`).join('')}</tr>`);
        i += 1;
      }
      out.push(`<div class="table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`);
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      const quote = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) { quote.push(inlineMd(lines[i].replace(/^\s*>\s?/, ''))); i += 1; }
      out.push(`<blockquote>${quote.join('<br>')}</blockquote>`);
      continue;
    }
    const listType = /^\s*[-*+]\s+/.test(line) ? 'ul' : /^\s*\d+[.)]\s+/.test(line) ? 'ol' : null;
    if (listType) {
      const pattern = listType === 'ul' ? /^\s*[-*+]\s+/ : /^\s*\d+[.)]\s+/;
      const items = [];
      while (i < lines.length && (pattern.test(lines[i]) || (!lines[i].trim() && pattern.test(lines[i + 1] || '')))) {
        if (lines[i].trim()) items.push(`<li>${inlineMd(lines[i].replace(pattern, ''))}</li>`);
        i += 1;
      }
      out.push(`<${listType}>${items.join('')}</${listType}>`);
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|\u0000|\s*>|\s*[-*+]\s+|\s*\d+[.)]\s+)/.test(lines[i])) {
      para.push(inlineMd(lines[i]));
      i += 1;
    }
    if (para.length) out.push(`<p>${para.join('<br>')}</p>`);
    else { out.push(`<p>${inlineMd(lines[i])}</p>`); i += 1; }
  }
  return out.join('');
}

// ---------- Vista previa de código (HTML, CSS y JS) ----------

const PREVIEW_LANGS = { html: 'html', htm: 'html', xhtml: 'html', css: 'css', js: 'js', javascript: 'js', mjs: 'js' };

// Devuelve los bloques completos de HTML, CSS y JS de una respuesta, o null si no hay.
function extractWebCode(text) {
  const found = { html: [], css: [], js: [] };
  const re = /```[ \t]*([\w+.-]*)[^\n]*\n([\s\S]*?)```/g;
  let m;
  while ((m = re.exec(text || ''))) {
    const lang = PREVIEW_LANGS[m[1].toLowerCase()];
    if (lang && m[2].trim()) found[lang].push(m[2].replace(/\n$/, ''));
  }
  if (!found.html.length && !found.css.length && !found.js.length) return null;
  // CSS suelto sin HTML ni JS no tiene nada que mostrar.
  if (!found.html.length && !found.js.length) return null;
  return found;
}

const CONSOLE_BRIDGE = `<script>(function(){function s(l,a){try{parent.postMessage({type:'preview-console',level:l,text:Array.prototype.map.call(a,function(x){if(typeof x==='string')return x;try{return JSON.stringify(x)}catch(e){return String(x)}}).join(' ')},'*')}catch(e){}}['log','info','warn','error'].forEach(function(k){var o=console[k];console[k]=function(){s(k,arguments);return o.apply(console,arguments)}});addEventListener('error',function(e){s('error',[e.message+(e.lineno?' (línea '+e.lineno+')':'')])});addEventListener('unhandledrejection',function(e){s('error',['Promesa rechazada: '+(e.reason&&e.reason.message||e.reason)])})})();<\/script>`;

function buildPreviewDoc(code) {
  const style = code.css.length ? `<style>\n${code.css.join('\n\n')}\n</style>` : '';
  const script = code.js.length ? `<script>\n${code.js.join('\n;\n').replace(/<\/script/gi, '<\\/script')}\n<\/script>` : '';
  let doc = code.html.join('\n');
  if (!doc.trim()) {
    return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${CONSOLE_BRIDGE}${style}</head><body>${script}</body></html>`;
  }
  const insertAfter = (re, extra) => { const hit = doc.match(re); if (!hit) return false; const at = hit.index + hit[0].length; doc = doc.slice(0, at) + extra + doc.slice(at); return true; };
  const insertBefore = (re, extra) => { const hit = doc.match(re); if (!hit) return false; doc = doc.slice(0, hit.index) + extra + doc.slice(hit.index); return true; };
  if (!insertAfter(/<head[^>]*>/i, CONSOLE_BRIDGE) && !insertAfter(/<html[^>]*>/i, `<head>${CONSOLE_BRIDGE}</head>`)) {
    doc = `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${CONSOLE_BRIDGE}</head><body>\n${doc}\n</body></html>`;
  }
  if (style && !insertBefore(/<\/head>/i, style)) doc = style + doc;
  if (script && !insertBefore(/<\/body>(?![\s\S]*<\/body>)/i, script)) doc += script;
  return doc;
}

function previewSource(code) {
  const parts = [];
  if (code.html.length) parts.push(code.html.join('\n\n'));
  if (code.css.length) parts.push(`/* ---------- CSS ---------- */\n${code.css.join('\n\n')}`);
  if (code.js.length) parts.push(`// ---------- JavaScript ----------\n${code.js.join('\n\n')}`);
  return parts.join('\n\n');
}

const preview = { messageId: null, url: null, source: '', logs: 0 };

function setPreviewTab(tab) {
  const code = tab === 'code';
  $('tabView').classList.toggle('active', !code);
  $('tabCode').classList.toggle('active', code);
  $('tabView').setAttribute('aria-selected', String(!code));
  $('tabCode').setAttribute('aria-selected', String(code));
  $('previewCode').hidden = !code;
}

function clearPreviewConsole() {
  preview.logs = 0;
  $('previewConsoleList').replaceChildren();
  $('previewConsole').hidden = true;
}

function runPreview() {
  if (!preview.url) return;
  clearPreviewConsole();
  $('previewFrame').src = preview.url;
}

async function openPreview(message) {
  const code = extractWebCode(message.content);
  if (!code) return;
  try {
    const { url } = await api('/api/preview', { method: 'POST', body: JSON.stringify({ html: buildPreviewDoc(code) }) });
    preview.messageId = message.id;
    preview.url = url;
    preview.source = previewSource(code);
    $('previewCode').firstElementChild.textContent = preview.source;
    $('preview').hidden = false;
    $('previewResizer').hidden = false;
    setPreviewTab('view');
    runPreview();
  } catch (error) {
    toast(error.message || 'No se pudo abrir la vista previa.');
  }
}

function closePreview() {
  $('preview').hidden = true;
  $('previewResizer').hidden = true;
  $('previewFrame').removeAttribute('src');
  preview.messageId = null;
  preview.url = null;
}

window.addEventListener('message', (event) => {
  if (event.source !== $('previewFrame').contentWindow || event.data?.type !== 'preview-console') return;
  const level = ['warn', 'error'].includes(event.data.level) ? event.data.level : 'log';
  const list = $('previewConsoleList');
  if (list.children.length >= 300) list.firstElementChild.remove();
  list.append(h('li', { class: level }, String(event.data.text).slice(0, 4000)));
  preview.logs += 1;
  $('previewConsoleCount').textContent = `(${preview.logs})`;
  $('previewConsole').hidden = false;
  if (level === 'error') $('previewConsole').open = true;
});

let toastTimer;
function toast(message) {
  el.toast.textContent = message;
  el.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.toast.hidden = true; }, 4200);
}

async function api(route, options = {}) {
  const response = await fetch(route, {
    ...options,
    headers: options.body ? { 'content-type': 'application/json' } : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'No se pudo completar la acción.');
  return data;
}

function formatTime(seconds) {
  const total = Math.max(0, Math.round(seconds || 0));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function nearBottom() {
  return el.thread.scrollHeight - el.thread.scrollTop - el.thread.clientHeight < 140;
}

function scrollBottom() {
  el.thread.scrollTop = el.thread.scrollHeight;
}

const MODEL_KINDS = {
  text: { icon: '📝', name: 'Texto' },
  vision: { icon: '👁️', name: 'Visión' },
  audio: { icon: '🎧', name: 'Audio' },
};

async function refreshStatus() {
  try {
    state.status = await api('/api/status');
  } catch {
    state.status = { ollama: false, models: [], audioReady: false };
  }
  const { status } = state;
  el.statusDot.className = `dot ${status.ollama && status.defaultModel ? 'ok' : 'bad'}`;
  if (!status.ollama) el.statusText.textContent = 'Ollama está apagado';
  else if (!status.defaultModel) el.statusText.textContent = 'No hay modelos de texto';
  else el.statusText.textContent = status.audioReady ? 'Listo, con audio' : 'Listo, sin audio';

  const selected = state.model;
  el.modelSelect.replaceChildren(...status.models.map((m) => {
    const kind = MODEL_KINDS[m.kind] || MODEL_KINDS.text;
    const size = m.size ? ` · ${(m.size / 1e9).toFixed(1)} GB` : '';
    const voiceOnly = m.kind === 'audio';
    const attrs = { value: m.name, title: voiceOnly ? 'Audio: se usa con el micrófono' : kind.name };
    if (voiceOnly) attrs.disabled = true;
    return h('option', attrs, `${kind.icon} ${m.label}${size}${voiceOnly ? ' (voz)' : ''}`);
  }));
  const chatModels = status.models.filter((m) => m.kind !== 'audio');
  state.model = chatModels.some((m) => m.name === selected) ? selected : status.defaultModel;
  if (state.model) el.modelSelect.value = state.model;
  updateComposer();
}

async function refreshList() {
  const query = el.search.value.trim();
  try {
    const data = await api(`/api/conversations${query ? `?q=${encodeURIComponent(query)}` : ''}`);
    state.conversations = data.conversations;
    renderList();
  } catch (error) {
    toast(error.message);
  }
}

function chatRow(chat) {
  const row = h('div', { class: `chat-row${chat.id === state.currentId ? ' active' : ''}` },
    h('button', { class: 'chat-link', type: 'button', title: chat.title, onclick: () => openChat(chat.id) }, chat.title),
    h('div', { class: 'row-actions' },
      h('button', { type: 'button', class: chat.pinned ? 'on' : '', title: chat.pinned ? 'Quitar de fijados' : 'Fijar', 'aria-label': chat.pinned ? `Quitar ${chat.title} de fijados` : `Fijar ${chat.title}`, onclick: () => togglePin(chat) }, icon('pin')),
      h('button', { type: 'button', title: 'Cambiar nombre', 'aria-label': `Cambiar nombre de ${chat.title}`, onclick: () => renameChat(chat) }, icon('edit')),
      h('button', { type: 'button', title: 'Eliminar', 'aria-label': `Eliminar ${chat.title}`, onclick: () => deleteChat(chat) }, icon('trash')),
    ),
  );
  return row;
}

function renderList() {
  const pinned = state.conversations.filter((c) => c.pinned);
  const recent = state.conversations.filter((c) => !c.pinned);
  const nodes = [];
  if (pinned.length) nodes.push(h('div', { class: 'list-label' }, 'Fijados'), ...pinned.map(chatRow));
  if (recent.length) nodes.push(h('div', { class: 'list-label' }, 'Recientes'), ...recent.map(chatRow));
  if (!nodes.length) {
    nodes.push(h('p', { class: 'list-empty' }, el.search.value.trim() ? 'No se encontraron chats.' : 'Tus conversaciones aparecerán aquí.'));
  }
  el.chatList.replaceChildren(...nodes);
}

function documentCard(doc) {
  const details = [doc.type ? doc.type.toUpperCase() : null, doc.pages ? `${doc.pages} ${doc.pages === 1 ? 'página' : 'páginas'}` : null]
    .filter(Boolean).join(' · ');
  const body = [
    icon('file'),
    h('span', { class: 'doc-info' }, h('span', { class: 'doc-name' }, doc.name), details ? h('span', { class: 'doc-meta' }, details) : null),
  ];
  if (!doc.file) return h('div', { class: 'doc-card' }, ...body);
  const href = `/api/document/${encodeURIComponent(doc.file)}?name=${encodeURIComponent(doc.name)}`;
  return h('a', { class: 'doc-card', href, target: '_blank', rel: 'noopener', title: 'Abrir documento' }, ...body);
}

function userNode(message) {
  const url = message.localAudioUrl || (message.audio ? `/api/audio/${encodeURIComponent(message.audio)}` : null);
  const bubble = h('div', { class: 'bubble' });
  const doc = message.document || message.localDocument;
  if (doc) {
    bubble.classList.add('has-doc');
    bubble.append(documentCard(doc));
  }
  const imageUrl = message.localImageUrl || (message.image ? `/api/image/${encodeURIComponent(message.image)}` : null);
  if (imageUrl) {
    bubble.classList.add('has-image');
    const img = h('img', { class: 'msg-image', src: imageUrl, alt: 'Imagen adjunta' });
    bubble.append(message.image ? h('a', { href: imageUrl, target: '_blank', rel: 'noopener', title: 'Ver en grande' }, img) : img);
    if (!url && message.content) bubble.append(h('div', { class: 'typed-note' }, message.content));
  }
  if (url) {
    const card = h('div', { class: 'audio-card' });
    if (message.content) card.append(h('div', { class: 'typed-note' }, message.content));
    card.append(h('audio', { controls: '', preload: 'metadata', src: url }));
    if (message.transcript) card.append(h('div', { class: 'transcript-label' }, 'Transcripción'), h('div', { class: 'transcript' }, message.transcript));
    bubble.append(card);
  } else if (doc) {
    if (!imageUrl && message.content) bubble.append(h('div', { class: 'typed-note' }, message.content));
  } else if (!imageUrl) {
    bubble.textContent = message.content;
  }
  return h('article', { class: 'msg user' }, bubble);
}

function copyButton(text) {
  const label = h('span', {}, 'Copiar');
  return h('button', {
    type: 'button',
    'aria-label': 'Copiar respuesta',
    onclick: async () => {
      try {
        await navigator.clipboard.writeText(text);
        label.textContent = 'Copiado';
        setTimeout(() => { label.textContent = 'Copiar'; }, 1400);
      } catch {
        toast('No se pudo copiar.');
      }
    },
  }, icon('copy'), label);
}

function assistantNode(message) {
  const label = state.status?.models?.find((m) => m.name === message.model)?.label || message.model;
  const previewBtn = extractWebCode(message.content)
    ? h('button', { type: 'button', 'aria-label': 'Ver vista previa', onclick: () => openPreview(message) }, icon('eye'), h('span', {}, 'Vista previa'))
    : null;
  return h('article', { class: 'msg assistant' },
    h('div', { class: 'answer', html: renderMarkdown(message.content) }),
    h('div', { class: 'msg-tools' }, copyButton(message.content), previewBtn, label ? h('span', { class: 'meta' }, label) : null, message.stopped ? h('span', { class: 'meta' }, 'Detenida') : null),
  );
}

function liveNode(live) {
  const node = h('article', { class: 'msg assistant', id: 'liveMessage' });
  fillLive(node, live);
  return node;
}

function fillLive(node, live) {
  if (live.error) {
    node.replaceChildren(
      h('div', { class: 'error-box' }, live.error),
      h('div', { class: 'msg-tools' }, h('button', { type: 'button', onclick: () => send({ retry: true }) }, icon('retry'), 'Reintentar')),
    );
  } else if (live.text) {
    node.replaceChildren(h('div', { class: 'answer', html: renderMarkdown(live.text) }));
  } else {
    node.replaceChildren(h('div', { class: 'thinking' }, h('span', { class: 'pulse' }), live.status || 'Pensando…'));
  }
}

function liveHere() {
  const { live } = state;
  return live && !live.detached && live.conversationId === state.currentId ? live : null;
}

function renderThread(stick = true) {
  const live = liveHere();
  const empty = !state.currentId && !state.messages.length && !live;
  el.main.classList.toggle('is-empty', empty);
  const chat = state.conversations.find((c) => c.id === state.currentId);
  el.chatTitle.textContent = chat?.title || 'Mi IA Local';
  document.title = chat?.title ? `${chat.title} · Mi IA Local` : 'Mi IA Local';
  const nodes = state.messages.map((m) => (m.role === 'user' ? userNode(m) : assistantNode(m)));
  if (live) nodes.push(liveNode(live));
  el.thread.replaceChildren(...nodes);
  if (stick) scrollBottom();
}

let liveFrame = 0;
function paintLive() {
  if (liveFrame) return;
  liveFrame = requestAnimationFrame(() => {
    liveFrame = 0;
    const live = liveHere();
    const node = $('liveMessage');
    if (!live || !node) return;
    const stick = nearBottom();
    fillLive(node, live);
    if (stick) scrollBottom();
  });
}

function updateComposer() {
  const busy = Boolean(state.live && !state.live.finished);
  const hasContent = Boolean(el.input.value.trim() || state.pendingAudio || state.pendingImage || state.pendingDocument);
  const ready = Boolean(state.status?.ollama && state.status?.defaultModel);
  el.sendBtn.replaceChildren(icon(busy ? 'stop' : 'send'));
  el.sendBtn.type = busy ? 'button' : 'submit';
  el.sendBtn.setAttribute('aria-label', busy ? 'Detener' : 'Enviar');
  el.sendBtn.title = busy ? 'Detener' : 'Enviar';
  el.sendBtn.disabled = busy ? false : !hasContent || !ready || state.preparingAudio;
  el.micBtn.disabled = busy || !state.status?.audioReady || state.preparingAudio;
  el.micBtn.title = state.status?.audioReady ? 'Grabar audio' : 'Falta el modelo de audio';
  el.attachBtn.disabled = busy || state.preparingAudio;
  el.imageAttachment.hidden = !state.pendingImage;
  if (state.pendingImage) {
    el.imageThumb.src = state.pendingImage.url;
    el.imageName.textContent = state.pendingImage.name;
  }
  el.docAttachment.hidden = !state.pendingDocument;
  if (state.pendingDocument) el.docName.textContent = `${state.pendingDocument.name} · ${formatBytes(state.pendingDocument.size)}`;
  el.modelSelect.disabled = busy || !state.status?.models?.length;
  el.attachment.hidden = !state.pendingAudio;
  if (state.pendingAudio) el.attachmentName.textContent = `${state.pendingAudio.name} · ${formatTime(state.pendingAudio.durationSec)}`;
}

function resizeInput() {
  el.input.style.height = 'auto';
  el.input.style.height = `${Math.min(el.input.scrollHeight, 200)}px`;
}

function closeSidebar() {
  el.sidebar.classList.remove('open');
  el.scrim.classList.remove('open');
}

function syncUrl() {
  history.replaceState(null, '', state.currentId ? `#${state.currentId}` : location.pathname);
}

function detachUnsavedLive() {
  if (state.live && state.live.conversationId === null) state.live.detached = true;
}

function newChat() {
  detachUnsavedLive();
  closePreview();
  state.currentId = null;
  state.messages = [];
  syncUrl();
  renderList();
  renderThread();
  closeSidebar();
  el.input.focus();
}

async function openChat(id) {
  try {
    detachUnsavedLive();
    const chat = await api(`/api/conversations/${id}`);
    if (chat.id !== state.currentId) closePreview();
    state.currentId = chat.id;
    state.messages = chat.messages;
    syncUrl();
    if (chat.model && state.status?.models?.some((m) => m.name === chat.model) && !state.live) {
      state.model = chat.model;
      el.modelSelect.value = chat.model;
    }
    renderList();
    renderThread();
    closeSidebar();
  } catch (error) {
    toast(error.message);
  }
}

async function togglePin(chat) {
  try {
    await api(`/api/conversations/${chat.id}`, { method: 'PATCH', body: JSON.stringify({ pinned: !chat.pinned }) });
    await refreshList();
  } catch (error) {
    toast(error.message);
  }
}

function askDialog({ title, text = '', value = null, ok = 'Aceptar', danger = false }) {
  return new Promise((resolve) => {
    el.dialogTitle.textContent = title;
    el.dialogText.textContent = text;
    el.dialogText.hidden = !text;
    el.dialogInput.hidden = value === null;
    el.dialogInput.value = value ?? '';
    el.dialogOk.textContent = ok;
    el.dialogOk.className = `btn ${danger ? 'danger' : 'primary'}`;
    el.dialog.returnValue = 'cancel';
    el.dialog.addEventListener('close', () => {
      resolve(el.dialog.returnValue === 'ok' ? (value === null ? true : el.dialogInput.value.trim()) : null);
    }, { once: true });
    el.dialog.showModal();
    if (value !== null) el.dialogInput.select();
  });
}

async function renameChat(chat) {
  const title = await askDialog({ title: 'Cambiar nombre', value: chat.title, ok: 'Guardar' });
  if (!title) return;
  try {
    await api(`/api/conversations/${chat.id}`, { method: 'PATCH', body: JSON.stringify({ title }) });
    await refreshList();
    renderThread(false);
  } catch (error) {
    toast(error.message);
  }
}

async function deleteChat(chat) {
  if (state.live && !state.live.finished && state.live.conversationId === chat.id) {
    toast('Espera a que termine la respuesta para eliminar este chat.');
    return;
  }
  const yes = await askDialog({
    title: '¿Eliminar este chat?',
    text: `Se borrará "${chat.title}" con sus mensajes y audios. No se puede deshacer.`,
    ok: 'Eliminar',
    danger: true,
  });
  if (!yes) return;
  try {
    await api(`/api/conversations/${chat.id}`, { method: 'DELETE' });
    if (state.currentId === chat.id) {
      state.currentId = null;
      state.messages = [];
      syncUrl();
    }
    await refreshList();
    renderThread();
  } catch (error) {
    toast(error.message);
  }
}

function applyEvent(live, event) {
  if (event.type === 'conversation') {
    const first = live.conversationId === null;
    live.conversationId = event.conversation.id;
    if (first && !live.detached && state.currentId === null) {
      state.currentId = event.conversation.id;
      syncUrl();
    } else if (first) {
      live.detached = false;
    }
    const index = state.conversations.findIndex((c) => c.id === event.conversation.id);
    if (index >= 0) state.conversations[index] = event.conversation;
    else state.conversations.unshift(event.conversation);
    renderList();
    if (liveHere()) el.chatTitle.textContent = event.conversation.title;
  } else if (event.type === 'user') {
    if (live.conversationId === state.currentId) {
      const message = { ...event.message };
      const index = state.messages.findIndex((m) => m.id === message.id || m.id === live.tempId);
      if (index >= 0) state.messages[index] = message;
      else state.messages.push(message);
      if (live.tempId) live.tempId = message.id;
      renderThread();
    }
  } else if (event.type === 'status') {
    live.status = event.text;
    paintLive();
  } else if (event.type === 'delta') {
    live.text += event.text;
    paintLive();
  } else if (event.type === 'done') {
    live.finished = true;
    const here = event.message && live.conversationId === state.currentId;
    if (here) state.messages.push(event.message);
    state.live = null;
    updateComposer();
    renderThread(nearBottom());
    refreshList();
    if (here && !event.message.stopped && extractWebCode(event.message.content)) openPreview(event.message);
  } else if (event.type === 'error') {
    live.error = event.error;
    live.finished = true;
    updateComposer();
    if (liveHere()) renderThread();
    else toast(event.error);
    refreshList();
  }
}

async function send({ retry = false } = {}) {
  if (state.live && !state.live.finished) return;
  const text = retry ? '' : el.input.value.trim();
  const audio = retry ? null : state.pendingAudio;
  const image = retry ? null : state.pendingImage;
  const doc = retry ? null : state.pendingDocument;
  if (!retry && !text && !audio && !image && !doc) return;
  if (!state.status?.ollama) {
    toast('Ollama está apagado. Ábrelo e inténtalo de nuevo.');
    return;
  }
  if (image && !ensureVisionModel()) return;

  const tempId = `local-${Date.now()}`;
  const firstStatus = audio ? 'Escuchando el audio…' : doc ? 'Leyendo el documento…' : 'Pensando…';
  const live = { conversationId: state.currentId, tempId: retry ? null : tempId, text: '', status: firstStatus, error: null, finished: false, detached: false };
  state.live = live;
  if (!retry) {
    state.messages.push({
      id: tempId, role: 'user', content: text, localAudioUrl: audio?.url, audio: audio ? 'local' : undefined, localImageUrl: image?.url,
      localDocument: doc ? { name: doc.name, type: doc.type } : undefined,
    });
    el.input.value = '';
    state.pendingAudio = null;
    state.pendingImage = null;
    state.pendingDocument = null;
    resizeInput();
  }
  updateComposer();
  renderThread();

  try {
    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        conversationId: state.currentId,
        model: state.model,
        retry,
        content: text,
        audio: audio?.base64,
        durationSec: audio?.durationSec,
        image: image?.base64,
        document: doc ? { name: doc.name, data: doc.base64 } : undefined,
      }),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || 'No se pudo enviar el mensaje.');
    }
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) if (line.trim()) applyEvent(live, JSON.parse(line));
    }
    if (buffer.trim()) applyEvent(live, JSON.parse(buffer));
    if (!live.finished) throw new Error('Se interrumpió la conexión con el servidor.');
  } catch (error) {
    if (!live.finished) applyEvent(live, { type: 'error', error: error.message });
  }
}

async function stopGeneration() {
  try {
    await api('/api/stop', { method: 'POST' });
  } catch (error) {
    toast(error.message);
  }
}

function bytesToBase64(bytes) {
  let binary = '';
  const size = 0x8000;
  for (let i = 0; i < bytes.length; i += size) binary += String.fromCharCode(...bytes.subarray(i, i + size));
  return btoa(binary);
}

function encodeWav(samples, rate) {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const write = (offset, text) => { for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i)); };
  write(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  write(8, 'WAVE');
  write(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Uint8Array(buffer);
}

async function prepareAudio(blob, name) {
  state.preparingAudio = true;
  updateComposer();
  const context = new AudioContext();
  try {
    const decoded = await context.decodeAudioData(await blob.arrayBuffer());
    if (decoded.duration > MAX_AUDIO_SECONDS + 1) throw new Error(`El audio dura más de ${MAX_AUDIO_SECONDS / 60} minutos.`);
    if (decoded.duration < 0.25) throw new Error('El audio es demasiado corto.');
    const rate = 16000;
    const offline = new OfflineAudioContext(1, Math.ceil(decoded.duration * rate), rate);
    const source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination);
    source.start();
    const rendered = await offline.startRendering();
    const wav = encodeWav(rendered.getChannelData(0), rate);
    if (state.pendingAudio?.url) URL.revokeObjectURL(state.pendingAudio.url);
    state.pendingAudio = {
      name,
      durationSec: decoded.duration,
      base64: bytesToBase64(wav),
      url: URL.createObjectURL(new Blob([wav], { type: 'audio/wav' })),
    };
    return true;
  } catch (error) {
    toast(error.name === 'EncodingError' ? 'No se pudo leer ese archivo de audio.' : error.message);
    return false;
  } finally {
    await context.close().catch(() => {});
    state.preparingAudio = false;
    updateComposer();
  }
}

function visionModels() {
  return (state.status?.models || []).filter((m) => m.kind === 'vision');
}

// Si el modelo elegido no ve imágenes, cambia al modelo de visión más ligero.
function ensureVisionModel() {
  if (visionModels().some((m) => m.name === state.model)) return true;
  const pick = [...visionModels()].sort((a, b) => a.size - b.size)[0];
  if (!pick) {
    toast('No hay modelos de visión instalados.');
    return false;
  }
  state.model = pick.name;
  el.modelSelect.value = pick.name;
  toast(`Cambié a ${pick.label} para poder ver la imagen.`);
  return true;
}

async function prepareImage(file) {
  if (!visionModels().length) {
    toast('Instala un modelo de visión (👁️) para enviar imágenes.');
    return;
  }
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const url = canvas.toDataURL('image/jpeg', 0.88);
    state.pendingImage = { name: file.name || 'Imagen pegada', url, base64: url.slice(url.indexOf(',') + 1) };
    ensureVisionModel();
    updateComposer();
    el.input.focus();
  } catch {
    toast('No se pudo leer esa imagen.');
  }
}

function formatBytes(bytes) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function documentType(file) {
  const name = (file.name || '').toLowerCase();
  if (file.type === 'application/pdf' || name.endsWith('.pdf')) return 'pdf';
  if (file.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' || name.endsWith('.docx')) return 'docx';
  if (name.endsWith('.doc') || file.type === 'application/msword') return 'doc';
  return null;
}

async function prepareDocument(file, type) {
  if (type === 'doc') {
    toast('Los .doc antiguos no se pueden leer. Ábrelo en Word y guárdalo como .docx.');
    return;
  }
  if (file.size > MAX_DOC_BYTES) {
    toast('El documento es demasiado grande (máximo 15 MB).');
    return;
  }
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    state.pendingDocument = { name: file.name || `documento.${type}`, type, size: file.size, base64: bytesToBase64(bytes) };
    updateComposer();
    el.input.focus();
  } catch {
    toast('No se pudo leer ese documento.');
  }
}

async function attachFile(file) {
  if (!file) return;
  const docType = documentType(file);
  if (docType) await prepareDocument(file, docType);
  else if (file.type.startsWith('image/')) await prepareImage(file);
  else if (!state.status?.audioReady) toast('Falta el modelo de audio.');
  else await prepareAudio(file, file.name);
}

function drawMeter(analyser) {
  const canvas = el.meter;
  const ctx = canvas.getContext('2d');
  const data = new Uint8Array(analyser.fftSize);
  const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
  const levels = [];
  const tick = () => {
    if (!state.recorder) return;
    const width = canvas.clientWidth;
    if (canvas.width !== width) canvas.width = width;
    analyser.getByteTimeDomainData(data);
    let sum = 0;
    for (const v of data) sum += ((v - 128) / 128) ** 2;
    levels.push(Math.min(1, Math.sqrt(sum / data.length) * 5));
    const bars = Math.floor(width / 5);
    while (levels.length > bars) levels.shift();
    ctx.clearRect(0, 0, width, canvas.height);
    ctx.fillStyle = accent;
    levels.forEach((level, i) => {
      const height = Math.max(2, level * (canvas.height - 4));
      ctx.fillRect(width - (levels.length - i) * 5, (canvas.height - height) / 2, 3, height);
    });
    const elapsed = (performance.now() - state.recorder.startedAt) / 1000;
    el.recordTime.textContent = formatTime(elapsed);
    if (elapsed >= MAX_AUDIO_SECONDS) finishRecording(true);
    else state.recorder.frame = requestAnimationFrame(tick);
  };
  tick();
}

async function startRecording() {
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    toast('Este navegador no permite grabar audio.');
    return;
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch (error) {
    toast(error.name === 'NotAllowedError' ? 'Permite el micrófono en el navegador para grabar.' : 'No se encontró un micrófono.');
    return;
  }
  const mediaRecorder = new MediaRecorder(stream);
  const chunks = [];
  const context = new AudioContext();
  const analyser = context.createAnalyser();
  analyser.fftSize = 1024;
  context.createMediaStreamSource(stream).connect(analyser);
  mediaRecorder.addEventListener('dataavailable', (event) => { if (event.data.size) chunks.push(event.data); });
  state.recorder = { mediaRecorder, stream, chunks, context, startedAt: performance.now(), frame: 0 };
  el.writeRow.hidden = true;
  el.recordRow.hidden = false;
  el.recordTime.textContent = '0:00';
  mediaRecorder.start(250);
  drawMeter(analyser);
}

function endRecorder() {
  const rec = state.recorder;
  if (!rec) return null;
  state.recorder = null;
  cancelAnimationFrame(rec.frame);
  el.recordRow.hidden = true;
  el.writeRow.hidden = false;
  return rec;
}

function cleanupRecorder(rec) {
  rec.stream.getTracks().forEach((track) => track.stop());
  rec.context.close().catch(() => {});
}

function cancelRecording() {
  const rec = endRecorder();
  if (!rec) return;
  if (rec.mediaRecorder.state !== 'inactive') rec.mediaRecorder.stop();
  cleanupRecorder(rec);
}

async function finishRecording(limitReached = false) {
  const rec = endRecorder();
  if (!rec) return;
  await new Promise((resolve) => {
    rec.mediaRecorder.addEventListener('stop', resolve, { once: true });
    rec.mediaRecorder.stop();
  });
  cleanupRecorder(rec);
  if (limitReached) toast('Se alcanzó el límite de 3 minutos.');
  const blob = new Blob(rec.chunks, { type: rec.mediaRecorder.mimeType });
  if (await prepareAudio(blob, 'Nota de voz')) send();
}

let searchTimer;
el.search.addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(refreshList, 180);
});
el.composer.addEventListener('submit', (event) => {
  event.preventDefault();
  send();
});
el.sendBtn.addEventListener('click', (event) => {
  if (state.live && !state.live.finished) {
    event.preventDefault();
    stopGeneration();
  }
});
el.input.addEventListener('input', () => {
  resizeInput();
  updateComposer();
});
el.input.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    if (!el.sendBtn.disabled && !(state.live && !state.live.finished)) send();
  }
});
el.modelSelect.addEventListener('change', () => { state.model = el.modelSelect.value; });
$('newChat').addEventListener('click', newChat);
$('openSidebar').addEventListener('click', () => {
  el.sidebar.classList.add('open');
  el.scrim.classList.add('open');
});
$('closeSidebar').addEventListener('click', closeSidebar);
el.scrim.addEventListener('click', closeSidebar);
el.micBtn.addEventListener('click', startRecording);
el.cancelRecord.addEventListener('click', cancelRecording);
el.finishRecord.addEventListener('click', () => finishRecording());
el.attachBtn.addEventListener('click', () => el.fileInput.click());
el.fileInput.addEventListener('change', async () => {
  const file = el.fileInput.files[0];
  el.fileInput.value = '';
  await attachFile(file);
});
$('tabView').addEventListener('click', () => setPreviewTab('view'));
$('tabCode').addEventListener('click', () => setPreviewTab('code'));
$('previewReload').addEventListener('click', runPreview);
$('previewClose').addEventListener('click', closePreview);
$('previewOpen').addEventListener('click', () => { if (preview.url) window.open(preview.url, '_blank', 'noopener'); });
$('previewCopy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(preview.source);
    toast('Código copiado.');
  } catch {
    toast('No se pudo copiar.');
  }
});
$('previewResizer').addEventListener('pointerdown', (event) => {
  const handle = event.currentTarget;
  handle.setPointerCapture(event.pointerId);
  handle.classList.add('active');
  document.body.classList.add('resizing');
  const move = (e) => { $('preview').style.width = `${Math.max(320, window.innerWidth - e.clientX)}px`; };
  const up = () => {
    handle.classList.remove('active');
    document.body.classList.remove('resizing');
    handle.removeEventListener('pointermove', move);
    handle.removeEventListener('pointerup', up);
  };
  handle.addEventListener('pointermove', move);
  handle.addEventListener('pointerup', up);
});
el.removeImage.addEventListener('click', () => {
  state.pendingImage = null;
  updateComposer();
});
el.removeDoc.addEventListener('click', () => {
  state.pendingDocument = null;
  updateComposer();
});
el.input.addEventListener('paste', (event) => {
  const item = [...(event.clipboardData?.items || [])].find((i) => i.type.startsWith('image/'));
  if (!item) return;
  event.preventDefault();
  prepareImage(item.getAsFile());
});
el.composer.addEventListener('dragover', (event) => {
  if (![...event.dataTransfer.types].includes('Files')) return;
  event.preventDefault();
  el.composer.classList.add('dragging');
});
el.composer.addEventListener('dragleave', () => el.composer.classList.remove('dragging'));
el.composer.addEventListener('drop', (event) => {
  el.composer.classList.remove('dragging');
  const file = event.dataTransfer.files[0];
  if (!file) return;
  event.preventDefault();
  if (!(state.live && !state.live.finished)) attachFile(file);
});
el.removeAttachment.addEventListener('click', () => {
  if (state.pendingAudio?.url) URL.revokeObjectURL(state.pendingAudio.url);
  state.pendingAudio = null;
  updateComposer();
});

(async function init() {
  await refreshStatus();
  await refreshList();
  const savedId = location.hash.slice(1);
  if (state.conversations.some((c) => c.id === savedId)) await openChat(savedId);
  else {
    syncUrl();
    renderThread();
  }
  el.input.focus();
  setInterval(refreshStatus, 20000);
})();
