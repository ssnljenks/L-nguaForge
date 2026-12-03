# Talk review: dialects, personas and the register slider

Branch `review/talk-dialects`, cut from `main` at `094a492`. Scope: the Talk tab and the settings that feed it
(the mission chip / dialect selector, Settings, the tutor personas and prompts, the register slider). No other tab's
behavior was changed; the two shared helpers that had to move are listed under "Changes".

## 1. Audit (before any code change)

### 1.1 Where dialects and personas are defined

Before this branch there were two separate lists that were meant to agree but did not reference each other:

- **Dialect list**: `DIALECTS_BY_LANGUAGE` in `src/utils/ilrLogic.ts`. Used by the mission chip and mission sheet
  (`App.tsx`, `MissionSheet.tsx`), Settings (`SettingsModal.tsx`), stored-data repair (`storageSchemas.ts`), every
  server prompt (`server/validation.ts` → `resolveTrainingContext` turns the id into a label), the voice style for
  natural TTS (`server/routes/tts.ts`), and the device-voice language tag (`bcp47`).
- **Persona list**: `TUTORS` in `src/data/tutors.ts`. Used by the Talk setup cards, the Talk prompt
  (`server/talkPrompt.ts`, shared by typed chat and Live voice), the voice name (Live and natural TTS), the "How do
  locals say" helper, wrap-up and the dotted local-expression highlights. Each persona carries a `dialectId` that
  should point into the dialect list.
- **Copies of the dialect ids elsewhere**: `speechLangFor` in `src/utils/dlptPassage.ts` (hard-coded id → language
  tag, falls back to `es-ES` for anything it doesn't know), register hints in `server/routes/roleplay.ts` and
  `src/utils/opiRoleplay.ts`, content tags in `src/utils/briefLogic.ts` and `server/sources.json`, and the eval
  marker lists in `evals/scorers/dialects.ts` (keyed by persona, with their own labels).

| Selectable dialect (header & Settings) | id                 | Device voice tag | Talk persona whose `dialectId` matches | Persona's own label | Live / TTS voice |
| -------------------------------------- | ------------------ | ---------------- | -------------------------------------- | ------------------- | ---------------- |
| Neutral Latin American                 | `neutral_latam`    | es-MX            | **Sofía, Mexico City**                 | "Mexican (CDMX)"    | Zephyr (f)       |
| Rioplatense (Argentine)                | `rioplatense`      | es-AR            | Mateo, Buenos Aires                    | Rioplatense         | Fenrir (m)       |
| Caribbean (PR / DR / CU)               | `caribbean`        | es-PR            | Carlos, San Juan                       | Caribbean           | Puck (m)         |
| Colombian / Andean                     | `colombian_andean` | es-CO            | Valeria, Medellín                      | Colombian Paisa     | Kore (f)         |
| _(not selectable)_ **Mexico**          | —                  | —                | Sofía is Mexican but filed as Neutral  | —                   | —                |
| Brazilian Standard (Sudeste)           | `br_standard`      | pt-BR            | Lucas, Rio de Janeiro                  | Carioca             | Puck (m)         |
| Brazilian Bahian (Nordeste)            | `br_bahian`        | pt-BR            | Camila, Salvador                       | Bahian              | Zephyr (f)       |
| Brazilian Southern (Sul)               | `br_southern`      | pt-BR            | **none**                               | —                   | —                |
| European Portuguese                    | `eu_portuguese`    | pt-PT            | Tiago, Lisbon                          | Lisbon              | Charon (m)       |

**Mismatches found**

1. **Mexico is missing from the selector** although the Mexican persona (Sofía) exists. Sofía is filed under
   "Neutral Latin American", so picking "Neutral" in the header silently gives you a Mexico City tutor who uses
   _chido, qué padre, órale_ — the opposite of neutral. Your phone finding #1 is confirmed.
2. **Picking Sofía in Talk sets the whole app to "Neutral Latin American"** (Talk writes the tutor's dialect back into
   the mission config). Vocab saved from her is labelled "Neutral Latin American"; the natural-voice replay is asked
   for a "Neutral Latin American Spanish speaker" while the Live prompt says Mexico City.
3. **Brazilian Southern (Sul) is selectable but has no persona.** Talk silently falls back to Lucas (Carioca). Nothing
   tells the learner.
4. **"Brazilian Standard (Sudeste)" vs Lucas "Carioca".** Rio is in the Sudeste, so this is a label difference rather
   than a wrong variety, but the header and the persona describe it differently.
5. **Spanish: no persona without a selectable dialect except Sofía; no "Neutral" persona.** Portuguese: Brazil and
   Portugal are both present (Lucas/Camila vs Tiago); only Sul lacks a persona.
6. `speechLangFor` keeps its own copy of the id → language-tag table. Any new dialect (e.g. Mexico) would be read
   aloud with a **Spain** voice (`es-ES`) in the DLPT player because of its fallback.
7. Valeria (Medellín) is configured with `defaultRegister: "vos"` and a "voseo & usted blend"; the existing eval
   expects _usted_ among friends. Already flagged for native review by the eval suite; still open.

### 1.2 How the dialect and the slider reach the Gemini prompt

Path, for both typed and voice:

- Talk setup (`FreeChatModule` → `TalkSetupScreen`) holds `selectedTutorId`, `sceneId`, `slangLevel` (0–4) and
  `correctionMode` in React state.
- **Typed**: `TalkChatScreen.handleSendText` → `POST /api/chat/turn` with `language, dialect (= tutor's dialectId),
tutorId, sceneId, workTalk, slangLevel, correctionMode, history, userMessage`.
- **Voice**: `useGeminiLive.startSession` → WebSocket `start` message with the same fields → `server/live.ts`
  `buildSessionInstruction` → same `resolveTalkSessionContext` + `buildTalkSystemPrompt(ctx, {channel:'live'})`.
  The prompt is fixed for the life of the call; the voice name is forced to the persona's voice on the server.
- **How do locals say**: `POST /api/talk/how-do-locals-say` with the same ids and `slangLevel`.
- On the server `resolveTalkSessionContext` takes the tutor by id (falls back to the dialect's first persona if the
  tutor is missing or the wrong language), clamps `slangLevel` to 0–4 (missing → 2), and never uses client text
  labels. **So yes: the real settings are sent and used for both text and voice.** Nothing is dropped in transit.

**What actually changes with the slider: one sentence.** The whole prompt is identical at every position except
this one line (positions 0–4; the UI labels were Textbook / Polite casual / Everyday local / Colloquial / Full street):

| Pos | Text inserted into the prompt (verbatim, before this branch)                                                                                                                           |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0   | "Slang level 0 (Textbook): Use clean, natural, textbook-clear phrasing with minimal regional slang so every word is easy to follow."                                                   |
| 1   | "Slang level 1 (Polite casual): Speak warmly and conversationally with light, widely understood everyday expressions."                                                                 |
| 2   | "Slang level 2 (Everyday local): Sound like a relaxed local friend with natural regional idioms and authentic city cadence."                                                           |
| 3   | "Slang level 3 (Colloquial): Lean into authentic local slang, conversational contractions, and colorful neighborhood expressions."                                                     |
| 4   | "Slang level 4 (Full street): Go full local street register with rich regional slang, humor, clipped endings, and playful local filler words (while staying kind and conversational)." |

Why that is too weak (this explains your phone finding #2):

- **The rest of the prompt pulls every position toward slang.** At all positions, including Textbook, the persona
  block says "Signature features: … Lunfardo & River Plate fillers (che, dale, re)" and "Natural local expressions you
  weave in when appropriate: laburo, re copado, bondi, posta, bárbaro". Textbook says "minimal slang" one line below a
  list of slang to weave in.
- **Nothing about sentence length or complexity changes.** Typed replies are always "2 to 5 sentences", voice always
  "2 to 4 short sentences".
- **No concrete per-dialect vocabulary.** The model is never told which words to avoid at Textbook (e.g. _trabajo_ not
  _laburo_) or which fillers and contractions to use at Street (e.g. _pra, tá, cê_ in Rio).
- **History drags the register.** In a resumed conversation the earlier replies are sent as history; with only one
  weak line of instruction the model imitates its own previous style.
- **Work talk contradicts the slider**: the work block says "Keep a collegial, professional register by default" while
  the slider may say "Full street".
- **How do locals say** only gets "slang level 3/4 (0 = textbook, 4 = full street slang)" — no description at all.
- Wrap-up and the background voice notes ignore the slider (acceptable: they don't produce tutor speech).

**Defaults overriding choices / stale values**

1. **"Keep talking" throws away the slider.** On the setup screen, if a conversation exists and you move the slider and
   then tap "Keep talking", `handleResumeExisting` resets the slider (and corrections) to the values saved with the
   old thread. The tutor then talks at the old level. This is a likely cause of "the slider does nothing".
2. **Changing the dialect in the header during Talk is ignored, even mid-call.** Talk only re-syncs on a _language_
   change (the whole tab is remounted per language, `App.tsx:961`, which also ends a Live call). A same-language
   dialect change leaves the old tutor in place. Reproduced in Chromium: start a Live call with Mateo, switch the
   header to "Colombian" → the chip reads "ES Colombian" while Mateo (Buenos Aires) keeps talking on the open call.
3. Language switching itself is fine: I first suspected a Live call survived it, but an end-to-end test shows the
   remount ends the call cleanly. Kept as a regression test.
4. The slider can only be changed on the setup screen, and going back to setup ends the Live call, so a voice call
   never runs with a stale level once restarted. The chat header shows the current level, but individual messages do
   not, so after a change you can't tell which replies were produced at which level.

### 1.3 Do the helpers, vocab and voices follow the dialect?

| Piece                                     | Follows the chosen persona's dialect? | Notes                                                                                                                                                                                          |
| ----------------------------------------- | ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "How do locals say" (AI)                  | Yes (persona city/region)             | Slider passed as a bare number only (see above). Cache key includes dialect + level, so switching is clean.                                                                                    |
| "How do locals say" (offline repo)        | n/a                                   | Work talk only; not dialect-specific.                                                                                                                                                          |
| Auto-collected vocab (picked up / dotted) | Yes, by persona `dialectId`           | Sofía's words are saved as "Neutral Latin American" (mismatch #2). Register tag is always "Casual Local" whatever the slider.                                                                  |
| Wrap-up items                             | Yes                                   | Region tag from the persona.                                                                                                                                                                   |
| Live voice name                           | Yes, persona voice enforced on server | No language code is set on the Live session; the accent comes only from the prompt. **Can't verify the actual accent without a key and a native listener.**                                    |
| Natural TTS replay                        | Partly                                | Voice = persona voice; style text uses the _dialect label_, not the persona (Sofía → "Neutral Latin American"; Lucas → "Brazilian Standard (Sudeste)"; Sul → Carioca voice, "Southern" style). |
| Device (offline) voice                    | Yes                                   | `bcp47` of the persona's dialect (es-MX, es-AR, es-PR, es-CO, pt-BR, pt-PT).                                                                                                                   |

## 2. Measuring the slider

**Eval** (`evals/features/talkRegister.ts`, feature id `talk_register`): every tutor answers the same learner lines
(`evals/data/talk_register.json`, two short conversations per language) at all five slider positions. A judge that is
**not** the model under test (Talk replies come from `MODELS.chat`; the judge is `MODELS.standard`) rates each
conversation without being told the position: register 1–5 (textbook → street), slang count, sentence complexity,
dialect-specific words, vulgarity, and whether the tutor stayed friendly. Model-free backups: words per sentence, slang
density from the existing marker lists, and a vulgar-word list (`evals/scorers/register.ts`). Pass bars: street at
least 2 judge points above textbook for every tutor, mean Spearman (position vs judged register) ≥ 0.8, textbook
slang-free in ≥ 90% of conversations, street judged street in ≥ 80%, zero vulgar words.

**Cost (dry run, no key used):** `bun run eval --only talk_register --dry-run` → **210 calls, about $1.24** estimated
(140 tutor replies + 70 judge calls), before caching. **Not run live**: there is no key in this environment. Commit `0f00e89` has the eval with the **old** prompt, so a
before/after comparison is: `git checkout 0f00e89 && bun run eval --only talk_register --label before`, then back on the
branch tip `bun run eval --only talk_register --label after --compare evals/results/before.json` (about $2.50 for both).

**Deterministic tests** (`server/talkPrompt.test.ts`, run in CI): the prompt differs at every position for every tutor
on both channels; Textbook never asks for slang and carries the dialect's "use the standard word" and "do not use"
lists; Street carries the dialect's slang, clipped forms and the short-sentence rule; each position's own rules and
sentence length are present and no other position's; the never-say list and the no-vulgarity rule appear at every
position; a dialect's Street prompt never hands over another dialect's slang; Work talk follows the slider; fallback
dialects reach the prompt through their fallback persona; "How do locals say" uses the same register block.

## 3. Changes (one commit each, all on `review/talk-dialects`)

| Commit    | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ab49fc7` | This audit.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `0f00e89` | Register eval + deterministic prompt tests (section 2).                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `2bed92c` | **Single source of truth**: `src/data/dialects.ts`. The selector, Settings, stored-data repair, server prompts, natural-voice style, device-voice tags (incl. the DLPT player's `speechLangFor`, which had its own copy) all read it. **Mexico added** (`mexican`, es-MX) and Sofía moved to it. Neutral LatAm and Brazilian Sul declare a fallback partner (Sofía, Lucas) and a note shown in Talk and under the dialect pickers. Talk now follows a header dialect change and ends a running Live call. |
| `89a49bd` | **Slider**: five concrete positions (Textbook, Neutral, Casual, Colloquial, Street) with rules, sentence length (text and voice), a local-word budget and per-dialect guidance (grammar that never changes, local words, clipped forms, local → standard swaps, never-say list). "Keep talking" keeps the slider. Recasts use the standard form at Textbook/Neutral. Work talk follows the slider. "How do locals say" uses the same rules.                                                               |
| `49a4f44` | **Learner sees the change**: each partner reply carries a tag such as "Street · Rioplatense"; setup explains what the chosen position changes for this partner ("Expect … e.g. che, dale" / "trabajo instead of laburo"); saved Talk words get "Street register" etc.                                                                                                                                                                                                                                     |
| `8c860f1` | **Native review**: all curated slang `needsReview`, "Unverified" tag on the card, NATIVE-REVIEW.md Part B (129 rows + questions), generator script and a sync test.                                                                                                                                                                                                                                                                                                                                       |

Dialects after this branch:

| Selectable dialect        | id                 | Talk partner                  | Voice  |
| ------------------------- | ------------------ | ----------------------------- | ------ |
| Neutral Latin American    | `neutral_latam`    | Sofía (fallback, with a note) | Zephyr |
| **Mexican (Mexico City)** | `mexican`          | Sofía                         | Zephyr |
| Rioplatense (Argentine)   | `rioplatense`      | Mateo                         | Fenrir |
| Caribbean (PR / DR / CU)  | `caribbean`        | Carlos                        | Puck   |
| Colombian / Andean        | `colombian_andean` | Valeria                       | Kore   |
| Brazilian Standard        | `br_standard`      | Lucas                         | Puck   |
| Brazilian Bahian          | `br_bahian`        | Camila                        | Zephyr |
| Brazilian Southern (Sul)  | `br_southern`      | Lucas (fallback, with a note) | Puck   |
| European Portuguese       | `eu_portuguese`    | Tiago                         | Charon |

**Outside the Talk tab** (shared helpers only, no visible change to other tabs): `ilrLogic.ts` re-exports the dialect
list from the new file; `speechLangFor` reads tags from it (same output for every existing id; the new `mexican` id
gets es-MX instead of falling to es-ES); `storageSchemas.ts` keeps the two new per-message fields. Other tabs gain
"Mexican (Mexico City)" in the shared dialect picker, which they already handle through `getDialectInfo`.

**Rules kept**: Work focus still off by default and Work talk only with it on; unclassified guard untouched; no keys
in the browser; every Gemini call still server-side; model ids unchanged (the eval only _chooses_ an existing id for its
judge); `bun.lock` untouched (no dependency changes).

**Checks run here**: typecheck, lint, Prettier, 480 unit tests, 22 offline eval tests, Chromium e2e (mobile + desktop,
full suite). **WebKit was not run locally** (no WebKit browser in this container); CI runs it. The Live-voice e2e tests
skip WebKit as the existing ones do; the dialect, slider-label and Unverified tests run on WebKit in CI.

## 4. What I could not verify

- **Whether replies actually sound different** at each position, live. The prompt now differs a lot and the tests
  prove it, but the effect on Gemini is only measurable with the eval (needs a key) or by ear (TESTING.md K-13 to K-15).
- **Any dialect word.** None of the slang, clipped forms or "never say" words was checked by a native speaker. All are
  marked `needsReview` and listed in NATIVE-REVIEW.md Part B, with specific doubts (e.g. Valeria usted vs vos, "guagua"
  meaning, "arretado" in Salvador, "porra" in Bahia, Sofía as the stand-in for Neutral).
- **Accent in voice.** Live voice has no language/accent setting; the accent comes only from the prompt. Natural TTS
  replay uses the dialect label ("Mexican (Mexico City)" now). Needs a native listener.
- **Old saved data.** Vocab saved from Sofía before this branch stays labelled "Neutral Latin American" (not migrated,
  to avoid touching Vocab data). New saves say "Mexican (Mexico City)".
- **WebKit e2e** (see above): relies on CI.

## 5. What Steven needs to do

1. **Review and merge the PR** once CI is green (Chromium and WebKit).
2. **Run the register eval once with a key**, from a machine with `GEMINI_API_KEY` in `.env`:
   `bun run eval --only talk_register --dry-run`, then `bun run eval --only talk_register --label talk-register`.
   About $1.24. Look at the "Register by slider position" table in `evals/REPORT.md`. If a tutor fails "street ≥ 2
   points above textbook", send me the table and I'll tune that dialect's guide.
3. **Phone test** TESTING.md K-9 to K-17 (about 20 minutes), especially K-13/K-14: do Textbook and Street now sound
   clearly different to you?
4. **Send NATIVE-REVIEW.md Part B** to a Spanish speaker (TK-ES-1 to 4) and a Portuguese speaker (TK-PT-1 to 3, plus
   the Sul question). When it comes back, I'll apply the answers and remove the "Unverified" tags they confirm.
5. **Decide two product questions**: (a) is Sofía an acceptable "Neutral Latin American" partner, or do you want a
   separate neutral persona? (b) do you want a Southern Brazil (Porto Alegre) partner? Both need native input before
   any words are written.
6. **Vulgar language opt-in** is not built: nothing at any position may be rude. Tell me if you want an opt-in later.
