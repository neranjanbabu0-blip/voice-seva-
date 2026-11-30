const recordButton = document.querySelector('#record');
const recordHelp = document.querySelector('#record-help');
const transcript = document.querySelector('#transcript');
const timer = document.querySelector('#timer');
const copyButton = document.querySelector('#copy');
const wave = document.querySelector('#wave');
const languageButton = document.querySelector('#language');
const category = document.querySelector('#issue-category');
const speechAPI = window.SpeechRecognition || window.webkitSpeechRecognition;
const standaloneMode = location.protocol === 'file:';
const localReportsKey = 'civicsuno-reports-v1';
const memoryReports = [];
const languages = [{ label: 'EN-IN', locale: 'en-IN' }, { label: 'हिन्दी', locale: 'hi-IN' }, { label: 'EN-US', locale: 'en-US' }];
let languageIndex = 0;
let recognition;
let mediaRecorder;
let audioStream;
let audioContext;
let analyser;
let silenceCheck;
let interval;
let elapsed = 0;
let lastVoiceAt = 0;
let heardSpeech = false;
let speechText = '';
let audioChunks = [];
let stopping = false;
let wavWorker;
let reportCoordinates = null;

function getLocalReports() {
  try { return JSON.parse(localStorage.getItem(localReportsKey) || '[]'); }
  catch { return [...memoryReports]; }
}

function saveLocalReport(report) {
  const reports = getLocalReports();
  reports.unshift(report);
  try { localStorage.setItem(localReportsKey, JSON.stringify(reports)); }
  catch { memoryReports.unshift(report); reportMessage.textContent = 'Browser storage is unavailable. Reports will stay until this page closes.'; }
  return report;
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

function classifyLocally(text) {
  const value = text.toLowerCase();
  const groups = [
    ['Water', ['water', 'leak', 'pipe', 'tap', 'paani', 'पानी', 'जल']],
    ['Sanitation', ['garbage', 'kachra', 'waste', 'rubbish', 'drain', 'nala', 'कचरा']],
    ['Streetlights', ['streetlight', 'street light', 'lamp', 'dark', 'बत्ती', 'लाइट']],
    ['Roads', ['pothole', 'road', 'gully', 'gali', 'street', 'footpath', 'सड़क', 'गड्ढा']],
    ['Public spaces', ['park', 'bus stop', 'toilet', 'sidewalk', 'public space']],
  ];
  const categoryName = groups.find(([, terms]) => terms.some((term) => value.includes(term)))?.[0] || 'Other';
  const place = text.match(/(?:\b(?:near|at|on|by|opposite)\b|पास|पर|सामने|के पास)\s+([^,.;]+)/i)?.[1]?.trim() || '';
  return { summary: text, transcript: text, category: categoryName, severity: 'Medium', location: place, landmark: place, language: /[\u0900-\u097F]/.test(text) ? 'Hindi/mixed' : 'English/mixed', warnings: place ? [] : ['missing_location'], extractionMode: 'On-device browser rules' };
}

function renderOfflineOfficer(section) {
  const reports = getLocalReports();
  const open = reports.filter((report) => report.status !== 'Resolved').length;
  section.innerHTML = `<div class="offline-officer-inner"><div class="offline-officer-head"><div><div class="section-kicker">CIVICSUNO · LOCAL REPORTS</div><h2>Officer <em>queue.</em></h2><p>Reports saved in this browser on this device.</p></div><button class="offline-close" type="button">← BACK TO CIVICSUNO</button></div><div class="offline-summary"><strong>${reports.length}</strong><span>total reports</span><b>${open}</b><span>open for review</span></div><div class="offline-report-list">${reports.length ? reports.map((report) => `<article class="offline-report"><small>${escapeHtml(report.id)} · ${escapeHtml(report.category)} · ${escapeHtml(report.severity)}</small><strong>${escapeHtml(report.summary || report.transcript)}</strong><span>${report.location ? `Near ${escapeHtml(report.location)}` : 'Location not provided'}</span><select data-offline-id="${escapeHtml(report.id)}"><option${report.status === 'Received' ? ' selected' : ''}>Received</option><option${report.status === 'Reviewing' ? ' selected' : ''}>Reviewing</option><option${report.status === 'Assigned' ? ' selected' : ''}>Assigned</option><option${report.status === 'Resolved' ? ' selected' : ''}>Resolved</option></select></article>`).join('') : '<div class="offline-empty">Your submitted civic reports will appear here.</div>'}</div></div>`;
  section.querySelector('.offline-close').addEventListener('click', () => { section.hidden = true; document.querySelector('#top').scrollIntoView({ behavior: 'smooth' }); });
  section.querySelectorAll('select[data-offline-id]').forEach((select) => select.addEventListener('change', () => {
    const updated = getLocalReports().map((report) => report.id === select.dataset.offlineId ? { ...report, status: select.value } : report);
    try { localStorage.setItem(localReportsKey, JSON.stringify(updated)); } catch { memoryReports.splice(0, memoryReports.length, ...updated); }
    updatePulse(); renderOfflineOfficer(section);
  }));
}

if (standaloneMode) {
  const officerLink = document.querySelector('#officer-link');
  const section = document.createElement('section');
  section.className = 'offline-officer';
  section.id = 'offline-officer';
  section.hidden = true;
  document.querySelector('main').append(section);
  officerLink.href = '#offline-officer';
  officerLink.addEventListener('click', (event) => {
    event.preventDefault(); section.hidden = false; renderOfflineOfficer(section); section.scrollIntoView({ behavior: 'smooth' });
  });
}

const submitButton = document.createElement('button');
submitButton.className = 'submit-report';
submitButton.type = 'button';
submitButton.textContent = 'SUBMIT CIVIC REPORT  ↗';
const reportMessage = document.createElement('p');
reportMessage.className = 'report-message';
reportMessage.setAttribute('aria-live', 'polite');
const locationButton = document.createElement('button');
locationButton.className = 'location-button';
locationButton.type = 'button';
locationButton.textContent = '＋ ADD MY LOCATION';
const locationStatus = document.createElement('span');
locationStatus.className = 'location-status';
locationStatus.setAttribute('aria-live', 'polite');
document.querySelector('.transcript-card').append(locationButton, locationStatus, submitButton, reportMessage);
document.querySelector('.voice-card-foot span:last-child').textContent = 'PROCESSED AFTER YOU STOP';
document.querySelector('#browser-note').textContent = 'Review the draft; submit only when you are ready.';
if (standaloneMode) {
  document.querySelector('#browser-note').textContent = speechAPI
    ? 'File-open mode: use browser speech recognition; submitted reports stay in this browser.'
    : 'This browser has no speech recognition. Type your report in the editable draft; it will stay in this browser.';
} else fetch('/api/health').then((response) => response.json()).then((health) => {
  if (!health.whisperEnabled) {
    document.querySelector('#browser-note').textContent = speechAPI
      ? 'Whisper is not configured; browser speech recognition is used when available. You can also edit the draft before submitting.'
      : 'Voice transcription needs an OpenAI key on the server in this browser. You can still type the report into the draft.';
  }
}).catch(() => {
  document.querySelector('#browser-note').textContent = 'Connect to the CivicSuno server to process or submit reports.';
});

if (!standaloneMode) { try { wavWorker = new Worker('/audio-worker.js'); } catch { wavWorker = null; } }
if (transcript.textContent.includes('pothole near the bus stop')) transcript.textContent = 'Tap Edit to enter a civic issue, or use voice input.';

function setCategory(text, label, mode = 'Draft') {
  const lower = text.toLowerCase();
  const types = [
    { keys: ['pothole', 'road', 'street', 'footpath', 'sidewalk', 'गड्ढा', 'सड़क'], name: 'Roads', color: '#eb8a45', className: 'category-road' },
    { keys: ['water', 'leak', 'pipe', 'tap', 'paani', 'जल', 'पानी', 'नाला'], name: 'Water', color: '#69aabe', className: 'category-water' },
    { keys: ['garbage', 'rubbish', 'trash', 'waste', 'bin', 'kachra', 'कचरा'], name: 'Sanitation', color: '#a68db7', className: 'category-waste' },
    { keys: ['light', 'lamp', 'dark', 'streetlight', 'बत्ती', 'लाइट'], name: 'Streetlights', color: '#88a76a', className: 'category-light' },
  ];
  const colors = { Roads: '#eb8a45', Water: '#69aabe', Sanitation: '#a68db7', Streetlights: '#88a76a', 'Public spaces': '#88a76a', Other: '#eb8a45' };
  const match = label ? { name: label, color: colors[label] || '#88a76a', className: 'category-road' } : types.find((type) => type.keys.some((key) => lower.includes(key)));
  const chosen = match || { name: 'Needs review', color: '#eb8a45', className: 'category-road' };
  category.innerHTML = `<i class="${chosen.className}" style="background:${chosen.color}"></i> ${chosen.name} · ${mode}`;
}

function setTimer() {
  elapsed += 1;
  timer.textContent = `${String(Math.floor(elapsed / 60)).padStart(2, '0')}:${String(elapsed % 60).padStart(2, '0')}`;
  if (elapsed >= 90) {
    if (standaloneMode && recognition) { try { recognition.stop(); } catch {} }
    else stopRecording('Maximum 90 seconds reached. Processing your report…');
  }
}

function captureSpeech() {
  if (!speechAPI) return;
  recognition = new speechAPI();
  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.lang = languages[languageIndex].locale;
  recognition.onresult = (event) => {
    speechText = Array.from(event.results).map((result) => result[0].transcript).join('').trim();
    if (speechText) {
      transcript.textContent = `“${speechText}”`;
      setCategory(speechText);
    }
  };
  recognition.onerror = (event) => {
    if (standaloneMode) {
      setRecordingUI(false);
      recordHelp.textContent = event.error === 'not-allowed' ? 'Allow microphone access, then try again' : 'Could not recognize speech. Type the report instead.';
    }
  };
  recognition.onend = () => {
    if (standaloneMode && recordButton.classList.contains('recording')) {
      setRecordingUI(false);
      recordHelp.textContent = speechText ? 'Voice report ready — review and submit' : 'No speech recognized. Type the report instead.';
    }
  };
  try { recognition.start(); } catch {}
}

function monitorSilence() {
  const samples = new Float32Array(analyser.fftSize);
  silenceCheck = setInterval(() => {
    if (!analyser || stopping) return;
    analyser.getFloatTimeDomainData(samples);
    let energy = 0;
    for (const value of samples) energy += value * value;
    const rms = Math.sqrt(energy / samples.length);
    if (rms > 0.018) {
      heardSpeech = true;
      lastVoiceAt = Date.now();
    } else if (heardSpeech && Date.now() - lastVoiceAt > 3000) {
      stopRecording('Three seconds of silence detected. Processing your report…');
    }
  }, 180);
}

function setRecordingUI(active) {
  recordButton.classList.toggle('recording', active);
  recordButton.setAttribute('aria-label', active ? 'Stop voice report' : 'Start voice report');
  wave.classList.toggle('active', active);
  if (!active) {
    clearInterval(interval);
    clearInterval(silenceCheck);
    if (recognition) { try { recognition.stop(); } catch {} }
  }
}

function resampleAndEncode(blob) {
  return new Promise(async (resolve, reject) => {
    if (!wavWorker) return reject(new Error('Audio worker is unavailable. Run CivicSuno from the local server.'));
    try {
      audioContext ||= new AudioContext();
      const decoded = await audioContext.decodeAudioData(await blob.arrayBuffer());
      const mono = new Float32Array(decoded.length);
      for (let channel = 0; channel < decoded.numberOfChannels; channel += 1) {
        const values = decoded.getChannelData(channel);
        for (let i = 0; i < decoded.length; i += 1) mono[i] += values[i] / decoded.numberOfChannels;
      }
      wavWorker.onmessage = ({ data }) => resolve(new Blob([data.wav], { type: 'audio/wav' }));
      wavWorker.onerror = () => reject(new Error('Could not preprocess the recording.'));
      wavWorker.postMessage({ samples: mono, sampleRate: decoded.sampleRate }, [mono.buffer]);
    } catch (error) { reject(error); }
  });
}

async function sendAudio(blob) {
  const wav = await resampleAndEncode(blob);
  const form = new FormData();
  form.append('audio', wav, 'civic-report.wav');
  const response = await fetch('/api/draft/audio', { method: 'POST', body: form });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Could not process audio.');
  return result.report;
}

function applyReport(report) {
  transcript.textContent = `“${report.summary || report.transcript}”`;
  setCategory(report.summary || report.transcript, report.category, report.extractionMode || 'Draft');
  if (report.warnings?.includes('missing_location')) reportMessage.textContent = 'Add a nearby landmark before submitting — it helps route the report.';
}

async function stopRecording(message = 'Processing your report…') {
  if (stopping || !mediaRecorder || mediaRecorder.state === 'inactive') return;
  stopping = true;
  recordHelp.textContent = message;
  setRecordingUI(false);
  if (mediaRecorder.state !== 'inactive') mediaRecorder.stop();
}

async function beginRecording() {
  reportMessage.textContent = '';
  speechText = '';
  audioChunks = [];
  heardSpeech = false;
  lastVoiceAt = Date.now();
  stopping = false;
  elapsed = 0;
  timer.textContent = '00:00';
  recordHelp.textContent = 'Listening… quiet auto-stop is on';
  if (standaloneMode) {
    if (!speechAPI) { recordHelp.textContent = 'Speech recognition is unavailable here. Type your report below.'; return; }
    setRecordingUI(true);
    captureSpeech();
    interval = setInterval(setTimer, 1000);
    return;
  }
  try {
    audioStream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    audioContext = new AudioContext();
    const source = audioContext.createMediaStreamSource(audioStream);
    analyser = audioContext.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
    const preferred = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : '';
    mediaRecorder = new MediaRecorder(audioStream, preferred ? { mimeType: preferred } : undefined);
    mediaRecorder.ondataavailable = (event) => { if (event.data.size) audioChunks.push(event.data); };
    mediaRecorder.onstop = async () => {
      clearInterval(silenceCheck);
      audioStream.getTracks().forEach((track) => track.stop());
      const blob = new Blob(audioChunks, { type: mediaRecorder.mimeType });
      try {
        const report = await sendAudio(blob);
        applyReport(report);
        reportMessage.textContent = `Transcribed · ${report.extractionMode}. Review the draft and submit it.`;
      } catch (error) {
        reportMessage.textContent = speechText
          ? 'Audio transcription is unavailable; browser transcript is ready. Review and submit for local processing.'
          : error.message;
      } finally {
        try { if (audioContext && audioContext.state !== 'closed') await audioContext.close(); } catch {}
        audioContext = null;
      }
      recordHelp.textContent = 'Recording ready — review the draft';
      mediaRecorder = null;
      stopping = false;
    };
    mediaRecorder.start(250);
    setRecordingUI(true);
    captureSpeech();
    monitorSilence();
    interval = setInterval(setTimer, 1000);
  } catch (error) {
    setRecordingUI(false);
    recordHelp.textContent = error.name === 'NotAllowedError' ? 'Allow microphone access, then try again' : 'Microphone is unavailable in this browser';
    reportMessage.textContent = 'You can type or edit a report and submit it to the civic queue.';
  }
}

recordButton.addEventListener('click', () => {
  if (standaloneMode) {
    if (recordButton.classList.contains('recording') && recognition) { try { recognition.stop(); } catch {} }
    else beginRecording();
    return;
  }
  if (mediaRecorder && mediaRecorder.state !== 'inactive') stopRecording('Finishing your recording…');
  else beginRecording();
});

languageButton.addEventListener('click', () => {
  languageIndex = (languageIndex + 1) % languages.length;
  languageButton.innerHTML = `${languages[languageIndex].label} <span>⌄</span>`;
  if (recognition) recognition.lang = languages[languageIndex].locale;
  languageButton.title = `Recognition language: ${languages[languageIndex].locale}`;
});

document.querySelector('#edit').addEventListener('click', () => {
  transcript.focus();
  const range = document.createRange();
  range.selectNodeContents(transcript);
  const selection = window.getSelection();
  selection.removeAllRanges(); selection.addRange(range);
});

copyButton.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(transcript.textContent.replace(/[“”]/g, '').trim());
    copyButton.innerHTML = 'COPIED <b>✓</b>';
    setTimeout(() => { copyButton.innerHTML = 'COPY SUMMARY <b>⧉</b>'; }, 1600);
  } catch { transcript.focus(); copyButton.title = 'Select the draft text to copy'; }
});

async function updatePulse() {
  try {
    let pulse;
    if (standaloneMode) {
      const reports = getLocalReports();
      const categories = Object.fromEntries(['Roads', 'Water', 'Sanitation', 'Streetlights', 'Public spaces', 'Other'].map((name) => [name, reports.filter((report) => report.category === name).length]));
      const topCategory = Object.entries(categories).sort((a, b) => b[1] - a[1])[0];
      pulse = { total: reports.length, topCategory: topCategory?.[1] ? topCategory[0] : null, categories };
    } else {
      const response = await fetch('/api/pulse');
      if (!response.ok) return;
      pulse = await response.json();
    }
    document.querySelector('#pulse-total').textContent = pulse.total;
    document.querySelector('#pulse-top-category').textContent = pulse.topCategory || '—';
    const maximum = Math.max(1, ...Object.values(pulse.categories));
    const bars = { Roads: '#pulse-roads', Water: '#pulse-water', Sanitation: '#pulse-sanitation', Streetlights: '#pulse-streetlights', 'Public spaces': '#pulse-public' };
    if (!document.querySelector('[data-pulse-count="Other"]')) {
      const row = document.createElement('div');
      row.className = 'bar-row';
      row.innerHTML = '<span>Other</span><div><i id="pulse-other" style="width:0%"></i></div><b data-pulse-count="Other">0</b>';
      document.querySelector('.bar-chart').append(row);
      bars.Other = '#pulse-other';
    }
    for (const [name, selector] of Object.entries(bars)) {
      const count = pulse.categories[name] || 0;
      document.querySelector(selector).style.width = `${count ? Math.max(5, count / maximum * 100) : 0}%`;
      document.querySelector(`[data-pulse-count="${name}"]`).textContent = count;
    }
  } catch { /* The landing page remains useful if its aggregate endpoint is unavailable. */ }
}
updatePulse();
setInterval(updatePulse, 15000);

submitButton.addEventListener('click', async () => {
  const text = transcript.textContent.replace(/[“”]/g, '').trim();
  if (!text || text.length < 8) { reportMessage.textContent = 'Please add a little more detail to the draft.'; return; }
  submitButton.disabled = true;
  submitButton.textContent = 'SAVING REPORT…';
  try {
    if (standaloneMode) {
      const extracted = classifyLocally(text);
      const report = saveLocalReport({ id: `CS-${Date.now().toString(36).toUpperCase()}`, createdAt: new Date().toISOString(), ...extracted, ...(reportCoordinates ? { coordinates: reportCoordinates } : {}), status: 'Received' });
      applyReport(report);
      reportMessage.textContent = `Report ${report.id} saved in this browser · ${report.extractionMode}.`;
      reportCoordinates = null;
      locationStatus.textContent = '';
      updatePulse();
      return;
    }
    const response = await fetch('/api/report', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ transcript: text, coordinates: reportCoordinates }) });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'Could not create report.');
    applyReport(payload.report);
    reportMessage.textContent = `Report ${payload.report.id} saved for officer review · ${payload.report.extractionMode}.`;
    reportCoordinates = null;
    locationStatus.textContent = '';
    updatePulse();
  } catch (error) {
    reportMessage.textContent = `${error.message} Start the local server to use the officer queue.`;
  } finally {
    submitButton.disabled = false;
    submitButton.textContent = 'SUBMIT CIVIC REPORT  ↗';
  }
});

locationButton.addEventListener('click', () => {
  if (!navigator.geolocation) { locationStatus.textContent = 'Location is unavailable in this browser.'; return; }
  locationButton.disabled = true;
  locationStatus.textContent = 'Requesting location permission…';
  navigator.geolocation.getCurrentPosition((position) => {
    reportCoordinates = { latitude: Number(position.coords.latitude.toFixed(6)), longitude: Number(position.coords.longitude.toFixed(6)) };
    locationStatus.textContent = 'Location attached. It will be included when you submit.';
    locationButton.textContent = '✓ LOCATION ADDED';
    locationButton.disabled = false;
  }, (error) => {
    locationStatus.textContent = error.code === 1 ? 'Location permission was declined.' : 'Could not get your location. You can still submit the report.';
    locationButton.disabled = false;
  }, { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 });
});

document.querySelectorAll('.map-pin').forEach((pin) => pin.addEventListener('click', () => {
  const labels = { 'pin-orange': '“Pothole near the bus stop”', 'pin-blue': '“Water leak on the corner”', 'pin-green': '“Streetlight is not working”' };
  document.querySelector('.map-callout strong').textContent = labels[Array.from(pin.classList).find((name) => name.startsWith('pin-'))];
}));

const menuButton = document.querySelector('.menu-toggle');
const nav = document.querySelector('nav');
menuButton.addEventListener('click', () => {
  const isOpen = nav.classList.toggle('open');
  menuButton.setAttribute('aria-expanded', String(isOpen));
});
nav.querySelectorAll('a').forEach((link) => link.addEventListener('click', () => {
  nav.classList.remove('open'); menuButton.setAttribute('aria-expanded', 'false');
}));
