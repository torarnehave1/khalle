/**
 * The signed-in user's Vegvisr photo albums (albums.vegvisr.org + photos-api.vegvisr.org).
 * Same sign-in as the rest of Khalle: the X-API-Token header. Both services allow any origin.
 *
 * - listAlbums / listAlbumPictures: read the albums and the pictures in one album.
 * - albumPictureAsDataUrl: fetch a picture through gemini.vegvisr.org /v1/fetch-image, so it can
 *   be used as a start picture, reference, character or key picture (Gemini needs the bytes).
 * - savePictureToAlbum: upload a picture into an album (the album is made if it does not exist).
 */
import { getApiToken } from '../lib/auth';
import { fetchRemoteImage } from './gemini';
import { pictureOnWhite } from '../lib/onWhite';

const ALBUMS_BASE = 'https://albums.vegvisr.org';
const PHOTOS_BASE = 'https://photos-api.vegvisr.org';

/** Where pictures made on the story board are saved unless the user picks another album. */
export const GEMINI_ALBUM = 'Khalle – made by Gemini';

export type AlbumSummary = { name: string; imageCount?: number; updatedAt?: string | null };
export type AlbumPicture = { key: string; url: string; isVideo?: boolean };

const VIDEO_RE = /\.(mp4|mov|m4v|webm)(\?|$)/i;

async function call(url: string, init: RequestInit = {}): Promise<Response> {
  const token = getApiToken();
  if (!token) throw new Error('Sign in to see your albums.');
  const res = await fetch(url, { ...init, headers: { ...(init.headers || {}), 'X-API-Token': token } });
  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    try {
      const body = await res.json();
      if (body?.error) message = typeof body.error === 'string' ? body.error : JSON.stringify(body.error);
    } catch {
      /* not JSON */
    }
    throw new Error(message);
  }
  return res;
}

export async function listAlbums(): Promise<AlbumSummary[]> {
  const res = await call(`${ALBUMS_BASE}/photo-albums?includeMeta=1`, { cache: 'no-store' });
  const body = await res.json();
  const raw: unknown[] = Array.isArray(body?.albums) ? body.albums : [];
  return raw
    .map((a: any) => (typeof a === 'string' ? { name: a } : { name: String(a?.name || ''), imageCount: a?.imageCount, updatedAt: a?.updatedAt }))
    .filter((a) => a.name)
    .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')) || a.name.localeCompare(b.name));
}

export async function listAlbumPictures(album: string): Promise<AlbumPicture[]> {
  const res = await call(`${PHOTOS_BASE}/list-r2-images?album=${encodeURIComponent(album)}`, { cache: 'no-store' });
  const body = await res.json();
  return ((body?.images as any[]) || [])
    // Pictures and videos (a frame of a video can be used as a picture). Sound and documents are left out.
    .filter((i) => i?.url && !/\.(avi|mkv|mp3|wav|m4a|pdf)(\?|$)/i.test(String(i.key || i.url)))
    .map((i) => ({ key: String(i.key), url: String(i.url), isVideo: VIDEO_RE.test(String(i.key || i.url)) }));
}

/**
 * The frame a video element shows now, as a JPEG data URL. The element must be loaded with
 * crossOrigin="anonymous" (imgix allows it; otherwise the canvas is blocked and this throws).
 */
export function videoFrameAsDataUrl(video: HTMLVideoElement): string {
  const c = document.createElement('canvas');
  c.width = video.videoWidth;
  c.height = video.videoHeight;
  c.getContext('2d')!.drawImage(video, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.92);
}

/** A small version for the grid when the host can resize (imgix), else the picture itself. */
export function thumbnailUrl(url: string, size = 320): string {
  try {
    const u = new URL(url);
    if (!u.hostname.includes('imgix')) return url;
    u.searchParams.set('w', String(size));
    u.searchParams.set('h', String(size));
    u.searchParams.set('fit', 'crop');
    u.searchParams.set('auto', 'format');
    return u.toString();
  } catch {
    return url;
  }
}

const blobToDataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });

const PIECE = 4 * 1024 * 1024;
const PIECE_TRIES = 4;

/** Thrown when a file grows past `maxBytes` while downloading; `bytes` is how far it got. */
export class FileTooLargeError extends Error {
  bytes: number;
  constructor(bytes: number) {
    super(`larger than allowed (${Math.round(bytes / 1048576)} MB so far)`);
    this.bytes = bytes;
  }
}

/**
 * An album file (imgix) in 4 MB Range pieces, each retried on its own. One long download of a
 * large video (a screen recording is often 50-100 MB) gets cut off mid-body in some Chromium
 * builds and shows up as "Failed to fetch"; short ranged requests arrive whole (same fix as
 * vegvisr-chat 66e79b4). A host that ignores Range answers 200 with the whole file. Stops with
 * FileTooLargeError as soon as the file passes `maxBytes`.
 */
export async function downloadAlbumFile(url: string, maxBytes = Infinity): Promise<Blob> {
  const parts: Blob[] = [];
  let type = '';
  let start = 0;
  for (;;) {
    let piece: Blob | null = null;
    let whole = false;
    let lastError: unknown = null;
    for (let attempt = 0; attempt < PIECE_TRIES && !piece; attempt++) {
      try {
        const res = await fetch(url, { headers: { Range: `bytes=${start}-${start + PIECE - 1}` } });
        if (res.status === 416) return new Blob(parts, { type });
        if (res.status !== 206 && res.status !== 200) throw new Error(`HTTP ${res.status}`);
        whole = res.status === 200;
        type = type || (res.headers.get('content-type') || '').split(';')[0].trim();
        piece = await res.blob();
      } catch (e) {
        lastError = e;
      }
    }
    if (!piece) throw lastError instanceof Error ? lastError : new Error(String(lastError));
    if (whole) {
      if (piece.size > maxBytes) throw new FileTooLargeError(piece.size);
      return new Blob([piece], { type: type || piece.type });
    }
    parts.push(piece);
    start += piece.size;
    if (start > maxBytes) throw new FileTooLargeError(start);
    if (piece.size < PIECE) return new Blob(parts, { type });
  }
}

export async function albumPictureAsDataUrl(url: string, keepTransparency = false): Promise<string> {
  const res = await fetchRemoteImage(url, 30000);
  const dataUrl = await blobToDataUrl(await res.blob());
  // The size picture keeps a cut-out's transparency: it is put on white when the whole picture is made.
  return keepTransparency ? dataUrl : pictureOnWhite(dataUrl);
}

export async function savePictureToAlbum(dataUrl: string, album: string, name: string): Promise<string> {
  const blob = await (await fetch(dataUrl)).blob();
  const ext = blob.type === 'image/png' ? 'png' : blob.type === 'image/webp' ? 'webp' : 'jpg';
  const safe = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'picture';
  const form = new FormData();
  form.append('file', blob, `khalle-${safe}-${Date.now()}.${ext}`);
  form.append('album', album);
  form.append('displayName', name.slice(0, 80));
  const res = await call(`${PHOTOS_BASE}/upload`, { method: 'POST', body: form });
  const body = await res.json().catch(() => ({}));
  return String(body?.urls?.[0] || '');
}
