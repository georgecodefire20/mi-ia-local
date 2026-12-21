'use strict';

const http = require('node:http');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { spawn } = require('node:child_process');

const PORT = Number(process.env.PORT || 8765);
const HOST = '127.0.0.1';
const OLLAMA = process.env.OLLAMA_URL || 'http://127.0.0.1:11434';
const TEXT_MODEL = process.env.MI_IA_MODEL || 'lfm3:1.7b-q4_K_M';
const AUDIO_MODEL = process.env.MI_IA_AUDIO_MODEL || 'lfm3-audio:2b';
const NUM_CTX = 8192;
// Con un documento en la conversación se usa más contexto para que quepa el texto.
const DOC_NUM_CTX = 16384;
const HISTORY_CHARS = 16000;
const DOC_HISTORY_CHARS = 40000;
const MAX_DOC_CHARS = 30000;
const MAX_BODY = 25 * 1024 * 1024;

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const CHATS_DIR = path.join(ROOT, 'data', 'conversations');
const AUDIO_DIR = path.join(ROOT, 'data', 'audio');
const IMAGES_DIR = path.join(ROOT, 'data', 'images');
const IMAGE_FILE = /^[0-9a-f-]{36}\.(jpg|png)$/;
const DOCS_DIR = path.join(ROOT, 'data', 'documents');
const DOC_FILE = /^[0-9a-f-]{36}\.(pdf|docx)$/;
const DOC_TYPES = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};
const MAX_HISTORY_IMAGES = 2;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const SYSTEM_PROMPT =
  'Eres Mi IA Local, un asistente útil que funciona en la computadora del usuario. ' +
  'Responde siempre en el idioma del usuario, de forma clara y directa. ' +
  'Si no sabes algo, dilo en lugar de inventarlo. ' +
  'Cuando escribas código web, usa bloques de código marcados como ```html, ```css o ```js ' +
  'y, si es posible, entrega un solo archivo HTML completo que funcione por sí mismo.';

const APP_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; media-src 'self' blob:; " +
  "img-src 'self' data:; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
// La vista previa corre en un sandbox sin acceso al origen de la app: no puede leer ni borrar chats.
const PREVIEW_CSP =
  "default-src * data: blob: 'unsafe-inline' 'unsafe-eval'; frame-ancestors 'self'; " +
  'sandbox allow-scripts allow-modals allow-forms allow-popups';
const MAX_PREVIEWS = 30;
const MAX_PREVIEW_CHARS = 2 * 1024 * 1024;
const previews = new Map();

const STATIC_FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
};

let currentRun = null;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function now() {
  return new Date().toISOString();
}

function chatPath(id) {
  if (!UUID.test(id)) throw new HttpError(400, 'Identificador no válido.');
  return path.join(CHATS_DIR, `${id}.json`);
}

async function readChat(id) {
  try {
    return JSON.parse(await fsp.readFile(chatPath(id), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') throw new HttpError(404, 'La conversación no existe.');
    throw error;
  }
}

async function saveChat(chat) {
  chat.updatedAt = now();
  const target = chatPath(chat.id);
  const temp = `${target}.${crypto.randomUUID()}.tmp`;
  await fsp.writeFile(temp, JSON.stringify(chat, null, 2), 'utf8');
  await fsp.rename(temp, target);
}

function summary(chat) {
  return {
    id: chat.id,
    title: chat.title,
    pinned: Boolean(chat.pinned),
    model: chat.model,
    createdAt: chat.createdAt,
    updatedAt: chat.updatedAt,
  };
}

async function listChats(query) {
  const names = (await fsp.readdir(CHATS_DIR)).filter((name) => name.endsWith('.json'));
  const needle = (query || '').trim().toLocaleLowerCase('es');
  const chats = [];
  for (const name of names) {
    try {
      const chat = JSON.parse(await fsp.readFile(path.join(CHATS_DIR, name), 'utf8'));
      if (needle) {
        const text = [chat.title, ...chat.messages.flatMap((m) => [m.content, m.transcript, m.document?.name])]
          .filter(Boolean)
          .join('\n')
          .toLocaleLowerCase('es');
        if (!text.includes(needle)) continue;
      }
      chats.push(summary(chat));
    } catch (error) {
      console.error(`No se pudo leer ${name}: ${error.message}`);
    }
  }
  return chats.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function makeTitle(text) {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return 'Nuevo chat';
  return clean.length > 48 ? `${clean.slice(0, 47).trimEnd()}…` : clean;
}

function json(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new HttpError(413, 'El archivo es demasiado grande.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch {
        reject(new HttpError(400, 'Solicitud no válida.'));
      }
    });
    req.on('error', reject);
  });
}

async function ollamaJson(route, body, signal) {
  const response = await fetch(`${OLLAMA}${route}`, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal,
  });
  if (!response.ok) throw new Error(await ollamaError(response));
  return response.json();
}

async function ollamaError(response) {
  const text = await response.text().catch(() => '');
  try {
    const { error } = JSON.parse(text);
    return error?.message || error || `Ollama respondió ${response.status}`;
  } catch {
    return text || `Ollama respondió ${response.status}`;
  }
}

async function capabilities(name) {
  try {
    const info = await ollamaJson('/api/show', { model: name }, AbortSignal.timeout(5000));
    return info.capabilities || [];
  } catch {
    return [];
  }
}

function modelLabel(name) {
  if (name === TEXT_MODEL) return 'LFM3';
  return name.replace(/:latest$/, '');
}

function modelKind(caps) {
  if (caps.includes('audio')) return 'audio';
  if (caps.includes('vision')) return 'vision';
  return 'text';
}

async function getStatus() {
  try {
    const tags = await ollamaJson('/api/tags', null, AbortSignal.timeout(3000));
    const entries = await Promise.all(
      (tags.models || []).map(async (m) => ({ name: m.name, size: m.size || 0, caps: await capabilities(m.name) })),
    );
    const kindOrder = { text: 0, vision: 1, audio: 2 };
    const models = entries
      .filter((m) => m.caps.includes('completion'))
      .map((m) => ({
        name: m.name,
        label: modelLabel(m.name),
        thinking: m.caps.includes('thinking'),
        kind: modelKind(m.caps),
        size: m.size,
      }))
      .sort((a, b) =>
        Number(b.name === TEXT_MODEL) - Number(a.name === TEXT_MODEL) ||
        kindOrder[a.kind] - kindOrder[b.kind] ||
        a.size - b.size);
    return {
      ollama: true,
      models,
      defaultModel: models.some((m) => m.name === TEXT_MODEL)
        ? TEXT_MODEL
        : models.find((m) => m.kind !== 'audio')?.name || null,
      audioReady: entries.some((m) => m.name === AUDIO_MODEL),
      audioModel: AUDIO_MODEL,
    };
  } catch {
    return { ollama: false, models: [], defaultModel: null, audioReady: false, audioModel: AUDIO_MODEL };
  }
}

function modelText(message) {
  if (message.role !== 'user') return message.content;
  let text = message.content || '';
  if (message.transcript) text = text ? `${text}\n\nTranscripción del audio adjunto:\n${message.transcript}` : message.transcript;
  if (message.document) {
    const doc = message.document;
    const note = doc.truncated
      ? `\n[El documento es más largo: solo se incluyen los primeros ${MAX_DOC_CHARS} caracteres de ${doc.chars}.]`
      : '';
    const ask = text || (message.image ? 'Describe la imagen y resume el documento.' : 'Resume este documento.');
    return `Documento adjunto: "${doc.name}"${doc.pages ? ` (${doc.pages} páginas)` : ''}\n` +
      `<documento>\n${message.documentText || ''}\n</documento>${note}\n\n${ask}`;
  }
  if (message.image && !text) return 'Describe esta imagen.';
  return text;
}

async function buildHistory(messages, vision, budget) {
  const picked = [];
  let used = 0;
  let images = 0;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    let content = modelText(message);
    if (!content) continue;
    if (picked.length && used + content.length > budget) break;
    used += content.length;
    const entry = { role: message.role, content };
    if (message.image) {
      if (vision && images < MAX_HISTORY_IMAGES) {
        const data = await fsp.readFile(path.join(IMAGES_DIR, message.image)).catch(() => null);
        if (data) {
          entry.images = [data.toString('base64')];
          images += 1;
        }
      }
      if (!entry.images) entry.content = `[El usuario adjuntó una imagen que no puedes ver]\n${content}`;
    }
    picked.unshift(entry);
  }
  while (picked.length > 1 && picked[0].role !== 'user') picked.shift();
  return [{ role: 'system', content: SYSTEM_PROMPT }, ...picked];
}

async function transcribe(message, signal) {
  const wav = await fsp.readFile(path.join(AUDIO_DIR, message.audio));
  const form = new FormData();
  form.append('model', AUDIO_MODEL);
  form.append('file', new Blob([wav], { type: 'audio/wav' }), 'audio.wav');
  const response = await fetch(`${OLLAMA}/v1/audio/transcriptions`, { method: 'POST', body: form, signal });
  if (!response.ok) throw new Error(await ollamaError(response));
  const result = await response.json();
  const text = (result.text || '').trim();
  if (!text) throw new Error('No se detectó voz en el audio.');
  return text;
}

async function streamReply(chat, model, signal, send) {
  const status = await getStatus();
  const info = status.models.find((m) => m.name === model && m.kind !== 'audio');
  if (!info) throw new Error(`El modelo ${model} no está disponible.`);
  const hasDocument = chat.messages.some((m) => m.document);
  const body = {
    model,
    stream: true,
    messages: await buildHistory(chat.messages, info.kind === 'vision', hasDocument ? DOC_HISTORY_CHARS : HISTORY_CHARS),
    options: { num_ctx: hasDocument ? DOC_NUM_CTX : NUM_CTX },
  };
  // No se envía think:false: con los modelos LFM3 eso duplica la respuesta y
  // empeora la calidad. El razonamiento interno se descarta; solo se muestra la respuesta.

  const response = await fetch(`${OLLAMA}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) throw new Error(await ollamaError(response));

  let text = '';
  let buffer = '';
  const decoder = new TextDecoder();
  const onLine = (line) => {
    if (!line.trim()) return;
    const data = JSON.parse(line);
    if (data.error) throw new Error(data.error);
    const delta = data.message?.content || '';
    if (delta) {
      text += delta;
      send({ type: 'delta', text: delta });
    }
  };
  try {
    for await (const chunk of response.body) {
      buffer += decoder.decode(chunk, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop();
      lines.forEach(onLine);
    }
    onLine(buffer);
    return { text, stopped: false };
  } catch (error) {
    if (signal.aborted) return { text, stopped: true };
    throw error;
  }
}

async function storeAudio(base64) {
  if (typeof base64 !== 'string') throw new HttpError(400, 'Audio no válido.');
  const wav = Buffer.from(base64, 'base64');
  const isWav = wav.length > 44 && wav.toString('ascii', 0, 4) === 'RIFF' && wav.toString('ascii', 8, 12) === 'WAVE';
  if (!isWav) throw new HttpError(400, 'El audio debe estar en formato WAV.');
  const name = `${crypto.randomUUID()}.wav`;
  await fsp.writeFile(path.join(AUDIO_DIR, name), wav);
  return name;
}

async function storeImage(base64) {
  if (typeof base64 !== 'string') throw new HttpError(400, 'Imagen no válida.');
  const data = Buffer.from(base64, 'base64');
  const isJpeg = data.length > 4 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
  const isPng = data.length > 8 && data.toString('latin1', 1, 4) === 'PNG';
  if (!isJpeg && !isPng) throw new HttpError(400, 'La imagen debe ser JPG o PNG.');
  const name = `${crypto.randomUUID()}.${isJpeg ? 'jpg' : 'png'}`;
  await fsp.writeFile(path.join(IMAGES_DIR, name), data);
  return name;
}

// --- Documentos (PDF y DOCX) ---

function decodeXml(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (all, code) => {
    const named = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[code.toLowerCase()];
    if (named) return named;
    const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
    return Number.isFinite(n) && n <= 0x10ffff ? String.fromCodePoint(n) : all;
  });
}

// Lector ZIP mínimo: solo lo necesario para sacar un archivo de un .docx.
function readZipEntry(zip, wanted) {
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65557); i -= 1) {
    if (zip.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('zip');
  const count = zip.readUInt16LE(eocd + 10);
  let p = zip.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n += 1) {
    if (zip.readUInt32LE(p) !== 0x02014b50) throw new Error('zip');
    const method = zip.readUInt16LE(p + 10);
    const compSize = zip.readUInt32LE(p + 20);
    const size = zip.readUInt32LE(p + 24);
    const nameLen = zip.readUInt16LE(p + 28);
    const skip = zip.readUInt16LE(p + 30) + zip.readUInt16LE(p + 32);
    const local = zip.readUInt32LE(p + 42);
    const name = zip.toString('utf8', p + 46, p + 46 + nameLen).replace(/\\/g, '/');
    p += 46 + nameLen + skip;
    if (name !== wanted) continue;
    if (zip.readUInt32LE(local) !== 0x04034b50) throw new Error('zip');
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(start, start + compSize);
    if (method === 0) return data;
    if (method === 8) return zlib.inflateRawSync(data, { maxOutputLength: Math.max(size, 1) * 2 + 1024 });
    throw new Error('zip');
  }
  return null;
}

function docxText(buffer) {
  let xml;
  try {
    xml = readZipEntry(buffer, 'word/document.xml');
  } catch {
    throw new HttpError(400, 'No se pudo abrir el archivo de Word. Puede estar dañado o protegido con contraseña.');
  }
  if (!xml) throw new HttpError(400, 'El archivo no parece un documento de Word (.docx).');
  let out = '';
  let inText = false;
  let cellDepth = 0;
  const re = /<(\/?)w:(t|p|tab|br|cr|tc|tr)\b[^>]*?(\/?)>|<[^>]*>|([^<]+)/g;
  for (const m of xml.toString('utf8').matchAll(re)) {
    if (m[4] !== undefined) {
      if (inText) out += decodeXml(m[4]);
      continue;
    }
    if (!m[2]) continue;
    const closing = m[1] === '/';
    const selfClosing = m[3] === '/';
    if (m[2] === 't') inText = !closing && !selfClosing;
    else if (m[2] === 'p' && (closing || selfClosing)) out += cellDepth ? ' ' : '\n';
    else if (m[2] === 'tc' && !selfClosing) {
      cellDepth += closing ? -1 : 1;
      if (closing) out = `${out.trimEnd()} | `;
    } else if (m[2] === 'tr' && closing) out = `${out.replace(/ \| $/, '')}\n`;
    else if ((m[2] === 'tab') && !closing) out += '\t';
    else if ((m[2] === 'br' || m[2] === 'cr') && !closing) out += '\n';
  }
  return { text: out, pages: null };
}

async function pdfText(buffer) {
  const { getDocumentProxy, extractText } = await import('unpdf');
  let pdf;
  try {
    pdf = await getDocumentProxy(new Uint8Array(buffer));
  } catch (error) {
    if (error?.name === 'PasswordException') throw new HttpError(400, 'El PDF está protegido con contraseña.');
    throw new HttpError(400, 'No se pudo abrir el PDF. Puede estar dañado.');
  }
  try {
    const { totalPages, text } = await extractText(pdf, { mergePages: false });
    const pages = text.map((page, i) => `[Página ${i + 1}]\n${page.trim()}`);
    if (!text.some((page) => page.trim())) {
      throw new HttpError(400, 'Este PDF no tiene texto seleccionable (parece escaneado). Envía las páginas como imagen a un modelo de visión.');
    }
    return { text: pages.join('\n\n'), pages: totalPages };
  } finally {
    pdf.destroy?.();
  }
}

function cleanDocName(name, ext) {
  const base = typeof name === 'string' ? name.replace(/[\u0000-\u001f<>:"/\\|?*]/g, '').trim().slice(0, 120) : '';
  return base || `documento.${ext}`;
}

async function storeDocument(doc) {
  if (!doc || typeof doc.data !== 'string') throw new HttpError(400, 'Documento no válido.');
  const data = Buffer.from(doc.data, 'base64');
  let ext;
  if (data.length > 5 && data.toString('latin1', 0, 5) === '%PDF-') ext = 'pdf';
  else if (data.length > 4 && data.readUInt32LE(0) === 0x04034b50) ext = 'docx';
  else throw new HttpError(400, 'Solo puedo leer documentos PDF o Word (.docx).');

  const { text: raw, pages } = ext === 'pdf' ? await pdfText(data) : docxText(data);
  const text = raw.replace(/\r/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!text) throw new HttpError(400, 'El documento está vacío o no tiene texto.');

  const file = `${crypto.randomUUID()}.${ext}`;
  await fsp.writeFile(path.join(DOCS_DIR, file), data);
  return {
    meta: {
      file,
      name: cleanDocName(doc.name, ext),
      type: ext,
      pages,
      chars: text.length,
      truncated: text.length > MAX_DOC_CHARS,
    },
    text: text.slice(0, MAX_DOC_CHARS),
  };
}

async function handleChat(req, res) {
  if (currentRun) throw new HttpError(409, 'Espera a que termine la respuesta actual.');
  const controller = new AbortController();
  currentRun = controller;
  let streaming = false;
  const send = (event) => {
    if (!res.destroyed) res.write(`${JSON.stringify(event)}\n`);
  };

  try {
    const body = await readJson(req);
    const content = typeof body.content === 'string' ? body.content.trim().slice(0, 20000) : '';
    const status = await getStatus();
    if (!status.ollama) throw new HttpError(503, 'Ollama no está encendido.');
    const model = status.models.some((m) => m.name === body.model && m.kind !== 'audio') ? body.model : status.defaultModel;
    if (!model) throw new HttpError(503, 'No hay un modelo de texto instalado.');
    if (body.audio && !status.audioReady) throw new HttpError(503, 'Falta instalar el modelo de audio.');
    if (!body.retry && !content && !body.audio && !body.image && !body.document) {
      throw new HttpError(400, 'Escribe un mensaje o agrega un audio, una imagen o un documento.');
    }
    if (body.image && status.models.find((m) => m.name === model)?.kind !== 'vision') {
      throw new HttpError(400, 'Elige un modelo de visión (👁️) para enviar imágenes.');
    }

    let chat;
    if (body.conversationId) {
      chat = await readChat(body.conversationId);
    } else {
      if (body.retry) throw new HttpError(400, 'No hay nada que reintentar.');
      const stamp = now();
      chat = { id: crypto.randomUUID(), title: 'Nuevo chat', pinned: false, model, createdAt: stamp, updatedAt: stamp, messages: [] };
    }
    chat.model = model;

    let user;
    if (body.retry) {
      user = chat.messages.at(-1);
      if (user?.role !== 'user') throw new HttpError(400, 'No hay nada que reintentar.');
    } else {
      user = { id: crypto.randomUUID(), role: 'user', content, createdAt: now() };
      if (body.document) {
        const doc = await storeDocument(body.document);
        user.document = doc.meta;
        user.documentText = doc.text;
      }
      if (body.audio) {
        user.audio = await storeAudio(body.audio);
        user.durationSec = Number(body.durationSec) || null;
      }
      if (body.image) user.image = await storeImage(body.image);
      chat.messages.push(user);
      if (content && chat.title === 'Nuevo chat') chat.title = makeTitle(content);
      else if (user.document && !user.audio && chat.title === 'Nuevo chat') chat.title = makeTitle(user.document.name);
      else if (user.image && !user.audio && chat.title === 'Nuevo chat') chat.title = 'Imagen';
      await saveChat(chat);
    }

    res.on('close', () => {
      if (!res.writableFinished) controller.abort();
    });
    res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' });
    streaming = true;
    send({ type: 'conversation', conversation: summary(chat) });
    send({ type: 'user', message: publicMessage(user) });

    if (user.audio && !user.transcript) {
      send({ type: 'status', text: 'Escuchando el audio…' });
      user.transcript = await transcribe(user, controller.signal);
      if (chat.title === 'Nuevo chat' || chat.title === 'Imagen') chat.title = makeTitle(user.transcript);
      await saveChat(chat);
      send({ type: 'user', message: publicMessage(user) });
      send({ type: 'conversation', conversation: summary(chat) });
    }

    send({ type: 'status', text: 'Pensando…' });
    const reply = await streamReply(chat, model, controller.signal, send);
    if (reply.text.trim()) {
      const assistant = { id: crypto.randomUUID(), role: 'assistant', content: reply.text.trim(), model, createdAt: now() };
      if (reply.stopped) assistant.stopped = true;
      chat.messages.push(assistant);
      await saveChat(chat);
      send({ type: 'done', message: assistant, conversation: summary(chat) });
    } else if (reply.stopped) {
      send({ type: 'done', message: null, conversation: summary(chat) });
    } else {
      throw new Error('El modelo no devolvió texto.');
    }
  } catch (error) {
    const stopped = controller.signal.aborted;
    if (!streaming) throw error;
    if (stopped) send({ type: 'done', message: null });
    else {
      console.error(error);
      send({ type: 'error', error: error.message || 'No se pudo generar la respuesta.' });
    }
  } finally {
    currentRun = null;
    if (streaming) res.end();
  }
}

// El texto extraído del documento solo lo necesita el modelo; no se manda al navegador.
function publicMessage(message) {
  if (!('documentText' in message)) return message;
  const { documentText, ...rest } = message;
  return rest;
}

async function deleteChat(id) {
  const chat = await readChat(id);
  await fsp.unlink(chatPath(id));
  const files = [
    ...chat.messages.filter((m) => m.audio && /^[0-9a-f-]{36}\.wav$/.test(m.audio)).map((m) => path.join(AUDIO_DIR, m.audio)),
    ...chat.messages.filter((m) => m.image && IMAGE_FILE.test(m.image)).map((m) => path.join(IMAGES_DIR, m.image)),
    ...chat.messages.filter((m) => m.document && DOC_FILE.test(m.document.file)).map((m) => path.join(DOCS_DIR, m.document.file)),
  ];
  await Promise.all(files.map((file) => fsp.unlink(file).catch(() => {})));
}

async function serveDocument(res, name, label) {
  const match = name.match(DOC_FILE);
  if (!match) throw new HttpError(400, 'Documento no válido.');
  try {
    const data = await fsp.readFile(path.join(DOCS_DIR, name));
    const filename = encodeURIComponent(cleanDocName(label, match[1]));
    res.writeHead(200, {
      'content-type': DOC_TYPES[match[1]],
      'content-length': data.length,
      'content-disposition': `${match[1] === 'pdf' ? 'inline' : 'attachment'}; filename*=UTF-8''${filename}`,
      'cache-control': 'private, max-age=3600',
      'x-content-type-options': 'nosniff',
    });
    res.end(data);
  } catch (error) {
    if (error.code === 'ENOENT') throw new HttpError(404, 'El documento no existe.');
    throw error;
  }
}

async function serveImage(res, name) {
  const match = name.match(IMAGE_FILE);
  if (!match) throw new HttpError(400, 'Imagen no válida.');
  try {
    const data = await fsp.readFile(path.join(IMAGES_DIR, name));
    res.writeHead(200, {
      'content-type': match[1] === 'png' ? 'image/png' : 'image/jpeg',
      'content-length': data.length,
      'cache-control': 'private, max-age=3600',
      'x-content-type-options': 'nosniff',
    });
    res.end(data);
  } catch (error) {
    if (error.code === 'ENOENT') throw new HttpError(404, 'La imagen no existe.');
    throw error;
  }
}

async function serveAudio(res, name) {
  if (!/^[0-9a-f-]{36}\.wav$/.test(name)) throw new HttpError(400, 'Audio no válido.');
  const file = path.join(AUDIO_DIR, name);
  try {
    const data = await fsp.readFile(file);
    res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': data.length, 'cache-control': 'private, max-age=3600' });
    res.end(data);
  } catch (error) {
    if (error.code === 'ENOENT') throw new HttpError(404, 'El audio no existe.');
    throw error;
  }
}

async function serveStatic(res, pathname) {
  const entry = STATIC_FILES[pathname];
  if (!entry) throw new HttpError(404, 'No encontrado.');
  const data = await fsp.readFile(path.join(PUBLIC_DIR, entry[0]));
  res.writeHead(200, {
    'content-type': entry[1],
    'cache-control': 'no-cache',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'content-security-policy': APP_CSP,
  });
  res.end(data);
}

async function createPreview(req, res) {
  const body = await readJson(req);
  if (typeof body.html !== 'string' || !body.html.trim()) throw new HttpError(400, 'No hay código para previsualizar.');
  if (body.html.length > MAX_PREVIEW_CHARS) throw new HttpError(413, 'El código es demasiado grande.');
  const id = crypto.randomUUID();
  previews.set(id, body.html);
  while (previews.size > MAX_PREVIEWS) previews.delete(previews.keys().next().value);
  return json(res, 200, { id, url: `/preview/${id}` });
}

function servePreview(res, id) {
  const html = previews.get(id);
  if (html === undefined) throw new HttpError(404, 'La vista previa ya no existe. Ábrela de nuevo desde el chat.');
  const data = Buffer.from(html, 'utf8');
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'content-length': data.length,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'content-security-policy': PREVIEW_CSP,
  });
  res.end(data);
}

function allowedRequest(req) {
  const hosts = [`127.0.0.1:${PORT}`, `localhost:${PORT}`];
  if (!hosts.includes(req.headers.host)) return false;
  const origin = req.headers.origin;
  if (origin && !hosts.some((host) => origin === `http://${host}`)) return false;
  return true;
}

async function route(req, res) {
  if (!allowedRequest(req)) throw new HttpError(403, 'Solicitud bloqueada.');
  const url = new URL(req.url, `http://${HOST}:${PORT}`);
  const { pathname } = url;
  const { method } = req;

  if (!pathname.startsWith('/api/')) {
    if (method !== 'GET') throw new HttpError(405, 'Método no permitido.');
    const preview = pathname.match(/^\/preview\/([0-9a-f-]{36})$/);
    if (preview) return servePreview(res, preview[1]);
    return serveStatic(res, pathname);
  }
  if (pathname === '/api/status' && method === 'GET') return json(res, 200, await getStatus());
  if (pathname === '/api/chat' && method === 'POST') return handleChat(req, res);
  if (pathname === '/api/preview' && method === 'POST') return createPreview(req, res);
  if (pathname === '/api/stop' && method === 'POST') {
    currentRun?.abort();
    return json(res, 200, { ok: true });
  }
  if (pathname === '/api/conversations' && method === 'GET') {
    return json(res, 200, { conversations: await listChats(url.searchParams.get('q')) });
  }
  const audio = pathname.match(/^\/api\/audio\/([^/]+)$/);
  if (audio && method === 'GET') return serveAudio(res, audio[1]);
  const image = pathname.match(/^\/api\/image\/([^/]+)$/);
  if (image && method === 'GET') return serveImage(res, image[1]);
  const doc = pathname.match(/^\/api\/document\/([^/]+)$/);
  if (doc && method === 'GET') return serveDocument(res, doc[1], url.searchParams.get('name'));

  const match = pathname.match(/^\/api\/conversations\/([^/]+)$/);
  if (match) {
    const id = match[1];
    if (method === 'GET') {
      const chat = await readChat(id);
      return json(res, 200, { ...chat, messages: chat.messages.map(publicMessage) });
    }
    if (method === 'PATCH') {
      const body = await readJson(req);
      const chat = await readChat(id);
      if (typeof body.title === 'string' && body.title.trim()) chat.title = body.title.trim().slice(0, 80);
      if (typeof body.pinned === 'boolean') chat.pinned = body.pinned;
      await saveChat(chat);
      return json(res, 200, summary(chat));
    }
    if (method === 'DELETE') {
      await deleteChat(id);
      return json(res, 200, { ok: true });
    }
  }
  throw new HttpError(404, 'No encontrado.');
}

function openBrowser(url) {
  spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
}

async function main() {
  await fsp.mkdir(CHATS_DIR, { recursive: true });
  await fsp.mkdir(AUDIO_DIR, { recursive: true });
  await fsp.mkdir(IMAGES_DIR, { recursive: true });
  await fsp.mkdir(DOCS_DIR, { recursive: true });
  const url = `http://${HOST}:${PORT}`;
  const shouldOpen = process.argv.includes('--open');

  const server = http.createServer((req, res) => {
    route(req, res).catch((error) => {
      if (!(error instanceof HttpError)) console.error(error);
      if (res.headersSent) {
        res.end();
        return;
      }
      json(res, error.status || 500, { error: error instanceof HttpError ? error.message : 'Error interno del servidor.' });
    });
  });
  server.on('error', (error) => {
    if (error.code === 'EADDRINUSE') {
      console.log(`Mi IA Local ya está abierto en ${url}`);
      if (shouldOpen) openBrowser(url);
      process.exit(0);
    }
    throw error;
  });
  server.listen(PORT, HOST, () => {
    console.log(`Mi IA Local listo en ${url}`);
    if (shouldOpen) openBrowser(url);
  });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
