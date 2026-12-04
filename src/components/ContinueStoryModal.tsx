import { useEffect, useState } from 'react';
import { X, Play, RefreshCw } from 'lucide-react';
import SceneAiHelper, { type SceneWish } from './SceneAiHelper';
import { writeSceneText } from '../api/board';
import { grabFrame } from '../lib/frameGrab';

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
  onMake: (text: string, seconds: number) => void;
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
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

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
            onClick={() => onMake(text.trim(), seconds)}
            className="min-h-[40px] px-4 rounded-lg bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-bold text-sm flex items-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Play className="w-4 h-4" /> Make Scene {sceneNo} · {seconds} s · ${(seconds * ratePerSec).toFixed(2)}
          </button>
        </div>
        {busy && <p className="text-sm text-amber-300">A scene is being made now. Wait until it is done.</p>}
      </div>
    </div>
  );
}
