// 本地存储：进度⭐ 与设置（只存在这台设备上，不上传）

const KEY = "shx.v1";

const DEFAULTS = {
  stars: {}, // { sceneId: 1 }
  settings: {
    voice: "cosy", // cosy（CosyVoice2-Wu，默认）| vits（备用）
    voiceTouched: false, // 家长手动切过音色后不再自动跟随默认值
    showZh: true,
    chatServer: "",
    chatEnabled: false,
  },
};

function read() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || "null");
    if (raw && typeof raw === "object") {
      const settings = { ...DEFAULTS.settings, ...(raw.settings || {}) };
      // 老版本默认是 vits；家长没手动切换过的话，自动升级到新的默认 CosyVoice
      if (!settings.voiceTouched) settings.voice = DEFAULTS.settings.voice;
      return { stars: { ...(raw.stars || {}) }, settings };
    }
  } catch (e) {
    /* 损坏就重置 */
  }
  return { stars: {}, settings: { ...DEFAULTS.settings } };
}

function write(state) {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch (e) {
    /* 隐私模式下写不进去也不影响使用 */
  }
}

export function getState() {
  return read();
}

export function getSettings() {
  return read().settings;
}

export function setSetting(key, value) {
  const s = read();
  s.settings[key] = value;
  write(s);
  return s.settings;
}

export function hasStar(id) {
  return !!read().stars[id];
}

export function totalStars() {
  return Object.values(read().stars).reduce((a, b) => a + (b ? 1 : 0), 0);
}

export function addStar(id) {
  const s = read();
  s.stars[id] = 1;
  write(s);
  return totalStars();
}

export function resetProgress() {
  const s = read();
  s.stars = {};
  write(s);
}
