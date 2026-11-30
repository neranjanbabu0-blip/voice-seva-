const authForm = document.querySelector('#auth-form');
const authPanel = document.querySelector('#auth-panel');
const dashboard = document.querySelector('#dashboard');
const authError = document.querySelector('#auth-error');
const list = document.querySelector('#report-list');
const filter = document.querySelector('#category-filter');
const queueNotice = document.querySelector('#queue-notice');
let token = sessionStorage.getItem('civicsuno-officer-token') || '';
let reports = [];

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

function render() {
  const shown = reports.filter((report) => filter.value === 'all' || report.category === filter.value);
  const open = reports.filter((report) => report.status !== 'Resolved');
  document.querySelector('#open-count').textContent = open.length;
  document.querySelector('#urgent-count').textContent = open.filter((report) => ['Urgent', 'High'].includes(report.severity)).length;
  const counts = Object.entries(reports.reduce((all, report) => ({ ...all, [report.category]: (all[report.category] || 0) + 1 }), {})).sort((a, b) => b[1] - a[1]);
  document.querySelector('#top-category').textContent = counts[0]?.[0] || '—';
  document.querySelector('#location-count').textContent = reports.filter((report) => report.warnings?.includes('missing_location') || (!report.location && !report.coordinates)).length;
  if (!shown.length) {
    list.innerHTML = '<div class="empty-queue">No reports in this category yet. New citizen submissions appear here.</div>';
    return;
  }
  list.innerHTML = shown.map((report) => `
    <article class="queue-item">
      <div class="queue-priority priority-${esc(report.severity).toLowerCase()}"><span>${esc(report.severity)}</span><i></i></div>
      <div class="queue-detail"><div class="queue-meta"><span class="queue-id">${esc(report.id)}</span><span class="queue-category">${esc(report.category)}</span><span class="mode-chip">${esc(report.extractionMode || 'Review required')}</span></div>
        <h3>${esc(report.summary || report.transcript)}</h3><p>${esc(report.location ? `Near ${report.location}` : report.coordinates ? 'GPS location attached' : 'Location missing · citizen follow-up suggested')}${report.coordinates ? ` · <a href="https://www.openstreetmap.org/?mlat=${report.coordinates.latitude}&mlon=${report.coordinates.longitude}#map=17/${report.coordinates.latitude}/${report.coordinates.longitude}" target="_blank" rel="noreferrer">Open map ↗</a>` : ''}${report.landmark && report.landmark !== report.location ? ` · ${esc(report.landmark)}` : ''}</p>
        ${report.warnings?.includes('missing_location') || (!report.location && !report.coordinates) ? '<div class="location-warning">⚑ LOCATION NEEDS CONFIRMATION</div>' : ''}
      </div>
      <div class="queue-action"><label>STATUS<select data-report-id="${esc(report.id)}"><option${report.status === 'Received' ? ' selected' : ''}>Received</option><option${report.status === 'Reviewing' ? ' selected' : ''}>Reviewing</option><option${report.status === 'Assigned' ? ' selected' : ''}>Assigned</option><option${report.status === 'Resolved' ? ' selected' : ''}>Resolved</option></select></label><small>${new Date(report.createdAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</small></div>
    </article>`).join('');
  list.querySelectorAll('select[data-report-id]').forEach((select) => select.addEventListener('change', () => updateStatus(select)));
}

async function loadQueue() {
  const response = await fetch('/api/admin/reports', { headers: { 'x-admin-token': token } });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || 'Could not load officer queue.');
  reports = payload.reports;
  authPanel.classList.add('hidden');
  dashboard.classList.remove('hidden');
  queueNotice.textContent = payload.aiEnabled ? 'AI transcription and structured extraction are enabled. Submitted reports and officer status updates are saved locally.' : 'Local extraction is active. Add OPENAI_API_KEY on the server for Whisper transcription and structured AI extraction. Reports are saved locally.';
  render();
}

async function updateStatus(select) {
  select.disabled = true;
  try {
    const response = await fetch(`/api/admin/reports/${encodeURIComponent(select.dataset.reportId)}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json', 'x-admin-token': token },
      body: JSON.stringify({ status: select.value }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'Status update failed.');
    reports = reports.map((item) => item.id === payload.report.id ? payload.report : item);
    queueNotice.textContent = `${payload.report.id} moved to ${payload.report.status}. Changes are held for this server session.`;
    render();
  } catch (error) { queueNotice.textContent = error.message; select.disabled = false; }
}

authForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  token = document.querySelector('#admin-token').value;
  try { await loadQueue(); sessionStorage.setItem('civicsuno-officer-token', token); }
  catch (error) { authError.textContent = error.message; }
});
document.querySelector('#refresh').addEventListener('click', async () => {
  try { await loadQueue(); } catch (error) { queueNotice.textContent = error.message; }
});
filter.addEventListener('change', render);
if (token) { document.querySelector('#admin-token').value = token; loadQueue().catch((error) => { authPanel.classList.remove('hidden'); sessionStorage.removeItem('civicsuno-officer-token'); authError.textContent = error.message; }); }
