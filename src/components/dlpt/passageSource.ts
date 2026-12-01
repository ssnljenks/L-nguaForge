import type {
  BriefTopic,
  DlptPassagePayload,
  DlptPoolItem,
  DlptPracticeLevel,
  DlptSkill,
  MilitaryDomain,
  TargetLanguage,
} from '../../types';
import {fetchBriefDrill, fetchBriefFeed} from '../../services/api';

export interface DlptPoolRequest {
  language: TargetLanguage;
  skill: DlptSkill;
  topic: 'all' | BriefTopic;
  workFocus: boolean;
  userDomain?: MilitaryDomain;
}

export interface DlptPoolResult {
  items: DlptPoolItem[];
  practiceFallback: boolean;
}

/** Where a DLPT set gets its passages and questions. */
export interface DlptPassageSource {
  loadPool(req: DlptPoolRequest): Promise<DlptPoolResult>;
  loadPassage(item: DlptPoolItem, targetLevel: DlptPracticeLevel, skill: DlptSkill): Promise<DlptPassagePayload>;
}

/** Passages from the Brief feed's text items, questions from the Brief drill endpoint. */
export const feedPassageSource: DlptPassageSource = {
  async loadPool(req) {
    const {items} = await fetchBriefFeed({
      language: req.language,
      mediaType: 'text',
      topic: req.topic,
      workFilter: req.workFocus,
      userDomain: req.workFocus ? req.userDomain : undefined,
    });
    const usable = items.filter((i) => i.drillable !== false);
    const real = usable.filter((i) => i.sourceKind !== 'practice');
    const chosen = real.length > 0 ? real : usable;
    return {
      practiceFallback: real.length === 0 && chosen.length > 0,
      items: chosen.map((i) => ({
        id: i.id,
        title: i.title,
        sourceName: i.sourceName,
        sourceUrl: i.sourceUrl,
        sourceKind: i.sourceKind ?? 'feed',
        language: i.language,
        dialectId: i.dialectId,
        ilrLevel: i.ilrLevel,
        topic: i.topic,
        publishedAt: i.publishedAt,
        orientationLine: i.orientationLine,
      })),
    };
  },
  async loadPassage(item, targetLevel) {
    const drill = await fetchBriefDrill(item.id);
    const text = drill.studyExcerpt ?? '';
    return {
      passage: {
        id: item.id,
        title: item.title,
        sourceName: item.sourceName,
        sourceUrl: item.sourceUrl,
        sourceKind: item.sourceKind,
        passageSource: drill.passageSource ?? (item.sourceKind === 'practice' ? 'practice' : 'rss'),
        language: item.language,
        dialectId: item.dialectId,
        ilrLevel: item.ilrLevel,
        targetLevel,
        topic: item.topic,
        orientationLine: drill.orientationLine || item.orientationLine,
        text,
        words: text.split(/\s+/).filter(Boolean).length,
      },
      questions: drill.questions,
    };
  },
};
