# DLPT practice tab (replaces the Brief tab)

> **History.** This is the design record from when the DLPT tab replaced the Brief tab. Names here are as they were
> then: "Test prep" is now **OPI prep**, and the Brief tab no longer exists. For the app as it is now, see README.md
> and TESTING.md.

Branch `feat/dlpt-tab`. One commit per phase. This file records the audit, the decisions, the limits, what could not
be verified, and what Steven needs to do.

**Status:** all eight phases done. Typecheck, lint, format, 398 unit tests, the eval harness tests and the full
Chromium e2e suite (phone and desktop) pass locally. WebKit could not run in this container (see "Not verified"); CI
runs it on the pull request. Ready to merge once CI is green on WebKit.

---

## Phase 1: audit (no code changes)

### What the Brief tab does today

| Piece                         | What it does                                                                                                                                                                                       | Data it uses                                                                                                 |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `BriefModule` (the tab)       | A news feed: Listening/Reading toggle, search box, level and topic chips, optional Work chip, "Refresh", a list of story cards, a footer about publishers.                                         | `GET /api/brief/feed` (server memory cache of RSS items + 13 built-in practice stories).                     |
| "Live headlines" button       | Gemini with Google Search grounding summarizes recent headlines from the target country; shown as returned with Google's Search Suggestions and source links.                                      | `POST /api/brief/search-headlines` (grounded search, billed per search, per-IP and global daily caps).       |
| `BriefFeedCard`               | Headline, orientation line, summary, source link, length, then buttons: DLPT drill, Gist (audio only), Study, Brief it back.                                                                       | Feed item metadata.                                                                                          |
| `BriefDrillModal` + `drill/*` | DLPT drill: Practice or Test, 1 to 3 passages. ES = adaptive (no back, Next hidden until answered); PT = fixed order, flag, end-of-session review. Single audio play of the publisher's enclosure. | `POST /api/brief/drill` (one `gemini-3.8-flash` call per passage); results to `linguaforge_dlpt_results_v1`. |
| `BriefGistModal` + `gist/*`   | Listen once, write a 3-sentence English gist in 60 s, graded for additions, omissions, distortions.                                                                                                | `POST /api/brief/grade-gist` (needs a transcript; only the e2e fixture broadcasts have one).                 |
| `BriefStudySheet`             | Short excerpt with tap-to-look-up words and 2 to 4 key terms to save.                                                                                                                              | `GET /api/brief/study-excerpt`.                                                                              |
| `SearchSuggestions`           | Sandboxed iframe for Google's Search Suggestions chip.                                                                                                                                             | Grounded search response.                                                                                    |
| `AudioWaveform`               | Not imported anywhere (dead code).                                                                                                                                                                 | –                                                                                                            |
| Server: `BriefService`        | Fetches 8 RSS feeds every 3 h (3 newest items each), one `gemini-3.1-flash-lite` call per new item for level, topic, orientation line, summary, vocabulary. On-demand article fetch (robots.txt).  | `server/sources.json`; all `allowArticleFetch` are `false`.                                                  |
| `dlptRules.ts`                | Rule profiles (ES DLPT5-CA, PT Lower-Range), adaptive routing, fixed order, unanswered summary, ILR practice estimate per skill.                                                                   | Used by the drill modal, Today's profile and plan.                                                           |

Shared with other tabs (must keep working unchanged): **Today** opens `BriefDrillModal` and `BriefGistModal` from its
daily plan and reads `GET /api/brief/feed`, `dlptResults` (profile, plan) and `errorEvents` (Recurring patterns).
`App.tsx` passes the tab `onSaveDlptResult`, `onAppendErrorEvents`, `onRecordErrorLog`, `onSaveVocab`, `onLogHistory`,
`onBriefItBack`.

### Problems found in the current tab

1. **It reads like a news app**: feed, search box, refresh, headline cards, live headlines. The DLPT drill is one button
   among four on each card.
2. **Listening has almost nothing to test.** Feed audio items have no transcript, so they are `drillable: false`. In
   production the listening drill only works on e2e fixtures. Every built-in practice story is reading-only.
3. **Real feed snippets are short.** All `allowArticleFetch` flags are `false`, so most RSS items are 1 or 2 sentences
   and can't be drilled ("too short for a drill").
4. **Rules that don't match the guides** (see the next section): PT listening allows 3 questions (guide: up to 2);
   audio plays once (PT guide: always twice); levels stop at 2 (Lower-Range covers 0+ to 3, samples at 1, 2, 2+, 3).
5. **The ILR estimate counts Practice mode**, where feedback is instant, so it reads high.
6. **Grounded search in a DLPT tab.** It is billed per search and its output may not be reused, so it can't feed drills.

### Keep, move, delete

| Item                                                                                    | Decision                                                                                                                              |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| RSS ingest, level/topic analysis, on-demand article fetch, robots.txt                   | **Keep** (server). Extend the level scale to 1, 1+ and add a passage-plus-questions endpoint for the tab.                             |
| Question generator and `validateDlptQuestions`                                          | **Keep and harden** (Phase 6): stricter checks plus a second-model answer check.                                                      |
| Trap types, `DlptTrapCard`-style explanations, rule profiles                            | **Keep**; profiles corrected to the guides.                                                                                           |
| Practice passages ("not real news")                                                     | **Keep, offline fallback only**: used when no real RSS passage is available.                                                          |
| Work focus chip                                                                         | **Keep**: shown only when Work focus is on in Settings, never selected by default.                                                    |
| "Brief it back" (story into an OPI)                                                     | **Keep as a small link on the results screen** (it uses the existing App hook; Today keeps its own).                                  |
| `BriefDrillModal`, `BriefGistModal`, `/brief/drill`, `/brief/grade-gist`, `/brief/feed` | **Keep unchanged for Today**; no longer opened from this tab.                                                                         |
| News feed UI, search, refresh, story cards, footer                                      | **Delete** from the tab (`BriefModule`, `BriefFeedCard`).                                                                             |
| Live headlines (grounded search) UI                                                     | **Delete** from the tab (`SearchSuggestions`, client call). The server route is left in place (focus rule); see "Problems elsewhere". |
| Study sheet                                                                             | **Delete** (`BriefStudySheet`); the results screen has tap-to-look-up on the passage.                                                 |
| Gist drill                                                                              | **Remove from the tab** (not DLPT format). Today still offers it.                                                                     |
| `AudioWaveform`                                                                         | **Delete** (unused).                                                                                                                  |

### The two DLPT familiarization guides (re-read 1 Dec 2026)

Read from DLIFLC: _DLPT5-CA Spanish Familiarization Guide_ (reading and listening, file dated 13 Jan 2021) and
_DLPT5 Portuguese Familiarization Guide_ (Lower-Range, November 2024). Text and screenshots both checked.

| Rule                   | Spanish DLPT5-CA                                                                                                         | Portuguese DLPT5 Lower-Range                                                                                     |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| Format                 | Computer adaptive. Starts with a medium-difficulty passage; next passage's level depends on your answers.                | Fixed form.                                                                                                      |
| Levels scored          | 0, 0+, 1, 1+, 2, 2+, 3, 3+, 4                                                                                            | 0+ through 3 (0, 0+, 1, 1+, 2, 2+, 3)                                                                            |
| Time                   | 3 h reading, 3 h listening. No prompted break; a 15-min break can be requested at the 90-min mark.                       | 3 h reading, 3 h listening. A 15-min break about halfway (at 90 min), not counted.                               |
| Length                 | Reading: at least 35 questions. Listening: at least 30.                                                                  | About 60 questions each; reading about 36 passages, listening about 37.                                          |
| Questions per passage  | Reading up to **5**; listening up to **3**. Four choices each, one correct.                                              | Reading up to **4**; listening up to **2**. Four choices each, one correct.                                      |
| Passage length         | Reading up to about 500 words; listening up to about 2.5 min.                                                            | Reading up to about 400 words; listening up to about 2 min.                                                      |
| Orientation            | A short English statement before each passage gives its context.                                                         | Same.                                                                                                            |
| Questions              | English, a complete question or an incomplete statement; stated or implied content; occasionally specific words.         | Same.                                                                                                            |
| Listening plays        | **"Some passages will be played once and some will be played twice."** A short tone before the second play.              | **"All passages will be played twice."** A short tone before the second play. Audio never plays again in review. |
| Answering during audio | Allowed. Next appears only after the audio finishes.                                                                     | Same.                                                                                                            |
| Navigation             | No skipping, no going back, no review or changing answers at the end. Next appears only when every question is answered. | Reading: Back and Next. Listening: no going back until the end. A "mark this passage" checkbox on every passage. |
| End review             | None (a comments screen only).                                                                                           | Review screen: jump to any passage, answer blanks, change answers; flagged passages marked X, blanks "BLANK".    |
| Guessing               | Score = number correct; "answer all questions to the best of your ability".                                              | "There is no penalty for guessing."                                                                              |
| Other                  | Note-taking space "might be available for a few selected passages". No dictionaries.                                     | No dictionaries. No transcripts in the real listening test. EP and BP listening samples.                         |

**Where the guides differ from the brief for this work**

1. **Spanish audio plays.** The brief says listening plays exactly twice in both languages. The Spanish CA guide says
   some passages play once and some twice. As asked, Test-like mode plays every passage twice in both languages, and
   the rules note says the real Spanish test may play some passages only once.
   **Re-checked (follow-up):** the only statement is on the listening instructions screen (guide p. 18): "Some
   passages will be played once and some will be played twice. When a passage is played twice, there will be a short
   tone signal just before the passage is played the second time." No level, passage type or other rule says which.
   The text, the screen-layout and test-sequence screens and the sample listening passages (ILR 1 to 4) were all
   checked. So the "only the very easy passages (about 1 and 1+) play once" idea is not confirmed by the guide, and
   every Spanish passage still plays twice; the note now says the guide doesn't say which.
2. **Portuguese Back during the test.** Besides flag and review, Lower-Range _reading_ also has a Back button during
   the test. Lower-Range _listening_ does not ("You will not be able to go back to previous passages until the end of
   the test"). The tab follows the guide: Back in PT reading, review-only for PT listening.
3. **Next waits for the audio** in both languages. The brief doesn't mention this; the tab follows the guides.
4. **PT listening is 2 questions per passage, not 3.** The shared rule profile said 3; corrected (Today's drill uses
   the same profile, so it gets the fix too).

### Tab name and position

Recommendation: **name it "DLPT" and keep it next to Test prep**, in Brief's place: Today, Talk, Test prep, DLPT, Vocab.
Test prep is all speaking (OPI, role-play, Debrief, PREP and interpretation lab); folding listening and reading tests
into it would bury the tab people open most before a DLPT. The internal tab id stays `brief` so saved settings, the
"seen tabs" list and the last-open tab carry over without a storage migration. (Renaming "Test prep" to "OPI" would make
the pair clearer; that is outside this work, so it's listed as a suggestion, not done.)

---

## Decisions (phases 2 to 8)

### Phase 2: start screen

- Order: **Skill → ILR level (1, 1+, 2, 2+, 3) → Length → Mode**, then **Options** (topic, timer, Work focus). Choices
  are native radio groups (keyboard and screen-reader friendly) and are remembered in `linguaforge_dlpt_setup_v1`.
- Lengths: **Short** = 3 passages, **Mini test** = 8 passages, **Full length** = enough passages to reach the real
  test's question count (ES reading 35, listening 30; PT about 60 each), with the 3-hour clock if the timer is on.
- **Work focus**: the button appears only when Work focus is on in Settings, is never selected by default, and is
  ignored if Settings turns Work focus off later.
- The tab's label is **DLPT**; its internal id stays `brief` (no storage migration). Its intro and walkthrough card
  were rewritten. The news feed, search, Refresh, live headlines, study sheet and the unused waveform are gone.

### Phase 3: modes and rules (`src/utils/dlptTabRules.ts`, `src/utils/dlptSession.ts`)

|                 | Practice (both languages)                                                                                         | Test-like Spanish (DLPT5-CA)                                                     | Test-like Portuguese (Lower-Range)                                                                       |
| --------------- | ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Feedback        | After each question: verdict, why the key is right, why your pick is a trap, quote from the passage (highlighted) | At the end                                                                       | At the end                                                                                               |
| Listening plays | Unlimited                                                                                                         | **Exactly 2**, tone before the 2nd, then locked                                  | **Exactly 2**, tone before the 2nd, then locked; not again in review                                     |
| Next            | Any time                                                                                                          | Only after the audio ends **and** every question is answered                     | Only after the audio ends (listening); any time (reading)                                                |
| Back            | Yes                                                                                                               | No                                                                               | Reading: yes. Listening: only from the review                                                            |
| Skip / blanks   | Yes                                                                                                               | No                                                                               | Yes, with "Mark this passage for later"                                                                  |
| End review      | No                                                                                                                | No                                                                               | Yes: jump to any passage, answer blanks, change answers; Submit warns about blanks (no guessing penalty) |
| Passage order   | Fixed, closest to the level                                                                                       | **Adaptive**: starts at your level, steps up after ≥ 2/3 correct, down under 1/2 | Fixed, easiest first                                                                                     |

- The rules note (start screen, and the ⓘ button during a set) says which rules apply, and for Spanish listening that
  the real test plays some passages only once.
- Questions per passage follow the guides' caps (ES reading 5, listening 3; PT reading 4, listening 2) and grow with
  the level (1 at level 1 up to the cap at 3).
- Timer (optional): the set's share of the 3-hour limit. Test-like ends at zero; Practice says time is up and goes on.
- Quitting a set (X) saves nothing.

### Phase 4: passages (`/api/dlpt/pool`, `/api/dlpt/passage`, `server/dlptService.ts`)

- The pool is **real RSS text items** for the language (topic and Work focus filters as before). The labelled practice
  passages are served **only when no real item exists** (feeds unreachable or not fetched yet), and the set says so.
- A passage is the **verbatim opening** of the publisher's RSS text, cut at a sentence end near the level's target
  length (reading ~60 words at 1 to ~350 at 3; listening ~45 to ~230), never above the guides' maxima (500/400 words,
  2.5/2 min). Nothing is reworded. Each passage shows **Source: {publisher}** with the link, and says whether it is the
  feed text or the article's opening.
- When the snippet is under 150 words and the source has `allowArticleFetch: true`, the article's opening paragraphs
  are fetched on demand (robots.txt and robots meta obeyed, 2 MB cap, kept in memory 1 hour, never stored), else the
  snippet is used. **All sources still have `allowArticleFetch: false`** (see "What Steven needs to do").
- Level fit: feed analysis now rates items 1, 1+, 2, 2+, 3 or 3+ (was 2 to 3+); a set picks the items closest to the
  chosen level, and each passage is cut and questioned for the level it is served at.
- Caching: the server keeps each passage with its questions for 6 hours (one Gemini call per passage and level for
  everyone). The phone saves the passages it used (excerpt, source, link, questions; 7 days, 30 max, cleared by Reset
  all data); offline, a set runs from them.

### Phase 5: listening

- The audio is the passage text read by **gemini-3.8-flash-lite-tts** through the existing `/api/tts/speak` (server
  circuit breaker and client back-off unchanged; 24-hour server cache), split at sentence ends into chunks under the
  1,200-character limit and fetched before playing. Any chunk the natural voice can't deliver is read by the device
  voice. If the phone blocks or interrupts audio, a "Tap to continue" button resumes; a play counts only at its end.
- **Real recordings first (pilot, Dec 2026).** Listening now serves approved clips from the reviewed audio library
  (`server/audio-library/`) before anything else: real speakers, with a human-checked transcript as the passage and
  questions approved with the clip. A clip is offered only at levels it has approved questions for. It is labelled
  **"Real recording"** and shows source, license, link and the license's attribution line; no Gemini call is made
  while the learner waits. See `FEAT-DLPT-AUDIO-PILOT.md`.
- Every other listening passage is a **labelled fallback**: "Fallback: Audio generated from a real article (no real
  recording)" (practice passages: "from the practice text"), and the player says which voice was heard. Text appears
  only after answering (Practice) or in the results.
- The dead RNE and RTP feeds were removed (Dec 2026), and real audio is never transcribed while a learner waits.

### Phase 6: questions (`server/dlptService.ts`, `server/dlptQuality.ts`)

- English, four choices, one key; types: main idea, detail, inference, vocabulary in context, and the author's or
  speaker's tone or purpose (stored as `speaker_attitude`, shown as "Tone or purpose"). Types fit the level: no
  inference at 1, tone or purpose from 2. The model is asked for 2 more than needed; the set keeps the most varied.
- Every item must pass, on the server: (1) schema and grounding (`validateDlptQuestions`: 4 distinct choices, a valid
  key, a trap tag on each wrong choice, justifications, a source quote that is really in the passage); (2) quality
  (`qualityProblem`: no "all/none/both of the above", the key doesn't stand out by length, no near-duplicate choices,
  English stem, vocabulary items quote a word that is in the passage, type fits the level, no duplicate questions);
  (3) an **answer check** by a second model (`gemini-3.1-flash-lite`) that sees only the passage and must pick the key
  and find no other choice defensible. Failing items are discarded; a passage with none left is replaced by another.
- If the answer check itself is down, items that passed (1) and (2) are kept and `dlpt_verify_unavailable` is logged.
- Vocabulary sent to Vocab must occur in the passage. Explanations are in English.
- Logs carry counts only (`dlpt_questions`: asked, returned, passed checks, kept), never text.

### Phase 7: results and progress

- Score; accuracy by question type; a **practice-estimate ILR level for listening and reading separately**; recent sets
  per skill as bars (Test-like vs Practice) with the trend over the last three sets; a passage-by-passage review with
  the text, answers, explanations and tap-to-look-up words.
- The estimate rests on **Test-like sets when there are any**; Practice-only estimates say "likely high". The same
  rule now applies to Today's profile (it reads the same results).
- **Missed words → Vocab** in one tap (words from missed or blank questions, with the passage sentence).
- **Errors → error log and Patterns**: one error event per trap fallen for (source DLPT, keyed by trap type, so they
  rank in Today › Recurring errors) and one error-log entry per miss.
- **Sample data never counts**: estimates and history skip `sample-` records; a quit set saves nothing.
- Results record `origin: 'dlpt_tab'`, the chosen level, length and whether the timer ended the set.

### Phase 8: quality

- Phone-first layout (390 px), 44–56 px targets, native radios and checkboxes, labelled regions, focus moved to each
  new passage, live status for audio; axe (WCAG 2.1 AA, serious and critical) passes on the start screen, Practice
  feedback, Test-like listening, the review and the results.
- Empty, loading, error, offline and "passage replaced" states all have a message and an action.
- Tests: unit tests for setup, rules, session, passages, cache, scoring, quality and the routes; e2e (GEMINI_FAKE=1) in
  `e2e/tests/07-dlpt.spec.ts` for both modes, both skills and both languages, plus outage and offline; eval
  `dlpt_tab` (`bun run eval --only dlpt_tab`) scores the tab's questions with independent judges at every level.
- `TESTING.md` has a DLPT phone checklist (D-1 to D-17).

---

## Limits

- **Few real passages until article fetching is allowed.** Most RSS items are one or two sentences, so with every
  `allowArticleFetch` off, real passages are short: fine for levels 1 and 1+, often too short for 2+ and 3, where they
  are skipped or replaced. Expect practice passages or shortened sets at higher levels until sources are reviewed.
- **Full length is rarely reachable.** The server fetches the 3 newest items per feed every 3 hours (4 Spanish and 2
  Portuguese text feeds, 150 items kept). A full Portuguese set needs about 30 passages; the set shortens to what is
  available and says so.
- **Levels are estimates.** Item levels come from `gemini-3.1-flash-lite` reading the RSS text, not from trained
  raters; level 1 and 1+ passages are short openings of news stories, while real level 1 items are often notices, ads
  and messages.
- **Listening is mostly synthetic speech** until the audio library fills up: the pilot ships with an empty library,
  so every passage is a labelled voice fallback until reviewed clips are published (`FEAT-DLPT-AUDIO-PILOT.md`).
- **Spanish Test-like listening always plays twice**; the real CA test plays some passages once.
- **Not modelled:** the real CA algorithm and scoring, the 15-minute break, note-taking space, comment screens.
- **Cost per new passage:** one `gemini-3.8-flash` call (questions) + one `gemini-3.1-flash-lite` call (answer check),
  plus 1–2 TTS calls for listening; all cached for everyone (questions 6 h, audio 24 h).

## Future features

- **More real recordings**: the pilot library (Phase 5) has to be filled by hand; a reviewed weekly refresh job is
  the next step (`RESEARCH-DLPT-REAL-AUDIO.md`), not built yet.
- **Gist drill** (listen, then write a 3-sentence English summary graded for additions, omissions and distortions). It
  needs a transcript of the audio, which real feed audio never has, so it is out of the UI: Today offers only DLPT
  drills. The code is parked, not deleted: `src/components/brief/BriefGistModal.tsx` and `brief/gist/*`,
  `POST /api/brief/grade-gist`, `src/utils/gistLogic.ts`, and the `gist` eval. Bring it back once a transcript source
  exists (or for the DLPT tab's listening passages, whose text is known).

## Longer passages: which sources could allow them (proposal, nothing switched on)

`allowArticleFetch` stays `false` everywhere. What follows is from each publisher's terms page as found by web search
on 1 Dec 2026 (this environment cannot open publisher sites), so **read each page yourself before deciding**. Even
where a licence allows reuse, the server still obeys robots.txt and robots meta tags, keeps fetched text in memory for
an hour only, and always shows the source and link.

### Current sources

| Source (feed)                    | What the terms say (as found)                                                                                                                                                                             | Verdict                                                      |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| BBC News Mundo, BBC News Brasil  | BBC Terms of Use cover RSS content; the RSS licence (2005) let other sites show the feeds (headlines, summaries, links). No licence for reusing article text was found.                                   | Keep the RSS snippet only. Longer text needs BBC permission. |
| Clarín (AR)                      | Terms page not found by search. Argentine outlets' terms (C5N, Página/12) typically forbid total or partial reproduction without written authorization.                                                   | Keep off unless Clarín grants permission.                    |
| El Tiempo (CO)                   | [eltiempo.com/terminos-condiciones](https://www.eltiempo.com/terminos-condiciones): users may not use bots, scrapers or crawlers to access the content except as expressly allowed.                       | **Keep off**: an article fetch would breach this.            |
| El Nuevo Día (PR)                | Terms not found by search.                                                                                                                                                                                | Keep off; check the site's footer terms.                     |
| Público (PT)                     | [publico.pt/nos/termos-e-condicoes](https://publico.pt/nos/termos-e-condicoes): content protected by copyright, not to be used beyond free uses allowed by law without Público's express written consent. | Keep off; would need written consent.                        |
| RNE (RTVE), RTP Antena 1 (audio) | **Removed Dec 2026**: both feeds were dead, and the terms forbid reuse. Real audio now comes from the reviewed audio library (`docs/audio-licenses.md`).                                                  | Not used.                                                    |

Bottom line: none of the current sources clearly allows longer excerpts. Longer passages need either permission from
one of them or new, openly licensed sources.

### Reuse-friendly sources to consider (attribution required)

| Language   | Source                                                                                       | Licence / terms (as found)                                                                                                                                                                          | Attribution required                                                                | Notes                                                                                                                                                                        |
| ---------- | -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Spanish    | **Global Voices en Español** ([es.globalvoices.org](https://es.globalvoices.org))            | CC BY 3.0 for content Global Voices creates ([republishing guidelines](https://globalvoices.org/about/global-voices-attribution-policy/))                                                           | Author's name and a link to the original story at the top                           | Third-party images/audio/video excluded. Citizen-media reports; levels about 2 to 3.                                                                                         |
| Spanish    | **Agencia SINC** ([agenciasinc.es](https://www.agenciasinc.es/en/About-SINC))                | "All contents produced by SINC have a Creative Commons 4.0 licence": copy, distribute, modify, commercial use allowed                                                                               | Credit SINC as the source                                                           | Exact CC variant not confirmed; materials sent to the press have narrower terms ([FAQ](https://www.agenciasinc.es/en/About-SINC/FAQ)). Science news (Spain); levels 2+ to 3. |
| Spanish    | **La Moncloa** ([aviso legal](https://www.lamoncloa.gob.es/Paginas/es_AvisoLegal.aspx))      | Reuse, modification and distribution authorized, except content where third parties hold rights; the content must not be distorted                                                                  | "Origen de los datos: sitio web de lamoncloa.gob.es. Ministerio de la Presidencia." | Spanish government press releases: formal register, European Spanish.                                                                                                        |
| Portuguese | **Global Voices em Português** ([pt.globalvoices.org](https://pt.globalvoices.org))          | CC BY 3.0 (same policy as above)                                                                                                                                                                    | Author and link at the top                                                          | Mix of Brazilian and European Portuguese translations.                                                                                                                       |
| Portuguese | **Agência Senado** ([política de uso](https://www12.senado.leg.br/noticias/politica-de-uso)) | Texts and photos may be reproduced freely, without distortion ("sem descaracterização")                                                                                                             | Agência Senado and the author                                                       | Brazilian Senate news; unedited excerpts fit "no distortion". Levels about 2 to 3.                                                                                           |
| Portuguese | Agência Brasil ([sobre](https://agenciabrasil.ebc.com.br/sobre)), with caveats               | Portuguese page: reproduction authorized for media outlets for journalistic purposes, with the source credited. English page is broader. The old CC BY 3.0 BR doesn't cover content after Feb 2017. | Agência Brasil                                                                      | Partner-agency texts are excluded. Ask EBC whether a learning app counts before using it.                                                                                    |

Before adding any of these: find and test each RSS URL, check that the feed carries enough text, decide how the
attribution is shown (the source line already names the publisher and links the article; Global Voices also needs the
author's name), then set `allowArticleFetch` per source.

## Not verified

- **WebKit / Safari**: Playwright's WebKit can't start in this container (system libraries missing; the Ubuntu mirror
  returned 503). CI runs the WebKit e2e job on the pull request.
- **Real Gemini output**: no API key in this environment. The new prompt, the quality checks and the answer check
  were tested with fixtures and a stub only; the `dlpt_tab` eval has not been run live.
- **Real feeds and article fetching**: publisher hosts aren't reachable from here; the e2e passages are fixtures.
- **Real phones**: audio unlock on iPhone, the silent switch, lock-screen interruptions, screen readers.
- **Natural voice quality** for long passages (chunk joins) and per dialect.

## Problems elsewhere (left alone, or changed only where shared)

Shared code this work had to touch: the ILR level type now includes 1 and 1+ (`BriefIlrLevel`, its guard and the
estimator's rank tables); the Portuguese listening cap in `dlptRules.ts` is now 2 (Today's drill uses it too); the ILR
estimate prefers Test-like sets and skips sample data (Today's profile uses it too); feed analysis rates 1 to 3+;
`App.tsx` passes `dlptResults` to the tab and renames the tab label. `PermissionsModal.tsx` and `devicePermissions.ts`
were reformatted by Prettier (whitespace only): main already failed CI's format check on them.

- **Removed in the follow-up:** `POST /api/brief/search-headlines` (live headlines, Google Search grounding) and
  `GET /api/brief/study-excerpt`, with their tests and everything only they used: the service methods and headline
  cache, the Gemini grounded-search client and its fake, `GROUNDED_SEARCH_DAILY_PER_IP` / `GROUNDED_SEARCH_DAILY_CAP`
  (config and README), the response types and `briefNewsCountry.ts`. Kept because other code uses them: `quota.ts`
  (Gemini daily cap, Live sessions), the stored items' `studyExcerpt` and vocabulary (drills), `/brief/feed`,
  `/brief/drill`, `/brief/grade-gist` (parked Gist) and `/brief/refresh`.
- `POST /api/brief/refresh` has no caller either since the Refresh button went (the feeds still refresh every 3 hours
  on the server). Not removed, since it wasn't on the list; remove it if you don't want a manual refresh endpoint.
- `todayPlan.ts` orders Brief levels with a fixed `['2','2+','3','3+']` list; items rated 1 or 1+ get index -1 there.
  It only affects which story Today picks; it doesn't crash.
- **Fixed in the follow-up:** Today's DLPT drill (`BriefDrillModal`) now plays listening audio **twice** with a tone
  before the second play in test conditions, for both languages (same rule as the tab; the shared rule profiles in
  `dlptRules.ts` say so), and Today no longer offers the **Gist** drill (see "Future features").
- e2e: `08-errors-fix-today` now produces its errors with a DLPT set instead of the Gist drill (which lived in the
  Brief tab); `13-failure-states` lost the two feed tests (the tab's outage and offline tests are in `07-dlpt`).

---

## What Steven needs to do

1. **Open the pull request** for `feat/dlpt-tab` and check CI, especially **End-to-end (webkit)**, which couldn't run
   here. Merge when both e2e jobs and "Typecheck, lint, test, build" are green.
2. **Run the question-quality eval** with a key: `bun run eval --only dlpt_tab,dlpt --label dlpt-tab` (460 calls at most, about $2.20 by the eval's price table; cached reruns are free). Targets: independent answerer agrees with the key ≥ 90%, a single defensible
   answer ≥ 90%, blind guessing < 40%.
3. **Decide on sources for longer passages** using "Longer passages" above: none of the current sources clearly allows
   it. Either ask a current publisher (RTVE or RTP are the likeliest) or add openly licensed feeds (Global Voices es/pt,
   Agencia SINC, La Moncloa, Agência Senado). Read each terms page first, then set `"allowArticleFetch": true` only
   for those. Until then, real passages above level 2 will be scarce.
4. **Phone test** with `TESTING.md` › DLPT (D-1 to D-17) on an iPhone and an Android phone.
5. Decide whether to keep `POST /api/brief/refresh` (no caller since the Refresh button went). If Cloud Run sets
   `GROUNDED_SEARCH_DAILY_PER_IP` or `GROUNDED_SEARCH_DAILY_CAP`, remove them: nothing reads them any more.
6. Optional: rename "Test prep" to "OPI" so the two test tabs read clearly.
7. Environment note: to read the guides, this cloud session's "L-nguaForge" environment now also allows `dliflc.edu`
   and `www.dliflc.edu`. Remove them in the environment settings if you don't want that.
8. `bun.lock` did not change (no dependencies were added), so AI Studio's copy needs no update for this branch.
