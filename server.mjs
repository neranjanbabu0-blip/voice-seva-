import { createServer } from 'node:http';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const root = fileURLToPath(new URL('.', import.meta.url));
const port = Number(process.env.PORT || 4173);
const apiKey = process.env.OPENAI_API_KEY;
const adminToken = process.env.CIVICSUNO_ADMIN_TOKEN;
const MAX_AUDIO_BYTES = 15 * 1024 * 1024;
const municipalPrompt = 'Indian civic issue report in English, Hindi, or Hinglish. Preserve local names and transliterate accurately. Municipal context terms: Gully, Nala, Pothole, Kachra, Corporator, Ward, mohalla, gali, nala, safai, streetlight, footpath, nali, kachra gaadi, paani, tanker, bijli. Do not translate or invent place names.';
const schema = {
  type: 'object', additionalProperties: false,
  properties: {
    summary: { type: 'string' },
    category: { type: 'string', enum: ['Roads', 'Water', 'Sanitation', 'Streetlights', 'Public spaces', 'Other'] },
    severity: { type: 'string', enum: ['Low', 'Medium', 'High', 'Urgent'] },
    location: { type: 'string' },
    landmark: { type: 'string' },
    language: { type: 'string' },
    warnings: { type: 'array', items: { type: 'string', enum: ['missing_location', 'unclear_issue', 'verify_location'] } },
  },
  required: ['summary', 'category', 'severity', 'location', 'landmark', 'language', 'warnings'],
};
const dataDirectory = join(root, 'data');
const reportsFile = join(dataDirectory, 'reports.json');
let reports = [];
let writeQueue = Promise.resolve();
const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.mp3': 'audio/mpeg' };

function send(res, status, data, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(type.startsWith('application/json') ? JSON.stringify(data) : data);
}

function extractWithLocalRules(text) {
  const value = text.toLowerCase();
  const groups = [
    ['Water', ['water', 'leak', 'pipe', 'tap', 'paani', 'nal', 'पानी', 'जल', 'नाला']],
    ['Sanitation', ['garbage', 'kachra', 'waste', 'rubbish', 'drain', 'nala', 'कचरा', 'गंदगी']],
    ['Streetlights', ['light', 'lamp', 'dark', 'streetlight', 'बत्ती', 'लाइट']],
    ['Roads', ['pothole', 'road', 'gully', 'gali', 'street', 'footpath', 'सड़क', 'गड्ढा']],
    ['Public spaces', ['park', 'bus stop', 'toilet', 'footpath', 'sidewalk', 'public space']],
  ];
  const match = groups.find(([, terms]) => terms.some((term) => value.includes(term)));
  const locationMatch = text.match(/(?:\b(?:near|at|on|by|opposite)\b|पास|पर|सामने|के पास)\s+([^,.;]+)/i);
  const location = locationMatch?.[1]?.trim() || '';
  return {
    summary: text.trim(), category: match?.[0] || 'Other', severity: 'Medium', location,
    landmark: location, language: /[\u0900-\u097F]/.test(text) ? 'Hindi/mixed' : 'English/mixed',
    warnings: location ? [] : ['missing_location'], extractionMode: 'Local rules',
  };
}

async function loadReports() {
  await mkdir(dataDirectory, { recursive: true });
  try {
    const saved = JSON.parse(await readFile(reportsFile, 'utf8'));
    reports = Array.isArray(saved) ? saved : [];
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    reports = [];
    await saveReports();
  }
}

async function saveReports() {
  const snapshot = JSON.stringify(reports, null, 2);
  const save = writeQueue.then(async () => {
    await mkdir(dataDirectory, { recursive: true });
    const temporary = `${reportsFile}.${randomUUID()}.tmp`;
    await writeFile(temporary, snapshot, 'utf8');
    await rename(temporary, reportsFile);
  });
  writeQueue = save.catch(() => {});
  await save;
}

async function enrichWithOpenAI(text) {
  if (!apiKey) return extractWithLocalRules(text);
  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST', headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'gpt-4o-mini', temperature: 0, messages: [
      { role: 'system', content: 'Extract a civic service report. Preserve the speaker\'s meaning. Do not infer a precise address, danger, or urgency absent from the report. Use warnings when location is missing or unclear.' },
      { role: 'user', content: text },
    ], response_format: { type: 'json_schema', json_schema: { name: 'civic_report', strict: true, schema } } }),
  });
  if (!response.ok) throw new Error(`Structured extraction failed (${response.status})`);
  const payload = await response.json();
  const result = JSON.parse(payload.choices?.[0]?.message?.content || '{}');
  if (!schema.properties.category.enum.includes(result.category) || !schema.properties.severity.enum.includes(result.severity)) throw new Error('Structured extraction did not match the civic report schema');
  if (!result.location?.trim()) result.warnings = [...new Set([...result.warnings, 'missing_location'])];
  return { ...result, extractionMode: 'AI structured extraction' };
}

async function parseAudio(form) {
  const audio = form.get('audio');
  if (!audio || typeof audio.arrayBuffer !== 'function') throw new Error('Audio file is required');
  if (audio.size > MAX_AUDIO_BYTES) throw new Error('Audio exceeds the 15 MB limit');
  if (!apiKey) throw new Error('Set OPENAI_API_KEY on the server to enable Whisper transcription.');
  const upstream = new FormData();
  upstream.append('file', audio, 'civic-report.wav');
  upstream.append('model', 'whisper-1');
  upstream.append('prompt', municipalPrompt);
  const response = await fetch('https://api.openai.com/v1/audio/transcriptions', { method: 'POST', headers: { authorization: `Bearer ${apiKey}` }, body: upstream });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error?.message || 'Audio transcription failed');
  if (!payload.text?.trim()) throw new Error('No speech detected. Please try again.');
  return payload.text.trim();
}

async function handle(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const declaredSize = Number(req.headers['content-length'] || 0);
  if (declaredSize > MAX_AUDIO_BYTES + 128 * 1024 && url.pathname === '/api/draft/audio') return send(res, 413, { error: 'Audio upload exceeds the 15 MB limit.' });
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (!['connection', 'transfer-encoding', 'host'].includes(name) && value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value);
  }
  const webRequest = new Request(url, { method: req.method, headers, ...(req.method === 'GET' || req.method === 'HEAD' ? {} : { body: req, duplex: 'half' }) });
  if (req.method === 'GET' && url.pathname === '/api/health') {
    return send(res, 200, { status: 'ok', whisperEnabled: Boolean(apiKey), officerConsoleEnabled: Boolean(adminToken) });
  }
  if (req.method === 'POST' && (url.pathname === '/api/report' || url.pathname === '/api/draft/audio')) {
    try {
      let transcript;
      let coordinates = null;
      if (url.pathname === '/api/draft/audio') transcript = await parseAudio(await webRequest.formData());
      else {
        const body = await webRequest.json();
        transcript = String(body.transcript || '').trim();
        if (!transcript || transcript.length > 1500) return send(res, 400, { error: 'A report between 1 and 1500 characters is required.' });
        const latitude = Number(body.coordinates?.latitude);
        const longitude = Number(body.coordinates?.longitude);
        if (Number.isFinite(latitude) && Number.isFinite(longitude) && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180) coordinates = { latitude, longitude };
      }
      const extracted = await enrichWithOpenAI(transcript);
      if (coordinates) extracted.warnings = extracted.warnings.filter((warning) => warning !== 'missing_location');
      const report = { id: `CS-${randomUUID().slice(0, 8).toUpperCase()}`, createdAt: new Date().toISOString(), transcript, ...extracted, ...(coordinates ? { coordinates } : {}), status: 'Received' };
      if (url.pathname === '/api/report') {
        reports.unshift(report);
        await saveReports();
      }
      return send(res, url.pathname === '/api/report' ? 201 : 200, { report });
    } catch (error) {
      return send(res, 422, { error: error.message || 'Could not process this report.' });
    }
  }
  if (url.pathname === '/api/pulse') {
    const categories = ['Roads', 'Water', 'Sanitation', 'Streetlights', 'Public spaces', 'Other'];
    const counts = Object.fromEntries(categories.map((category) => [category, reports.filter((item) => item.category === category).length]));
    const topCategory = [...categories].sort((a, b) => counts[b] - counts[a])[0];
    return send(res, 200, { total: reports.length, topCategory: reports.length ? topCategory : null, categories: counts });
  }
  if (url.pathname === '/api/admin/reports') {
    if (!adminToken || req.headers['x-admin-token'] !== adminToken) return send(res, 401, { error: 'Officer access is not configured or the access code is incorrect.' });
    const sorted = [...reports].sort((a, b) => ['Urgent', 'High', 'Medium', 'Low'].indexOf(a.severity) - ['Urgent', 'High', 'Medium', 'Low'].indexOf(b.severity) || a.category.localeCompare(b.category) || b.createdAt.localeCompare(a.createdAt));
    return send(res, 200, { reports: sorted, aiEnabled: Boolean(apiKey) });
  }
  const updateMatch = url.pathname.match(/^\/api\/admin\/reports\/([A-Z0-9-]+)$/);
  if (updateMatch && req.method === 'PATCH') {
    if (!adminToken || req.headers['x-admin-token'] !== adminToken) return send(res, 401, { error: 'Officer access is not configured or the access code is incorrect.' });
    const body = await webRequest.json();
    if (!['Received', 'Reviewing', 'Assigned', 'Resolved'].includes(body.status)) return send(res, 400, { error: 'Invalid report status.' });
    const report = reports.find((item) => item.id === updateMatch[1]);
    if (!report) return send(res, 404, { error: 'Report not found.' });
    report.status = body.status;
    await saveReports();
    return send(res, 200, { report });
  }
  const raw = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
  const file = normalize(join(root, raw));
  if (!file.startsWith(root)) return send(res, 403, { error: 'Forbidden' });
  try {
    if (!(await stat(file)).isFile()) return send(res, 404, { error: 'Not found' });
    return send(res, 200, await readFile(file), mime[extname(file)] || 'application/octet-stream');
  } catch { return send(res, 404, { error: 'Not found' }); }
}

await loadReports();

createServer((req, res) => { handle(req, res).catch(() => send(res, 500, { error: 'Unexpected server error.' })); })
  .listen(port, '127.0.0.1', () => console.log(`CivicSuno running at http://localhost:${port}`));
