// Everything stays on the phone: settings, progress and session time in localStorage;
// family photos in IndexedDB. Nothing is ever sent to the server.

const KEY = 'tinytaps.v1';

export const DEFAULT_SETTINGS = {
  voiceURI: '', // '' = best British English voice available
  rate: 1, // speaking speed (1 = the recorded voice's natural pace)
  pitch: 1.1,
  volume: 0.6, // sound effects (the voice uses the phone volume)
  music: true, // background music on Home, the play games and Sleep
  musicVolume: 0.35,
  talk: 'sometimes', // "Can you say ...?" practice: 'off' | 'sometimes' | 'often'
  captions: true, // show the spoken words on screen (for the grown-up)
  sessionMinutes: 10, // 0 = no limit
  maxChoices: 4, // most pictures at once in the "Where's the ...?" packs (2..4)
  countTo: 5, // dig site truck size (3, 5 or 10)
  vibrate: true,
  hiddenPacks: [],
};

const DEFAULTS = () => ({
  settings: { ...DEFAULT_SETTINGS },
  progress: {}, // packId -> pack state (see learn.js)
  session: { usedMs: 0, lastActive: 0, locked: false, lockedAt: 0 },
  meta: { created: Date.now(), version: 1 },
});

let state = load();

function load() {
  const base = DEFAULTS();
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (!raw || typeof raw !== 'object') return base;
    return {
      settings: { ...base.settings, ...(raw.settings || {}) },
      progress: raw.progress && typeof raw.progress === 'object' ? raw.progress : {},
      session: { ...base.session, ...(raw.session || {}) },
      meta: { ...base.meta, ...(raw.meta || {}) },
    };
  } catch {
    return base;
  }
}

export function getState() {
  return state;
}

let saveTimer = 0;
export function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 250);
}

export function saveNow() {
  clearTimeout(saveTimer);
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch (e) {
    console.warn('could not save', e);
  }
}

export function resetProgress() {
  state.progress = {};
  saveNow();
}

export function resetAll() {
  state = DEFAULTS();
  saveNow();
  return state;
}

// Ask the browser not to evict our storage (photos!) when space runs low.
export async function persistStorage() {
  try {
    if (navigator.storage && navigator.storage.persist && !(await navigator.storage.persisted())) {
      return await navigator.storage.persist();
    }
    return navigator.storage ? await navigator.storage.persisted() : false;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- family photos (IndexedDB)

const DB = 'tinytaps';
const STORE = 'family';
let dbp = null;

function db() {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id' });
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  return dbp;
}

async function tx(mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(STORE, mode);
    const s = t.objectStore(STORE);
    let out;
    Promise.resolve(fn(s)).then((v) => (out = v));
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

const req = (r) => new Promise((resolve, reject) => {
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});

// -> [{ id, name, blob, added }] oldest first
export async function listFamily() {
  try {
    const all = await tx('readonly', (s) => req(s.getAll()));
    return (all || []).sort((a, b) => a.added - b.added);
  } catch (e) {
    console.warn('family photos unavailable', e);
    return [];
  }
}

export async function addFamily(name, blob) {
  const rec = { id: `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, name: cleanName(name), blob, added: Date.now() };
  await tx('readwrite', (s) => req(s.put(rec)));
  return rec;
}

export async function renameFamily(id, name) {
  await tx('readwrite', async (s) => {
    const rec = await req(s.get(id));
    if (rec) {
      rec.name = cleanName(name);
      await req(s.put(rec));
    }
  });
}

export async function deleteFamily(id) {
  await tx('readwrite', (s) => req(s.delete(id)));
}

export function cleanName(name) {
  return String(name || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 30) || 'Someone';
}

// Shrinks a picked photo to at most `max` px on its longest side (JPEG), honouring the
// camera's rotation. Keeps storage small and strips the original file's metadata.
export async function resizePhoto(file, max = 720) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * scale);
  const hh = Math.round(bmp.height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = hh;
  canvas.getContext('2d').drawImage(bmp, 0, 0, w, hh);
  bmp.close && bmp.close();
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('could not encode photo'))), 'image/jpeg', 0.85),
  );
}
