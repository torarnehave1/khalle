import { useState } from 'react';
import { X, RefreshCw, Film, ArrowRight, Sparkles } from 'lucide-react';
import AlbumPicker, { type PickedAlbumVideo } from './AlbumPicker';

type Props = {
  onClose: () => void;
  /**
   * Makes the new story from the chosen video(s) and opens the window for Gemini's scene: between
   * the two, after the first only, or before the last only. At least one is set. Throws with a
   * message the user can read.
   */
  onMake: (first: PickedAlbumVideo | null, last: PickedAlbumVideo | null) => Promise<void>;
};

/** The story shape a video fits: upright videos are 9:16 stories, wide ones 16:9. */
export const videoShape = (v: Pick<PickedAlbumVideo, 'width' | 'height'>): '9:16' | '16:9' =>
  v.width > v.height ? '16:9' : '9:16';

/**
 * "New story from my videos": pick videos from the Vegvisr albums.
 * - Both: the first becomes Scene 1 (it stops where the user chose), the second the last scene (it
 *   starts where the user chose), and Gemini makes the scene between them (TransitionModal).
 * - Only the first: it becomes Scene 1 and Gemini makes the scene after it, from the frame where it
 *   stops (the + After drawer).
 * - Only the last: it becomes the last scene and Gemini makes the scene before it, from the start
 *   picture to the frame where it starts (TransitionModal, new scene before).
 */
export default function VideoBridgeModal({ onClose, onMake }: Props) {
  const [first, setFirst] = useState<PickedAlbumVideo | null>(null);
  const [last, setLast] = useState<PickedAlbumVideo | null>(null);
  const [picking, setPicking] = useState<'first' | 'last' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const mixed = !!first && !!last && videoShape(first) !== videoShape(last);
  /** What Gemini makes: the scene between, after the first video, or before the last. */
  const mode: 'between' | 'after' | 'before' | null = first && last ? 'between' : first ? 'after' : last ? 'before' : null;
  const lastSceneNo = first || !last ? 3 : 2;

  const make = async () => {
    if (!mode || mixed) return;
    setBusy(true);
    setError(null);
    try {
      await onMake(first, last);
    } catch (e: any) {
      setError(e?.message || String(e));
      setBusy(false);
    }
  };

  const slot = (which: 'first' | 'last', v: PickedAlbumVideo | null) => {
    const isFirst = which === 'first';
    return (
      <div className="flex-1 min-w-[220px] flex flex-col gap-2 p-3 rounded-xl border border-slate-700 bg-slate-950">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          {isFirst ? 'Scene 1 · first video' : `Scene ${lastSceneNo} · last video`}
        </span>
        {v ? (
          <>
            <video
              key={`${v.url}-${v.at}`}
              src={`${v.url}#t=${v.at.toFixed(2)}`}
              muted
              playsInline
              preload="metadata"
              className="w-full max-h-[34vh] object-contain rounded-lg bg-black"
            />
            <span className="text-sm text-white truncate" title={v.name}>{v.name}</span>
            <span className="text-xs text-slate-400">
              {isFirst
                ? `Plays 0–${v.at.toFixed(1)} s of ${v.length.toFixed(1)} s. Gemini's scene ${last ? 'between' : 'after it'} starts on this frame.`
                : `Plays ${v.at.toFixed(1)}–${v.length.toFixed(1)} s. Gemini's scene ${first ? 'between' : 'before it'} ends on this frame.`}
            </span>
          </>
        ) : (
          <div className="flex-1 min-h-[160px] rounded-lg border border-dashed border-slate-700 flex flex-col items-center justify-center gap-2 text-slate-500 text-sm">
            <Film className="w-6 h-6" />
            No video chosen
            <span className="text-xs text-center px-3">
              {isFirst ? 'Optional: leave it empty and Gemini makes a scene before the last video.' : 'Optional: leave it empty and Gemini makes a scene after the first video.'}
            </span>
          </div>
        )}
        <div className="flex gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => setPicking(which)}
            className="flex-1 min-h-[44px] rounded-lg border border-slate-600 text-sm font-medium text-slate-200 hover:border-emerald-500 cursor-pointer disabled:opacity-50"
          >
            {v ? 'Choose another video' : 'Choose from my albums'}
          </button>
          {v && (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                (isFirst ? setFirst : setLast)(null);
                setError(null);
              }}
              className="min-h-[44px] px-3 rounded-lg border border-slate-700 text-sm text-slate-300 hover:border-rose-500 hover:text-rose-200 cursor-pointer disabled:opacity-50"
            >
              Remove
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <>
      <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-slate-950/85 backdrop-blur-sm">
        <div role="dialog" aria-modal="true" aria-labelledby="bridge-title" className="bg-slate-900 border border-slate-700 rounded-2xl max-w-4xl w-full shadow-2xl flex flex-col max-h-[94vh]">
          <div className="px-5 sm:px-6 py-4 border-b border-slate-800 flex items-start justify-between gap-4">
            <div>
              <h3 id="bridge-title" className="font-semibold text-lg text-white">New story from my videos</h3>
              <p className="text-sm text-slate-400 mt-0.5">
                Pick a first and a last video from your albums, and Gemini makes the scene between them. Or pick only one:
                only a first video, and Gemini makes the scene after it; only a last video, and Gemini makes the scene before it.
              </p>
            </div>
            <button type="button" onClick={onClose} disabled={busy} aria-label="Close" className="min-w-[44px] min-h-[44px] rounded-lg border border-slate-700 text-slate-300 hover:text-white flex items-center justify-center cursor-pointer disabled:opacity-50">
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="p-4 sm:p-5 flex flex-wrap items-stretch gap-3 overflow-y-auto">
            {slot('first', first)}
            <div className="flex-[0_0_120px] max-sm:flex-[1_1_100%] flex flex-col items-center justify-center gap-1 text-center text-xs text-emerald-300 px-2">
              <ArrowRight className="w-5 h-5 max-sm:rotate-90" />
              <Sparkles className="w-5 h-5" />
              <span>
                {mode === 'after'
                  ? 'Scene 2 · made by Gemini after the first video'
                  : mode === 'before'
                  ? 'Scene 1 · made by Gemini before the last video'
                  : 'Scene 2 · made by Gemini between them'}
              </span>
            </div>
            {slot('last', last)}
          </div>

          {(mixed || error) && (
            <p className="px-5 sm:px-6 pb-2 text-sm text-rose-300">
              {mixed
                ? `The first video is ${videoShape(first!)} and the last is ${videoShape(last!)}. A story can't mix the two shapes.`
                : error}
            </p>
          )}

          <div className="px-5 sm:px-6 py-4 border-t border-slate-800 flex flex-wrap items-center justify-end gap-3">
            <span className="text-sm text-slate-400 mr-auto">
              {mode === 'after'
                ? 'Nothing is sent to Gemini yet. Next you write what happens after the frame where the video stops.'
                : mode === 'before'
                ? 'Nothing is sent to Gemini yet. Next you see the start picture and the frame where the video starts, and write what happens.'
                : 'Nothing is sent to Gemini yet. Next you see both frames and write what happens between them.'}
            </span>
            <button type="button" onClick={onClose} disabled={busy} className="min-h-[44px] px-4 rounded-lg border border-slate-700 text-sm text-slate-200 hover:border-slate-500 cursor-pointer disabled:opacity-50">
              Cancel
            </button>
            <button
              type="button"
              disabled={!mode || mixed || busy}
              onClick={make}
              className="min-h-[48px] px-5 rounded-xl bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-bold text-base disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer flex items-center gap-2"
            >
              {busy && <RefreshCw className="w-4 h-4 animate-spin" />}
              {busy
                ? mode === 'between' ? 'Getting the videos…' : 'Getting the video…'
                : mode === 'after'
                ? 'Make the story · then the scene after'
                : mode === 'before'
                ? 'Make the story · then the scene before'
                : 'Make the story · then the scene between'}
            </button>
          </div>
        </div>
      </div>

      {picking && (
        <AlbumPicker
          destinations={[]}
          onClose={() => setPicking(null)}
          videoPick={{
            title: picking === 'first' ? 'Scene 1 · the first video' : 'The last video',
            hint:
              picking === 'first'
                ? 'Only videos are shown. Pick the video, then the moment Scene 1 should stop (the end, unless you move it).'
                : 'Only videos are shown. Pick the video, then the moment the last scene should start (the beginning, unless you move it).',
            frameLabel: picking === 'first' ? 'Scene 1 stops at' : 'The last scene starts at',
            useLabel: picking === 'first' ? 'Use as Scene 1' : 'Use as the last scene',
            startAt: picking === 'first' ? 'end' : 'start',
            onPick: (v) => {
              (picking === 'first' ? setFirst : setLast)(v);
              setError(null);
              setPicking(null);
            },
          }}
        />
      )}
    </>
  );
}
