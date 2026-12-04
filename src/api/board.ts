/**
 * Story board: the user writes the story in a few lines, Gemini splits it into scenes with one key
 * picture each, Gemini makes the pictures, the user approves them, and then each scene is made as
 * a video: Scene 1 starts on its picture, every later scene runs from the end of the one before and
 * ends exactly on its own picture (first-and-last-frame mode).
 *
 * Both calls go through gemini.vegvisr.org /v1/generate (the worker passes any model through).
 */
import { generateContent, Type } from './gemini';
import { pictureOnWhite } from '../lib/onWhite';
import { KHALLE_LOOK } from './shortPrompt';

/** Khalle is built into every story board (decision 2026-11-11: A). This picture and KHALLE_LOOK are sent. */
export const KHALLE_PICTURE = '/assets/aistudio/rabbit_wayfinder_jump_no_symbol.jpg';
let khalleCache: Promise<string> | null = null;
export function khallePicture(): Promise<string> {
  if (!khalleCache) {
    khalleCache = fetch(KHALLE_PICTURE)
      .then((r) => {
        if (!r.ok) throw new Error('The picture of Khalle could not be loaded.');
        return r.blob();
      })
      .then(
        (b) =>
          new Promise<string>((resolve, reject) => {
            const fr = new FileReader();
            fr.onload = () => resolve(String(fr.result));
            fr.onerror = () => reject(fr.error);
            fr.readAsDataURL(b);
          })
      )
      .catch((e) => {
        khalleCache = null;
        throw e;
      });
  }
  return khalleCache;
}

export type PictureModel = 'flash' | 'pro';
export const PICTURE_MODELS: Record<PictureModel, { id: string; label: string }> = {
  flash: { id: 'gemini-3.1-flash-image', label: 'Flash · about 9 s' },
  pro: { id: 'gemini-3-pro-image', label: 'Pro · more detail, about 15 s' },
};
const STORY_MODEL = 'gemini-3.8-flash';

/** A character, prop or place sent with every key picture of the board. */
export type BoardCast = { id: string; name: string; image: string };

export type BoardScene = {
  id: string;
  /** What happens in the scene (the video's text). */
  action: string;
  /** What the key picture shows (the picture's text). */
  picture: string;
  seconds: 5 | 10;
  /** The key picture as a data URL. */
  image?: string;
  status: 'none' | 'check' | 'approved';
  /** The video scene made from this board scene, once made. */
  madeSceneId?: string;
};

export type Board = {
  id: string;
  title: string;
  story: string;
  aspectRatio: '9:16' | '16:9';
  model: PictureModel;
  cast: BoardCast[];
  scenes: BoardScene[];
  /** The story (video scenes) this board makes. Set when Scene 1 is made. */
  storyId?: string;
  updatedAt: number;
  /** Removed boards are kept as a marker so another device does not bring them back. */
  deleted?: boolean;
  /** Khalle is in every board unless removed from this one (true = removed). */
  noKhalle?: boolean;
};

export const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export function newBoard(aspectRatio: '9:16' | '16:9' = '9:16'): Board {
  return { id: newId('board'), title: 'New story', story: '', aspectRatio, model: 'flash', cast: [], scenes: [], updatedAt: Date.now() };
}

const dataUrlPart = (dataUrl: string) => {
  const m = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!m) throw new Error('A picture is not in a usable format.');
  return { inlineData: { mimeType: m[1], data: m[2] } };
};

/** Gemini splits the story into 2–8 scenes, each with what happens and what the key picture shows. */
export async function splitStory(story: string, cast: BoardCast[], khalle = true): Promise<{ title: string; scenes: { action: string; picture: string; seconds: 5 | 10 }[] }> {
  const names = cast.map((c) => c.name).filter(Boolean);
  const res = await generateContent({
    model: STORY_MODEL,
    contents: [
      {
        role: 'user',
        parts: [
          {
            text: [
              'You plan a short film made of AI video scenes with plush toy characters.',
              'Split the story below into 2 to 8 scenes in story order. A scene is one continuous shot of 5 or 10 seconds.',
              'For each scene give:',
              '- action: what happens in the shot, 1–2 sentences, concrete movement and camera, present tense.',
              '- picture: the KEY PICTURE the shot ends on (for the first scene: the picture it starts on), 1–2 sentences:',
              '  who is in it, where, pose, light and camera framing. It must be one still moment, not a movement.',
              '- seconds: 5 or 10.',
              'Keep the same characters, place and light from scene to scene unless the story changes them.',
              khalle ? `The main character is ${KHALLE_LOOK}. Always call him Khalle and describe him as a green plush rabbit, never as another animal.` : '',
              names.length ? `Use these names for the characters, props and places: ${names.join(', ')}.` : '',
              'Also give the film a short title, at most 6 words.',
              '',
              `STORY: ${story.trim()}`,
            ]
              .filter(Boolean)
              .join('\n'),
          },
        ],
      },
    ],
    config: {
      temperature: 0.5,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING },
          scenes: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: { action: { type: Type.STRING }, picture: { type: Type.STRING }, seconds: { type: Type.INTEGER } },
              required: ['action', 'picture', 'seconds'],
            },
          },
        },
        required: ['title', 'scenes'],
      },
    },
  });
  let parsed: any;
  try {
    parsed = JSON.parse(res.text || '{}');
  } catch {
    throw new Error('The scenes came back in an unexpected format. Try again.');
  }
  const scenes = ((parsed?.scenes as any[]) || [])
    .filter((s) => s?.action && s?.picture)
    .slice(0, 8)
    .map((s) => ({ action: String(s.action).trim(), picture: String(s.picture).trim(), seconds: (Number(s.seconds) > 7 ? 10 : 5) as 5 | 10 }));
  if (!scenes.length) throw new Error('No scenes came back this time. Try again.');
  return { title: String(parsed?.title || '').trim(), scenes };
}

/**
 * Makes one key picture. Sent along: the board's characters, props and places (so the looks stay
 * the same), and the previous scene's approved picture (so place and light carry on).
 */
export async function makeKeyPicture(opts: {
  board: Board;
  scene: BoardScene;
  previous?: BoardScene;
}): Promise<string> {
  const { board, scene, previous } = opts;
  const parts: any[] = [];
  const lines: string[] = [
    "Make the KEY PICTURE for one scene of a short children's film with plush toy characters.",
    'Photographic look, like real plush toys filmed with a real camera; soft natural light; shallow depth of field.',
    `Frame: ${board.aspectRatio === '9:16' ? 'vertical 9:16' : 'wide 16:9'}. No text, no captions, no borders.`,
  ];
  let n = 0;
  if (!board.noKhalle) {
    parts.push(dataUrlPart(await khallePicture()));
    n = 1;
    lines.push(
      `Picture 1 is ${KHALLE_LOOK}. He is the main character: whenever Khalle is in the picture, draw exactly this plush rabbit (shape, colours, fur, face, scarf, boots), never another animal. Do not copy the background of Picture 1.`
    );
  }
  for (const [k, c] of board.cast.entries()) {
    parts.push(dataUrlPart(await pictureOnWhite(c.image)));
    lines.push(`Picture ${n + k + 1} is "${c.name}". When ${c.name} is in the scene, keep exactly this look (shape, colours, fur, face, clothes).`);
  }
  if (previous?.image) {
    parts.push(dataUrlPart(await pictureOnWhite(previous.image)));
    lines.push(
      `Picture ${n + board.cast.length + 1} is the key picture of the scene before. Keep the same characters' looks, and the same place and light where the story stays there.`
    );
  }
  if (board.story.trim()) lines.push(`The whole story, for context: ${board.story.trim()}`);
  lines.push(`THIS PICTURE: ${scene.picture.trim()}`);
  parts.push({ text: lines.join('\n') });

  const res = await generateContent({
    model: PICTURE_MODELS[board.model].id,
    contents: [{ role: 'user', parts }],
    config: { responseModalities: ['TEXT', 'IMAGE'], imageConfig: { aspectRatio: board.aspectRatio } } as any,
  });
  const part = (res.candidates?.[0]?.content?.parts || []).find((p: any) => p?.inlineData?.data);
  if (!part) {
    const reason = res.candidates?.[0]?.finishReason || res.raw?.promptFeedback?.blockReason;
    throw new Error(reason ? `No picture this time (${reason}). Change the text a little and try again.` : 'No picture this time. Try again.');
  }
  return `data:${part.inlineData.mimeType || 'image/png'};base64,${part.inlineData.data}`;
}

/** "Make with Gemini" for a character, prop or place: one picture of it alone, plain background. */
export async function makeCastPicture(opts: { name: string; description: string; model: PictureModel; others: BoardCast[]; khalle?: boolean }): Promise<string> {
  const parts: any[] = [];
  const lines = [
    `Make a reference picture of "${opts.name}" for a children's film with plush toy characters: ${opts.description.trim()}`,
    'Show it alone, whole, centred, from the front at eye level, on a plain soft neutral background. Photographic look of a real plush toy or real object. No text.',
  ];
  const first = opts.khalle ? 1 : 0;
  if (opts.khalle) {
    parts.push(dataUrlPart(await khallePicture()));
    lines.push('Picture 1 is Khalle, the main character of the same film: match his plush style and scale (do not draw Khalle unless asked).');
  }
  for (const [i, c] of opts.others.entries()) {
    parts.push(dataUrlPart(await pictureOnWhite(c.image)));
    lines.push(`Picture ${first + i + 1} is "${c.name}" from the same film: match its style and scale.`);
  }
  parts.push({ text: lines.join('\n') });
  const res = await generateContent({
    model: PICTURE_MODELS[opts.model].id,
    contents: [{ role: 'user', parts }],
    config: { responseModalities: ['TEXT', 'IMAGE'], imageConfig: { aspectRatio: '1:1' } } as any,
  });
  const part = (res.candidates?.[0]?.content?.parts || []).find((p: any) => p?.inlineData?.data);
  if (!part) throw new Error('No picture this time. Try again.');
  return `data:${part.inlineData.mimeType || 'image/png'};base64,${part.inlineData.data}`;
}

/**
 * "Write it with AI" for one board scene. The user's wish comes as speech (recorded audio, any
 * language) and/or typed words, or not at all (then Gemini suggests the scene from the story).
 * Gemini gets the whole story, the scene before and after (texts, and the picture before), the
 * scene's current texts, and writes the scene's two texts in English. With audio, Gemini also
 * returns what it heard, so the user sees what was understood.
 */
export async function writeScene(opts: {
  board: Board;
  index: number;
  wish?: string;
  audio?: { mimeType: string; data: string };
}): Promise<{ heard: string; action: string; picture: string; seconds: 5 | 10 }> {
  const { board, index, wish, audio } = opts;
  const scene = board.scenes[index];
  const prev = board.scenes[index - 1];
  const next = board.scenes[index + 1];
  const parts: any[] = [];
  const names = board.cast.map((c) => c.name).filter(Boolean);
  const lines: string[] = [
    'You help plan a short film made of AI video scenes with plush toy characters. Each scene is one continuous shot of 5 or 10 seconds.',
    index === 0
      ? 'This is Scene 1: the film starts on its key picture.'
      : `This is Scene ${index + 1}: it runs from the last frame of Scene ${index} and ends exactly on its own key picture.`,
    'Write this scene:',
    '- action: what happens in the shot, 1–2 sentences, concrete movement and camera, present tense.',
    `- picture: the KEY PICTURE ${index === 0 ? 'the shot starts on' : 'the shot ends on'}, 1–2 sentences: who is in it, where, pose, light and camera framing. One still moment, not a movement.`,
    '- seconds: 5 or 10.',
    'It must follow on from the scene before and lead into the scene after. Keep the same characters, place and light unless the wish or the story changes them.',
    'Always write action and picture in English, whatever language the wish is in.',
    !board.noKhalle ? `The main character is ${KHALLE_LOOK}. Call him Khalle and describe him as a green plush rabbit, never as another animal.` : '',
    names.length ? `Use these names for the characters, props and places: ${names.join(', ')}.` : '',
    '',
    board.story.trim() ? `THE WHOLE STORY: ${board.story.trim()}` : '',
    prev ? `SCENE BEFORE (${index}): what happens: ${prev.action || '(empty)'} · key picture: ${prev.picture || '(empty)'}` : 'There is no scene before.',
    next ? `SCENE AFTER (${index + 2}): what happens: ${next.action || '(empty)'} · key picture: ${next.picture || '(empty)'}` : 'There is no scene after (yet).',
    scene.action.trim() || scene.picture.trim()
      ? `THIS SCENE NOW: what happens: ${scene.action || '(empty)'} · key picture: ${scene.picture || '(empty)'}`
      : 'THIS SCENE IS EMPTY NOW.',
  ];
  if (prev?.image) {
    parts.push(dataUrlPart(await pictureOnWhite(prev.image)));
    lines.push('The picture above is the key picture of the scene before: this scene starts from it.');
  }
  if (audio) {
    parts.push({ inlineData: audio });
    lines.push(
      'The audio is the film maker telling you what they want in this scene. Follow it closely: it wins over the story and the current texts. Put a word-for-word transcript of it in "heard".'
    );
  }
  if (wish?.trim()) lines.push(`THE FILM MAKER'S WISH (follow it closely; it wins over the story and the current texts): ${wish.trim()}`);
  if (!audio && !wish?.trim()) {
    lines.push(
      scene.action.trim() || scene.picture.trim()
        ? 'No wish given: improve the current texts so they are clear, concrete and fit between the scenes before and after.'
        : 'No wish given: suggest the next natural moment of the story here.'
    );
  }
  if (!audio) lines.push('Leave "heard" empty.');
  parts.push({ text: lines.filter((l) => l !== '').join('\n') });

  const res = await generateContent({
    model: STORY_MODEL,
    contents: [{ role: 'user', parts }],
    config: {
      temperature: 0.5,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          heard: { type: Type.STRING },
          action: { type: Type.STRING },
          picture: { type: Type.STRING },
          seconds: { type: Type.INTEGER },
        },
        required: ['heard', 'action', 'picture', 'seconds'],
      },
    },
  });
  let parsed: any;
  try {
    parsed = JSON.parse(res.text || '{}');
  } catch {
    throw new Error('The answer came back in an unexpected format. Try again.');
  }
  const action = String(parsed?.action || '').trim();
  const picture = String(parsed?.picture || '').trim();
  if (!action || !picture) throw new Error(audio ? 'Nothing came back. Speak a little longer and try again.' : 'Nothing came back this time. Try again.');
  return { heard: String(parsed?.heard || '').trim(), action, picture, seconds: Number(parsed?.seconds) > 7 ? 10 : 5 };
}

/**
 * Speak / "Write it with AI" on the scene screen: writes the one text of the next video scene
 * ("What happens in the scene"). Gemini gets the open story's earlier scenes, whether the scene
 * continues from the end of the last one, the start picture (when it is the user's own), the
 * current text and the wish (speech and/or typed). Returns the text in English, and what it heard.
 */
export async function writeSceneText(opts: {
  sceneNo: number;
  earlier: string[];
  /** Change a scene: the scenes after it, in order. */
  later?: string[];
  /** Change a scene: what is wrong with the version made ("What is wrong?" and own words). */
  fixes?: string[];
  /** Change a scene: the text is for a new version of a scene already made. */
  redo?: boolean;
  continues: boolean;
  khalle: boolean;
  current: string;
  startPicture?: string;
  /** Continue a story: the last frame of the scene before (a data URL); the new scene starts on it. */
  lastFrame?: string;
  wish?: string;
  audio?: { mimeType: string; data: string };
}): Promise<{ heard: string; action: string }> {
  const { sceneNo, earlier, later = [], fixes = [], redo, continues, khalle, current, startPicture, lastFrame, wish, audio } = opts;
  const parts: any[] = [];
  const lines: string[] = [
    'You help write one scene of a short film made of AI video scenes with plush toy characters. A scene is one continuous shot of 5 to 15 seconds.',
    `Write the text for Scene ${sceneNo}: what happens in the shot, 1–3 sentences, concrete movement and camera, present tense. Simple, clear words: the video model follows them literally.`,
    'Always write it in English, whatever language the wish is in.',
    khalle ? `The main character is ${KHALLE_LOOK}. Call him Khalle and describe him as a green plush rabbit, never as another animal.` : 'Khalle (the green plush rabbit) is not in this scene unless the wish says so.',
    earlier.length ? `THE SCENES BEFORE, IN ORDER:\n${earlier.map((t, i) => `Scene ${i + 1}: ${t}`).join('\n')}` : 'This is the first scene of a new story.',
    earlier.length && continues ? `This scene continues directly from the last frame of Scene ${earlier.length}.` : '',
    later.length ? `THE SCENES AFTER, IN ORDER (this scene must still lead into them):\n${later.map((t, i) => `Scene ${sceneNo + i + 1}: ${t}`).join('\n')}` : '',
    redo ? `Scene ${sceneNo} is already made; this text is for a NEW VERSION of it. Keep what the scene is about unless the wish changes it.` : '',
    fixes.length ? `WHAT WAS WRONG WITH THE VERSION MADE (write the text so it does not happen again): ${fixes.join(' ')}` : '',
    current.trim() ? `THE TEXT NOW: ${current.trim()}` : 'THE TEXT IS EMPTY NOW.',
  ];
  if (startPicture?.startsWith('data:')) {
    parts.push(dataUrlPart(await pictureOnWhite(startPicture)));
    lines.push('The picture above is the picture the scene starts on.');
  }
  if (lastFrame?.startsWith('data:')) {
    parts.push(dataUrlPart(lastFrame));
    lines.push(
      `The picture above is the LAST FRAME of Scene ${sceneNo - 1}. Scene ${sceneNo} starts exactly on it: begin from what is in it (who is there, pose, place, light, camera) and continue the action naturally from there. Do not describe a jump to another place or time unless the wish asks for it.`
    );
  }
  if (audio) {
    parts.push({ inlineData: audio });
    lines.push('The audio is the film maker telling you what they want in this scene. Follow it closely: it wins over the text now. Put a word-for-word transcript of it in "heard".');
  }
  if (wish?.trim()) lines.push(`THE FILM MAKER'S WISH (follow it closely; it wins over the text now): ${wish.trim()}`);
  if (!audio && !wish?.trim()) {
    lines.push(current.trim() ? 'No wish given: make the text now clear and concrete, keeping its meaning.' : 'No wish given: suggest the next natural moment of the story.');
  }
  if (!audio) lines.push('Leave "heard" empty.');
  parts.push({ text: lines.filter(Boolean).join('\n') });

  const res = await generateContent({
    model: STORY_MODEL,
    contents: [{ role: 'user', parts }],
    config: {
      temperature: 0.5,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: { heard: { type: Type.STRING }, action: { type: Type.STRING } },
        required: ['heard', 'action'],
      },
    },
  });
  let parsed: any;
  try {
    parsed = JSON.parse(res.text || '{}');
  } catch {
    throw new Error('The answer came back in an unexpected format. Try again.');
  }
  const action = String(parsed?.action || '').trim();
  if (!action) throw new Error(audio ? 'Nothing came back. Speak a little longer and try again.' : 'Nothing came back this time. Try again.');
  return { heard: String(parsed?.heard || '').trim(), action };
}
