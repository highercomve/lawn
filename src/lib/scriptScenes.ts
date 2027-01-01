// Pure helpers for scripts: lengths, word-level changes, and comparing versions.

export type Scene = {
  id: string;
  picture: string;
  sound: string;
  frameId?: string;
  seconds?: number;
};

/** Ids stay with a scene across versions; notes and changes are matched by them. */
export function newSceneId() {
  return crypto.randomUUID();
}

export function emptyScene(): Scene {
  return { id: newSceneId(), picture: "", sound: "" };
}

const WORDS_PER_SECOND = 2.5;
const SILENT_SCENE_SECONDS = 3;

/** How long a scene lasts: what was set or, failing that, the estimate. */
export function sceneSeconds(scene: Scene) {
  return scene.seconds ?? estimateSeconds(scene);
}

/** A rough running time: reading speed for what is heard, a few seconds for a silent scene. */
export function estimateSeconds(scene: Scene) {
  const words = scene.sound.split(/\s+/).filter(Boolean).length;
  if (words === 0) return scene.picture.trim() || scene.frameId ? SILENT_SCENE_SECONDS : 0;
  return Math.max(SILENT_SCENE_SECONDS, Math.round(words / WORDS_PER_SECOND));
}

/** For example "4 scenes, about 12 s". */
export function scriptSize(scenes: readonly Scene[]) {
  const count = `${scenes.length} ${scenes.length === 1 ? "scene" : "scenes"}`;
  const seconds = scenes.reduce((sum, scene) => sum + sceneSeconds(scene), 0);
  return seconds ? `${count}, ${readableLength(seconds)}` : count;
}

function readableLength(seconds: number) {
  if (seconds < 60) return `about ${seconds} s`;
  const rest = seconds % 60;
  return `about ${Math.floor(seconds / 60)} min${rest ? ` ${rest} s` : ""}`;
}

export type TextPart = { kind: "same" | "added" | "removed"; text: string };

// Comparing costs pieces × pieces (words and the gaps between them). Only the part
// between the common start and end is compared; beyond this it shows as replaced.
const MAX_COMPARED_PIECES = 1500;

/**
 * What changed between two texts. Words that changed next to each other are
 * shown as one phrase out and one phrase in, which reads better than word by word.
 */
export function diffText(before: string, after: string): TextPart[] {
  const phrases: TextPart[] = [];
  let removed = "";
  let added = "";
  const flush = () => {
    if (removed) phrases.push({ kind: "removed", text: removed });
    if (added) phrases.push({ kind: "added", text: added });
    removed = added = "";
  };
  const words = diffWords(before, after);
  words.forEach(({ kind, text }, index) => {
    const gap = kind === "same" && !text.trim() && (removed || added) && index < words.length - 1;
    if (kind === "same" && !gap) {
      flush();
      phrases.push({ kind, text });
      return;
    }
    if (kind !== "added") removed += text;
    if (kind !== "removed") added += text;
  });
  flush();
  return phrases;
}

function diffWords(before: string, after: string): TextPart[] {
  if (before === after) return after ? [{ kind: "same", text: after }] : [];
  const old: string[] = before.match(/\s+|[^\s]+/g) ?? [];
  const now: string[] = after.match(/\s+|[^\s]+/g) ?? [];
  const shorter = Math.min(old.length, now.length);
  let start = 0;
  while (start < shorter && old[start] === now[start]) start++;
  let end = 0;
  while (end < shorter - start && old[old.length - 1 - end] === now[now.length - 1 - end]) end++;
  const a = old.slice(start, old.length - end);
  const b = now.slice(start, now.length - end);
  const parts: TextPart[] = [];
  const push = (kind: TextPart["kind"], text: string) => {
    const last = parts.at(-1);
    if (last?.kind === kind) last.text += text;
    else parts.push({ kind, text });
  };
  const common = (pieces: string[]) => {
    if (pieces.length) push("same", pieces.join(""));
  };
  common(old.slice(0, start));
  if (a.length > MAX_COMPARED_PIECES || b.length > MAX_COMPARED_PIECES) {
    push("removed", a.join(""));
    push("added", b.join(""));
  } else {
    compare(a, b, push);
  }
  common(old.slice(old.length - end));
  return parts;
}

function compare(a: string[], b: string[], push: (kind: TextPart["kind"], text: string) => void) {
  // Longest common subsequence, filled from the end.
  const width = b.length + 1;
  const common = new Uint16Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      common[i * width + j] =
        a[i] === b[j]
          ? common[(i + 1) * width + j + 1] + 1
          : Math.max(common[(i + 1) * width + j], common[i * width + j + 1]);
    }
  }
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      push("same", a[i]);
      i++;
      j++;
    } else if (
      j >= b.length ||
      (i < a.length && common[(i + 1) * width + j] >= common[i * width + j + 1])
    ) {
      push("removed", a[i++]);
    } else {
      push("added", b[j++]);
    }
  }
}

export type ComparedScene = {
  scene: Scene;
  before?: Scene;
  state: "same" | "changed" | "new" | "removed";
  /** In another place among the scenes that stayed. */
  moved: boolean;
};

/** The current scenes in order, with removed ones shown where they used to be. */
export function compareScenes(before: readonly Scene[], after: readonly Scene[]): ComparedScene[] {
  const old = new Map(before.map((scene, index) => [scene.id, { scene, index }]));
  const kept = new Set(after.map(({ id }) => id));
  const inPlace = longestRun(after.flatMap(({ id }) => old.get(id)?.index ?? []));
  const compared: ComparedScene[] = after.map((scene) => {
    const previous = old.get(scene.id);
    if (!previous) return { scene, state: "new", moved: false };
    const same =
      previous.scene.picture === scene.picture &&
      previous.scene.sound === scene.sound &&
      previous.scene.frameId === scene.frameId &&
      previous.scene.seconds === scene.seconds;
    return {
      scene,
      before: previous.scene,
      state: same ? "same" : "changed",
      moved: !inPlace.has(previous.index),
    };
  });
  before.forEach((scene, index) => {
    if (kept.has(scene.id)) return;
    const previousId = before[index - 1]?.id;
    const at = compared.findIndex((item) => item.scene.id === previousId);
    compared.splice(at + 1, 0, { scene, before: scene, state: "removed", moved: false });
  });
  return compared;
}

/** The most positions that are still in their old order; the rest are what moved. */
function longestRun(positions: readonly number[]) {
  const best: number[][] = [];
  for (const [index, position] of positions.entries()) {
    const before = best.filter((_, i) => positions[i] < position);
    const longest = before.reduce<number[]>((a, b) => (b.length > a.length ? b : a), []);
    best[index] = [...longest, position];
  }
  return new Set(best.reduce<number[]>((a, b) => (b.length > a.length ? b : a), []));
}

export type Timeline = {
  scenes: { scene: Scene; start: number; end: number }[];
  duration: number;
};

/** When each scene starts and ends, played one after another. Empty ones take no time. */
export function storyboardTimeline(scenes: readonly Scene[]): Timeline {
  let duration = 0;
  const timed = scenes.map((scene) => {
    const start = duration;
    duration += sceneSeconds(scene);
    return { scene, start, end: duration };
  });
  return { scenes: timed, duration };
}

/** The scene on screen at a time; the last one that shows anything at the very end. */
export function sceneAt({ scenes }: Timeline, time: number) {
  const index = scenes.findIndex(({ end }) => time < end);
  if (index !== -1) return index;
  const shown = scenes.filter(({ start, end }) => end > start).at(-1);
  return shown ? scenes.indexOf(shown) : 0;
}

/** The nearest scene that shows anything before (-1) or after (1) one; itself when there is none. */
export function shownScene({ scenes }: Timeline, from: number, direction: -1 | 1) {
  for (let index = from + direction; index >= 0 && index < scenes.length; index += direction) {
    if (scenes[index].end > scenes[index].start) return index;
  }
  return from;
}
