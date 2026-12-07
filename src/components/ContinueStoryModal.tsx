import { useEffect, useState } from 'react';
import { X, Play, RefreshCw, Upload } from 'lucide-react';
import SceneAiHelper, { type SceneWish } from './SceneAiHelper';
import AlbumPicker from './AlbumPicker';
import { writeSceneText } from '../api/board';
import { grabFrame } from '../lib/frameGrab';
import { pictureOnWhite } from '../lib/onWhite';

export type ContinueSceneRef = {
  id: string;
  image: string;
  label: string;
  endHere: boolean;
};

type Props = {
  storyTitle: string;
  /** The texts of the story's scenes, in order. */
  sceneTexts: string[];
  /** The last scene's clip and where it ends (its trim end, or the real end). */
  lastVideoUrl: string;
  lastEnd: number;
  khalle: boolean;
  aspectRatio: '9:16' | '16:9';
  ratePerSec: number;
  /** A scene is being made already. */
  busy: boolean;
  onMake: (text: string, seconds: number, refs: ContinueSceneRef[]) => void;
  onClose: () => void;
};

/**
 * "Continue" on a story: shows the last frame of the story, takes a short spoken or typed wish,
 * and Gemini writes the next scene so it starts on that frame. "Make Scene N" then makes it.
 */
export default function ContinueStoryModal({ storyTitle, sceneTexts, lastVideoUrl, lastEnd, khalle, aspectRatio, ratePerSec, busy, onMake, onClose }: Props) {
  const sceneNo = sceneTexts.length + 1;
  const [frame, setFrame] = useState<string | null>(null);
  const [frameError, setFrameError] = useState('');
  const [text, setText] = useState('');
  const [undo, setUndo] = useState<string | null>(null);
  const [seconds, setSeconds] = useState(5);
  const [refs, setRefs] = useState<ContinueSceneRef[]>([]);
  const [refError, setRefError] = useState('');
  const [dropHover, setDropHover] = useState(false);
  const [showAlbums, setShowAlbums] = useState(false);

  const addRef = (input: Blob | string) => {
    if (input instanceof Blob && !input.type.startsWith('image/')) {
      setRefError('That is not a picture. Use a JPEG, PNG or WebP image.');
      return;
    }
    setRefError('');
    void pictureOnWhite(input)
      .then((image) => {
        setRefs((list) =>
          list.length >= 3
            ? list
            : [
                ...list,
                {
                  id: `ref-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                  image,
                  label: list.length ? '' : 'The wider view of the scene',
                  endHere: false,
                },
              ]
        );
      })
      .catch(() => setRefError('That picture could not be read.'));
  };

  const pasteRef = async () => {
    try {
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find((t) => t.startsWith('image/'));
        if (type) return addRef(await item.getType(type));
      }
      setRefError('There is no picture on the clipboard. Copy a picture first, then paste.');
    } catch {
      setRefError('The browser did not allow reading the clipboard. Press Cmd+V (Ctrl+V on Windows) in this window instead.');
    }
  };

  useEffect(() => {
    let alive = true;
    grabFrame(lastVideoUrl, lastEnd, 768)
      .then((f) => alive && setFrame(f))
      .catch(() => alive && setFrameError('The last frame could not be read. AI writes from the scene texts only.'));
    return () => {
      alive = false;
    };
  }, [lastVideoUrl, lastEnd]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !showAlbums) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, showAlbums]);

  useEffect(() => {
    if (showAlbums) return;
    const onPaste = (e: ClipboardEvent) => {
      const item = [...(e.clipboardData?.items || [])].find((it) => it.kind === 'file' && it.type.startsWith('image/'));
      const file = item?.getAsFile();
      if (!file) return;
      e.preventDefault();
      addRef(file);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [showAlbums]);

  const write = async (w: SceneWish) => {
    const res = await writeSceneText({
      sceneNo,
      earlier: sceneTexts,
      continues: true,
      khalle,
      current: text,
      lastFrame: frame || undefined,
      wish: w.wish,
      audio: w.audio,
    });
    setUndo(text);
    setText(res.action);
    return res.heard;
  };

  const tall = aspectRatio === '9:16';
  return (
    <>
      <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-3" onClick={onClose}>
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="continue-title"
          onClick={(e) => e.stopPropagation()}
          className="w-full max-w-2xl max-h-[92vh] overflow-y-auto rounded-2xl border border-slate-700 bg-slate-900 p-4 flex flex-col gap-3"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 id="continue-title" className="text-lg font-semibold text-white">Continue · Scene {sceneNo}</h2>
              <p className="text-sm text-slate-400 truncate">{storyTitle}</p>
            </div>
            <button type="button" onClick={onClose} aria-label="Close" className="min-h-[36px] min-w-[36px] rounded-lg text-slate-400 hover:text-white flex items-center justify-center cursor-pointer">
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="flex flex-col sm:flex-row gap-3">
            <div className={`shrink-0 ${tall ? 'w-28' : 'w-full sm:w-52'}`}>
              <div className={`rounded-lg overflow-hidden bg-slate-950 border border-slate-800 ${tall ? 'aspect-[9/16]' : 'aspect-video'} flex items-center justify-center`}>
                {frame ? (
                  <img src={frame} alt={`Last frame of Scene ${sceneNo - 1}`} className="w-full h-full object-cover" />
                ) : frameError ? null : (
                  <RefreshCw className="w-5 h-5 text-slate-500 animate-spin" />
                )}
              </div>
              <p className="mt-1 text-xs text-slate-400">End of Scene {sceneNo - 1}. Scene {sceneNo} starts here.</p>
            </div>
            <div className="flex-1 min-w-0 flex flex-col gap-2">
              <p className="text-sm text-slate-300">Say or type in a few words what happens next. AI looks at the last frame and the story, and writes the scene.</p>
              {frameError && <p className="text-sm text-amber-300">{frameError}</p>}
              <SceneAiHelper
                sceneNo={sceneNo}
                empty={!text.trim()}
                disabled={!frame && !frameError}
                onWrite={write}
                onUndo={undo !== null ? () => { setText(undo); setUndo(null); } : undefined}
              />
            </div>
          </div>

          <label htmlFor="continue-text" className="text-sm font-medium text-slate-200">What happens in Scene {sceneNo}</label>
          <textarea
            id="continue-text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={4}
            placeholder="AI writes it here. You can change it before you make the scene."
            className="w-full bg-slate-950 border border-slate-700 rounded-lg p-2.5 text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:border-emerald-500"
          />

          <div
            aria-label="Reference pictures for this scene"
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
              files.forEach((f) => addRef(f));
            }}
            className={`flex flex-col gap-2.5 rounded-xl p-3 border ${dropHover ? 'border-emerald-400 bg-emerald-950/40' : 'border-slate-800 bg-slate-950'}`}
          >
            <div className="flex flex-col gap-0.5">
              <span className="text-sm font-semibold text-white">Reference pictures for this scene <span className="text-slate-400 font-normal">(optional)</span></span>
              <span className="text-xs text-slate-400">
                Paste (Cmd+V / Ctrl+V), drop, or choose a picture of what Gemini cannot see yet, for example the wider view or another character.
              </span>
              {refError && <span role="alert" className="text-xs text-amber-300">{refError}</span>}
            </div>
            {refs.map((r) => (
              <div key={r.id} className="flex gap-3 items-start border-t border-slate-800 pt-2.5">
                <img src={r.image} alt="Reference picture" className="w-14 h-20 rounded-lg object-cover shrink-0" />
                <div className="flex-1 min-w-0 flex flex-col gap-1.5">
                  <label className="sr-only" htmlFor={`continue-ref-label-${r.id}`}>What the picture shows</label>
                  <input
                    id={`continue-ref-label-${r.id}`}
                    value={r.label}
                    maxLength={120}
                    onChange={(e) => setRefs((list) => list.map((x) => (x.id === r.id ? { ...x, label: e.target.value } : x)))}
                    placeholder="What it shows, e.g. the ring of rabbits under the tree"
                    className="min-h-[36px] bg-slate-900 border border-slate-700 rounded-lg px-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500"
                  />
                  <label className="flex items-center gap-2 text-sm text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={r.endHere}
                      onChange={(e) =>
                        setRefs((list) => list.map((x) => ({ ...x, endHere: x.id === r.id ? e.target.checked : false })))
                      }
                      className="accent-emerald-500 w-4 h-4"
                    />
                    End exactly on this picture
                  </label>
                  {r.endHere && (
                    <p className="text-xs text-amber-200">
                      The scene starts on the end of Scene {sceneNo - 1} and finishes on this picture (up to 10 s). In this mode Gemini gets only the two pictures and your text; no character card or other references.
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setRefs((list) => list.filter((x) => x.id !== r.id))}
                  aria-label="Remove this reference picture"
                  className="w-9 h-9 rounded-lg border border-slate-700 text-slate-300 hover:text-rose-300 hover:border-rose-500/60 cursor-pointer shrink-0"
                >
                  <X className="w-4 h-4 mx-auto" />
                </button>
              </div>
            ))}
            {refs.length < 3 && (
              <div className="flex flex-wrap gap-2">
                <label className="min-h-[36px] px-3 rounded-lg border border-slate-700 text-sm text-slate-200 hover:border-emerald-500 cursor-pointer flex items-center gap-1.5">
                  <Upload className="w-3.5 h-3.5 text-slate-400" /> Add picture
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) addRef(f);
                      e.target.value = '';
                    }}
                  />
                </label>
                <button type="button" onClick={pasteRef} className="min-h-[36px] px-3 rounded-lg border border-slate-700 text-sm text-slate-200 hover:border-emerald-500 cursor-pointer">
                  Paste picture
                </button>
                <button type="button" onClick={() => setShowAlbums(true)} className="min-h-[36px] px-3 rounded-lg border border-slate-700 text-sm text-slate-200 hover:border-emerald-500 cursor-pointer">
                  From my albums
                </button>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2" role="group" aria-label="Length">
              {[5, 10].map((s) => (
                <button
                  key={s}
                  type="button"
                  aria-pressed={seconds === s}
                  onClick={() => setSeconds(s)}
                  className={`min-h-[36px] px-3.5 rounded-full border text-sm font-medium cursor-pointer ${seconds === s ? 'bg-emerald-950/70 border-emerald-400 text-emerald-100' : 'bg-slate-950 border-slate-700 text-slate-300 hover:border-slate-500'}`}
                >
                  {s} s
                </button>
              ))}
            </div>
            <button
              type="button"
              disabled={!text.trim() || busy}
              onClick={() => onMake(text.trim(), seconds, refs)}
              className="min-h-[40px] px-4 rounded-lg bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-bold text-sm flex items-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Play className="w-4 h-4" /> Make Scene {sceneNo} · {seconds} s · ${(seconds * ratePerSec).toFixed(2)}
            </button>
          </div>
          {busy && <p className="text-sm text-amber-300">A scene is being made now. Wait until it is done.</p>}
        </div>
      </div>
      {showAlbums && (
        <AlbumPicker
          destinations={[{ id: 'ref', label: 'Reference picture', hint: 'A guide for the next scene (up to 3).' }]}
          initial="ref"
          onClose={() => setShowAlbums(false)}
          onUse={(dataUrl) => {
            setShowAlbums(false);
            addRef(dataUrl);
          }}
        />
      )}
    </>
  );
}
