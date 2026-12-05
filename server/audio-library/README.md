# Reviewed real-audio library (DLPT Listening)

- `sources.json`: license registry. Statuses mirror `docs/audio-licenses.md`; only `verified` and
  `verified_conditional` sources can be ingested or served.
- `manifest.json`: approved clips only, written by `scripts/audio-review.ts publish`. Do not edit by hand; the server
  re-checks every clip at start-up and skips any that fail.
- `audio/`: the published clip files.
- `review/`: pending clips, their audio and review sheets (git-ignored; stays on the reviewer's computer).

How to add clips: `FEAT-DLPT-AUDIO-PILOT.md`, "What Steven needs to do".
