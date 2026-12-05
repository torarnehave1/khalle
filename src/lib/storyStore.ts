/**
 * Keeps the user's scenes across reloads: a fast copy in this browser (IndexedDB), synced to the
 * signed-in user's account on the server (api/storyServer.ts) so stories follow them to any device.
 *
 * - `clips` store: one Blob per scene id (the video bytes).
 * - `meta` store: key 'history' → the scene list without `videoUrl` (the URL is rebuilt from the
 *   Blob as a blob: URL on load, so the list stays small).
 *
 * One database per signed-in email, so two people on the same browser don't see each other's work.
 */
import { useEffect, useRef } from 'react';
import { readStoredUser } from './auth';
import {
  clipFileName,
  getServerFile,
  getServerStory,
  hasServerSession,
  imageFileName,
  listServerFiles,
  putServerFile,
  putServerStory,
  StoryServerError,
} from '../api/storyServer';

const DB_VERSION = 1;
const CLIPS = 'clips';
const META = 'meta';

type WithVideo = { id: string; videoUrl: string };

const dbName = () => `rabbithop-story:${readStoredUser()?.email || 'anonymous'}`;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(dbName(), DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(CLIPS)) db.createObjectStore(CLIPS);
      if (!db.objectStoreNames.contains(META)) db.createObjectStore(META);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/** data: and blob: URLs are readable from this page; anything else is left as a URL. */
async function urlToBlob(url: string): Promise<Blob | null> {
  if (!url.startsWith('data:') && !url.startsWith('blob:')) return null;
  try {
    const res = await fetch(url);
    return res.ok ? await res.blob() : null;
  } catch {
    return null;
  }
}

export async function loadStory<T extends WithVideo>(): Promise<T[]> {
  const db = await openDb();
  try {
    const tx = db.transaction([META, CLIPS], 'readonly');
    const list = ((await reqToPromise(tx.objectStore(META).get('history'))) as (T & { remoteUrl?: string })[]) || [];
    const out: T[] = [];
    for (const item of list) {
      const blob = (await reqToPromise(tx.objectStore(CLIPS).get(item.id))) as Blob | undefined;
      const videoUrl = blob ? URL.createObjectURL(blob) : item.remoteUrl || '';
      if (!videoUrl) continue; // clip bytes lost — drop the scene rather than show a dead player
      const { remoteUrl: _r, ...rest } = item;
      out.push({ ...(rest as unknown as T), videoUrl });
    }
    return out;
  } finally {
    db.close();
  }
}

/**
 * Writes the list and stores Blobs for new clips. A Blob is deleted only for a scene the user
 * removed in the app (`removedIds`), never because it is missing from the list: a list that came
 * up short (signed out at load, a failed read) must not destroy the clips (2026-12-02).
 */
export async function saveStory<T extends WithVideo>(history: T[], storedIds: Set<string>, removedIds: Set<string>): Promise<void> {
  // Read the bytes before opening the transaction: an IndexedDB transaction closes on any await
  // that isn't an IndexedDB request.
  const newBlobs: [string, Blob][] = [];
  for (const item of history) {
    if (storedIds.has(item.id)) continue;
    const blob = await urlToBlob(item.videoUrl);
    if (blob) newBlobs.push([item.id, blob]);
  }

  const db = await openDb();
  try {
    const tx = db.transaction([META, CLIPS], 'readwrite');
    const clips = tx.objectStore(CLIPS);
    for (const [id, blob] of newBlobs) {
      clips.put(blob, id);
      storedIds.add(id);
    }
    const keep = new Set(history.map((h) => h.id));
    for (const id of removedIds) {
      if (keep.has(id)) continue; // put back since (undo, merge): keep it
      clips.delete(id);
      storedIds.delete(id);
    }
    const meta = history.map(({ videoUrl, ...rest }) => ({
      ...rest,
      // Keep a plain URL only when it isn't a page-local one (those are rebuilt from the Blob).
      remoteUrl: videoUrl.startsWith('data:') || videoUrl.startsWith('blob:') ? undefined : videoUrl,
    }));
    tx.objectStore(META).put(meta, 'history');
    await txDone(tx);
  } finally {
    db.close();
  }
}

/** Which server version this browser's copy is based on, and a fingerprint of what was synced. */
type SyncState = { serverAt: number; syncedHash: string };

async function loadSyncState(): Promise<SyncState> {
  const db = await openDb();
  try {
    const tx = db.transaction(META, 'readonly');
    const v = (await reqToPromise(tx.objectStore(META).get('serverSync'))) as SyncState | undefined;
    return v && typeof v.serverAt === 'number' ? v : { serverAt: 0, syncedHash: '' };
  } finally {
    db.close();
  }
}

async function saveSyncState(state: SyncState): Promise<void> {
  const db = await openDb();
  try {
    const tx = db.transaction(META, 'readwrite');
    tx.objectStore(META).put(state, 'serverSync');
    await txDone(tx);
  } finally {
    db.close();
  }
}

async function localClip(id: string): Promise<Blob | null> {
  const db = await openDb();
  try {
    const tx = db.transaction(CLIPS, 'readonly');
    return ((await reqToPromise(tx.objectStore(CLIPS).get(id))) as Blob | undefined) || null;
  } finally {
    db.close();
  }
}

const sha = async (text: string) => {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
};

const blobToDataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });

/** A scene as the server keeps it: no bytes, only the names of its files. */
type ServerItem = Record<string, unknown> & {
  id: string;
  clipFile?: string;
  remoteUrl?: string;
  sourceImageFile?: string;
  /** The story's approved main-character picture (castImage), stored once as an img- file. */
  castImageFile?: string;
};

const imageNames = new Map<string, string>();

/**
 * One queue for everything that writes the account's story document, so a scene save and a
 * story-board save never overlap (each sends the whole document).
 */
let serverQueue: Promise<void> = Promise.resolve();
export function queueServerTask(task: () => Promise<void>): Promise<void> {
  const run = serverQueue.then(task);
  serverQueue = run.catch(() => {});
  return run;
}

async function toServerItems<T extends WithVideo>(history: T[]) {
  const files = new Map<string, () => Promise<Blob | null>>();
  const items: ServerItem[] = [];
  for (const item of history) {
    const { videoUrl, sourceImage, castImage, ...rest } = item as T & { sourceImage?: string; castImage?: string };
    const entry: ServerItem = { ...(rest as unknown as ServerItem) };
    if (videoUrl.startsWith('data:') || videoUrl.startsWith('blob:')) {
      entry.clipFile = clipFileName(item.id);
      files.set(entry.clipFile, () => urlToBlob(videoUrl));
    } else {
      entry.remoteUrl = videoUrl;
    }
    if (typeof sourceImage === 'string' && sourceImage.startsWith('data:')) {
      let name = imageNames.get(sourceImage);
      if (!name) {
        name = await imageFileName(sourceImage);
        imageNames.set(sourceImage, name);
      }
      entry.sourceImageFile = name;
      if (!files.has(name)) files.set(name, () => urlToBlob(sourceImage));
    } else if (sourceImage !== undefined) {
      entry.sourceImage = sourceImage;
    }
    if (typeof castImage === 'string' && castImage.startsWith('data:')) {
      let name = imageNames.get(castImage);
      if (!name) {
        name = await imageFileName(castImage);
        imageNames.set(castImage, name);
      }
      entry.castImageFile = name;
      if (!files.has(name)) files.set(name, () => urlToBlob(castImage));
    } else if (castImage !== undefined) {
      entry.castImage = castImage;
    }
    items.push(entry);
  }
  return { items, files, json: JSON.stringify(items) };
}

/** Clips downloaded at the same time when scenes come from the account. */
const DOWNLOADS_AT_ONCE = 3;

/** One scene from the server list: clip from this browser if it has it, else downloaded. */
async function hydrateOne<T extends WithVideo>(item: ServerItem, images: Map<string, Promise<string>>): Promise<T | null> {
  const { clipFile, remoteUrl, sourceImageFile, castImageFile, ...rest } = item;
  let videoUrl = '';
  if (clipFile) {
    const blob = (await localClip(item.id)) || (await getServerFile(clipFile).catch(() => null));
    if (blob) videoUrl = URL.createObjectURL(blob);
  } else if (remoteUrl) {
    videoUrl = remoteUrl;
  }
  if (!videoUrl) return null;
  const image = (name: string) => {
    let p = images.get(name);
    if (!p) {
      p = getServerFile(name)
        .then(blobToDataUrl)
        .then((dataUrl) => {
          imageNames.set(dataUrl, name);
          return dataUrl;
        })
        .catch(() => '');
      images.set(name, p);
    }
    return p;
  };
  const scene: Record<string, unknown> = { ...rest, videoUrl };
  if (sourceImageFile) scene.sourceImage = await image(sourceImageFile);
  if (castImageFile) {
    const dataUrl = await image(castImageFile);
    if (dataUrl) scene.castImage = dataUrl;
  }
  return scene as unknown as T;
}

/**
 * Rebuilds scenes from the server list, a few downloads at a time. `onProgress` gets the scenes
 * ready so far (in list order) after each one, so the app shows them while the rest download.
 * A scene whose clip could not be fetched is returned in `failed`, never silently forgotten: it
 * stays in the account and is fetched again on a later sync (2026-12-05).
 */
async function hydrate<T extends WithVideo>(
  items: ServerItem[],
  onProgress?: (ready: T[]) => void
): Promise<{ scenes: T[]; failed: ServerItem[] }> {
  const results: (T | null | undefined)[] = new Array(items.length);
  const images = new Map<string, Promise<string>>();
  let next = 0;
  const ready = () => results.filter((r): r is T => !!r);
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await hydrateOne<T>(items[i], images).catch(() => null);
      if (results[i]) onProgress?.(ready());
    }
  };
  await Promise.all(Array.from({ length: Math.min(DOWNLOADS_AT_ONCE, items.length) }, worker));
  return { scenes: ready(), failed: items.filter((_, i) => !results[i]) };
}

/**
 * Loads the saved scenes once on mount, then saves whenever the list changes (debounced): first
 * to this browser, then to the user's account.
 *
 * Server sync rules (rewritten 2026-12-02 after a browser with an empty list wiped the account):
 * - Server newer and nothing changed here since the last sync, or nothing here at all → take the
 *   server's list (this is how a second device picks up the stories).
 * - A scene the account has and this browser lacks comes back, unless the user removed it here.
 *   A list that came up short (signed out at load, a failed read, a lost clip) never shrinks the
 *   account.
 * - Otherwise upload missing clips/images and save the list. The sync never deletes a file in the
 *   account and never sends an empty list over saved scenes.
 * Saving starts only after loading finished, so an empty first render never wipes a store.
 */
export function useStoryPersistence<T extends WithVideo>(
  history: T[],
  onLoaded: (items: T[]) => void,
  onError?: (message: string) => void,
  onMerged?: (extra: T[]) => void
) {
  const loaded = useRef(false);
  const storedIds = useRef(new Set<string>());
  const onLoadedRef = useRef(onLoaded);
  onLoadedRef.current = onLoaded;
  const onMergedRef = useRef(onMerged);
  onMergedRef.current = onMerged;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  /** Set while scenes are being fetched from the account and shown as they arrive. */
  const pulling = useRef(false);
  const retryTimer = useRef<number | null>(null);
  const retries = useRef(0);
  const historyRef = useRef(history);
  historyRef.current = history;

  const sync = useRef<SyncState | null>(null);
  const serverFiles = useRef<Set<string> | null>(null);
  const queued = useRef(false);
  const lastServerError = useRef('');

  /** Scenes the user removed in the app this session; only these may disappear from the account. */
  const removed = useRef(new Set<string>());
  const prevIds = useRef<Set<string> | null>(null);
  /** Set while a list from the server is being applied, so its differences are not read as removals. */
  const applyingRemote = useRef(false);
  const conflictRetries = useRef(0);

  const reconcile = async () => {
    if (!hasServerSession()) return;
    if (!sync.current) sync.current = await loadSyncState();
    const state = sync.current;
    const current = historyRef.current;
    const server = await getServerStory<ServerItem>();
    const serverList = (server.history || []).filter((i) => i && typeof i.id === 'string');

    if (server.history && server.updatedAt > state.serverAt) {
      const { json } = await toServerItems(current);
      // Never synced from this browser: anything here counts as a local change, so it is kept.
      const changedHere = state.syncedHash ? (await sha(json)) !== state.syncedHash : current.length > 0;
      if (!changedHere || current.length === 0) {
        // Scenes made here while the pull runs are kept on top of the account's list.
        const before = new Set(current.map((i) => i.id));
        const withNewHere = (list: T[]) => {
          const ids = new Set(list.map((i) => i.id));
          return [...list, ...historyRef.current.filter((i) => !before.has(i.id) && !ids.has(i.id))];
        };
        pulling.current = true;
        let result: { scenes: T[]; failed: ServerItem[] };
        try {
          result = await hydrate<T>(serverList, (ready) => {
            applyingRemote.current = true;
            onLoadedRef.current(withNewHere(ready));
          });
        } finally {
          pulling.current = false;
        }
        const pulledHash = await sha((await toServerItems(result.scenes)).json);
        sync.current = { serverAt: server.updatedAt, syncedHash: pulledHash };
        await saveSyncState(sync.current);
        applyingRemote.current = true;
        onLoadedRef.current(withNewHere(result.scenes));
        reportUnfetched(result.failed.length);
        return;
      }
      sync.current = { ...state, serverAt: server.updatedAt };
    }

    // Scenes the account has that this browser lacks, and that the user did not remove here.
    const have = new Set(current.map((i) => i.id));
    const missing = serverList.filter((i) => !have.has(i.id) && !removed.current.has(i.id));
    let unrestored: ServerItem[] = [];
    if (missing.length) {
      pulling.current = true;
      let result: { scenes: T[]; failed: ServerItem[] };
      try {
        result = await hydrate<T>(missing, (ready) => {
          applyingRemote.current = true;
          onMergedRef.current?.(ready);
        });
      } finally {
        pulling.current = false;
      }
      reportUnfetched(result.failed.length);
      if (result.scenes.length && onMergedRef.current) {
        applyingRemote.current = true;
        onMergedRef.current(result.scenes); // the list changes, which saves (and uploads) again
        return;
      }
      // Could not be loaded right now: their entries stay in the account untouched.
      unrestored = missing;
    } else {
      reportUnfetched(0);
    }

    const { items, files, json } = await toServerItems(current);
    const hash = await sha(json);
    if (hash === sync.current.syncedHash && server.history) return;
    const outgoing = [...items, ...unrestored];
    if (!outgoing.length && serverList.length) return; // never an empty list over saved scenes

    if (!serverFiles.current) serverFiles.current = await listServerFiles();
    for (const [name, getBlob] of files) {
      if (serverFiles.current.has(name)) continue;
      const blob = await getBlob();
      if (!blob) continue;
      await putServerFile(name, blob);
      serverFiles.current.add(name);
    }
    // Later than the stored version even when this device's clock is behind (the server refuses older).
    const updatedAt = Math.max(Date.now(), server.updatedAt + 1);
    await putServerStory(outgoing, updatedAt);
    sync.current = { serverAt: updatedAt, syncedHash: hash };
    await saveSyncState(sync.current);
  };

  /**
   * Scenes the account has but whose video could not be downloaded right now: say so (they are
   * not lost) and try again later, a few times.
   */
  const reportUnfetched = (count: number) => {
    if (retryTimer.current !== null) window.clearTimeout(retryTimer.current);
    retryTimer.current = null;
    if (!count) {
      retries.current = 0;
      return;
    }
    const again = retries.current < 5;
    onErrorRef.current?.(
      `${count} ${count === 1 ? 'video' : 'videos'} could not be downloaded from your account right now. ` +
        `${count === 1 ? 'It is' : 'They are'} still saved there` +
        (again ? '; Khalle tries again in a minute.' : '. Reload the page to try again.')
    );
    if (!again) return;
    retries.current += 1;
    retryTimer.current = window.setTimeout(() => {
      retryTimer.current = null;
      scheduleServerSync();
    }, 60_000);
  };

  const scheduleServerSync = () => {
    if (queued.current) return;
    queued.current = true;
    void queueServerTask(async () => {
      queued.current = false;
      try {
        await reconcile();
        lastServerError.current = '';
        conflictRetries.current = 0;
      } catch (err: any) {
        // 401: the sign-in screen is already opening (storyServer reports it); nothing to say here.
        if (err instanceof StoryServerError && err.status === 401) return;
        // 409: the account changed meanwhile (or refused a shrinking list). Sync again: the next
        // round merges the account's version first.
        if (err instanceof StoryServerError && err.status === 409 && conflictRetries.current < 2) {
          conflictRetries.current += 1;
          scheduleServerSync();
          return;
        }
        const message = `Your stories could not be saved to your account: ${err?.message || err}. They are still in this browser.`;
        if (message !== lastServerError.current) onErrorRef.current?.(message);
        lastServerError.current = message;
      }
    });
  };

  useEffect(() => {
    let cancelled = false;
    loadStory<T>()
      .then((items) => {
        if (cancelled) return;
        items.forEach((i) => i.videoUrl.startsWith('blob:') && storedIds.current.add(i.id));
        loaded.current = true;
        if (items.length) onLoadedRef.current(items);
        else scheduleServerSync(); // nothing here: fetch the account's stories now
      })
      .catch((err) => {
        // Still allow saving new work; a store that can't be read is replaced on the next save.
        if (!cancelled) loaded.current = true;
        onErrorRef.current?.(`Saved scenes could not be loaded: ${err?.message || err}`);
        if (!cancelled) scheduleServerSync();
      });
    return () => {
      cancelled = true;
      if (retryTimer.current !== null) window.clearTimeout(retryTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // A scene that left the list through the app (Delete scene / Delete story) is a removal the
    // user made; a list applied from the server is not.
    const ids = new Set(history.map((h) => h.id));
    if (loaded.current && prevIds.current && !applyingRemote.current) {
      for (const id of prevIds.current) if (!ids.has(id)) removed.current.add(id);
    }
    for (const id of ids) removed.current.delete(id);
    applyingRemote.current = false;
    prevIds.current = ids;
    if (!loaded.current) return;
    const timer = setTimeout(() => {
      saveStory(history, storedIds.current, removed.current)
        .catch((err) => onErrorRef.current?.(`Your scenes could not be saved in this browser: ${err?.message || err}`))
        // While scenes stream in from the account, the pull itself syncs once it is done.
        .finally(() => {
          if (!pulling.current) scheduleServerSync();
        });
    }, 400);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [history]);
}

/** Read/write one value in this browser's story database (used by the story board). */
export async function readMeta<T>(key: string): Promise<T | undefined> {
  const db = await openDb();
  try {
    const tx = db.transaction(META, 'readonly');
    return (await reqToPromise(tx.objectStore(META).get(key))) as T | undefined;
  } finally {
    db.close();
  }
}

export async function writeMeta(key: string, value: unknown): Promise<void> {
  const db = await openDb();
  try {
    const tx = db.transaction(META, 'readwrite');
    tx.objectStore(META).put(value, key);
    await txDone(tx);
  } finally {
    db.close();
  }
}
