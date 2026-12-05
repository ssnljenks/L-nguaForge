# DLPT real-audio listening pilot

Branch `feat/dlpt-audio-pilot`. Background and source research: `RESEARCH-DLPT-REAL-AUDIO.md`. License checks:
`docs/audio-licenses.md`.

**Status:** the pipeline, the serving path and the review tools are built and tested. **The live library is empty**:
no real clip is published yet, because every clip needs a native-speaker review first (see "What Steven needs to
do"). Until then, DLPT Listening works exactly as before, with its voice passages now labelled as fallbacks.

## What changed

1. **License verification first** (`docs/audio-licenses.md`, `server/audio-library/sources.json`). Every pilot source's
   terms page was opened and read on 5 Dec 2026. None was blocked. Statuses: 5 `verified`, 3 `verified_conditional`,
   ClicaBrasil `excluded`. The registry is what the code reads: the ingest tool refuses, and the server never serves,
   anything from a source that is not `verified` or `verified_conditional`.
2. **Dead feeds removed.** The RNE and RTP audio feeds are gone from `server/sources.json` (dead, and their terms
   forbid reuse).
3. **No transcription while a learner waits.** The on-demand transcription path is removed. A recording is served only
   if its transcript was prepared beforehand.
4. **Reviewed audio library** (`server/audioLibrary.ts`, `server/audio-library/`). Approved clips are served first in
   Listening, with their human-checked transcript as the passage and the questions approved with them. No Gemini call
   is made while the learner waits.
5. **Offline tools** that you run on your own computer: `scripts/audio-ingest.ts` (cut, transcribe, estimate level,
   write questions, write a review sheet), `scripts/audio-review.ts` (apply a review sheet, publish) and
   `scripts/audio-wer.ts` (transcription accuracy).
6. **Labels.** A library clip says **Real recording** and shows the source link, license, the license's credit line,
   and "The recording and transcript are the original. Only the questions were written by AI, then checked by a
   reviewer." Voice passages say **Fallback: Audio generated from a real article (no real recording)**.

Other tabs are unchanged. Library clips are kept apart from the feed cache, so the Brief feed, Today's drills and every
other tab never see them (`getItemById` cannot return one; only the DLPT routes use `getDlptItem`).

## Decisions

- **The passage is never rewritten.** It is the transcript of exactly the clip, corrected by a native speaker to match
  the audio word for word. The AI writes only the questions (and draft title and orientation line, which the reviewer
  sees).
- **Questions are written offline and stored with the clip**, per practice level, using the app's existing pipeline
  (`generateDlptQuestions`: generate, deterministic checks, independent answer check). They are checked again when
  loaded: each `sourceQuote` must occur **word for word** in the reviewed transcript (stricter than the 65%
  token-overlap rule used for live generation), the four choices must agree with the key, and no question may mention
  a term the source forbids.
- **A clip is offered only at levels it has approved questions for.** The server leaves it out of other levels' pools,
  and the client never picks it for another level (`pickClosestItem`). Prepared clips come before every other passage
  at their level.
- **Clips are cut at sentence boundaries and never across music, jingles, branding or other-language commentary.**
  The transcriber labels each stretch of the recording; clips are built only from runs of target-language speech. For
  sources that require music removed (NASA, Rádio Senado), speech with music underneath is skipped too. Cuts are
  rounded inward so they can't clip into a neighbouring jingle, and get 80 ms fades.
- **Clip length follows the app's existing DLPT listening lengths** (`src/utils/dlptPassage.ts`): from the level's
  minimum to its target plus 40%, capped at the Spanish 330 / Portuguese 260-word maximum and 180 seconds.
- **Official transcripts** are used per clip only when they match the machine transcript with a word error rate of
  0.2 or less. Bracketed cues ("[Música …]") and speaker labels ("HOST NOELIA GONZÁLEZ:") are stripped first. Where
  there is no match, the machine transcript goes to the reviewer for correction.
- **Level estimate** is advisory: five surface features (speech rate, sentence length, subordination, long words,
  vocabulary range) plus a rating from `gemini-3.8-flash`. The review sheet shows both and flags a disagreement of more
  than one step. The reviewer's level is what is stored.
- **NASA wording rule.** NASA's media guidelines forbid attributing AI output to NASA ("according to NASA"). The
  source has `forbiddenQuestionTerms: ["NASA"]`; the ingest prompt avoids the name, and validation rejects any
  question, choice, explanation, title, orientation line or summary that contains it (`questionAvoidsTerms`,
  `nasaSafeQuestion`). The audio itself is still credited to NASA, and the credit line says the questions were not
  reviewed or endorsed by NASA.
- **Rádio Câmara jingles** may not be cut or altered, so clips leave them out entirely (`jinglesExcluded` must be
  true).
- **Storage**: a local folder for the pilot (`server/audio-library/audio/`), behind an `AudioStore` interface
  (`has`, `read`). A Cloud Storage store can replace `LocalAudioStore` without touching the DLPT code. Files are
  resolved with the same path-safety rules as the unit bank (inside the folder after `realpath`, allowed extensions,
  64 B to 25 MB).
- **Pending work stays out of git** (`server/audio-library/review/` is ignored). Only published clips are committed.
- **Gemini calls** run server-side code paths only: the ingest tool runs on your computer with the server's own modules
  and your key. Model IDs are unchanged (`MODELS.transcribe` for the timed transcript, `MODELS.standard` for the
  description and questions, plus the existing answer check).
- **The legacy feed-audio path** (`broadcast_audio`) still exists in code but has no source; its e2e fixture was
  replaced by the library fixtures.
- **Not built:** the weekly refresh job (as asked).

## How it works

```
your computer                                         server (Cloud Run)
-------------                                         ------------------
episode.mp3/.m4v ──audio-ingest.ts──► review/pending.json + review/audio/*.mp3 + review/sheets/*.txt
                                         │ (native speaker fills in the sheet)
                    audio-review.ts apply│
                    audio-review.ts publish ──► manifest.json + audio/*.mp3 ──(commit, deploy)──► loaded at start-up
                                                                                                │
DLPT Listening:  GET /api/dlpt/pool ─► library clips first (only at levels with approved questions)
                 POST /api/dlpt/passage ─► reviewed transcript + stored questions (no Gemini call)
                 GET /api/dlpt/audio/:id ─► the clip file, with Range support; played twice in Test-like
```

## Manifest format

`server/audio-library/manifest.json` (live, approved only) and `review/pending.json` (any status) share one format:
`{"version": 1, "clips": [...]}`. Each clip:

| Field                                                                                 | Meaning                                                                                                     |
| ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `id`                                                                                  | Lowercase id, e.g. `coerll-spe-beg01a-01`                                                                   |
| `status`                                                                              | `pending_review`, `approved` or `rejected`. The server loads only `approved`.                               |
| `language`, `dialectId`                                                               | `es`/`pt`; e.g. `mexican`, `br_standard`, `pt_european`                                                     |
| `ilrLevel`                                                                            | The reviewer's level                                                                                        |
| `topic`, `genre`                                                                      | Same values as the rest of the DLPT tab                                                                     |
| `title`, `orientationLine`, `summary`                                                 | English; drafted by AI, checked by the reviewer                                                             |
| `sourceId`, `sourceName`                                                              | Registry id; the name always comes from `sources.json`                                                      |
| `sourceUrl`                                                                           | The page the recording came from (must be on one of the source's hosts)                                     |
| `author`, `licenseName`, `licenseUrl`, `attribution`                                  | Copied from the registry; `licenseName` must match it                                                       |
| `audioFile`, `durationSec`                                                            | The clip file in `audio/`; 1 to 180 seconds                                                                 |
| `original.startSec`, `original.endSec`                                                | Where the clip was cut from the original                                                                    |
| `transcript`                                                                          | Verbatim, reviewed; 15 to 450 words. **This is the passage.**                                               |
| `machineTranscript`, `transcriptSource`                                               | The first automatic transcript (kept for WER); `official`, `gemini` or `human_corrected`                    |
| `levelEstimate`                                                                       | Suggested level, the heuristic and model levels, the features and reasons                                   |
| `questions`                                                                           | `{"2": [...], "2+": [...]}`: approved questions per practice level                                          |
| `processing.musicRemoved`, `processing.brandingRemoved`, `processing.jinglesExcluded` | Must be true where the source's conditions require it                                                       |
| `review`                                                                              | `reviewer`, `reviewedAt`, `transcriptChecked`, `levelChecked`, `questionsChecked` (all required to approve) |

Every rule above is enforced in `validateClip` (`server/audioLibrary.ts`). A clip that fails is skipped at start-up
and logged by id with its reasons (`audio_library_clips_skipped`); it never stops the server.

## Accuracy testing

- **Review sheet** (`scripts/audioReviewSheet.ts`): a plain-text file per clip. The reviewer corrects the transcript,
  answers three yes/no checks (transcript matches; no music, jingles or branding audible; every kept question has one
  defensible answer), confirms the level, marks each question keep or drop, and writes approve or reject with their
  name. A sheet cannot approve unless every check is "yes". If a transcript correction breaks a question's evidence,
  that question is dropped automatically and the reviewer is told.
- **WER** (`scripts/audio-wer.ts`): machine transcript against the reviewed transcript, per clip and per language
  (pooled, mean, median, worst three), with how many clips are still missing for 20 per language. Accents, case and
  punctuation are ignored.
- The pilot target is **20 reviewed clips per language**. No WER number exists yet because no clip has been reviewed.

## Tests

- `server/audioLibrary.test.ts`: fixture library loading; every validation rule; license conditions and the NASA rule;
  the real registry matches `docs/audio-licenses.md` and the live manifest is valid; store path safety (traversal,
  absolute paths, symlinks); isolation from the Brief feed and reading; serving with no Gemini call; routes and Range.
- `scripts/audioIngestLib.test.ts`: segment cleaning; cutting around music and jingles; the music-under-speech rule;
  ffmpeg arguments; official-transcript cleaning and matching; WER; level estimate; cost and spend cap; review sheet;
  and a **full run**: ingest a generated recording with fake Gemini and real ffmpeg, dry run and spend-cap stop, fill
  in a sheet, publish, load, measure WER, and serve through `DlptService` with no Gemini call. (Skipped where ffmpeg is
  missing.)
- `src/utils/dlptSession.test.ts`: prepared library clips first; unprepared ones never picked.
- e2e (`e2e/tests/07-dlpt.spec.ts`, GEMINI_FAKE=1): "DLPT real clip" in Spanish and Portuguese, Practice and Test-like,
  with provenance labels, two-play lock, results replay, zero TTS and zero question-writing calls, and a labelled
  fallback after the real clip. Fixture library: `server/fixtures/audio-library/` (2 approved clips, plus 3 that must
  be refused).

## What could not be verified

- The **CC BY version** for COERLL SPE, COERLL PCE and Rádio Câmara (none is stated; the license link points to the
  publisher's own page).
- Whether every **NASA podcast guest** is a federal employee (public domain) rather than a contractor or outside guest.
- Whether **Rádio Senado** would count a language-learning app as "cultural" use; none of the three government
  sources mentions AI transcription.
- The **download location for Rádio Câmara MP3s**.
- Whether COERLL videos have background music (none seen; the reviewer checks).
- **The real Gemini calls of the ingest tool were not run** (no key in this sandbox). The transcription prompt, the
  Files API upload above 18 MB and the cost metering are untested against the live API; the first real run should be
  a single short file with a low cap.
- **WebKit e2e** could not run here (not installed in this sandbox); CI runs it.

## What Steven needs to do

### One-time setup on your computer

1. Install **ffmpeg** (includes ffprobe): macOS `brew install ffmpeg`; Windows `winget install Gyan.FFmpeg`; Linux
   `sudo apt install ffmpeg`. Check with `ffmpeg -version`.
2. In the repo: `bun install` (Node 22.18 or newer).
3. Put a **paid-tier** Gemini key in `.env` at the repo root (git-ignored; the free tier lets Google use what you
   send): `GEMINI_API_KEY=your-key`. The tools never print or store it.

### Ingest one recording

4. Download a recording from a verified source, by hand, from its official page. Examples:
   - COERLL Spanish Proficiency Exercises: a native-speaker clip's `.m4v` (red download link on the clip page). **Never
     the scripted "simplified" clip.** Copy the clip page's Spanish transcript into a `.txt` if you want it matched.
   - NASA _Universo curioso de la NASA_: an episode MP3 from the feed `https://www.nasa.gov/feeds/podcasts/universo-curioso-de-la-nasa`;
     save the episode page's transcript as `transcript.txt`.
   - Rádio Senado: an MP3 from a programme's podcast feed on `www12.senado.leg.br`.
5. **Dry run first** (no key needed, no calls, nothing written):

   ```sh
   npx tsx scripts/audio-ingest.ts --source nasa-universo-curioso \
     --input ~/Downloads/universo-ep21.mp3 \
     --source-url https://www.nasa.gov/podcasts/universo-curioso-de-la-nasa/ \
     --title "Universo curioso 21" --dialect neutral_latam \
     --official-transcript ~/Downloads/universo-ep21-transcript.txt \
     --target-level 2+ --max-clips 3 --dry-run
   ```

   It prints the source's conditions and the worst-case cost (a 30-minute episode with 3 clips is at most about $0.30 at
   December 2026 prices; `gemini-3.8-flash` doubles on 1 January 2027 and the estimate follows that).

6. Run it for real by removing `--dry-run` and setting a cap: `--max-spend-usd 1`. The run stops before any call that
   could pass the cap and keeps what it already finished. Output, all in `server/audio-library/review/`:
   `pending.json`, `audio/<clip>.mp3`, and `sheets/<clip>.txt`.

   COERLL example:

   ```sh
   npx tsx scripts/audio-ingest.ts --source coerll-spe --input ~/Downloads/beg01b.m4v \
     --source-url https://www.laits.utexas.edu/spe/index.html --title "SPE beg01 native" \
     --dialect mexican --target-level 1+ --max-clips 2 --max-spend-usd 0.5
   ```

   Use the clip's own page as `--source-url` when it has one (it must be on one of the source's hosts in
   `sources.json`); the site's index page is shown here because it is the page I verified. Run
   `npx tsx scripts/audio-ingest.ts --help` for every option.

### Review and publish

7. Send each `sheets/<clip>.txt` and its `audio/<clip>.mp3` to a native-speaker reviewer. They follow the instructions
   in the sheet (edit with any text editor) and send it back.
8. `npx tsx scripts/audio-review.ts apply path/to/returned-sheet.txt`. It says exactly what is missing if the sheet
   can't be applied. If the reviewer changed the level, write questions for it:
   `npx tsx scripts/audio-ingest.ts --requestion <clip-id> --levels 2+ --max-spend-usd 0.3`, then send the new
   sheet for a quick second look.
9. `npx tsx scripts/audio-review.ts list` to see where each clip stands, then
   `npx tsx scripts/audio-review.ts publish --dry-run` and `npx tsx scripts/audio-review.ts publish`. Publishing re-runs
   the server's checks and copies only passing clips to `server/audio-library/`.
10. Commit `server/audio-library/manifest.json` and `server/audio-library/audio/`, then deploy. The server logs
    `audio_library_loaded` with the clip count at start-up.

### Before relying on it

11. Review **20 clips per language**, then run
    `npx tsx scripts/audio-wer.ts --out docs/audio-wer-report.md` and commit the report.
12. **Email the conditional sources** before going beyond a closed, non-commercial pilot: radioagencia@senado.leg.br
    (language-learning use, AI transcription) and radioagencia@camara.leg.br (license version, excerpts without
    jingles). The pilot must stay free and non-commercial while Rádio Senado clips are in it.
13. Plan the **move to Cloud Storage** after about 50 clips (at 64 kbps mono a 90-second clip is about 0.7 MB, so the
    repo grows by about 35 MB per 50 clips). Implement `AudioStore` for a bucket and swap it in `BriefService`.
14. Open the PR's CI and check **End-to-end (webkit)**, which couldn't run here.

### Hosts

The ingest tool runs on your computer, so its downloads and API calls use your own network; nothing needs to be
allowed in this cloud environment. The license checks used only hosts that were already reachable (listed in
`docs/audio-licenses.md`).

### Also in this branch

- A **formatting-only commit** (`style: run prettier…`) touches 27 files across the app, including OPI and Talk
  files: line breaks and indentation only, no code changes. They already failed `format:check` on `main`, which kept
  CI red.
- `bun.lock` is unchanged (no dependencies added).
