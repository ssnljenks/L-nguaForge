# Research: real audio for DLPT Listening

Branch `research/dlpt-real-audio` · 5 December 2026 · Research only: no app code was changed.

This document answers five questions:

1. Why does Listening keep falling back to practice passages?
2. Where can real Spanish and Portuguese audio come from legally?
3. How do we turn real audio into DLPT-style questions?
4. Should the app fetch audio live, use a curated library, or do both?
5. How does each option keep to the content rules?

Each claim says how sure I am. Section 9 lists what I could not verify.

---

## 1. Executive summary

**Why it falls back today.** The app has **no working real-audio source**. The two audio feeds in `server/sources.json` are dead. On 5 Dec 2026, RNE (Spain) returned `404 Not Found`, and RTP Antena 1 (Portugal) returned an empty list, `[]`. The unit audio bank (`server/unit-bank/manifest.json`) has no entries. So Listening always uses written news text read aloud by text-to-speech (labelled "Audio generated from a real article"). At Levels 2 to 3 that text comes almost entirely from Global Voices. When no written item fits the chosen level and topic, the app uses the labelled practice passages. That happens with a narrow topic, in the minutes after a server restart, or when you are offline.

**Live fetching from broadcasters is legally weak, mainly for Spanish.** RTVE says in writing that it does not allow playback or download in apps it has no agreement with, and it forbids cutting its audio into fragments. RTP's terms forbid use outside its own platforms without RTP's consent. VOA has been mostly shut down since 2025. The best open source I found is Brazilian: **Rádio Senado**. Its podcast feeds work (100 episodes, full MP3 files, updated daily), and it allows free use with credit. Rádio Câmara is also promising (CC BY). For Spanish there is no equivalent open broadcaster. The Spanish options are UN News audio (needs permission), European Parliament and Spanish Congress speeches (terms not fully checked), and openly licensed corpora such as COERLL and CIEMPIESS.

**Recommendation: build a curated library first, then add a reviewed refresh job (option 3, "hybrid").**

- **Phase 1:** you and native-speaker helpers collect cleared clips. An improved version of the existing `scripts/unit-bank-ingest.ts` cuts, transcribes, levels and checks them. The questions are written and checked **once, before release**. Audio goes in a Cloud Storage bucket.
- **Phase 2:** a scheduled job pulls new candidates from a short allowlist of open sources (Rádio Senado first) into a review queue. Nothing goes live until a person approves it.
- **Fully live fetching (option 1) is not recommended.** The legal footing is weak, the first learner to open a passage waits 20 to 60+ seconds, transcription can push a request past the app's 60-second limit, and every server restart throws the work away.

**Costs are small.** Gemini costs about **US $0.10 per finished passage, paid once**: transcription is about $0.003 per audio minute, and the questions are a few cents. Serving audio from Cloud Storage costs roughly **$0.10, $1 and $12 a month for 10, 100 and 1,000 learners**. The real cost is people's time: native-speaker review at about 5 to 10 minutes per clip.

---

## 2. Part 1: why Listening falls back today

### 2.1 How a Listening set is built (current code)

1. **Pool** (`GET /api/dlpt/pool`, `server/routes/dlpt.ts` → `DlptService.preparePool` → `BriefService.getDlptPool`, `server/briefService.ts:758`):
   - **Real audio candidates** are items with `mediaType: 'audio'` that pass `isRealAudioCandidate` (`briefService.ts:662`). That means either a unit-bank clip with a file in `server/unit-bank/audio/`, or a feed item with a safe `audioUrl`. These are filtered by language, topic and Work focus only, **not by level**. Unit-bank clips come first, then the newest broadcasts.
   - **Text candidates** are RSS text items. With a level chosen, they must pass `excerptForLevel(text, level, 'listening', language)` (`src/utils/dlptPassage.ts`): enough words for the level, cut at a sentence end. Short items are used only if the source has `allowArticleFetch: true`, and today no enabled source does.
   - If real audio and real text together give **zero** items, the pool switches to the **built-in practice passages** (13 practice stories in `src/utils/briefLogic.ts`) and sets `practiceFallback: true`. The banner "No real news passages are available right now…" then appears.
   - With "Real audio only" (`audioPreference: 'real_only'`), there is no fallback. The set is simply empty.
2. **Lineup** (`src/utils/dlptSession.ts`, `pickClosestItem`): passages are chosen by **closeness to the target level first**. Real audio wins only when two items are equally close.
3. **Passage** (`POST /api/dlpt/passage` → `DlptService.build`):
   - **Real audio:** if there is no transcript yet, the server fetches the **first ~2.5 MB** of the episode (`server/audioFetch.ts`). It sends that slice to `gemini-3.5-transcribe`, which returns a verbatim transcript of one 35 to 120 second segment, start and end times, an ILR guess, a genre and a topic. It then writes questions from that transcript. The learner hears the original recording between those start and end times ("Real broadcast audio").
   - **Text:** the opening of the RSS text, cut to the level, is used **as is**. The browser reads it aloud with Gemini TTS or the device voice ("Audio generated from a real article").
   - **Questions:** `generateDlptQuestionsWithMetrics` makes at most 3 Gemini calls (`gemini-3.8-flash`): one to write, one regenerate if needed, and one independent answer check (`verifyAnswers`). Deterministic checks run as well: the evidence quote must be verbatim, plus checks for giveaways and duplicates. If no question survives, the passage fails, and the browser quietly swaps in the next-closest item.

### 2.2 What the feeds actually provide (measured 5 Dec 2026)

I downloaded each configured feed and ran the app's own `parseFeedXml` and `excerptForLevel` on it. "Ingested" is what the server keeps per refresh: 6 items per text feed, 12 if the feed carries full articles, 3 per audio feed.

| Feed (sources.json)      | Lang | Status                          | Items ingested | Median words in RSS text | Pass Listening L1 / 1+ / 2 / 2+ / 3      |
| ------------------------ | ---- | ------------------------------- | -------------- | ------------------------ | ---------------------------------------- |
| RNE Las Noticias (audio) | es   | **HTTP 404** (feed gone)        | 0              | –                        | 0 audio                                  |
| BBC News Mundo           | es   | OK                              | 6              | 28                       | 6 / 2 / 0 / 0 / 0                        |
| Clarín                   | es   | OK                              | 6              | 36                       | 6 / 3 / 0 / 0 / 0                        |
| El Tiempo                | es   | OK                              | 6              | 23                       | 6 / 0 / 0 / 0 / 0                        |
| Global Voices ES (CC BY) | es   | OK                              | 10             | 500 (capped)             | 8 / 9 / 10 / 10 / 10                     |
| RTP Antena 1 (audio)     | pt   | **HTTP 200, body `[]`** (empty) | 0              | –                        | 0 audio                                  |
| Global Voices PT (CC BY) | pt   | OK                              | 12             | 500 (capped)             | 11 / 12 / 12 / 12 / 12                   |
| BBC News Brasil          | pt   | OK                              | 6              | 23                       | 6 / 0 / 0 / 0 / 0                        |
| Público (feedburner)     | pt   | OK                              | 6              | 28                       | 6 / 2 / 0 / 0 / 0                        |
| **Spanish total**        |      |                                 |                |                          | **26 / 14 / 10 / 10 / 10 text, 0 audio** |
| **Portuguese total**     |      |                                 |                |                          | **23 / 14 / 12 / 12 / 12 text, 0 audio** |

These counts are **before** topic and Work-focus filters, and they assume all items stay in the cache. One refresh adds up to about 50 items. The cache holds 150 items across both languages, so totals grow over a day and then level off.

### 2.3 The exact reasons for fallback, in order of impact

1. **Zero real audio (main cause, high confidence).** Both audio feeds are dead and the unit bank is empty. Every Listening passage is therefore TTS of written text or a practice passage. Even when the feeds worked, audio was capped at **3 items per feed per refresh**, and there is only one audio feed per language.
2. **Levels 2, 2+ and 3 depend on one publisher (high confidence).** BBC, Clarín, El Tiempo and Público RSS items are 1 to 2 sentence teasers of 23 to 36 words, so they qualify only for Level 1 and 1+. At Level 2 and above, Global Voices is the only real source, with about 10 to 12 items per language. Global Voices' Spanish and Portuguese sites mostly publish **volunteer translations** of English stories (medium confidence). That is real published text, but not native broadcast language.
3. **Topic filter (high confidence, not measured).** Choose a topic such as `security` or `economy` at Level 2+ and the 10 to 12 Global Voices items often contain none. Real items drop to zero, and the practice passages are served. Work focus (off by default) narrows the pool further, because it needs AI-tagged military domains.
4. **Cold start or restart (high confidence).** The cache lives only in server memory. After any restart or deploy it holds only the practice items until the first feed refresh finishes. That refresh runs Gemini analysis in batches of 4 for about 50 items. Cloud Run is set to `cpu-throttling: 'true'`, so the refresh only makes progress while some request is open. A learner who opens DLPT in that window gets practice passages.
5. **Even working audio would rarely be picked (high confidence).**
   - Feed audio items get their level from the **episode title and description only**. The default is `2+`. The model never hears the audio at ingest.
   - `pickClosestItem` picks by level distance first. At Level 1, 1+ or 3, a text item labelled at the exact level beats a broadcast labelled `2+`.
6. **First-open timeouts would drop real audio (high confidence from code, not observed).**
   - The first learner to open an audio item waits for the audio download, then transcription (`BUDGETS.standard`: up to 42 s), then question writing (up to about 34 s), then the answer check.
   - The browser gives up after 60 s (`src/services/api.ts:359`). The question-writing time guards do not count transcription time.
   - A timeout makes the browser drop the passage and use the next one, which is usually TTS text.
7. **The opening 2.5 MB is a weak slice (medium confidence).** For Rádio Senado's _A Voz do Brasil_ (about 260 kbps), 2.5 MB is about **77 seconds**. The opening of a news show is jingle, station ID and headlines. Transcription can only pick a segment from inside that slice.
8. **Offline (high confidence).** Offline sets use saved passages. Saved real-audio passages store the questions and transcript, but the service worker does not cache `/api/dlpt/audio/...`, so their audio will not play offline.

Also note: `server/sources.README.md` still says feed audio "is not used yet". That is out of date since commit `07d81bd`. And `server/unit-bank/README.md` suggests DLI GLOSS as a source. I could not find GLOSS reuse terms (see 3.3), so I would remove that suggestion until it is confirmed.

---

## 3. Part 2: sources of real audio

### How to read the tables

- **Store?** means whether the terms let us download a copy, cut it, and serve it from our own storage, as opposed to only linking to it.
- **AI processing**: almost no source's terms mention AI transcription. Where a license is CC or public domain, transcription and question writing are ordinary uses. Where the terms are "free for broadcasters with credit", that is an interpretation; get it confirmed in writing.
- **Gemini free tier:** the free tier "uses data to improve products". Third-party audio should be sent only on the **paid tier**.
- **ILR range** is my estimate from the speech style, not a measured fact.
- **Confidence** is how sure I am about the terms, not about quality.

### 3.1 Portuguese

| Source                                                                                    | Variety                                       | Terms (reuse / AI)                                                                                                                                                                                                         | Store?                                            | Transcript?                                                | Style, likely ILR                                                                      | Quality / updates                                                                         | Confidence                                   | Verdict                                                                                    |
| ----------------------------------------------------------------------------------------- | --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------ |
| **Rádio Senado** (Brazil): podcast feeds `www12.senado.leg.br/radio/1/<show>/podcast.xml` | BR, speakers from every state                 | FAQ: MP3s for "uso livre e gratuito", and excerpts are allowed if "Rádio Senado" is credited. The registration page says "é vedado o uso comercial". AI not mentioned.                                                     | Yes, for non-commercial use with credit (confirm) | No verbatim transcript. Some shows have related text news. | News bulletins, interviews, debates, _A Voz do Brasil_. ILR 2 to 3.                    | Studio quality. **Feed verified working: 100 items, full MP3, newest 4 Dec 2026.** Daily. | Medium-high                                  | **Best candidate. Confirm by email first.**                                                |
| **Rádio Câmara** (Brazil)                                                                 | BR                                            | Partner page: "licença Creative Commons BY". Station jingles must not be cut or changed. Excerpts must be credited "feito pela Rádio Câmara". Third-party pieces are BY-ND (no edits). Legislative **video** is CC BY 4.0. | Yes (CC BY); avoid BY-ND pieces                   | No                                                         | News, reports, interviews. ILR 2 to 3.                                                 | MP3 downloads, studio quality. No RSS feed found.                                         | Medium (the CC BY statement dates from 2014) | **Good.** Collect by hand into the library.                                                |
| **EBC Radioagência Nacional / Agência Brasil**                                            | BR                                            | Reproduction allowed "para veículos de comunicação com fins jornalísticos" with credit. Partner-agency material excluded. The repo already flags that it needs EBC's written OK.                                           | Only with permission                              | No (text news exists)                                      | Radio news. ILR 2 to 2+.                                                               | Good, daily                                                                               | Medium                                       | Email EBC (already on your list)                                                           |
| **ONU News Português** (UN News audio)                                                    | Mixed Lusophone (BR, PT, Angola, Mozambique…) | Free MP3 for broadcasters with credit, and "advise the UN". Some uses may carry fees. Contact mediapartnerships@un.org.                                                                                                    | Ask                                               | Text summaries; not verbatim (unverified)                  | International news, interviews. ILR 2 to 3.                                            | Good, frequent                                                                            | Medium                                       | Ask the UN. Good for dialect variety.                                                      |
| **Rádio USP / Jornal da USP**                                                             | BR (São Paulo)                                | Free reproduction with credit to Rádio USP and the authors (contact page). AI not mentioned.                                                                                                                               | Probably, with credit                             | No                                                         | Science and university interviews. ILR 2+ to 3.                                        | Good                                                                                      | Medium-low                                   | Review terms. Good for science topics.                                                     |
| **RTP Antena 1** (Portugal)                                                               | PT-PT                                         | Terms: no use outside RTP platforms "without prior express consent". Feed in `sources.json` returns `[]`.                                                                                                                  | **No**                                            | No                                                         | News bulletins. ILR 2 to 3.                                                            | Good                                                                                      | Medium                                       | **Remove from feeds.** Request permission only if PT-PT stays a gap.                       |
| **European Parliament plenary** (Portuguese MEPs speaking their own language)             | PT-PT                                         | EP legal notice: reuse with "© European Union, [year] – Source: European Parliament". Third-party material excepted.                                                                                                       | Probably                                          | Verbatim reports exist for plenary (not checked for PT)    | Formal political speeches. ILR 2+ to 3+.                                               | Good, weekly in session                                                                   | Medium-low                                   | Promising for PT-PT at Level 3. Use only **original-language** speech, never interpreters. |
| **Assembleia da República** (Portugal)                                                    | PT-PT                                         | No reuse terms found                                                                                                                                                                                                       | Unknown                                           | Diário da AR (transcript)                                  | Debates. ILR 3.                                                                        | Good                                                                                      | Low                                          | Ask before use                                                                             |
| **CORAA / NURC-SP** corpora                                                               | BR (+4.6 h PT-PT)                             | CC BY-NC-ND 4.0. "No derivatives" makes cutting clips risky.                                                                                                                                                               | Risky                                             | **Yes, manually validated**                                | Spontaneous conversation, interviews, TEDx. ILR 1+ to 3.                               | Varies (old NURC tapes are noisy)                                                         | High (license)                               | Research and calibration only, unless the authors allow clips                              |
| **Mozilla Common Voice PT**                                                               | BR + PT                                       | CC0                                                                                                                                                                                                                        | Yes                                               | Yes                                                        | **Single read sentences.** Not DLPT-like.                                              | Varies, phone mics                                                                        | High                                         | Not useful for DLPT                                                                        |
| **MLS / LibriVox PT**                                                                     | Mostly BR                                     | CC BY 4.0 / public domain                                                                                                                                                                                                  | Yes                                               | Yes (MLS)                                                  | Read-aloud old literature. ILR 3, archaic.                                             | Varies                                                                                    | High                                         | Marginal                                                                                   |
| **VOA Português**                                                                         | Mostly African PT                             | US federal works are public domain (except third-party material); service largely shut down 2025                                                                                                                           | Archive copies only                               | Sometimes                                                  | News. ILR 2 to 2+.                                                                     | –                                                                                         | Low                                          | Archive only, check each item                                                              |
| **Commissioned recordings** (your native-speaker helpers)                                 | Any (fills PT-PT and regional gaps)           | You own them with a signed release                                                                                                                                                                                         | Yes                                               | You make it                                                | Announcements, voicemails, ads, service dialogues, opinions. Best for **ILR 1 to 2+**. | You control it                                                                            | High                                         | **Recommended for Levels 1 to 2 and dialect gaps**                                         |

### 3.2 Spanish

| Source                                                                          | Variety                      | Terms (reuse / AI)                                                                                                                                                                                                                                                              | Store?                                     | Transcript?                                     | Style, likely ILR                                                                | Quality / updates                                         | Confidence  | Verdict                                                        |
| ------------------------------------------------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | ----------------------------------------------- | -------------------------------------------------------------------------------- | --------------------------------------------------------- | ----------- | -------------------------------------------------------------- |
| **RNE / RTVE** (Spain)                                                          | ES-ES                        | RTVE does not allow playback or download in apps it has no agreement with. Content must stay whole: no editing or fragmenting, no derivative works. There is a complaint file at the CNMC regarding open-source podcast apps. The URL in `sources.json` returns 404.            | **No**                                     | No                                              | News. ILR 2 to 3.                                                                | Excellent                                                 | Medium-high | **Remove from feeds. Link only.**                              |
| **Noticias ONU** (UN News audio, Spanish)                                       | International / LatAm        | Same UN terms as Portuguese                                                                                                                                                                                                                                                     | Ask                                        | Text summaries                                  | News, interviews. ILR 2 to 3.                                                    | Good, frequent                                            | Medium      | **Ask the UN.** The best broadcast-style Spanish option.       |
| **European Parliament plenary** (Spanish MEPs, original language)               | ES-ES                        | EP legal notice credit line, as above. **VoxPopuli** (a dataset built from EP speeches): 166 h transcribed Spanish, CC0 on the dataset card, but raw audio is "subject to the EP legal notice".                                                                                 | Probably                                   | Yes (VoxPopuli segments are short)              | Formal speeches. ILR 2+ to 3+.                                                   | Good                                                      | Medium-low  | Promising for Level 3 Peninsular. Original language only.      |
| **Congreso de los Diputados**                                                   | ES-ES                        | Aviso legal: site information "es susceptible de reutilización" if not altered, plus other conditions I could not read. Interpreter recordings are banned. Under Spanish law (LPI art. 13, art. 33) speeches in parliament are protected works with a news-reporting exception. | Unclear                                    | **Diario de Sesiones** (official transcript)    | Debates. ILR 3 to 3+.                                                            | Good                                                      | Low         | Have the aviso legal read (or ask a lawyer)                    |
| **COERLL Spanish Proficiency Exercises** (UT Austin)                            | Many LatAm countries + Spain | COERLL says its materials are under "a Creative Commons license". Sources disagree on CC BY vs BY-NC.                                                                                                                                                                           | Probably (with attribution)                | Yes (transcripts on site)                       | Short native-speaker clips doing set tasks, graded by ACTFL level. ILR 0+ to 2+. | Clean                                                     | Medium      | **Good for Levels 1 to 2+.** Confirm which CC license.         |
| **CIEMPIESS** (UNAM radio, Mexico)                                              | MX                           | CC BY-SA 4.0 (Hugging Face and original README). The LDC-distributed copies have the LDC agreement instead.                                                                                                                                                                     | Yes, but ShareAlike: clips must stay BY-SA | **Yes** (segmented)                             | Spontaneous university radio talk. ILR 2 to 3.                                   | Broadcast quality; segments are short and need re-joining | Medium      | Good LatAm spontaneous speech. Use the Hugging Face (CC) copy. |
| **Spanish in Texas Corpus / SpinTX**                                            | US bilingual                 | Registration plus code of ethics; "non-commercial"                                                                                                                                                                                                                              | Yes, non-commercial                        | **Yes**                                         | Interviews. ILR 1+ to 2+.                                                        | Good                                                      | Medium      | OK for heritage/US Spanish; non-commercial only                |
| **US federal Spanish audio** (e.g. CDC en español podcasts)                     | US / neutral LatAm           | Works by US federal employees are not copyrighted (17 U.S.C. §105). Check each item for third-party parts.                                                                                                                                                                      | Yes                                        | Sometimes                                       | Health briefings. ILR 1+ to 2+.                                                  | Good, low volume                                          | Medium      | Small but clean source                                         |
| **VOA Noticias**                                                                | LatAm                        | Public domain federal works (except third-party); mostly shut down since 2025                                                                                                                                                                                                   | Archive copies                             | Sometimes                                       | News. ILR 2 to 2+.                                                               | –                                                         | Low         | Archive only                                                   |
| **Radio Nacional Argentina, IMER (MX), Radio UNAM, RTVC (CO), Canal UNED (ES)** | Various                      | Terms not found                                                                                                                                                                                                                                                                 | Unknown                                    | No                                              | News, culture, lectures                                                          | Good                                                      | Low         | Ask before use. Do not scrape.                                 |
| **Common Voice ES**                                                             | Many                         | CC0 (2,275 h recorded, 593 h validated, v25)                                                                                                                                                                                                                                    | Yes                                        | Yes                                             | Single read sentences                                                            | Varies                                                    | High        | Not useful for DLPT                                            |
| **MLS / LibriVox ES**                                                           | Mixed                        | CC BY 4.0 / public domain                                                                                                                                                                                                                                                       | Yes                                        | Yes (MLS)                                       | Read-aloud literature                                                            | Varies                                                    | High        | Marginal                                                       |
| **Spoken Wikipedia / Wikimedia Commons**                                        | Mixed                        | Usually CC BY-SA (check each file)                                                                                                                                                                                                                                              | Yes                                        | Article text exists (may not match the reading) | Articles read aloud; Lingua Libre is single words                                | Varies                                                    | Medium      | Marginal                                                       |
| **Internet Archive**                                                            | Mixed                        | Varies per item; many uploads are not the owner's                                                                                                                                                                                                                               | Only with a clear owner license            | Rarely                                          | Anything                                                                         | Varies                                                    | Low         | Only items uploaded by the rights holder with a clear license  |
| **Commissioned recordings**                                                     | Any                          | Signed release                                                                                                                                                                                                                                                                  | Yes                                        | You make it                                     | As for Portuguese                                                                | You control it                                            | High        | **Recommended for Levels 1 to 2 and dialect gaps**             |

### 3.3 Sources to avoid or treat carefully

- **YouTube**: excluded by your rule.
- **DLI GLOSS**: no reuse terms found. It is official DoD instructional material and close to official test-prep content. Do not copy it into the app.
- **Real DLPT, OPI or ILR test samples**: never use them.
- **Any source whose terms forbid reuse or automated access** (RTVE, RTP as written): link to the publisher's page instead.
- **"No derivatives" licenses** (CORAA, TV Câmara non-legislative content, Rádio Câmara third-party pieces): cutting a clip out of a longer work may count as an adaptation. Avoid unless the owner agrees.
- **ShareAlike licenses** (CIEMPIESS, Wikimedia): the clip must be shared under the same license. Our questions are a separate work, but show the license on the clip.

---

## 4. Part 3: turning real audio into DLPT-style questions

### 4.1 (a) Transcribing with Gemini

These figures come from the current Gemini API docs, read 5 Dec 2026.

| Item                        | Value                                                                                                                                 |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Model in `server/config.ts` | `transcribe: 'gemini-3.5-transcribe'` (listed on the models page)                                                                     |
| Price                       | Audio in **$0.003/min**, text out about **$0.002/min**, so **≈ $0.005 per audio minute**. Free tier available, but it uses your data. |
| Features (docs)             | "Speaker diarization, word-level timestamps" are included in 3.5 Transcribe                                                           |
| Formats                     | wav, mp3, aiff, aac, ogg, flac, m4a, opus, webm and others. Audio is downsampled to 16 kbps mono.                                     |
| Limits                      | Up to 9.5 h of audio per prompt. **Inline requests up to 20 MB in total**; larger files go through the Files API.                     |
| Token rate                  | 32 tokens per second (1 minute ≈ 1,920 tokens). Some pricing rows use 25 tokens per second.                                           |
| Clipping                    | `start_offset` / `end_offset` lets you send a whole file and bill only a window                                                       |
| Languages / accuracy        | **Not documented.** No Spanish or Portuguese error rate is published.                                                                 |

How to use it:

- **Transcribe the whole clip once, at ingest**, not on the learner's first open. Ask for word-level timestamps and speaker labels.
- Today the code sends only the opening 2.5 MB, inline, and asks for one segment. For a library, send the full file (up to 20 MB inline, or via the Files API) and get a timed transcript of all of it. Cutting is then done by our own code (4.5).
- Run a **pilot**: 20 clips per variety (LatAm ES, ES-ES, BR, PT-PT), each with a human transcript. Measure word error rate. That will settle accuracy for our sources. Expect it to be good on studio news and worse on noisy, overlapping, or strongly regional speech. That expectation is not verified.

### 4.2 (b) Questions from the transcript (existing pipeline)

The current pipeline fits real audio once the transcript is the "source passage". Nothing in the prompt changes except that it already says "heard twice, not read".

- `buildQuestionPrompt` keeps level guidance, question types per level (`QUESTION_TYPES_BY_LEVEL`) and trap types.
- `validateDlptQuestions` requires the evidence quote to be a verbatim span of the passage. With a timed transcript, that quote can also be mapped to a **time in the audio**, so the review screen can play the exact evidence.
- `qualityProblem` and `verifyAnswers` add an independent answer check.
- **Key change for a library:** run the pipeline **once per clip and target level, offline**, and save the questions with the clip. There is then no 6-hour expiry, no rebuild after a restart, and no wait for learners.

Cost per run: about 5k input and 3.5k output tokens on `gemini-3.8-flash` over at most 3 calls. That is ≈ **$0.017 at 2026 prices** ($0.75 / $3.75 per million tokens), or ≈ **$0.035 from 1 Jan 2027** ($1.50 / $7.50). These token counts are estimates; the server logs (`dlpt_questions`) would give real numbers.

### 4.3 (c) Questions straight from the audio

A multimodal model can listen and write questions directly. I would **not** make this the main path:

- The verbatim-quote check, the strongest safeguard we have, needs a text passage.
- Mistakes are harder to audit. A reviewer would have to re-listen to check every item.
- It costs more per run, because the audio is re-sent with each call.

Where it helps: **listening-specific "speaker attitude" items**, such as tone, irony, hesitation or emphasis. These are often invisible in a transcript. A good pattern:

1. Give the model **both** the audio and the checked transcript.
2. Require the evidence quote to be from the transcript, with a timestamp.
3. Let the model use tone of voice as extra evidence.
4. Have a human check those items.

### 4.4 (d) Checking that transcript and questions are correct

| Check                 | How                                                                                                                                                                                                                            | When                                                                  |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| Transcript, automatic | Transcribe a second time with a different model (e.g. `gemini-3.8-flash` given the audio) and compare the two word by word. Flag any segment where they disagree on more than about 3–5% of words.                             | Every clip                                                            |
| Transcript, human     | A native speaker listens with the transcript and fixes it (about 1.5× the clip length)                                                                                                                                         | **Every clip in Phase 1**; later every flagged clip plus a 20% sample |
| Questions, automatic  | Existing schema, verbatim-quote, quality and duplicate checks, plus `verifyAnswers`. Optionally a third check by a different model family that answers **from the audio only**. Drop items it gets wrong when it is confident. | Every item                                                            |
| Questions, human      | A native speaker or teacher reads each item. Is the key right? Is exactly one answer right? Is it fair to listening? Is it at the level? Approve, edit the English wording, or reject.                                         | Every item before it goes live                                        |
| Live feedback         | Learners can report a bad item. Track items most learners miss or that have suspicious answer patterns.                                                                                                                        | Ongoing                                                               |

### 4.5 Estimating the ILR level of a passage

ILR level is about the **kind of text and what the listener must do**, not only difficulty. Use a scored mix of measures, then a human makes the final call:

| Signal                | How to measure                                                                                                                                                                                                             | Rough guide (to be calibrated)                                                    |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Text type and purpose | Model rating against the public ILR Listening skill descriptions: L1 short announcements or simple exchanges; L2 factual reports and narration; L3 argument, hypothesis, opinion, implied meaning; L3+ allusion and nuance | Main signal                                                                       |
| Speech rate           | Syllables per second from word timestamps. Spanish and Portuguese are naturally fast.                                                                                                                                      | Slower and clear for L1 to 1+; normal news pace for L2; fast or unscripted for L3 |
| Vocabulary            | Share of words outside the 2,000 / 5,000 most frequent (from a frequency list)                                                                                                                                             | Higher share means a higher level                                                 |
| Structure             | Sentence length, subordinate clauses, connectives, references back to earlier speech                                                                                                                                       | More complex means a higher level                                                 |
| Information density   | Facts per minute; amount that must be inferred                                                                                                                                                                             |                                                                                   |
| Delivery              | Number of speakers, overlap, noise, regional accent, studio vs phone                                                                                                                                                       | Spontaneous multi-speaker or noisy raises the level                               |
| Topic                 | Concrete and everyday vs abstract policy                                                                                                                                                                                   |                                                                                   |

Practical process:

1. Compute the measures automatically.
2. Ask the model for a level **with reasons**.
3. A native or experienced reviewer confirms.
4. Calibrate with 30 to 50 clips that two reviewers rate independently, and keep notes where they disagree.

Store both the machine estimate and the human level. Only the human level is shown to learners.

### 4.6 Cutting long audio into DLPT-length passages

Targets from `src/utils/dlptPassage.ts`: Listening about 45 words at L1, 120 at L2, 170 at L2+ and 230 at L3. The maximum is about 2.5 min (330 words) for Spanish and 2 min (260 words) for Portuguese.

1. Get a timed transcript of the whole recording, with speaker labels.
2. Remove music, jingles and station IDs using silence and music detection. If a license requires the station jingle to stay (Rádio Câmara), keep it unchanged or ask the station.
3. Find candidate segments that start at a sentence or turn boundary and end at a sentence end. Each should be one complete story or exchange that matches the target length for its level.
4. Cut with `ffmpeg`, adding about 0.3 s of padding and a short fade. Re-encode to mono MP3 at 64 kbps (≈ 0.5 MB per minute) or Opus at 32 kbps.
5. Store the clip's own transcript (the matching slice of the full timed transcript), the source link, the original timestamps, and the license.

---

## 5. Part 4: architecture options

### 5.1 The options

1. **Live fetch.** The app finds, downloads, transcribes and builds questions on demand. This is today's design, plus more feeds.
2. **Curated library.**
   - You and native-speaker helpers collect cleared recordings.
   - An ingest script cuts, transcribes, levels, tags and writes questions. Tags cover language, dialect, level, topic, genre, license and source link.
   - A reviewer approves each item.
   - The app serves the approved items.
3. **Hybrid.** The curated library, plus a scheduled job that pulls **candidates** from an allowlist of approved open sources. The job processes them like option 2 and puts them in a review queue; a human approves before anything goes live.

### 5.2 Comparison

Cost assumptions:

- A learner does about 100 listening passages a month (about 3 eight-passage sets a week). Each clip is about 2 min, ≈ 1 MB at 64 kbps.
- Gemini prices are from the docs (2027 rates, which are higher).
- Cloud Storage storage and internet egress are **approximate list prices that I did not re-check**: about $0.02 per GB-month to store and about $0.12 per GB to send.
- These costs are **on top of** the existing Cloud Run instance (min = max = 1), which runs either way.

|                                                             | 1. Live fetch                                                                                                                                                                                                                                                 | 2. Curated library                                                                                                                                                                      | 3. Hybrid (recommended)                                                                                                                                                |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Legal risk**                                              | **High.** It needs sources whose terms allow automated download, cutting and AI processing. RTVE and RTP do not. Every new feed is a fresh risk, with no human check.                                                                                         | **Low.** Every item is checked before use, with its license stored.                                                                                                                     | **Low.** Only allowlisted sources are pulled, and a human approves each item.                                                                                          |
| **Gemini cost / month**                                     | Grows with use. Each item and level is rebuilt after each 6-hour cache expiry and after every restart. Rough guess: **$5–30 (10 learners), $30–100 (100), $150–1,000+ (1,000)**. Daily cap `GEMINI_DAILY_CALL_CAP=3000` would be hit at about 1,000 learners. | **Fixed by how much content you add:** ≈ $0.10 per finished passage once. E.g. 300 passages ≈ $30 one-time, and 40 new per month ≈ $4/month. **The same at 10, 100 or 1,000 learners.** | Library cost plus the job processing rejected candidates too: ≈ **$5–20/month**, whatever the number of learners                                                       |
| **Storage + egress / month**                                | Audio comes from publishers, so it is near $0 for us, but it uses their bandwidth                                                                                                                                                                             | 300 clips ≈ 300 MB (< $0.01 to store). Egress ≈ **$0.12 (10), $1.20 (100), $12 (1,000)**.                                                                                               | Same as 2                                                                                                                                                              |
| **Latency on a phone**                                      | Cached: < 1 s. **First open: 20–60+ s, and it can time out at 60 s.**                                                                                                                                                                                         | **< 1 s** for questions; 1–2 s to start ~1 MB of audio on 4G                                                                                                                            | Same as 2                                                                                                                                                              |
| **Offline**                                                 | Poor: audio isn't cached and depends on the publisher                                                                                                                                                                                                         | **Good:** clips and questions can be pre-downloaded into the browser cache for offline sets (needs a service-worker rule)                                                               | Same as 2                                                                                                                                                              |
| **Where audio lives**                                       | Publisher servers, sliced into server memory (20-slice cache, 2.5 MB each)                                                                                                                                                                                    | **Cloud Storage bucket** (recommended). The repo holds only the manifest. Repo is fine for a starter set under ~50 MB.                                                                  | Same as 2                                                                                                                                                              |
| **Your maintenance**                                        | Constant: feeds break silently (both of today's have), terms change, nobody reviews quality                                                                                                                                                                   | Collecting and reviewing: ~5–10 min per clip for a native speaker, plus your time to manage it                                                                                          | Library work plus watching a review queue (~1–2 h/week)                                                                                                                |
| **Quality control**                                         | Automatic checks only                                                                                                                                                                                                                                         | Human-checked transcript, level and questions                                                                                                                                           | Human-checked                                                                                                                                                          |
| **Fit with Cloud Run (1 instance, 512 MiB, CPU throttled)** | Poor. In-memory cache and transcripts are lost on every restart. Background work stalls under CPU throttling. Large buffers use memory.                                                                                                                       | **Good.** Nothing expensive at request time. A restart just reloads the manifest. Audio streams from storage, not memory.                                                               | Good. The refresh runs as a separate **Cloud Run Job** started by **Cloud Scheduler**, not inside the web instance.                                                    |
| **Fit with `sources.json`**                                 | It is the source list                                                                                                                                                                                                                                         | Not needed for audio. `server/unit-bank/manifest.json` becomes the library index (or moves to the bucket).                                                                              | `sources.json` becomes the **allowlist** of approved audio sources, with new fields such as `licenseReviewedOn`, `mayStore`, `mayCut`, `creditText` and `keepJingles`. |

### 5.3 Where to keep the audio files

| Place                                              | Good for                                                                  | Problems                                                                                                                                                                                  |
| -------------------------------------------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Git repo** (`server/unit-bank/audio/`, as today) | A first set of up to ~50 clips (< 50 MB), with no setup                   | GitHub rejects files over 100 MB and dislikes large repos. Every deploy image grows. Every byte is read into memory per request (`fs.readFileSync`). Audio is public if the repo ever is. |
| **Cloud Storage bucket** (recommended)             | Hundreds or thousands of clips. Cheap, durable and separate from deploys. | Small setup: bucket, service account, and either the server streaming from the bucket or short-lived signed URLs                                                                          |
| **Inside Cloud Run** (container disk or memory)    | Nothing                                                                   | Lost on restart; memory limit 512 MiB                                                                                                                                                     |

### 5.4 Recommendation

**Option 3 (hybrid), built in order: library first, then the reviewed refresh job.**

- The **library** fixes the fallback problem for good. Every level and topic can be stocked on purpose, including the Level 1 and 1+ material that broadcasts rarely give you.
- The **scheduled refresh** keeps it current, but only from sources whose terms you have checked, and only after review.
- Fully **live fetch** should be retired for audio.

---

## 6. Part 5: content rules and how the plan keeps them

| Rule                                                            | How the plan keeps it                                                                                                                                                                                                       |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unclassified, open-source only                                  | Only public broadcasts, CC or public-domain material, or your own commissioned recordings. Each item stores its license and a `licenseReviewedOn` date. Ingest refuses items with no license.                               |
| No real DLPT or OPI items; no copying official test content     | Don't use DLI GLOSS, DLPT samples or ILR test material. Reviewers confirm on each item. Questions are written fresh by the AI in DLPT _style_ only, labelled "practice items, not real DLPT items" (already in the prompt). |
| Attribution and license on every item                           | The manifest requires `sourceName`, `sourceUrl`, `licenseName` and `licenseUrl`, plus the exact credit wording (e.g. "Produção: Rádio Senado", "feito pela Rádio Câmara"). The UI already shows source and license lines.   |
| AI writes only questions; never rewrites or invents the passage | The passage is the original recording. The transcript is a verbatim record of it, checked by a human, and never "cleaned up". Cutting happens only at sentence or turn boundaries. The existing verbatim-quote check stays. |
| Work focus off by default                                       | Unchanged (`src/utils/dlptSetup.ts` default `workFocus: false`). Library tags may include domains, but they are used only when the learner turns Work focus on.                                                             |
| All Gemini calls server-side                                    | Ingest and refresh run as server-side scripts or Cloud Run Jobs with the API key in Secret Manager. The browser only receives finished items and audio. Use the **paid** Gemini tier for third-party audio.                 |

---

## 7. Recommended plan in phases

Effort is for one developer working with Claude. These are rough estimates; review time by native speakers is separate.

| Phase                              | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Effort                                                         | Outcome                                                   |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | --------------------------------------------------------- |
| **0. Quick fixes** (later code PR) | Disable the two dead audio feeds; update `sources.README.md`; remove the GLOSS suggestion; show _why_ a set fell back (topic, no audio, restarting); rank real audio ahead of text when it is within one level; count transcription time in the 60 s budget                                                                                                                                                                                                                                                                                                                           | 1–2 days                                                       | Honest UI; no false hope from dead feeds                  |
| **1. Library v1**                  | Extend `scripts/unit-bank-ingest.ts`: (a) take a long file plus source metadata; (b) timed transcript; (c) silence/music detection; (d) suggest segments by level; (e) cut with ffmpeg; (f) second-model transcript check; (g) write and verify questions per target level, **stored in the manifest**; (h) export a review sheet. Add a review step (start with a CSV or Markdown file; a small admin page later) and a Cloud Storage bucket. Serve stored questions without calling Gemini at request time. Start with **~40 clips per variety** (≈160), spread over levels 1 to 3. | 1.5–2.5 weeks dev + reviewer time (~160 clips × ~8 min ≈ 21 h) | Listening never falls back for the main levels and topics |
| **2. Offline audio**               | Service-worker rule to cache library clips; "download this set" button                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | 2–3 days                                                       | Sets work on a plane                                      |
| **3. Reviewed refresh**            | Cloud Run Job + Cloud Scheduler (weekly): pull new episodes from allowlisted feeds (Rádio Senado first, then any source that gives written permission), run the Phase 1 pipeline, and put results in a "pending" queue. A reviewer approves them in batch.                                                                                                                                                                                                                                                                                                                            | 1–1.5 weeks                                                    | ~10–20 fresh clips per week without breaking rules        |
| **4. Fill the gaps**               | Commissioned native recordings for L1 to 1+ (announcements, voicemails, ads, service exchanges) and for thin varieties (Peninsular Spanish, European Portuguese, Caribbean and Andean Spanish). Simple release form. Unscripted or lightly prompted, not read aloud.                                                                                                                                                                                                                                                                                                                  | Ongoing; ~2–4 h per helper per batch                           | Balanced level and dialect coverage                       |
| **5. Calibrate**                   | Pilot error-rate test (4.1). Level calibration with two raters (4.5). Track learner results per item.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | 3–5 days spread out                                            | Trustworthy levels and transcripts                        |

---

## 8. Risks and open questions

**Risks**

1. **License misreading.** "Free for broadcasters" is not the same as "free for an app". Get written confirmation from Rádio Senado, Rádio Câmara, the UN and EBC, and keep the emails.
2. **Non-commercial terms.** Several sources (Rádio Senado's registration page, SpinTX, CORAA, possibly COERLL) are non-commercial. If LinguaForge ever charges money, those items must come out. Tag them now.
3. **Spanish is thin.** There is no confirmed open Spanish broadcaster. Until UN or Congreso permission arrives, Spanish relies on COERLL, CIEMPIESS, EP speeches, US federal audio and commissioned recordings.
4. **Transcript errors** on regional or noisy speech. Mitigated by the second-model comparison and human review.
5. **Level drift.** AI level guesses can be wrong; human calibration is needed.
6. **Reviewer availability** is the real bottleneck.
7. **Gemini free tier** trains on inputs, so third-party audio must go through the paid tier only.
8. **Price change on 1 Jan 2027.** `gemini-3.8-flash` doubles in price. This hardly matters for a library, because costs are paid once per item.
9. **Interpreted audio.** European Parliament and Congreso interpreter channels are not native speech, and Congreso bans their reuse. Use only floor/original-language audio.

**Open questions for you**

1. Will LinguaForge always be free and non-commercial? This decides which sources are allowed.
2. Which varieties matter most to your unit (e.g. Caribbean or Andean Spanish, Brazilian regional)? This decides recruiting and sourcing.
3. Target size: how many clips per level and variety before launch (I suggest 40 per variety to start)?
4. Should learners see the transcript after answering? It is already shown in Practice and results. Some licenses may want only excerpts.
5. Cloud Storage bucket: which GCP project and region (same as Cloud Run)?

---

## 9. What I could not verify

- **Rádio Senado's full terms page** (`radioagencia/termos-de-uso`) timed out twice. My reading comes from its FAQ and registration pages, which **contradict each other** on commercial use.
- **Rádio Câmara's CC BY statement** comes from the partner page and a **2014** press release. I found no current consolidated terms and no RSS feed.
- **COERLL Spanish Proficiency Exercises license**: CC BY vs CC BY-NC is unclear.
- **UN News audio terms** for Spanish and Portuguese specifically, and whether a language-learning app counts as a permitted use.
- **European Parliament Multimedia Centre** audio reuse terms, beyond the general legal notice.
- **Congreso de los Diputados** full reuse conditions (only the first condition was visible).
- **Terms** for Radio Nacional Argentina, IMER, Radio UNAM, RTVC, Canal UNED and Assembleia da República: none found.
- **Gemini accuracy** for Spanish and Portuguese, and which languages audio understanding officially supports: not documented.
- **Gemini prices**: the TTS and `gemini-3.1-flash-lite` rows were read from a summary of the pricing page, not quoted directly. The `gemini-3.5-transcribe` and `gemini-3.8-flash` prices were read directly.
- **Google Cloud Storage and egress prices**: from memory, not re-checked.
- **The 6-hour rebuild cost** of live fetch: estimated from token guesses, not from your server logs.
- **Global Voices is mostly translated**: medium confidence, from general knowledge of the project, not checked per article.
- I did not test whether **Gemini 3.5 Transcribe's word-level timestamps** are accurate enough for cutting. The pilot in Phase 5 should check this.

---

## 10. What Steven needs to do

**Terms to review or request (send emails, keep replies on file)**

1. **Rádio Senado**: read `www12.senado.leg.br/radioagencia/termos-de-uso`. Email to confirm a free, non-commercial language-learning app may store clips, cut excerpts, transcribe them with AI and show credit "Produção: Rádio Senado". _Highest priority._
2. **Rádio Câmara**: confirm CC BY still applies, whether cutting excerpts is fine if jingles are not modified, and the credit wording.
3. **UN News (Spanish + Portuguese audio)**: email mediapartnerships@un.org with the same questions. This is the best hope for broadcast-style Spanish.
4. **EBC (Radioagência Nacional / Agência Brasil)**: written permission. This was already on your list for the text feed.
5. **COERLL (UT Austin)**: confirm the exact CC license for Spanish Proficiency Exercises; coerll@austin.utexas.edu.
6. **European Parliament** and **Congreso de los Diputados**: read their legal notices, or ask a lawyer about Spanish LPI art. 33 for parliamentary speeches.
7. Optional, if you want them: ask **RTP** and **RTVE** for permission. Expect RTVE to say no. Until then, **link only**.

**People to recruit**

- Four native-speaker reviewers: **Latin American Spanish, Peninsular Spanish, Brazilian Portuguese, European Portuguese.** About 2–4 hours a week each in Phase 1 (about 160 clips × about 8 minutes).
- Optionally, two or three more native speakers per language to **record** Level 1 and 1+ material in other dialects. Each needs a signed release; I can draft a one-page form.
- One experienced ILR rater or teacher, if possible, for level calibration.

**Accounts, keys and budget**

- Gemini on the **paid tier** for ingest. Budget about **$10–30 a month** (one-time ingest of the first library ≈ $20–40).
- A **Cloud Storage bucket** in the Cloud Run project and region, plus a service account with read access for the app and write access for the ingest job. About **$1–15 a month** at 10–1,000 learners.
- For Phase 3: **Cloud Scheduler + Cloud Run Job** (≈ free tier), with the Gemini key in Secret Manager (already used).

**Decisions**

- Answer the open questions in section 8, especially **commercial or not** and **priority dialects**.
- Approve Phase 0 (quick fixes) and Phase 1 (library v1) as the next code work.

---

## Sources consulted

_Repo files read:_ `server/dlptService.ts`, `server/briefService.ts`, `server/audioFetch.ts`, `server/gemini.ts`, `server/config.ts`, `server/routes/dlpt.ts`, `server/sources.json`, `server/sources.README.md`, `server/unitBank.ts`, `server/unit-bank/*`, `src/utils/dlptPassage.ts`, `src/utils/dlptSession.ts`, `src/components/dlpt/*`, `deploy/cloud-run.service.yaml`, `vite.config.ts`, `server.ts`.

_Live checks (5 Dec 2026):_

- All 9 enabled feeds in `sources.json`, run through the app's own parser.
- Rádio Senado feeds `voz-do-brasil` and `argumento` (`/radio/1/<show>/podcast.xml`).

_Web:_

- Gemini API docs: [audio](https://ai.google.dev/gemini-api/docs/audio), [pricing](https://ai.google.dev/gemini-api/docs/pricing), [models](https://ai.google.dev/gemini-api/docs/models). These now redirect to aistudio.google.com/docs.
- RTVE / RNE: [Podnews – RNE blocks open RSS](https://podnews.net/article/rne-blocks-open-rss), [AntennaPod forum thread](https://forum.antennapod.org/t/rne-podcasts-not-working/6849?page=4), [CNMC file](https://cnmc.es/sites/default/files/6391696.pdf).
- RTP: [terms and conditions (PDF)](https://media.rtp.pt/rgpd/wp-content/uploads/sites/144/2024/05/termos-e-condicoes.pdf).
- Rádio Senado: [FAQ](https://www12.senado.leg.br/radioagencia/faq), [registration](https://www12.senado.leg.br/radioagencia/cadastrar), [terms (not loaded)](https://www12.senado.leg.br/radioagencia/termos-de-uso), [podcasts](https://www12.senado.leg.br/radio/podcasts).
- Câmara dos Deputados: [Rádio Câmara partner page](https://www.camara.leg.br/radio/parceira), [2014 release](https://www2.camara.leg.br/comunicacao/assessoria-de-imprensa/releases/radio-camara-lanca-campanha-para-cadastro-de-emissoras-parceiras), [video archive terms](https://www2.camara.leg.br/a-camara/documentos-e-pesquisa/arquivo/acervo-por-tipo/videos).
- EBC / Agência Brasil: [gov.br service page](https://www.gov.br/pt-br/servicos/acessar-noticias-em-tempo-real-gratuitamente), [Agência Brasil – about](https://agenciabrasil.ebc.com.br/sobre).
- UN: [UN News – information for broadcasters](https://news.un.org/en/content/information-broadcasters), [UN media copyright](https://media.un.org/en/copyright_use).
- European Parliament: [legal notice](https://www.europarl.europa.eu/legal-notice/en/).
- VoxPopuli: [dataset card](https://huggingface.co/datasets/facebook/voxpopuli/blob/main/README.md), [paper](https://arxiv.org/pdf/2101.00390).
- Congreso de los Diputados: [aviso legal](https://www.congreso.es/es/cem/aviso-legal).
- Spanish copyright law: [LPI art. 13](https://www.supercontable.com/informacion/ley_gestion/Art._13._R.D.Leg._1-1996-_Ley_de_Propiedad_Intelectual.html), [LPI art. 33](https://www.supercontable.com/informacion/ley_gestion/Art._33._R.D.Leg._1-1996-_Ley_de_Propiedad_Intelectual.html), [REGAP commentary](https://egap.xunta.gal/revistas/REGAP/article/download/3160/3553/7222).
- Mozilla Common Voice: [Common Voice ES v25](https://datacollective.mozillafoundation.org/datasets/cmn4z1n52000knv07h01532dd).
- Audiobook speech: [MLS on OpenSLR](https://www.openslr.org/94), [LibriVox Spanish (LDC)](https://catalog.ldc.upenn.edu/LDC2020S01).
- Brazilian Portuguese corpora: [CORAA paper](https://arxiv.org/pdf/2110.15731).
- Mexican Spanish corpora: [CIEMPIESS Balance on Hugging Face](https://huggingface.co/datasets/ciempiess/ciempiess_balance), [CIEMPIESS on LDC](https://catalog.ldc.upenn.edu/LDC2015S07).
- COERLL (UT Austin): [COERLL Spanish](https://coerll.utexas.edu/coerll/Spanish), [Spanish Proficiency Exercises](https://coerll.utexas.edu/coerll/oer/spanish-proficiency-exercises/), [Spanish in Texas Corpus](https://coerll.utexas.edu/coerll/project/spanishtx/), [SpinTX](https://spintx.coerll.utexas.edu).
- Lingua Libre: [Wikipedia article](https://en.wikipedia.org/wiki/Lingua_Libre).
- Voice of America: [Dawn](https://www.dawn.com/news/1939041), [Washington Times](https://www.washingtontimes.com/news/2026/mar/8/voice-america-trump-reshaping/).
- CDC: [CDC Spanish media](https://www.cdc.gov/spanish/videos/index.html).
- University of São Paulo: [Jornal da USP contact / reuse](https://jornal.usp.br/contato/).
- DLIFLC: [DLIFLC media copyright](https://dliflc.edu/?p=21849).
- Listening difficulty research: [CASL literature review](https://www.academia.edu/9861985/CASL_study_FINAL_Lit_Rev).
