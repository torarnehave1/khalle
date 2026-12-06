import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { X, Upload, Copy, Trash2, ArrowUp, ArrowDown, Maximize2, RotateCcw, Check } from 'lucide-react';
import AlbumPicker from './AlbumPicker';

type Props = {
  aspectRatio: '9:16' | '16:9';
  /** Set when a scene is in the player: grabs the frame it stands on, as a data URL. */
  grabVideoFrame?: () => Promise<string>;
  /** False when the scene already has 3 reference pictures. */
  canAddReference: boolean;
  onClose: () => void;
  onUseAsReference: (dataUrl: string) => void;
  onUseAsStart: (dataUrl: string) => void;
};

/**
 * One picture on the stage. Positions and sizes are in stage units (the stage is 720 wide for a
 * tall picture, 1280 for a wide one); `crop` is in the picture's own pixels.
 */
type Layer = {
  id: string;
  src: string;
  nw: number;
  nh: number;
  crop: { x: number; y: number; w: number; h: number };
  x: number;
  y: number;
  /** Stage units per picture pixel. */
  s: number;
  /** A background fills the picture and is left out of the size comparison. */
  background: boolean;
};

type Handle = 'move' | 'nw' | 'ne' | 'sw' | 'se' | 'n' | 's' | 'e' | 'w';

const MIN = 24; // smallest side of a picture on the stage, in stage units
const EXPORT_SCALE = 1.5; // 720×1280 stage → 1080×1920 picture

/** The pictures stay while the app is open, so the window can be closed and opened again. */
const kept: { shape: string; layers: Layer[] } = { shape: '', layers: [] };

const blobToDataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });

const loadImage = (src: string) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('The picture could not be read.'));
    img.src = src;
  });

const widthOf = (l: Layer) => l.crop.w * l.s;
const heightOf = (l: Layer) => l.crop.h * l.s;

/**
 * "Build a size picture": put two or more pictures next to each other, drag them into place and
 * drag a corner to make one bigger or smaller, so the picture shows how big the characters are
 * next to each other. Gemini does not follow sizes written as text ("4 times larger"); it follows
 * a picture. The result is copied, or used as a reference picture or the start picture.
 */
export default function SizePictureModal({ aspectRatio, grabVideoFrame, canAddReference, onClose, onUseAsReference, onUseAsStart }: Props) {
  const W = aspectRatio === '16:9' ? 1280 : 720;
  const H = aspectRatio === '16:9' ? 720 : 1280;
  const [layers, setLayers] = useState<Layer[]>(() => (kept.shape === aspectRatio ? kept.layers : []));
  const [selected, setSelected] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [albums, setAlbums] = useState(false);
  const [dropHover, setDropHover] = useState(false);
  const [k, setK] = useState(0.4); // screen pixels per stage unit
  const areaRef = useRef<HTMLDivElement | null>(null);
  const drag = useRef<{ handle: Handle; px: number; py: number; start: Layer } | null>(null);
  const layersRef = useRef(layers);
  layersRef.current = layers;

  useEffect(() => {
    kept.shape = aspectRatio;
    kept.layers = layers;
  }, [layers, aspectRatio]);

  // The stage is as large as the space allows.
  useLayoutEffect(() => {
    const fit = () => {
      const el = areaRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      setK(Math.max(0.1, Math.min((r.width - 24) / W, (r.height - 24) / H)));
    };
    fit();
    const ro = new ResizeObserver(fit);
    if (areaRef.current) ro.observe(areaRef.current);
    return () => ro.disconnect();
  }, [W, H]);

  const addPicture = async (input: Blob | string) => {
    setError(null);
    try {
      if (typeof input !== 'string' && !input.type.startsWith('image/')) throw new Error('That is not a picture. Use a JPEG, PNG or WebP image.');
      const src = typeof input === 'string' ? input : await blobToDataUrl(input);
      const img = await loadImage(src);
      const nw = img.naturalWidth;
      const nh = img.naturalHeight;
      if (!nw || !nh) throw new Error('The picture could not be read.');
      const count = layersRef.current.length;
      // A new picture is 45 % of the stage height, and never wider than 80 % of the stage.
      const s = Math.min((H * 0.45) / nh, (W * 0.8) / nw);
      const id = `pic-${Date.now()}-${Math.round(Math.random() * 1e6)}`;
      const step = (count % 4) * 40;
      setLayers((list) => [
        ...list,
        { id, src, nw, nh, crop: { x: 0, y: 0, w: nw, h: nh }, x: (W - nw * s) / 2 + step, y: H * 0.5 - nh * s * 0.5 + step, s, background: false },
      ]);
      setSelected(id);
    } catch (e: any) {
      setError(e?.message || 'The picture could not be read.');
    }
  };

  const pasteFromClipboard = async () => {
    try {
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find((t) => t.startsWith('image/'));
        if (type) return void addPicture(await item.getType(type));
      }
      setError('There is no picture on the clipboard. Copy a picture first, then paste.');
    } catch {
      setError('The browser did not allow reading the clipboard. Press Cmd+V (Ctrl+V on Windows) instead.');
    }
  };

  const change = (id: string, fn: (l: Layer) => Layer) => setLayers((list) => list.map((l) => (l.id === id ? fn(l) : l)));
  const remove = (id: string) => {
    setLayers((list) => list.filter((l) => l.id !== id));
    setSelected(null);
  };
  const reorder = (id: string, dir: 1 | -1) =>
    setLayers((list) => {
      const i = list.findIndex((l) => l.id === id);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= list.length) return list;
      const next = [...list];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  /** The picture fills the whole stage and goes behind the others. */
  const makeBackground = (id: string) =>
    setLayers((list) => {
      const l = list.find((x) => x.id === id);
      if (!l) return list;
      const s = Math.max(W / l.crop.w, H / l.crop.h);
      const bg: Layer = { ...l, s, x: (W - l.crop.w * s) / 2, y: (H - l.crop.h * s) / 2, background: true };
      return [bg, ...list.filter((x) => x.id !== id).map((x) => ({ ...x, background: false }))];
    });

  // Paste, Escape, Delete and arrow keys while the window is open.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (albums) return;
      const item = [...(e.clipboardData?.items || [])].find((it) => it.kind === 'file' && it.type.startsWith('image/'));
      const file = item?.getAsFile();
      if (!file) return;
      e.preventDefault();
      void addPicture(file);
    };
    const onKey = (e: KeyboardEvent) => {
      if (albums) return;
      if (e.key === 'Escape') return onClose();
      if (!selected || (e.target as HTMLElement | null)?.closest?.('input, textarea')) return;
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        remove(selected);
        return;
      }
      const d = e.shiftKey ? 10 : 1;
      const move: Record<string, [number, number]> = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, -d], ArrowDown: [0, d] };
      if (move[e.key]) {
        e.preventDefault();
        change(selected, (l) => ({ ...l, x: l.x + move[e.key][0], y: l.y + move[e.key][1] }));
      }
    };
    window.addEventListener('paste', onPaste);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('paste', onPaste);
      window.removeEventListener('keydown', onKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, albums, onClose]);

  const startDrag = (e: React.PointerEvent, id: string, handle: Handle) => {
    const l = layersRef.current.find((x) => x.id === id);
    if (!l) return;
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setSelected(id);
    drag.current = { handle, px: e.clientX, py: e.clientY, start: l };
  };

  const onDrag = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = (e.clientX - d.px) / k;
    const dy = (e.clientY - d.py) / k;
    const l0 = d.start;
    const w0 = widthOf(l0);
    const h0 = heightOf(l0);
    let next: Layer = l0;
    if (d.handle === 'move') {
      next = { ...l0, x: l0.x + dx, y: l0.y + dy };
    } else if (d.handle.length === 2) {
      // A corner: bigger or smaller with the same shape; the opposite corner stays where it is.
      const right = d.handle[1] === 'e';
      const down = d.handle[0] === 's';
      const f = Math.max((w0 + (right ? dx : -dx)) / w0, (h0 + (down ? dy : -dy)) / h0, MIN / Math.min(w0, h0));
      const w = w0 * f;
      const h = h0 * f;
      next = { ...l0, s: l0.s * f, x: right ? l0.x : l0.x + w0 - w, y: down ? l0.y : l0.y + h0 - h, background: false };
    } else {
      // A side: cut the picture there (drag out again to get it back).
      const c = { ...l0.crop };
      let { x, y } = l0;
      if (d.handle === 'e') c.w = Math.min(Math.max(w0 + dx, MIN), (l0.nw - c.x) * l0.s) / l0.s;
      if (d.handle === 's') c.h = Math.min(Math.max(h0 + dy, MIN), (l0.nh - c.y) * l0.s) / l0.s;
      if (d.handle === 'w') {
        const m = Math.min(Math.max(dx, -c.x * l0.s), w0 - MIN);
        c.x += m / l0.s;
        c.w -= m / l0.s;
        x += m;
      }
      if (d.handle === 'n') {
        const m = Math.min(Math.max(dy, -c.y * l0.s), h0 - MIN);
        c.y += m / l0.s;
        c.h -= m / l0.s;
        y += m;
      }
      next = { ...l0, crop: c, x, y };
    }
    change(l0.id, () => next);
  };

  const endDrag = () => {
    drag.current = null;
  };

  /** The stage as a picture: white behind, every picture drawn as placed. */
  const render = async (): Promise<HTMLCanvasElement> => {
    const c = document.createElement('canvas');
    c.width = Math.round(W * EXPORT_SCALE);
    c.height = Math.round(H * EXPORT_SCALE);
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.imageSmoothingQuality = 'high';
    for (const l of layersRef.current) {
      const img = await loadImage(l.src);
      ctx.drawImage(img, l.crop.x, l.crop.y, l.crop.w, l.crop.h, l.x * EXPORT_SCALE, l.y * EXPORT_SCALE, widthOf(l) * EXPORT_SCALE, heightOf(l) * EXPORT_SCALE);
    }
    return c;
  };
  const asJpeg = async () => (await render()).toDataURL('image/jpeg', 0.92);

  const copyPicture = async () => {
    setError(null);
    try {
      const canvas = await render();
      const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('no picture'))), 'image/png'));
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      setNote('The picture is copied. Paste it where you need it (Cmd+V / Ctrl+V).');
    } catch (e: any) {
      setError(`The picture could not be copied (${String(e?.message || e).replace(/\.+$/, '')}). Use "Use as reference picture" instead.`);
    }
  };

  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(null), 6000);
    return () => clearTimeout(t);
  }, [note]);

  const sel = layers.find((l) => l.id === selected) || null;
  const figures = layers.filter((l) => !l.background);
  const numberOf = (l: Layer) => layers.indexOf(l) + 1;
  // "Picture 2 is 4.0× as tall as Picture 1": the tallest against each of the others.
  const tallest = figures.length > 1 ? figures.reduce((a, b) => (heightOf(b) > heightOf(a) ? b : a)) : null;
  const comparisons = tallest
    ? figures.filter((l) => l !== tallest).map((l) => `Picture ${numberOf(tallest)} is ${(heightOf(tallest) / heightOf(l)).toFixed(1)}× as tall as Picture ${numberOf(l)}`)
    : [];

  const btn = 'min-h-[36px] px-3 rounded-lg border border-slate-700 text-sm text-slate-200 hover:border-emerald-500 cursor-pointer flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed';
  const handleDot = 'absolute w-4 h-4 rounded-full bg-white border-2 border-emerald-500 shadow touch-none';
  const handleBar = 'absolute bg-white border-2 border-sky-500 rounded-full shadow touch-none';
  const empty = layers.length === 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-slate-950/85 backdrop-blur-sm">
      <div role="dialog" aria-modal="true" aria-labelledby="size-title" className="bg-slate-900 border border-slate-700 rounded-2xl max-w-5xl w-full shadow-2xl flex flex-col h-[94vh]">
        <div className="px-5 sm:px-6 py-4 border-b border-slate-800 flex items-start justify-between gap-4">
          <div>
            <h3 id="size-title" className="font-semibold text-lg text-white">Build a size picture</h3>
            <p className="text-sm text-slate-400 mt-0.5">
              Put the characters next to each other and drag a corner until the sizes are right. Gemini follows a picture better than sizes written as text.
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="w-9 h-9 rounded-lg border border-slate-700 text-slate-300 hover:text-white cursor-pointer shrink-0">
            <X className="w-4 h-4 mx-auto" />
          </button>
        </div>

        <div className="flex-1 min-h-0 flex flex-col md:flex-row">
          {/* The stage */}
          <div
            ref={areaRef}
            className={`flex-1 min-h-[260px] min-w-0 flex items-center justify-center bg-slate-950 ${dropHover ? 'outline outline-2 outline-emerald-400 -outline-offset-2' : ''}`}
            onPointerDown={() => setSelected(null)}
            onDragOver={(e) => {
              if (!e.dataTransfer.types.includes('Files')) return;
              e.preventDefault();
              setDropHover(true);
            }}
            onDragLeave={() => setDropHover(false)}
            onDrop={(e) => {
              setDropHover(false);
              const files = [...(e.dataTransfer.files || [])].filter((f) => f.type.startsWith('image/'));
              if (!files.length) return;
              e.preventDefault();
              files.forEach((f) => void addPicture(f));
            }}
          >
            <div data-size-stage className="relative select-none" style={{ width: W * k, height: H * k }}>
              <div className="absolute inset-0 overflow-hidden bg-white rounded-sm">
                {layers.map((l) => (
                  <div
                    key={l.id}
                    data-size-layer={l.id}
                    onPointerDown={(e) => startDrag(e, l.id, 'move')}
                    onPointerMove={onDrag}
                    onPointerUp={endDrag}
                    onPointerCancel={endDrag}
                    className="absolute overflow-hidden cursor-move touch-none"
                    style={{ left: l.x * k, top: l.y * k, width: widthOf(l) * k, height: heightOf(l) * k }}
                  >
                    <img
                      src={l.src}
                      alt={`Picture ${numberOf(l)}`}
                      draggable={false}
                      className="absolute max-w-none pointer-events-none"
                      style={{ left: -l.crop.x * l.s * k, top: -l.crop.y * l.s * k, width: l.nw * l.s * k, height: l.nh * l.s * k }}
                    />
                  </div>
                ))}
                {empty && (
                  <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-slate-500">
                    Paste (Cmd+V / Ctrl+V), drop or add a picture of each character.
                  </div>
                )}
              </div>
              {/* The frame and handles of the chosen picture (outside the cut-off area, so they stay reachable) */}
              {sel && (
                <div
                  className="absolute border-2 border-emerald-400 pointer-events-none"
                  style={{ left: sel.x * k, top: sel.y * k, width: widthOf(sel) * k, height: heightOf(sel) * k }}
                >
                  <span className="absolute -top-6 left-0 px-1.5 py-0.5 rounded bg-emerald-500 text-slate-950 text-[11px] font-semibold whitespace-nowrap">
                    Picture {numberOf(sel)} · {Math.round((heightOf(sel) / H) * 100)}% of the height
                  </span>
                  {(['nw', 'ne', 'sw', 'se'] as const).map((h) => (
                    <div
                      key={h}
                      role="button"
                      aria-label={`Resize from the ${h === 'nw' ? 'top left' : h === 'ne' ? 'top right' : h === 'sw' ? 'bottom left' : 'bottom right'} corner`}
                      data-size-handle={h}
                      onPointerDown={(e) => startDrag(e, sel.id, h)}
                      onPointerMove={onDrag}
                      onPointerUp={endDrag}
                      onPointerCancel={endDrag}
                      className={`${handleDot} pointer-events-auto ${h[0] === 'n' ? '-top-2' : '-bottom-2'} ${h[1] === 'w' ? '-left-2' : '-right-2'} ${h === 'nw' || h === 'se' ? 'cursor-nwse-resize' : 'cursor-nesw-resize'}`}
                    />
                  ))}
                  {(['n', 's', 'e', 'w'] as const).map((h) => (
                    <div
                      key={h}
                      role="button"
                      aria-label={`Cut the ${h === 'n' ? 'top' : h === 's' ? 'bottom' : h === 'e' ? 'right side' : 'left side'}`}
                      data-size-handle={h}
                      onPointerDown={(e) => startDrag(e, sel.id, h)}
                      onPointerMove={onDrag}
                      onPointerUp={endDrag}
                      onPointerCancel={endDrag}
                      className={`${handleBar} pointer-events-auto ${
                        h === 'n' || h === 's'
                          ? `left-1/2 -translate-x-1/2 w-7 h-2.5 cursor-ns-resize ${h === 'n' ? '-top-1.5' : '-bottom-1.5'}`
                          : `top-1/2 -translate-y-1/2 h-7 w-2.5 cursor-ew-resize ${h === 'w' ? '-left-1.5' : '-right-1.5'}`
                      }`}
                    />
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* The side panel */}
          <div className="md:w-72 shrink-0 border-t md:border-t-0 md:border-l border-slate-800 p-4 flex flex-col gap-4 overflow-y-auto">
            <div className="flex flex-col gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Add a picture</span>
              <div className="flex flex-wrap gap-2">
                <label className={btn}>
                  <Upload className="w-3.5 h-3.5 text-slate-400" /> Add picture
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    multiple
                    className="hidden"
                    onChange={(e) => {
                      [...(e.target.files || [])].forEach((f) => void addPicture(f));
                      e.target.value = '';
                    }}
                  />
                </label>
                <button type="button" onClick={pasteFromClipboard} className={btn}>Paste picture</button>
                <button type="button" onClick={() => setAlbums(true)} className={btn}>From my albums</button>
                {grabVideoFrame && (
                  <button
                    type="button"
                    onClick={() =>
                      void grabVideoFrame()
                        .then(addPicture)
                        .catch((e) => setError(e?.message || 'The frame could not be read.'))
                    }
                    className={btn}
                    title="The frame the player stands on now"
                  >
                    Frame from the video
                  </button>
                )}
              </div>
              <p className="text-xs text-slate-400">
                A cut-out with a transparent background works best. From a frame with both characters: add the frame twice and cut each one down to one character.
              </p>
            </div>

            <div className="flex flex-col gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">How to</span>
              <ul className="text-xs text-slate-300 flex flex-col gap-1">
                <li><span className="inline-block w-2.5 h-2.5 rounded-full bg-white border-2 border-emerald-500 align-middle mr-1.5" />Drag a corner: bigger or smaller.</li>
                <li><span className="inline-block w-3.5 h-2 rounded-full bg-white border-2 border-sky-500 align-middle mr-1.5" />Drag a side: cut the picture there.</li>
                <li>Drag the picture: move it. Arrow keys move it a little.</li>
              </ul>
            </div>

            {sel ? (
              <div className="flex flex-col gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Picture {numberOf(sel)}</span>
                <div className="flex flex-wrap gap-2">
                  <button type="button" onClick={() => reorder(sel.id, 1)} disabled={layers.indexOf(sel) === layers.length - 1} className={btn}>
                    <ArrowUp className="w-3.5 h-3.5" /> In front
                  </button>
                  <button type="button" onClick={() => reorder(sel.id, -1)} disabled={layers.indexOf(sel) === 0} className={btn}>
                    <ArrowDown className="w-3.5 h-3.5" /> Behind
                  </button>
                  <button type="button" onClick={() => makeBackground(sel.id)} className={btn} title="Fills the whole picture and goes behind the others">
                    <Maximize2 className="w-3.5 h-3.5" /> Use as background
                  </button>
                  <button
                    type="button"
                    onClick={() => change(sel.id, (l) => ({ ...l, x: l.x - l.crop.x * l.s, y: l.y - l.crop.y * l.s, crop: { x: 0, y: 0, w: l.nw, h: l.nh } }))}
                    disabled={sel.crop.w === sel.nw && sel.crop.h === sel.nh}
                    className={btn}
                  >
                    <RotateCcw className="w-3.5 h-3.5" /> Undo the cut
                  </button>
                  <button type="button" onClick={() => remove(sel.id)} className={`${btn} hover:border-rose-500/60 hover:text-rose-300`}>
                    <Trash2 className="w-3.5 h-3.5" /> Remove
                  </button>
                </div>
              </div>
            ) : (
              !empty && <p className="text-xs text-slate-400">Click a picture to move, resize or cut it.</p>
            )}

            {comparisons.length > 0 && (
              <div className="flex flex-col gap-1 rounded-lg border border-slate-800 bg-slate-950 p-2.5" data-size-compare>
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Sizes now</span>
                {comparisons.map((c) => (
                  <span key={c} className="text-sm text-emerald-200">{c}</span>
                ))}
              </div>
            )}

            {error && <p role="alert" className="text-xs text-rose-300">{error}</p>}
            {note && <p role="status" className="text-xs text-sky-300">{note}</p>}
          </div>
        </div>

        <div className="px-5 sm:px-6 py-3 border-t border-slate-800 flex flex-wrap items-center justify-end gap-2">
          {!empty && (
            <button
              type="button"
              onClick={() => {
                setLayers([]);
                setSelected(null);
              }}
              className={`${btn} mr-auto`}
            >
              Start over
            </button>
          )}
          <button type="button" onClick={copyPicture} disabled={empty} className={btn}>
            <Copy className="w-3.5 h-3.5" /> Copy picture
          </button>
          <button type="button" onClick={() => void asJpeg().then(onUseAsStart)} disabled={empty} className={btn} title="The next scene opens on this picture">
            Use as start picture
          </button>
          <button
            type="button"
            onClick={() => void asJpeg().then(onUseAsReference)}
            disabled={empty || !canAddReference}
            title={canAddReference ? 'Gemini is told to keep these sizes in the next scene' : 'The scene already has 3 reference pictures. Remove one first.'}
            className="min-h-[36px] px-4 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-sm font-semibold cursor-pointer flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <Check className="w-4 h-4" /> Use as reference picture
          </button>
        </div>
      </div>

      {albums && (
        <AlbumPicker
          destinations={[{ id: 'size', label: 'Size picture', hint: 'It is put on the size picture.' }]}
          keepTransparency
          onClose={() => setAlbums(false)}
          onUse={(dataUrl) => {
            setAlbums(false);
            void addPicture(dataUrl);
          }}
        />
      )}
    </div>
  );
}
