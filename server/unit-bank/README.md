# Shared Unit Content Bank (`server/unit-bank/`)

Everything placed in this folder is loaded automatically when LinguaForge starts and becomes available to **every learner in your unit** in the **DLPT** tab—no manual uploading or trimming required by individual learners.

## Audio in this folder must be prepared

An audio entry is served in DLPT Listening **only if it carries a verified `transcript`**. Real audio is never
transcribed while a learner waits. For reviewed real-audio clips with stored questions, use the new **audio library**
(`server/audio-library/`, see `FEAT-DLPT-AUDIO-PILOT.md`), which is the recommended path. Only add audio from sources
cleared in `docs/audio-licenses.md`.

> Never add classified, CUI, or restricted-copyright audio to this repository, and never add real DLPT, OPI or other
> official test material.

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
   - If the source publishes an official transcript, pass `--transcript-file path/to/transcript.txt` to skip AI transcription.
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
