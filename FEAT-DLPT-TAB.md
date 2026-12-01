# DLPT practice tab (replaces the Brief tab)

Branch `feat/dlpt-tab`. One commit per phase. This file records the audit, the decisions, the limits, what could not
be verified, and what Steven needs to do.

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

### Problems elsewhere (left alone)

- `POST /api/brief/search-headlines` and `GET /api/brief/study-excerpt` have no caller once the tab stops using them.
  They are still rate-limited and harmless; remove them in a follow-up if Today doesn't need them.
- `todayPlan.ts` orders Brief levels with a fixed `['2','2+','3','3+']` list; items rated 1 or 1+ get index -1 there.
  It only affects which story Today picks; it doesn't crash.
- The Today plan still offers the Gist drill, which needs a transcript that real feed audio never has; in production
  it can only run on practice text.
