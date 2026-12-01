import type {Router} from 'express';
import {isBriefTopic} from '../../src/utils/briefLogic.ts';
import {isDlptPracticeLevel} from '../../src/utils/dlptSetup.ts';
import {isMilitaryDomain} from '../../src/utils/ilrLogic.ts';
import type {BriefTopic, DlptPoolResponse, DlptSkill, MilitaryDomain} from '../../src/types.ts';
import {type BriefService, globalBriefService} from '../briefService.ts';
import {DlptService} from '../dlptService.ts';
import {handleAsync, UserFacingError} from '../errors.ts';
import {sanitizeString, validateLanguage} from '../validation.ts';
import type {RouteDeps} from './types.ts';

/**
 * DLPT tab. Passages are real RSS text (or the opening of the linked article, fetched on demand where the publisher
 * allows it), never rewritten; Gemini writes only the questions. No grounded search is used here.
 */
export function registerDlptRoutes(router: Router, deps: RouteDeps, briefs: BriefService = globalBriefService): void {
  const dlpt = new DlptService(briefs);

  router.get(
    '/dlpt/pool',
    handleAsync(async (req, res) => {
      const language = validateLanguage(req.query.language);
      const topicParam = sanitizeString(req.query.topic, 20);
      const topic: BriefTopic | 'all' = isBriefTopic(topicParam) ? topicParam : 'all';
      const workFilter = req.query.workFocus === 'true';
      const domainParam = sanitizeString(req.query.userDomain, 40);
      const userDomain: MilitaryDomain | undefined =
        workFilter && isMilitaryDomain(domainParam) ? domainParam : undefined;
      const levelParam = sanitizeString(req.query.level, 8);
      const level = isDlptPracticeLevel(levelParam) ? levelParam : undefined;
      const skillParam = sanitizeString(req.query.skill, 16);
      const skill: DlptSkill | undefined =
        skillParam === 'listening' ? 'listening' : skillParam === 'reading' ? 'reading' : undefined;
      const rawCount = Number(req.query.count);
      const targetCount = Number.isInteger(rawCount) && rawCount > 0 ? Math.min(rawCount, 40) : undefined;
      const {items, practiceFallback} = await dlpt.preparePool({
        language,
        topic,
        workFilter,
        userDomain,
        level,
        skill,
        targetCount,
      });
      const body: DlptPoolResponse = {
        items: items.map((item) => briefs.toDlptPoolItem(item)),
        lastRefreshedAt: briefs.getLastRefreshedAt(),
        practiceFallback,
      };
      res.json(body);
    })
  );

  router.post(
    '/dlpt/passage',
    handleAsync(async (req, res) => {
      const id = sanitizeString(req.body?.id, 100);
      if (!id) throw new UserFacingError(400, 'Missing passage id.');
      const skill: DlptSkill = req.body?.skill === 'listening' ? 'listening' : 'reading';
      const level = req.body?.level;
      if (!isDlptPracticeLevel(level)) throw new UserFacingError(400, 'Level must be 1, 1+, 2, 2+ or 3.');
      const item = briefs.getItemById(id);
      if (!item || item.mediaType !== 'text') {
        throw new UserFacingError(404, 'That passage is no longer available. Another passage will be used.');
      }
      res.json(await dlpt.buildPassage(item, skill, level, deps.generate));
    })
  );
}
