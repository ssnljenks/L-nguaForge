import type {
  BriefTopic,
  DlptAudioPreference,
  DlptPassagePayload,
  DlptPoolItem,
  DlptPracticeLevel,
  DlptSkill,
  MilitaryDomain,
  TargetLanguage,
} from '../../types';
import {fetchDlptPassage, fetchDlptPool} from '../../services/api';
import {cachedPool, findCachedPassage, savePassage} from '../../utils/dlptPassageCache';

export interface DlptPoolRequest {
  language: TargetLanguage;
  skill: DlptSkill;
  level?: DlptPracticeLevel;
  count?: number;
  topic: 'all' | BriefTopic;
  workFocus: boolean;
  userDomain?: MilitaryDomain;
  audioPreference?: DlptAudioPreference;
}

export interface DlptPoolResult {
  items: DlptPoolItem[];
  practiceFallback: boolean;
  realAudioCount?: number;
  /** The server could not be reached: the pool is the passages saved on this device. */
  offline?: boolean;
}

/** Where a DLPT set gets its passages and questions. */
export interface DlptPassageSource {
  loadPool(req: DlptPoolRequest): Promise<DlptPoolResult>;
  loadPassage(item: DlptPoolItem, targetLevel: DlptPracticeLevel, skill: DlptSkill): Promise<DlptPassagePayload>;
}

/**
 * The DLPT tab's source: real broadcast/unit audio and RSS passages cut to the level with validated questions from
 * /api/dlpt, saved on the device as they are used so a set can run offline from saved passages.
 */
export const serverPassageSource: DlptPassageSource = {
  async loadPool(req) {
    try {
      const res = await fetchDlptPool({
        language: req.language,
        topic: req.topic,
        workFocus: req.workFocus,
        userDomain: req.userDomain,
        level: req.level,
        skill: req.skill,
        audioPreference: req.audioPreference,
        count: req.count,
      });
      return {
        items: res.items,
        practiceFallback: res.practiceFallback,
        realAudioCount: res.realAudioCount,
      };
    } catch (err) {
      const saved = cachedPool(req.language, req.skill).filter((i) => req.topic === 'all' || i.topic === req.topic);
      if (saved.length > 0 && req.audioPreference !== 'real_only') {
        return {items: saved, practiceFallback: false, offline: true};
      }
      throw err instanceof Error && typeof navigator !== 'undefined' && navigator.onLine === false
        ? new Error('You are offline and no passages are saved on this device yet. Connect once to save some.')
        : err;
    }
  },
  async loadPassage(item, targetLevel, skill) {
    const saved = findCachedPassage(item.id, skill, targetLevel);
    if (saved && saved.passage.targetLevel === targetLevel) return saved;
    try {
      const payload = await fetchDlptPassage({id: item.id, skill, level: targetLevel});
      savePassage(payload, skill, targetLevel);
      return payload;
    } catch (err) {
      if (saved) return saved;
      throw err;
    }
  },
};
