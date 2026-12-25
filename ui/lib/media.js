// Media encoding, clipboard/drop extraction, and microphone recording helpers.
export function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read file'));
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.readAsDataURL(file);
  });
}

export function classifyMime(mimeType) {
  const m = String(mimeType || '').toLowerCase();
  if (m.startsWith('image/')) return 'image';
  if (m.startsWith('video/')) return 'video';
  if (m.startsWith('audio/')) return 'audio';
  return 'document';
}

export function extractClipboardImage(event) {
  const items = event.clipboardData?.items;
  if (!items) return null;
  for (const item of items) {
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      return item.getAsFile();
    }
  }
  return null;
}

export function mapMicError(err, t) {
  const name = err && err.name ? String(err.name) : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return t('chat.micDenied');
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return t('chat.micMissing');
  }
  return t('chat.micFailed');
}

export async function createVoiceRecorder() {
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
    const err = new Error('No mediaDevices');
    err.name = 'NotFoundError';
    throw err;
  }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const preferredTypes = ['audio/ogg;codecs=opus', 'audio/webm;codecs=opus', 'audio/webm'];
  const mimeType = preferredTypes.find((mt) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(mt)) || '';
  const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
  const chunks = [];
  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  };
  const startedAt = Date.now();
  recorder.start();

  const cleanup = () => {
    for (const track of stream.getTracks()) track.stop();
  };

  return {
    startedAt,
    cancel() {
      if (recorder.state !== 'inactive') recorder.stop();
      cleanup();
    },
    stop() {
      return new Promise((resolve, reject) => {
        recorder.onerror = () => {
          cleanup();
          reject(new Error('Recording failed'));
        };
        recorder.onstop = () => {
          const finalType = (recorder.mimeType || mimeType || 'audio/webm').split(';')[0];
          const blob = new Blob(chunks, { type: finalType });
          cleanup();
          const ext = finalType.includes('ogg') ? 'ogg' : 'webm';
          resolve(new File([blob], `voice-${Date.now()}.${ext}`, { type: finalType }));
        };
        recorder.stop();
      });
    },
  };
}
