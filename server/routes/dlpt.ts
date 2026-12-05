import type {Router} from 'express';
import {isBriefTopic} from '../../src/utils/briefLogic.ts';
import {isDlptPracticeLevel} from '../../src/utils/dlptSetup.ts';
import {isMilitaryDomain} from '../../src/utils/ilrLogic.ts';
import type {BriefTopic, DlptAudioPreference, DlptPoolResponse, DlptSkill, MilitaryDomain} from '../../src/types.ts';
import {parseByteRangeHeader} from '../audioFetch.ts';
import {type BriefService, globalBriefService} from '../briefService.ts';
import {DlptService} from '../dlptService.ts';
import {handleAsync, UserFacingError} from '../errors.ts';
import {sanitizeString, validateLanguage} from '../validation.ts';
import type {RouteDeps} from './types.ts';

/**
 * DLPT tab. Reading passages are real RSS text, shared unit-bank texts, or publisher-allowed article openings.
 * Listening passages come first from the reviewed real-audio library (clips, transcripts and questions approved
 * offline; no Gemini call while a learner waits), then other prepared recordings, and only then fall back to
 * real-article text read aloud, clearly labelled.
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
      const prefParam = sanitizeString(req.query.audioPreference, 20);
      const audioPreference: DlptAudioPreference = prefParam === 'real_only' ? 'real_only' : 'prefer_real';
      const rawCount = Number(req.query.count);
      const targetCount = Number.isInteger(rawCount) && rawCount > 0 ? Math.min(rawCount, 40) : undefined;
      const {items, practiceFallback, realAudioCount} = await dlpt.preparePool({
        language,
        topic,
        workFilter,
        userDomain,
        level,
        skill,
        audioPreference,
        targetCount,
      });
      const body: DlptPoolResponse = {
        items: items.map((item) => briefs.toDlptPoolItem(item)),
        lastRefreshedAt: briefs.getLastRefreshedAt(),
        practiceFallback,
        realAudioCount,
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
      const item = briefs.getDlptItem(id);
      const allowed =
        Boolean(item) && (item!.mediaType === 'text' || (skill === 'listening' && briefs.isRealAudioCandidate(item)));
      if (!allowed || !item) {
        throw new UserFacingError(404, 'That passage is no longer available. Another passage will be used.');
      }
      res.json(await dlpt.buildPassage(item, skill, level, deps.generate));
    })
  );

  const serveDlptAudio = handleAsync(async (req, res) => {
    const id = sanitizeString(req.params.id, 100);
    if (!id) throw new UserFacingError(400, 'Missing audio passage id.');
    const item = briefs.getDlptItem(id);
    if (!item || !briefs.isRealAudioCandidate(item)) {
      throw new UserFacingError(404, 'Audio recording not found.');
    }

    let slice;
    try {
      slice = await briefs.resolveAudioSlice(item);
    } catch {
      throw new UserFacingError(502, 'The broadcast recording could not be loaded right now.');
    }
    const total = slice.buffer.length;
    const range = parseByteRangeHeader(req.headers.range, total);

    res.setHeader('Content-Type', slice.mimeType);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=3600');

    if (range === 'invalid') {
      res.setHeader('Content-Range', `bytes */${total}`);
      res.status(416).end();
      return;
    }

    if (range) {
      const chunkLength = range.end - range.start + 1;
      res.status(206);
      res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${total}`);
      res.setHeader('Content-Length', String(chunkLength));
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      res.end(slice.buffer.subarray(range.start, range.end + 1));
      return;
    }

    res.status(200);
    res.setHeader('Content-Length', String(total));
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    res.end(slice.buffer);
  });

  router.head('/dlpt/audio/:id', serveDlptAudio);
  router.get('/dlpt/audio/:id', serveDlptAudio);
}
