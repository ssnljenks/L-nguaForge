import type {IlrFunctionKey} from '../data/ilrSpeakingLevels';
import type {
  BriefDrill,
  BriefItem,
  BriefMediaType,
  ChatStruggleSuggestion,
  DebriefReport,
  DlptPassagePayload,
  DlptPoolResponse,
  DlptPracticeLevel,
  DlptSkill,
  ErrorTaxonomyKey,
  FixDrillPayload,
  FixGradeResult,
  FreeChatMessage,
  GistGradeResult,
  InterpBriefing,
  InterpEvaluation,
  MilitaryDomain,
  OpiFocusLevel,
  OpiMessage,
  OpiPhase,
  OpiProbeLevel,
  OpiTopicSource,
  OpiWorkingLevel,
  PrepEvaluation,
  PrepPromptItem,
  RedoTurnEvaluation,
  RoleplayDebriefResult,
  RoleplayRegister,
  RoleplayScenarioPublic,
  TalkCorrectionMode,
  TalkHowDoLocalsSayOption,
  TalkPickedUpItem,
  TalkWrapUpResponse,
  TargetLanguage,
  TurnAssessment,
} from '../types';
import type {IlrBaseLevel} from '../data/ilrSpeakingLevels';
import {getJson, postJson} from './http';

export interface RequestOpiTurnResponse {
  examinerText: string;
  phase: OpiPhase;
  workingLevel: OpiWorkingLevel;
  probeLevel: OpiProbeLevel;
  targetFunctionKey: IlrFunctionKey;
  lastTurnAssessment: TurnAssessment;
  nextReason: string;
}

export async function requestOpiTurn(params: {
  language: TargetLanguage;
  dialect: string;
  phase: OpiPhase;
  workingLevel: OpiWorkingLevel;
  probeLevel: OpiProbeLevel;
  focusLevel?: OpiFocusLevel;
  includeRoleplay?: boolean;
  roleplayDone?: boolean;
  topicSource?: OpiTopicSource;
  briefStory?: BriefItem | null;
  targetFunctionKey?: IlrFunctionKey;
  assessments?: TurnAssessment[];
  elapsedSeconds: number;
  durationTargetSeconds?: number;
  candidateTurnCount?: number;
  history: Pick<OpiMessage, 'role' | 'text'>[];
  userMessage?: string;
  isOpening?: boolean;
  isRepeat?: boolean;
  lastExaminerText?: string;
}): Promise<RequestOpiTurnResponse> {
  return postJson('/api/opi/turn', params);
}

export async function gradeOpiRedoTurn(params: {
  language: TargetLanguage;
  dialect: string;
  examinerPrompt: string;
  originalAnswer: string;
  redoAnswer: string;
  failedFunction: IlrFunctionKey;
}): Promise<RedoTurnEvaluation> {
  return postJson('/api/opi/redo-turn', params);
}

/** Sends a short recorded OPI / Role-play microphone clip to Gemini Transcribe on the server. */
export async function transcribeOpiSpeech(params: {
  blob: Blob;
  language: TargetLanguage;
  dialect: string;
  signal?: AbortSignal;
}): Promise<{transcript: string}> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error("You're offline. Voice transcription needs a connection — you can type your answer meanwhile.");
  }
  const query = new URLSearchParams({language: params.language, dialect: params.dialect});
  const contentType = params.blob.type?.trim() || 'audio/webm';
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 22_000);
  const onCallerAbort = () => controller.abort();
  params.signal?.addEventListener('abort', onCallerAbort, {once: true});

  try {
    const res = await fetch(`/api/opi/transcribe?${query.toString()}`, {
      method: 'POST',
      headers: {'Content-Type': contentType},
      body: params.blob,
      signal: controller.signal,
    });
    const raw = await res.text();
    let parsed: {transcript?: unknown; error?: unknown} | null = null;
    try {
      parsed = raw ? (JSON.parse(raw) as {transcript?: unknown; error?: unknown}) : null;
    } catch {
      parsed = null;
    }
    if (!res.ok) {
      const msg =
        typeof parsed?.error === 'string' && parsed.error.trim()
          ? parsed.error.trim()
          : 'Could not transcribe your voice recording right now.';
      throw new Error(msg);
    }
    return {transcript: typeof parsed?.transcript === 'string' ? parsed.transcript.trim() : ''};
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('Voice transcription timed out. Try speaking again or type your answer.');
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
    params.signal?.removeEventListener('abort', onCallerAbort);
  }
}

export async function fetchRoleplayScenario(params: {
  language: TargetLanguage;
  dialect: string;
  level: IlrBaseLevel;
}): Promise<RoleplayScenarioPublic> {
  return postJson('/api/opi/roleplay/scenario', params);
}

export interface RequestRoleplayTurnResponse {
  characterText: string;
  stage: 'opening' | 'complication' | 'negotiation' | 'closing';
  complicationIntroduced: boolean;
  resolved: boolean;
  assessment: {
    functionKey: IlrFunctionKey;
    outcome: 'sustained' | 'partial' | 'breakdown';
    evidence: string;
  };
}

export async function requestRoleplayTurn(params: {
  scenarioId: string;
  /** Sealed scenario from /scenario; the server answers 410 (code scenario_expired) when it can't open it. */
  scenarioToken?: string;
  language: TargetLanguage;
  dialect: string;
  level: IlrBaseLevel;
  situationEnglish: string;
  learnerGoal: string;
  register: RoleplayRegister;
  characterRole: string;
  candidateTurnCount: number;
  elapsedSeconds: number;
  complicationIntroduced: boolean;
  knownHiddenGoal?: string;
  knownComplication?: string;
  history: Pick<OpiMessage, 'role' | 'text'>[];
  userMessage?: string;
  isOpening?: boolean;
  isRepeat?: boolean;
  lastExaminerText?: string;
}): Promise<RequestRoleplayTurnResponse> {
  return postJson('/api/opi/roleplay/turn', params);
}

export async function gradeRoleplayDebrief(params: {
  scenarioId: string;
  scenarioToken?: string;
  language: TargetLanguage;
  dialect: string;
  level: IlrBaseLevel;
  situationEnglish: string;
  learnerGoal: string;
  register: RoleplayRegister;
  characterRole: string;
  knownHiddenGoal?: string;
  knownComplication?: string;
  messages: Pick<OpiMessage, 'role' | 'text' | 'elapsedSeconds'>[];
}): Promise<RoleplayDebriefResult> {
  return postJson('/api/opi/roleplay/debrief', params);
}

export async function evaluateRecallSentence(params: {
  language: TargetLanguage;
  targetTerm: string;
  userSentence: string;
  domain: MilitaryDomain;
}): Promise<{isNatural: boolean; feedback: string; polishedVersion: string}> {
  return postJson('/api/vocab/evaluate-sentence', params);
}

export async function runSessionDebrief(params: {
  language: TargetLanguage;
  dialect: string;
  sessionType?: 'opi' | 'prep_monologue' | 'roleplay';
  domain?: MilitaryDomain;
  assessments?: TurnAssessment[];
  messages: Pick<OpiMessage, 'role' | 'text' | 'elapsedSeconds'>[];
}): Promise<DebriefReport> {
  return postJson('/api/debrief/analyze', params);
}

export async function generatePrepPrompt(params: {
  language: TargetLanguage;
  dialect: string;
  domain: MilitaryDomain;
}): Promise<PrepPromptItem> {
  return postJson('/api/lab/prep-prompt', params);
}

export async function gradePrepMonologue(params: {
  language: TargetLanguage;
  dialect: string;
  promptTarget: string;
  transcript: string;
  durationSeconds: number;
}): Promise<PrepEvaluation> {
  return postJson('/api/lab/grade-prep', params);
}

export async function generateInterpBriefing(params: {
  language: TargetLanguage;
  dialect: string;
  domain: MilitaryDomain;
}): Promise<InterpBriefing> {
  return postJson('/api/lab/interp-briefing', params);
}

export async function gradeInterpretation(params: {
  language: TargetLanguage;
  briefingText: string;
  candidateRendition: string;
  chunkNotes: string;
  direction: 'target_to_en' | 'en_to_target';
}): Promise<InterpEvaluation> {
  return postJson('/api/lab/grade-interp', params);
}

/** Sends a recorded 90s Speaking or Briefing Translation clip to Gemini Transcribe on the server. */
export async function transcribeLabSpeech(params: {
  blob: Blob;
  language: TargetLanguage;
  dialect: string;
  spokenLanguage?: 'target' | 'en';
  signal?: AbortSignal;
}): Promise<{transcript: string}> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error("You're offline. Voice transcription needs a connection — you can type your response meanwhile.");
  }
  const query = new URLSearchParams({
    language: params.language,
    dialect: params.dialect,
    ...(params.spokenLanguage ? {spokenLanguage: params.spokenLanguage} : {}),
  });
  const contentType = params.blob.type?.trim() || 'audio/webm';
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 35_000);
  const onCallerAbort = () => controller.abort();
  params.signal?.addEventListener('abort', onCallerAbort, {once: true});

  try {
    const res = await fetch(`/api/lab/transcribe?${query.toString()}`, {
      method: 'POST',
      headers: {'Content-Type': contentType},
      body: params.blob,
      signal: controller.signal,
    });
    const raw = await res.text();
    let parsed: {transcript?: unknown; error?: unknown} | null = null;
    try {
      parsed = raw ? (JSON.parse(raw) as {transcript?: unknown; error?: unknown}) : null;
    } catch {
      parsed = null;
    }
    if (!res.ok) {
      const msg =
        typeof parsed?.error === 'string' && parsed.error.trim()
          ? parsed.error.trim()
          : 'Could not transcribe your voice recording right now.';
      throw new Error(msg);
    }
    return {transcript: typeof parsed?.transcript === 'string' ? parsed.transcript.trim() : ''};
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('Voice transcription timed out. Try a shorter clip or edit/type your text below.');
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
    params.signal?.removeEventListener('abort', onCallerAbort);
  }
}

export async function sendFreeChatTurn(params: {
  language: TargetLanguage;
  dialect: string;
  domain?: MilitaryDomain;
  tutorId?: string;
  sceneId?: string;
  workTalk?: boolean;
  slangLevel?: number;
  registerChanged?: boolean;
  previousSlangLevel?: number;
  correctionMode?: TalkCorrectionMode;
  history: Pick<FreeChatMessage, 'role' | 'text'>[];
  userMessage: string;
}): Promise<{
  replyText: string;
  recastNote?: string;
  pickedUp?: TalkPickedUpItem[];
  struggleSuggestions: ChatStruggleSuggestion[];
}> {
  return postJson('/api/chat/turn', params);
}

export async function requestHowDoLocalsSay(params: {
  language: TargetLanguage;
  dialect: string;
  tutorId?: string;
  workTalk?: boolean;
  domain?: MilitaryDomain;
  slangLevel?: number;
  englishQuery: string;
}): Promise<{
  tutorName: string;
  city: string;
  regionTag: string;
  versions: TalkHowDoLocalsSayOption[];
}> {
  return postJson('/api/talk/how-do-locals-say', params, 20000);
}

export async function requestTalkWrapUp(params: {
  language: TargetLanguage;
  dialect: string;
  tutorId?: string;
  sceneId?: string;
  workTalk?: boolean;
  domain?: MilitaryDomain;
  slangLevel?: number;
  correctionMode?: TalkCorrectionMode;
  messages: Pick<FreeChatMessage, 'role' | 'text'>[];
}): Promise<TalkWrapUpResponse> {
  return postJson('/api/talk/wrap-up', params);
}

export async function fetchBriefFeed(params: {
  language: TargetLanguage;
  mediaType: BriefMediaType;
  level?: string;
  topic?: string;
  workFilter?: boolean;
  userDomain?: MilitaryDomain;
  searchQuery?: string;
}): Promise<{items: BriefItem[]; lastRefreshedAt: string}> {
  const query = new URLSearchParams();
  query.set('language', params.language);
  query.set('mediaType', params.mediaType);
  if (params.level && params.level !== 'all') query.set('level', params.level);
  if (params.topic && params.topic !== 'all') query.set('topic', params.topic);
  if (params.workFilter) query.set('workFilter', 'true');
  if (params.userDomain) query.set('userDomain', params.userDomain);
  if (params.searchQuery) query.set('q', params.searchQuery);

  return getJson(`/api/brief/feed?${query.toString()}`, 20_000);
}

export async function fetchDlptPool(params: {
  language: TargetLanguage;
  topic: string;
  workFocus: boolean;
  userDomain?: MilitaryDomain;
  level?: DlptPracticeLevel;
  skill?: DlptSkill;
  audioPreference?: 'prefer_real' | 'real_only';
  count?: number;
}): Promise<DlptPoolResponse> {
  const query = new URLSearchParams({language: params.language});
  if (params.topic !== 'all') query.set('topic', params.topic);
  if (params.workFocus) {
    query.set('workFocus', 'true');
    if (params.userDomain) query.set('userDomain', params.userDomain);
  }
  if (params.level) query.set('level', params.level);
  if (params.skill) query.set('skill', params.skill);
  if (params.audioPreference === 'real_only') query.set('audioPreference', 'real_only');
  if (typeof params.count === 'number' && params.count > 0) query.set('count', String(params.count));
  return getJson(`/api/dlpt/pool?${query.toString()}`, 20_000);
}

/** One passage with its questions. Question writing can take a while on a slow connection. */
export async function fetchDlptPassage(params: {
  id: string;
  skill: DlptSkill;
  level: DlptPracticeLevel;
}): Promise<DlptPassagePayload> {
  return postJson('/api/dlpt/passage', params, 60_000);
}

export async function fetchBriefDrill(briefId: string): Promise<BriefDrill> {
  return postJson('/api/brief/drill', {briefId});
}

export async function gradeBriefGist(params: {briefId: string; summary: string}): Promise<GistGradeResult> {
  return postJson('/api/brief/grade-gist', params);
}

export async function generateFixDrill(params: {
  language: TargetLanguage;
  dialect: string;
  errorKey: ErrorTaxonomyKey;
}): Promise<FixDrillPayload> {
  return postJson('/api/fix/generate', params);
}

export async function gradeFixTurn(params: {
  language: TargetLanguage;
  dialect: string;
  errorKey: ErrorTaxonomyKey;
  promptTarget: string;
  userAnswer: string;
}): Promise<FixGradeResult> {
  return postJson('/api/fix/grade', params, 20000);
}
