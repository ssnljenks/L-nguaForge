# Shared Unit Content Bank (`server/unit-bank/`)

Everything placed in this folder is loaded automatically when LinguaForge starts and becomes available to **every learner in your unit** in the **DLPT** tab—no manual uploading or trimming required by individual learners.

## How it works with live broadcasts

- **Live broadcasts (automatic):** LinguaForge automatically pulls public-radio audio feeds configured in `server/sources.json` (such as RNE Radio Nacional for Spanish and RTP Antena 1 for Portuguese), transcribes the opening speech window once per episode, and builds DLPT questions from that verified transcript.
- **Shared Unit Bank (this folder):** Use this folder to add authentic non-news DLPT genres that RSS feeds cannot supply—such as professor/student discussions, interviews, announcements, everyday dialogues, and ILR Level 1 / 1+ / 2+ / 3 recordings cleared for your unit.

## Where to source realistic, open or government-cleared audio

- **DLI GLOSS (`gloss.dliflc.edu`):** Publicly accessible DoD/DLIFLC authentic audio & reading lessons tagged directly by ILR level (`1` through `3+`) and topic.
- **UT Austin COERLL — Spanish & Portuguese Proficiency Exercises (`laits.utexas.edu/spe/`, `coerll.utexas.edu`):** Creative Commons (`CC BY`) native-speaker interviews across Latin American, Peninsular, and Brazilian dialects (great for Level 1+ through 3 dialogues and interviews).
- **FSI Language Courses (Public Domain):** Classic US government domain dialogues and drills (especially strong for ILR Level 1 and 1+ announcements and everyday exchanges).
- **Unit-cleared training recordings:** Any unclassified, unit-cleared native speaker recordings or briefings.

> Never add classified, CUI, or restricted-copyright audio to this repository.

## Quick start: adding a clip in 2 steps

1. Copy your audio file (`.mp3`, `.wav`, `.m4a`, `.ogg`, or `.aac`, up to 25 MB) into:
   ```text
   server/unit-bank/audio/
   ```
2. Run the curator ingest helper to transcribe the clip, suggest its ILR level/genre/topic, and append a validated entry to `server/unit-bank/manifest.json`:
   ```bash
   npx tsx scripts/unit-bank-ingest.ts my-clip.mp3 \
     --lang es \
     --dialect mexican \
     --source "COERLL Spanish Proficiency Exercises" \
     --license "CC BY 3.0" \
     --write
   ```
   - Omit `--write` to preview the generated JSON entry first.
   - If you already have an official transcript (for example from DLI GLOSS), pass `--transcript-file path/to/transcript.txt` to skip AI transcription.
   - Restart the server (or redeploy) and every learner in your unit will immediately get the new clip in DLPT Listening.

## Manifest entry format (`manifest.json`)

```json
{
  "id": "es-dialogue-social-media-2p",
  "title": "Debate universitario sobre redes sociales",
  "language": "es",
  "dialectId": "mexican",
  "ilrLevel": "2+",
  "topic": "society",
  "genre": "dialogue",
  "mediaType": "audio",
  "sourceName": "Unit Audio Bank — COERLL",
  "licenseName": "CC BY 3.0",
  "licenseUrl": "https://creativecommons.org/licenses/by/3.0/",
  "orientationLine": "This passage is from a conversation between a university professor and a student about social media.",
  "audioFile": "es-dialogue-social-media-2p.mp3",
  "startSec": 2.0,
  "endSec": 78.5,
  "transcript": "Optional verbatim transcript. If omitted, the server transcribes the clip once automatically."
}
```
