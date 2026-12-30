/**
 * Single-page dark-mode mobile capture HTML served by PhoneCompanionLanServer over local Wi-Fi.
 * Authenticates via rotating 6-digit PIN -> HttpOnly session cookie, then allows Voice Memo
 * recording and Quick Dictation text submission straight into Metis.
 */
export function buildMobileHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1" />
<title>Metis Phone Companion</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, sans-serif; background: #14012a; color: #ffffff; padding: 20px; }
  .wrap { max-width: 440px; margin: 0 auto; display: flex; flex-direction: column; gap: 16px; }
  .card { background: #291050; border: 1px solid rgba(255,255,255,0.12); border-radius: 16px; padding: 18px; }
  h1 { margin: 0 0 6px; font-size: 20px; }
  p { margin: 0; font-size: 13px; color: #cdbfe3; }
  input, textarea { width: 100%; margin-top: 10px; border-radius: 10px; border: 1px solid rgba(255,255,255,0.18); background: #1a0033; color: #ffffff; padding: 12px; font-size: 15px; }
  button { width: 100%; margin-top: 12px; border: 0; border-radius: 10px; background: #7f00da; color: #ffffff; padding: 12px; font-size: 15px; font-weight: 600; cursor: pointer; }
  button.alt { background: rgba(255,255,255,0.12); }
  .row { display: flex; gap: 10px; }
  .hidden { display: none; }
  .status { font-size: 12px; color: #83c092; min-height: 18px; margin-top: 8px; }
</style>
</head>
<body>
<div class="wrap">
  <div class="card">
    <h1>Metis Phone Companion</h1>
    <p>Local Wi-Fi capture directly to your desktop Metis workspace.</p>
  </div>
  <div id="pairCard" class="card">
    <strong>Pair this phone</strong>
    <p>Enter the 6-digit PIN shown in Metis Settings.</p>
    <input id="pinInput" inputmode="numeric" maxlength="6" placeholder="6-digit PIN" autocomplete="one-time-code" />
    <button id="pairBtn" type="button">Pair device</button>
    <div id="pairMsg" class="status"></div>
  </div>
  <div id="captureCard" class="card hidden">
    <strong>Voice Memo</strong>
    <p>Metis cannot turn a recording into text yet. To send a note, type it below.</p>
    <div class="row">
      <button id="recBtn" type="button">Start Recording</button>
      <button id="stopBtn" type="button" class="alt" disabled>Stop &amp; Send</button>
    </div>
    <hr style="border:0;border-top:1px solid rgba(255,255,255,0.1);margin:16px 0" />
    <strong>Quick Dictation</strong>
    <textarea id="dictText" rows="4" placeholder="Type or dictate a note on your phone..."></textarea>
    <button id="sendTextBtn" type="button">Send to Metis</button>
    <div id="capMsg" class="status"></div>
  </div>
</div>
<script>
(() => {
  const qs = new URLSearchParams(location.search);
  const pinInput = document.getElementById('pinInput');
  const pairCard = document.getElementById('pairCard');
  const captureCard = document.getElementById('captureCard');
  const pairMsg = document.getElementById('pairMsg');
  const capMsg = document.getElementById('capMsg');
  let mediaRecorder = null;
  let audioChunks = [];
  let recStartedAt = 0;

  if (qs.get('pin')) pinInput.value = qs.get('pin').slice(0, 6);

  async function checkSession() {
    const res = await fetch('/api/status');
    if (res.ok) {
      pairCard.classList.add('hidden');
      captureCard.classList.remove('hidden');
    }
  }

  document.getElementById('pairBtn').onclick = async () => {
    pairMsg.textContent = 'Pairing...';
    const res = await fetch('/api/pair', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: pinInput.value.trim(), clientLabel: navigator.userAgent.slice(0, 48) })
    });
    if (res.ok) {
      pairCard.classList.add('hidden');
      captureCard.classList.remove('hidden');
      capMsg.textContent = 'Paired on local Wi-Fi.';
    } else {
      pairMsg.textContent = 'Invalid PIN. Check Metis Settings.';
    }
  };

  document.getElementById('sendTextBtn').onclick = async () => {
    const el = document.getElementById('dictText');
    const text = el.value.trim();
    if (!text) return;
    capMsg.textContent = 'Sending...';
    const res = await fetch('/api/capture', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'dictation', text })
    });
    if (res.ok) { el.value = ''; capMsg.textContent = 'Sent to Metis.'; }
    else capMsg.textContent = res.status === 500 ? 'Metis could not save it. Your text is still here.' : 'Session expired. Reload to pair again.';
  };

  const recBtn = document.getElementById('recBtn');
  const stopBtn = document.getElementById('stopBtn');
  recBtn.onclick = async () => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      capMsg.textContent = 'Microphone recording requires a supported mobile browser.';
      return;
    }
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    audioChunks = [];
    recStartedAt = Date.now();
    mediaRecorder = new MediaRecorder(stream);
    mediaRecorder.ondataavailable = (e) => { if (e.data.size > 0) audioChunks.push(e.data); };
    mediaRecorder.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      const blob = new Blob(audioChunks, { type: mediaRecorder.mimeType || 'audio/webm' });
      const buf = await blob.arrayBuffer();
      let bin = '';
      const bytes = new Uint8Array(buf);
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      const res = await fetch('/api/capture', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'memo',
          text: '',
          audioBase64: btoa(bin),
          mimeType: blob.type,
          durationMs: Math.max(0, Date.now() - recStartedAt)
        })
      });
      capMsg.textContent = res.ok ? 'Voice memo sent to Metis.'
        : res.status === 422 ? 'Nothing was saved. Metis found no words with this recording. Type your note below.'
        : 'Failed to send memo.';
    };
    mediaRecorder.start();
    recBtn.disabled = true;
    stopBtn.disabled = false;
    capMsg.textContent = 'Recording...';
  };

  stopBtn.onclick = () => {
    if (mediaRecorder && mediaRecorder.state !== 'inactive') mediaRecorder.stop();
    recBtn.disabled = false;
    stopBtn.disabled = true;
  };

  checkSession();
})();
</script>
</body>
</html>`
}
