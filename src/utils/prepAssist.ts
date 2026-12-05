import type {PrepEvaluation, TargetLanguage} from '../types';

export type PrepPhaseId = 'point' | 'reason' | 'example' | 'pivot';

export interface PrepRoadmapPhase {
  id: PrepPhaseId;
  title: string;
  shortTitle: string;
  rangeLabel: string;
  durationSec: number;
  startSec: number;
  endSec: number;
  plainSummary: string;
}

export interface PrepStarterChip {
  id: string;
  target: string;
  gloss: string;
}

export interface PrepDevicePrefs {
  thinkTimeEnabled: boolean;
  phaseCuesEnabled: boolean;
  showStarters: boolean;
}

export const PREP_THINK_SECONDS = 15;
export const PREP_FULL_DURATION_SECONDS = 90;
export const PREP_PHASE_BOUNDARIES_SECONDS = [15, 40, 70] as const;

export const PREP_PREFS_STORAGE_KEY = 'linguaforge_prep_prefs_v1';

export const DEFAULT_PREP_DEVICE_PREFS: PrepDevicePrefs = {
  thinkTimeEnabled: false,
  phaseCuesEnabled: true,
  showStarters: true,
};

export const PREP_ROADMAP: readonly PrepRoadmapPhase[] = [
  {
    id: 'point',
    title: 'Main Point',
    shortTitle: 'Point',
    rangeLabel: '0–15s',
    durationSec: 15,
    startSec: 0,
    endSec: 15,
    plainSummary: 'State your main answer',
  },
  {
    id: 'reason',
    title: 'Reason',
    shortTitle: 'Reason',
    rangeLabel: '15–40s',
    durationSec: 25,
    startSec: 15,
    endSec: 40,
    plainSummary: 'Explain why it matters',
  },
  {
    id: 'example',
    title: 'Example',
    shortTitle: 'Example',
    rangeLabel: '40–70s',
    durationSec: 30,
    startSec: 40,
    endSec: 70,
    plainSummary: 'Give one concrete example',
  },
  {
    id: 'pivot',
    title: 'Closing / Pivot',
    shortTitle: 'Pivot',
    rangeLabel: '70–90s',
    durationSec: 20,
    startSec: 70,
    endSec: 90,
    plainSummary: 'Wrap up & look ahead',
  },
] as const;

export function getPrepRoadmapPhase(phaseId: PrepPhaseId): PrepRoadmapPhase {
  return PREP_ROADMAP.find((p) => p.id === phaseId) ?? PREP_ROADMAP[0];
}

export const PREP_STARTERS_BY_LANGUAGE: Record<TargetLanguage, Record<PrepPhaseId, readonly PrepStarterChip[]>> = {
  es: {
    point: [
      {id: 'es-p1', target: 'En mi opinión…', gloss: 'In my view'},
      {id: 'es-p2', target: 'El punto principal es que…', gloss: 'The main point is'},
      {id: 'es-p3', target: 'Desde mi perspectiva…', gloss: 'From my perspective'},
    ],
    reason: [
      {id: 'es-r1', target: 'Esto importa porque…', gloss: 'This matters because'},
      {id: 'es-r2', target: 'La razón principal es que…', gloss: 'The main reason is'},
      {id: 'es-r3', target: 'Además, conviene señalar que…', gloss: 'Also, worth noting'},
    ],
    example: [
      {id: 'es-e1', target: 'Por ejemplo, en…', gloss: 'For example, in'},
      {id: 'es-e2', target: 'Un caso concreto es…', gloss: 'A concrete case is'},
      {id: 'es-e3', target: 'Lo vemos claramente cuando…', gloss: 'We see this when'},
    ],
    pivot: [
      {id: 'es-v1', target: 'Aunque existen retos…', gloss: 'Although challenges exist'},
      {id: 'es-v2', target: 'Para concluir…', gloss: 'To wrap up'},
      {id: 'es-v3', target: 'En resumen, lo clave será…', gloss: 'In short, the key is'},
    ],
  },
  pt: {
    point: [
      {id: 'pt-p1', target: 'Na minha opinião…', gloss: 'In my view'},
      {id: 'pt-p2', target: 'O ponto principal é que…', gloss: 'The main point is'},
      {id: 'pt-p3', target: 'Da minha perspectiva…', gloss: 'From my perspective'},
    ],
    reason: [
      {id: 'pt-r1', target: 'Isso importa porque…', gloss: 'This matters because'},
      {id: 'pt-r2', target: 'A razão principal é que…', gloss: 'The main reason is'},
      {id: 'pt-r3', target: 'Além disso, vale destacar que…', gloss: 'Also, worth noting'},
    ],
    example: [
      {id: 'pt-e1', target: 'Por exemplo, em…', gloss: 'For example, in'},
      {id: 'pt-e2', target: 'Um caso concreto é…', gloss: 'A concrete case is'},
      {id: 'pt-e3', target: 'Vemos isso claramente quando…', gloss: 'We see this when'},
    ],
    pivot: [
      {id: 'pt-v1', target: 'Embora existam desafios…', gloss: 'Although challenges exist'},
      {id: 'pt-v2', target: 'Para concluir…', gloss: 'To wrap up'},
      {id: 'pt-v3', target: 'Em resumo, o essencial será…', gloss: 'In short, the key is'},
    ],
  },
};

export function sanitizePrepDevicePrefs(raw: unknown): PrepDevicePrefs | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  return {
    thinkTimeEnabled:
      typeof obj.thinkTimeEnabled === 'boolean' ? obj.thinkTimeEnabled : DEFAULT_PREP_DEVICE_PREFS.thinkTimeEnabled,
    phaseCuesEnabled:
      typeof obj.phaseCuesEnabled === 'boolean' ? obj.phaseCuesEnabled : DEFAULT_PREP_DEVICE_PREFS.phaseCuesEnabled,
    showStarters: typeof obj.showStarters === 'boolean' ? obj.showStarters : DEFAULT_PREP_DEVICE_PREFS.showStarters,
  };
}

const STRONG_WEAKNESS_REGEX =
  /\b(missing|absent|omitted|did not|didn't|no clear|lacked|lacks|cut off|abrupt|skipped|not present|no closing|no pivot|no example|no concrete)\b/i;
const MILD_WEAKNESS_REGEX =
  /\b(weak|brief|rushed|short|could|add |stronger|more specific|expand|develop|deeper|needs|vague|general|limited)\b/i;
const POSITIVE_REGEX = /\b(clear|strong|solid|well-structured|effective|good|specific|concrete|decisive)\b/i;

/**
 * Picks the highest-leverage PREP phase to practice next from the model's phase feedback.
 * Defaults to 'pivot' (Closing / Pivot, 20s) on ties because closings are the most common cutoff point.
 */
export function detectWeakestPrepPhase(evaluation: PrepEvaluation): PrepPhaseId {
  const priorityOrder: PrepPhaseId[] = ['pivot', 'example', 'reason', 'point'];
  let bestPhase: PrepPhaseId = 'pivot';
  let bestScore = -1;

  for (const phaseId of priorityOrder) {
    const text = (evaluation.phaseFeedback[phaseId] ?? '').trim();
    let weaknessScore = 0;
    if (!text) {
      weaknessScore = 5;
    } else {
      if (STRONG_WEAKNESS_REGEX.test(text)) weaknessScore += 4;
      if (MILD_WEAKNESS_REGEX.test(text)) weaknessScore += 2;
      if (POSITIVE_REGEX.test(text) && !STRONG_WEAKNESS_REGEX.test(text)) weaknessScore -= 1;
    }
    if (weaknessScore > bestScore) {
      bestScore = weaknessScore;
      bestPhase = phaseId;
    }
  }

  return bestPhase;
}

/**
 * Combines a short focused-phase retry (e.g. a 20s Closing/Pivot redo) with the learner's base answer
 * so they can re-grade the full response without redoing the entire 90 seconds.
 */
export function mergeFocusedRetryIntoTranscript(
  baseTranscript: string,
  retrySegment: string,
  phaseId: PrepPhaseId
): string {
  const base = baseTranscript.trim();
  const retry = retrySegment.trim();
  if (!retry) return base;
  if (!base) return retry;
  if (phaseId === 'point') {
    return `${retry} ${base}`;
  }
  return `${base} ${retry}`;
}

// ---------------------------------------------------------------------------
// Gentle Web Audio Chime & Optional Phone Vibration for Phase Transitions
// ---------------------------------------------------------------------------

let cueAudioCtx: AudioContext | null = null;

function getCueAudioContextCtor(): (new () => AudioContext) | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    AudioContext?: new () => AudioContext;
    webkitAudioContext?: new () => AudioContext;
  };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

/**
 * Unlocks/resumes a lightweight AudioContext inside the user's Start tap so mobile browsers
 * allow gentle chimes at the 15s, 40s, and 70s phase marks.
 */
export function unlockPrepCueAudio(): void {
  const Ctx = getCueAudioContextCtor();
  if (!Ctx) return;
  try {
    if (!cueAudioCtx || cueAudioCtx.state === 'closed') {
      cueAudioCtx = new Ctx();
    }
    if (cueAudioCtx.state === 'suspended') {
      void cueAudioCtx.resume().catch(() => undefined);
    }
  } catch {
    // Ignore audio context init failures in headless/restricted browsers
  }
}

export type PrepCueKind = 'start' | 'phase' | 'finish';

function playSoftBellNote(ctx: AudioContext, freqHz: number, startOffsetSec: number, durationSec: number): void {
  const now = ctx.currentTime + startOffsetSec;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(freqHz, now);

  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(0.07, now + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + durationSec + 0.02);
}

/**
 * Plays a gentle soft-bell tone and optional subtle haptic pulse at phase transitions so the learner
 * can keep speaking naturally without staring at the timer bar.
 */
export function triggerPrepPhaseCue(kind: PrepCueKind): void {
  // Subtle phone buzz (Android Chrome / supported mobile browsers)
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      if (kind === 'finish') {
        navigator.vibrate([40, 60, 40]);
      } else if (kind === 'start') {
        navigator.vibrate([30]);
      } else {
        navigator.vibrate([35]);
      }
    }
  } catch {
    // Vibration not supported or blocked
  }

  // Gentle synthesized sine chime (zero audio asset download, low volume)
  try {
    if (!cueAudioCtx || cueAudioCtx.state === 'closed') {
      const Ctx = getCueAudioContextCtor();
      if (!Ctx) return;
      cueAudioCtx = new Ctx();
    }
    if (cueAudioCtx.state === 'suspended') {
      void cueAudioCtx.resume().catch(() => undefined);
    }
    if (kind === 'start') {
      playSoftBellNote(cueAudioCtx, 587.33, 0, 0.18); // D5
    } else if (kind === 'phase') {
      playSoftBellNote(cueAudioCtx, 523.25, 0, 0.2); // C5 gentle pulse
    } else {
      playSoftBellNote(cueAudioCtx, 523.25, 0, 0.16); // C5 -> E5 soft wrap-up
      playSoftBellNote(cueAudioCtx, 659.25, 0.14, 0.24);
    }
  } catch {
    // Ignore audio synthesis failures in restricted environments
  }
}
