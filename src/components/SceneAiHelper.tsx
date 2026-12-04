import { useEffect, useRef, useState } from 'react';
import { Mic, Square, RefreshCw, Sparkles, Undo2 } from 'lucide-react';

/** Longest recording, so the audio sent to Gemini stays small (16 kHz mono WAV ≈ 32 KB/s). */
const MAX_SECONDS = 90;

/** Recorded audio (any browser format) → 16 kHz mono 16-bit WAV, base64. Gemini reads WAV everywhere. */
async function toWavBase64(blob: Blob): Promise<string> {
  const Ctx = window.AudioContext || (window as any).webkitAudioContext;
  const ctx = new Ctx();
  try {
    const decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
    const rate = 16000;
    const length = Math.max(1, Math.ceil(decoded.duration * rate));
    const off = new OfflineAudioContext(1, length, rate);
    const src = off.createBufferSource();
    src.buffer = decoded;
    src.connect(off.destination);
    src.start();
    const pcm = (await off.startRendering()).getChannelData(0);
    const buf = new ArrayBuffer(44 + pcm.length * 2);
    const v = new DataView(buf);
    const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
    str(0, 'RIFF');
    v.setUint32(4, 36 + pcm.length * 2, true);
    str(8, 'WAVE');
    str(12, 'fmt ');
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true);
    v.setUint16(22, 1, true);
    v.setUint32(24, rate, true);
    v.setUint32(28, rate * 2, true);
    v.setUint16(32, 2, true);
    v.setUint16(34, 16, true);
    str(36, 'data');
    v.setUint32(40, pcm.length * 2, true);
    for (let i = 0; i < pcm.length; i++) {
      const s = Math.max(-1, Math.min(1, pcm[i]));
      v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
    const bytes = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  } finally {
    ctx.close().catch(() => {});
  }
}

export type SceneWish = { wish?: string; audio?: { mimeType: string; data: string } };

type Props = {
  sceneNo: number;
  /** True when the scene has no text yet (the button then suggests the scene). */
  empty: boolean;
  disabled?: boolean;
  /** Writes the scene's texts; returns what Gemini heard (empty without audio). */
  onWrite: (w: SceneWish) => Promise<string>;
  /** Puts the texts back as they were before the last "Write it with AI". */
  onUndo?: () => void;
};

/**
 * "Tell AI what you want" on a board scene: speak (mic) or type a wish, and Gemini writes
 * "What happens" and "Key picture" to fit between the scenes before and after.
 */
export default function SceneAiHelper({ sceneNo, empty, disabled, onWrite, onUndo }: Props) {
  const [wish, setWish] = useState('');
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [working, setWorking] = useState(false);
  const [heard, setHeard] = useState('');
  const [error, setError] = useState('');
  const recRef = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const timer = useRef<number | undefined>(undefined);

  const stopTracks = () => recRef.current?.stream.getTracks().forEach((t) => t.stop());
  useEffect(() => () => {
    window.clearInterval(timer.current);
    if (recRef.current && recRef.current.state !== 'inactive') recRef.current.stop();
    stopTracks();
  }, []);

  const write = async (w: SceneWish) => {
    setWorking(true);
    setError('');
    try {
      setHeard(await onWrite(w));
    } catch (e: any) {
      setError(e?.message || 'Nothing came back this time. Try again.');
    } finally {
      setWorking(false);
    }
  };

  const start = async () => {
    setError('');
    setHeard('');
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setError('This browser cannot record. Type what you want instead.');
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setError('The microphone is not allowed. Allow it for this page in the browser, or type what you want.');
      return;
    }
    const rec = new MediaRecorder(stream);
    chunks.current = [];
    rec.ondataavailable = (e) => e.data.size && chunks.current.push(e.data);
    rec.onstop = async () => {
      window.clearInterval(timer.current);
      stream.getTracks().forEach((t) => t.stop());
      setRecording(false);
      const blob = new Blob(chunks.current, { type: rec.mimeType || 'audio/webm' });
      if (blob.size < 1000) {
        setError('Nothing was recorded. Hold the mic a little longer.');
        return;
      }
      setWorking(true);
      let data: string;
      try {
        data = await toWavBase64(blob);
      } catch {
        setWorking(false);
        setError('The recording could not be read. Try again, or type what you want.');
        return;
      }
      await write({ wish, audio: { mimeType: 'audio/wav', data } });
    };
    recRef.current = rec;
    rec.start();
    setRecording(true);
    setSeconds(0);
    const t0 = Date.now();
    timer.current = window.setInterval(() => {
      const s = Math.floor((Date.now() - t0) / 1000);
      setSeconds(s);
      if (s >= MAX_SECONDS && rec.state === 'recording') rec.stop();
    }, 250);
  };

  const stop = () => recRef.current?.state === 'recording' && recRef.current.stop();

  const busy = working || disabled;
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-emerald-900/60 bg-emerald-950/20 p-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={recording ? stop : start}
          disabled={busy && !recording}
          aria-label={recording ? `Stop and write Scene ${sceneNo}` : `Speak what you want in Scene ${sceneNo}`}
          className={`min-h-[36px] px-3 rounded-lg text-sm font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
            recording ? 'bg-rose-500 hover:bg-rose-400 text-white animate-pulse' : 'border border-emerald-600 text-emerald-100 hover:border-emerald-400'
          }`}
        >
          {recording ? <Square className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
          {recording ? `Stop · ${seconds} s` : 'Speak'}
        </button>
        <input
          value={wish}
          onChange={(e) => setWish(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && !busy && !recording && write({ wish })}
          disabled={recording}
          aria-label={`What you want in Scene ${sceneNo}`}
          placeholder={recording ? 'Listening… press Stop when you are done' : 'Or type what you want, in any language'}
          className="flex-1 min-w-[180px] bg-slate-950 border border-slate-700 rounded-lg px-2.5 min-h-[36px] text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:border-emerald-500"
        />
        <button
          type="button"
          disabled={busy || recording}
          onClick={() => write({ wish })}
          className="min-h-[36px] px-3 rounded-lg bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-semibold text-sm flex items-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {working ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
          {working ? 'Writing…' : wish.trim() ? 'Write it with AI' : empty ? 'Suggest this scene' : 'Improve with AI'}
        </button>
        {onUndo && !working && !recording && (
          <button type="button" onClick={() => { onUndo(); setHeard(''); }} className="min-h-[36px] px-2.5 rounded-lg border border-slate-700 text-sm text-slate-300 hover:border-slate-500 flex items-center gap-1.5 cursor-pointer">
            <Undo2 className="w-4 h-4" /> Undo
          </button>
        )}
      </div>
      {heard && <p className="text-xs text-slate-300"><span className="text-slate-500">Heard:</span> “{heard}”</p>}
      {error && <p className="text-sm text-rose-300">{error}</p>}
    </div>
  );
}
