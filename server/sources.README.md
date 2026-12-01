# Brief RSS / Broadcast Sources Configuration

This directory contains `server/sources.json`, which configures open-source news, broadcast, and podcast RSS/Atom feeds for the **DLPT** tab (formerly Brief) and Today's drills in LinguaForge ILR.

## How the DLPT tab uses them

- **Passages are text feed items only**, unedited: the opening sentences of the publisher's RSS text, cut at a
  sentence end to the length for the chosen ILR level (`src/utils/dlptPassage.ts`). Gemini writes only the questions.
- **Listening** passages are the same real text read aloud by the natural voice (Gemini TTS) or the device voice, and
  are labelled "Audio generated from a real article". Feed audio (RNE, RTP) is not used yet: it has no transcript.
- A snippet shorter than 150 words uses the article's opening paragraphs **only** where `allowArticleFetch` is `true`
  for that source (see below); otherwise the snippet is used, and an item under 15 words is left out.
- The built-in practice passages are used only when no real text item is available for the language, and every set
  that uses them says so.

## Feed Schema

Each entry in `sources.json` has the following format:

```json
{
  "id": "unique-slug",
  "name": "Publisher Name",
  "url": "https://domain.com/feed.rss",
  "language": "es" | "pt",
  "dialectId": "neutral_latam" | "rioplatense" | "caribbean" | "colombian_andean" | "br_standard" | "br_bahian" | "br_southern" | "eu_portuguese",
  "mediaType": "text" | "audio",
  "allowArticleFetch": false
}
```

`allowArticleFetch` (text feeds only, default `false`): many feeds carry only a one- or two-sentence snippet. When this
is `true` and a learner opens a DLPT drill on a short item, the server fetches **that one article page** on demand and
uses its opening paragraphs (about 450 words, unmodified) as the passage. Before turning it on for a source:

- Read the publisher's terms of use and make sure they allow this (personal, educational, non-commercial reading of a
  short excerpt with a link back). If in doubt, leave it `false`: the drill then uses the RSS text, or says the item is
  too short and links to the source.
- The server also obeys `robots.txt` (user agent `LinguaForgeBot`, else `*`) and the page's robots meta / `X-Robots-Tag`
  (`noarchive`, `nosnippet`, `noai`, `none` all block it), and falls back to the RSS text on any failure.
- Fetched text is kept in memory for at most an hour (40 articles), never written to disk, and always shown with the
  source name and a link to the article.

## How It Works

1. **Background Ingest & Caching**:
   - The server ingests feeds on startup and every few hours.
   - Each item is hashed by its unique URL or GUID (`sha256`) so it is processed **once** by Gemini and cached in memory across all users.
   - For audio longer than ~2.5 minutes, only the first segment is indexed or offered. Text is capped at ~500 words.

2. **Legal & Copyright Compliance**:
   - The application **never** stores full article text or audio, and never serves a whole article: at most the RSS text
     or, where `allowArticleFetch` is on, the opening paragraphs of one article for one drill.
   - The client UI displays only the headline, DLPT-style orientation line, short 2-sentence summary, unboxed metadata, and direct link to the publisher's site.
   - Audio is streamed directly from the publisher's public enclosure URL in the browser.
   - Full transcripts and text excerpts remain strictly server-side for question generation and are shown only as a brief excerpt after a drill or during study lookup.
   - **Passages are always real source text.** A text item's passage is the publisher's own feed text (≤500 words), never model-written; Gemini only supplies metadata (level, topic, orientation line, summary, vocabulary that occurs in the text). Audio items have no transcript yet, so they are marked `drillable: false`: the feed links to the source but offers no DLPT drill or Gist until a real transcript exists. Text shorter than 40 words is not drillable either.

3. **Placeholders**:
   - Entries with URLs starting with `https://example.com/placeholder-rss-...` are clearly marked placeholders. You can replace them with real RSS or podcast feeds from your preferred regional stations at any time.
   - Built-in **practice stories** keep the feed populated when external feeds are unreachable. They were written for LinguaForge, are labeled "LinguaForge practice story", and carry no outlet name, publisher link or audio. They are reading-only.
