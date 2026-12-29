// 跟读录音：纯 MediaRecorder，不识别、不打分，只录下来回放给孩子自己听。
// 麦克风不可用（非 HTTPS / 无权限 / 被拒）时静默降级，界面隐藏跟读按钮。

let mediaRecorder = null;
let chunks = [];
let stream = null;
let activeBlobUrl = null;

export function recorderSupported() {
  return !!(
    typeof navigator !== "undefined" &&
    navigator.mediaDevices &&
    navigator.mediaDevices.getUserMedia &&
    typeof window !== "undefined" &&
    window.MediaRecorder &&
    window.isSecureContext
  );
}

function pickMime() {
  const cands = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
  for (const c of cands) {
    if (window.MediaRecorder.isTypeSupported && window.MediaRecorder.isTypeSupported(c)) return c;
  }
  return "";
}

async function ensureStream() {
  if (stream && stream.active) return stream;
  stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true },
  });
  return stream;
}

/** 开始录音；返回 Promise（获得权限后 resolve）。最长 maxMs 毫秒自动停止。 */
export async function startRecording(onAutoStop) {
  if (!recorderSupported()) throw new Error("unsupported");
  const s = await ensureStream();
  chunks = [];
  const mime = pickMime();
  mediaRecorder = mime ? new MediaRecorder(s, { mimeType: mime }) : new MediaRecorder(s);
  mediaRecorder.ondataavailable = (e) => {
    if (e.data && e.data.size) chunks.push(e.data);
  };
  mediaRecorder.start();
  const timer = setTimeout(() => {
    if (onAutoStop) {
      // 交给调用方 stopRecording() 来停：这样它还能拿到最后一块数据
      onAutoStop();
    } else if (mediaRecorder && mediaRecorder.state === "recording") {
      try {
        mediaRecorder.stop();
      } catch (e) {}
    }
  }, 5000);
  mediaRecorder._timer = timer;
}

/** 停止录音，返回 Blob（没有录到返回 null） */
export function stopRecording() {
  return new Promise((resolve) => {
    const mr = mediaRecorder;
    if (!mr || mr.state !== "recording") {
      resolve(null);
      return;
    }
    clearTimeout(mr._timer);
    mr.onstop = () => {
      const blob = chunks.length ? new Blob(chunks, { type: mr.mimeType || "audio/webm" }) : null;
      chunks = [];
      resolve(blob);
    };
    try {
      mr.stop();
    } catch (e) {
      resolve(null);
    }
  });
}

export function isRecording() {
  return !!(mediaRecorder && mediaRecorder.state === "recording");
}

/** 把录音 Blob 做成可播放 URL（旧的自动回收） */
export function blobToUrl(blob) {
  if (activeBlobUrl) URL.revokeObjectURL(activeBlobUrl);
  activeBlobUrl = URL.createObjectURL(blob);
  return activeBlobUrl;
}

export function releaseMic() {
  if (stream) {
    stream.getTracks().forEach((t) => t.stop());
    stream = null;
  }
}
