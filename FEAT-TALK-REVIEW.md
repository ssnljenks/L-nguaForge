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
