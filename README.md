# CivicSuno

CivicSuno is a voice-first civic service platform for reporting local infrastructure issues. Citizens can make and review a report, optionally attach their location, and submit it to an officer queue. Officers can prioritize, filter, and update report status.

## Start the service

Requires Node.js 20 or newer. The server has no npm dependencies.

```powershell
$env:CIVICSUNO_ADMIN_TOKEN = "set-a-private-access-code-of-at-least-24-characters"
$env:OPENAI_API_KEY = "your-server-side-api-key" # optional; enables Whisper and AI extraction
npm start
```

Open `http://localhost:4173`. Select **Officer view** and enter the same admin token. Keep both values in the server environment; never put them in browser code or commit them.

## Working features

- Browser microphone capture uses echo cancellation, noise suppression, and automatic gain control.
- A three second silence detector ends speech capture; recordings have a 90 second limit.
- A web worker converts audio to 16 kHz mono WAV before upload.
- With `OPENAI_API_KEY`, the backend uses a civic vocabulary prompt for Whisper transcription and strict JSON Schema output for category, severity, location, language, and warnings.
- Without an API key, text reports use local keyword extraction and appear with that extraction mode in the officer queue. Browser speech recognition can provide a transcription fallback where available.
- Citizens review and edit a report before submitting. Location is optional and requested only after the citizen selects **Add my location**.
- Report data and officer status updates are saved to `data/reports.json` and persist across restarts.
- Officer API access requires `CIVICSUNO_ADMIN_TOKEN`.

## Deployment boundary

This deployment accepts and manages reports in its own local queue. It is not connected to a municipal corporation or government ticketing system. Sending cases to a city department requires that authority's approved API or operational partnership. A public deployment also needs HTTPS, durable database backups, stronger officer identity and access controls, retention policies, and a privacy review.
