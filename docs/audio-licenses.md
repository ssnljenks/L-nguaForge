# Audio sources: license verification for the DLPT listening pilot

Checked on **5 December 2026** from the development sandbox. Every page below was opened directly: I fetched the HTML and read the terms text. Nothing here is copied from second-hand summaries.

The ingestion tool (`scripts/audio-ingest.ts`) accepts only source IDs whose status in [`server/audio-library/sources.json`](../server/audio-library/sources.json) is `verified` or `verified_conditional`. Anything else is refused.

**This is not legal advice.** "Verified" means _I read the publisher's own terms and they appear to allow the pilot's use_. Sources marked **conditional** have ambiguities. Get written confirmation from them before the library is used beyond a closed, non-commercial pilot.

## Status key

| Status                 | Meaning                                                                                                                                    | Can be ingested?                                                       |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| `verified`             | Terms page opened; a standard open license or public-domain status clearly covers download, storage, cutting and serving with attribution. | Yes                                                                    |
| `verified_conditional` | Terms page opened; use is allowed **with conditions or an ambiguity** (e.g. non-commercial only, music must be removed, purpose wording).  | Yes, for the non-commercial pilot, only if the conditions are followed |
| `blocked`              | The terms page could not be opened from the sandbox.                                                                                       | No                                                                     |
| `excluded`             | Terms forbid our use, or the license is NC/ND/SA, or unverifiable.                                                                         | No                                                                     |

## Summary

| ID                           | Source                                     | Language             | License as stated                                                   | Status                       | Confidence  |
| ---------------------------- | ------------------------------------------ | -------------------- | ------------------------------------------------------------------- | ---------------------------- | ----------- |
| `coerll-spe`                 | COERLL Spanish Proficiency Exercises       | es (LatAm + Spain)   | "CC-BY" (no version stated)                                         | `verified`                   | Medium-high |
| `nasa-universo-curioso`      | NASA _Universo curioso de la NASA_ podcast | es (LatAm/US)        | US Government work, NASA Media Usage Guidelines                     | `verified_conditional`       | Medium      |
| `radio-senado`               | Rádio Senado (Brazil)                      | pt-BR                | Radioagência Senado terms of use (**not** Creative Commons)         | `verified_conditional`       | Medium      |
| `radio-camara`               | Rádio Câmara (Brazil)                      | pt-BR                | "Creative Commons BY" (no version stated); third-party pieces BY-ND | `verified_conditional`       | Medium      |
| `coerll-conversa-brasileira` | COERLL Conversa Brasileira                 | pt-BR                | CC BY 3.0                                                           | `verified`                   | High        |
| `coerll-pce`                 | COERLL Portuguese Communication Exercises  | pt-BR (+ some pt-PT) | "CC-BY" (no version stated)                                         | `verified`                   | Medium-high |
| `coerll-ta-falado`           | COERLL Tá Falado                           | pt-BR                | CC BY 3.0                                                           | `verified` (low suitability) | High        |
| `coerll-lingua-da-gente`     | COERLL Língua da Gente                     | pt-BR                | CC BY 3.0                                                           | `verified`                   | High        |
| `coerll-clicabrasil`         | COERLL ClicaBrasil                         | pt-BR                | CC BY-NC-SA (per your brief; not re-checked)                        | `excluded`                   | n/a         |

No source was **blocked**. Every terms page and every audio host below loaded from the sandbox.

## Hosts this work used (all reachable; nothing new to allow)

Terms pages:

- `coerll.utexas.edu`, `www.laits.utexas.edu`, `cob.coerll.utexas.edu`, `linguadagente.coerll.utexas.edu`
- `www.nasa.gov`, `ciencia.nasa.gov`
- `www12.senado.leg.br`, `www.camara.leg.br`

Audio files (checked with a 64 KB range request):

- `chrt.fm` → `traffic.megaphone.fm` → `dcs-cached.megaphone.fm` (NASA)
- `www12.senado.leg.br` (Senado `/audio/*.mp3`)
- `www.laits.utexas.edu` (SPE `.m4v`)

Not checked: the download host for Rádio Câmara MP3s (no feed or direct file link was found). The ingestion tool runs **on your computer**, not in this sandbox, so its downloads use your own network.

---

## 1. COERLL Spanish Proficiency Exercises (`coerll-spe`)

- **Terms pages:**
  - Catalog entry: <https://coerll.utexas.edu/coerll/oer/spanish-proficiency-exercises/>
  - Resource site: <https://www.laits.utexas.edu/spe/index.html>
- **License:** the COERLL catalog entry says **"License: CC-BY"** and shows the CC BY badge. **No version number** is given for this resource. The resource site itself shows no license statement. COERLL's Spanish page says all its materials "can be freely used, copied, and distributed under a Creative Commons license".
- **Downloading:** allowed. The site offers `.m4v` downloads ("Click red links to download .m4v files") and podcast feeds per task. Verified: `export_m4v.php?f=beg01a` returned a 3.3 MB `video/x-m4v`.
- **Storing / cutting / serving in an app:** CC BY (any version) allows copying, adapting (cutting) and redistributing, with attribution and an indication of changes.
- **AI transcription:** not mentioned. CC BY places no limit on it.
- **Attribution wording (proposed):** "Spanish Proficiency Exercises, Orlando R. Kelm, COERLL, The University of Texas at Austin. Licensed CC BY. Audio excerpt; cut from the original video."
- **Third-party content:** none flagged on the pages. Speakers are UT-recorded native speakers who agreed to be filmed.
- **Fit for DLPT:** each task has a **scripted "simplified" clip** (exclude it: it is slowed, simplified speech) and **unscripted native-speaker clips** ("What the native speakers say is what they really said"). Use only the unscripted ones. Tasks are graded Beginning, Intermediate, Advanced and Superior; expect ILR 0+ to 2+. **Spanish transcripts exist** on each clip page.
- **Confidence:** medium-high. The unversioned "CC-BY" is the only weak point.

## 2. NASA _Universo curioso de la NASA_ (`nasa-universo-curioso`)

- **Terms pages:**
  - NASA Images and Media Usage Guidelines: <https://www.nasa.gov/nasa-brand-center/images-and-media/>
  - Podcast: <https://www.nasa.gov/podcasts/universo-curioso-de-la-nasa/>, also <https://ciencia.nasa.gov/universocurioso/>
  - Feed: <https://www.nasa.gov/feeds/podcasts/universo-curioso-de-la-nasa> (22 episodes, `<copyright>NASA`)
- **License:** US Government work. The guidelines say NASA "audio, video … generally are not subject to copyright in the United States. You may use this material for educational or informational purposes…". Schools may use it "without needing explicit permission", as long as the use does not imply endorsement and NASA is acknowledged as the source.
- **Downloading / storing / cutting / serving:** allowed for educational use under the guidelines above.
- **Third-party content (must remove):** NASA "occasionally uses copyright-protected material of third parties". The official transcripts mark licensed library music, for example "[Música Light and Bright Underscore, por David Harms]". **Remove all music** from clips. Clips must contain speech only.
- **Branding:** "The NASA Insignia, Logotype, identifiers … are not in the public domain." Do not show NASA logos. Credit NASA in plain text only.
- **AI use (important):** the same page has a section on "Super Intelligence (SI) Applications":
  - "attribution of the information directly to NASA is not permitted" for SI output.
  - "References like 'according to NASA' or similar are prohibited in SI products."
  - "do not imply any review or permission was granted by NASA".

  How the app complies:
  - The **audio** is credited to NASA, because it is NASA's own recording, not AI output.
  - The **questions** are labelled as written by LinguaForge's AI and not reviewed by NASA.
  - Questions are written "According to the passage…", never "According to NASA…". The deterministic check rejects question stems that mention NASA (`server/audioLibrary.ts`, `nasaSafeQuestion`).

- **Transcript:** the **official transcript is on each episode page** (speaker-labelled, music cues in brackets). The ingestion tool can use it when it matches the audio (see `FEAT-DLPT-AUDIO-PILOT.md`).
- **Who is speaking:** the host and NASA scientists. **Unverified:** whether every guest is a federal employee. Works by contractors or outside guests are not automatically public domain. Prefer segments with NASA staff and keep the per-speaker name in the manifest.
- **Attribution wording (proposed):** "Audio: _Universo curioso de la NASA_, NASA (US Government work, not subject to US copyright). Music removed. Questions written by LinguaForge AI; not reviewed or endorsed by NASA."
- **Confidence:** medium. The terms are clear for educational use. The music, contractor and AI conditions are why it is conditional.

## 3. Rádio Senado (`radio-senado`)

- **Terms pages:**
  - Termos de uso (Radioagência Senado): <https://www12.senado.leg.br/radioagencia/termos-de-uso> (**opened this time**; it timed out during the earlier research)
  - FAQ: <https://www12.senado.leg.br/radioagencia/faq>
  - Portal policy: <https://www12.senado.leg.br/institucional/documentos/politica-de-uso-do-portal-do-senado-federal>
- **License:** **not Creative Commons.** The second-opinion lead was wrong on this point. The Radioagência terms say:
  - "O uso **não comercial** dos áudios para fins **jornalísticos, históricos e culturais** é livre e gratuito, desde que seja concedido o devido crédito à Rádio Senado como produtora/autora daquele conteúdo."
  - The portal policy: "Todo o conteúdo deste Portal é de propriedade autoral do Senado Federal, mas pode ser utilizado pelos usuários, desde que seja citada a fonte e para fins lícitos."
- **Downloading:** allowed. The FAQ says files are "disponíveis para download em formato mp3, para uso livre e gratuito". Radioagência downloads need a free registration. The public podcast feeds (`/radio/1/<show>/podcast.xml`) serve the same MP3s without login; verified with a range request.
- **Cutting:** allowed. FAQ: "você pode utilizar trechos dos áudios, desde que a fonte (Rádio Senado) seja citada". Terms: for excerpts, credit can be given by the user's own announcement "informando se tratar de um produto da Rádio Senado".
- **Commercial use:** "É vedada a comercialização do material produzido pela Rádio Senado". **The pilot must stay non-commercial.**
- **Music:** "as emissoras de rádio que veicularem conteúdo musical são responsáveis pelo pagamento dos direitos autorais". **Remove all music.**
- **AI transcription / app use:** not mentioned. "Language learning" is not listed among the purposes (journalistic, historical, cultural). I read educational listening practice as cultural, non-commercial use, but **that is an interpretation**.
- **Third-party content:** interviewees and senators speak on air. No separate exclusion is stated.
- **Attribution wording (proposed):** "Produção: Rádio Senado (Senado Federal). Trecho usado para prática de compreensão auditiva, sem fins comerciais."
- **Confidence:** medium. **Before any wider rollout, email radioagencia@senado.leg.br** to confirm that a free language-learning app may store excerpts and transcribe them with AI.

## 4. Rádio Câmara (`radio-camara`)

- **Terms page:** <https://www.camara.leg.br/radio/parceira> ("Seja Rádio Parceira").
- **License:** "As produções da Rádio Câmara … devem ser usadas de acordo com a licença **Creative Commons BY**." **No version** is given.
- **Conditions stated on the page:**
  - "As vinhetas que identificam o produto e a Rádio Câmara não podem ser cortadas ou modificadas".
  - "O uso de partes de uma produção (por exemplo, um trecho de entrevista) seja identificado como 'feito pela Rádio Câmara'."
  - "As produções feitas por terceiros podem seguir a licença de uso Creative Commons BY-ND", which cannot be altered → **exclude third-party productions.**
- **Downloading:** "Todo o material produzido pela Rádio Câmara é público e gratuito. Os arquivos de áudio disponíveis para download estão no formato MP3".
- **Cutting:** the page explicitly allows using parts of a production with the credit "feito pela Rádio Câmara". Our clips are **excerpts that leave the jingles out entirely**; we never alter a jingle. That is my reading. The jingle sentence could also be read as "do not remove jingles", hence conditional.
- **AI transcription:** not mentioned. CC BY does not restrict it.
- **Attribution wording (required):** "Feito pela Rádio Câmara (Câmara dos Deputados). Licença Creative Commons BY. Trecho editado."
- **Confidence:** medium. **Email radioagencia@camara.leg.br** to confirm the license version and that excerpts without jingles are fine.

## 5. COERLL Conversa Brasileira (`coerll-conversa-brasileira`)

- **Terms pages:** <https://cob.coerll.utexas.edu/brazilpod/cob/> (footer license link: `creativecommons.org/licenses/by/3.0`) and catalog <https://coerll.utexas.edu/coerll/oer/conversa-brasileira/> ("License: CC-BY").
- **License:** **CC BY 3.0.**
- **Content:** video dialogs that "are not scripted. They are simply role-playing the scenarios". Portuguese transcripts and a PDF book of all 35 transcripts exist. Some videos include English "director's commentary" pop-ups; **cut those out**.
- **Attribution:** "Conversa Brasileira, Orlando R. Kelm, COERLL, The University of Texas at Austin. CC BY 3.0. Audio excerpt."
- **Confidence:** high.

## 6. COERLL Portuguese Communication Exercises (`coerll-pce`)

- **Terms pages:** catalog <https://coerll.utexas.edu/coerll/oer/portuguese-communication-exercises/> ("License: CC-BY") and the site <https://www.laits.utexas.edu/orkelm/ppe/intro.html> (no license statement on the intro page).
- **License:** "CC-BY", **no version stated**.
- **Content:** "nearly 350 brief video clips, together with a complete Portuguese transcription and English translation of native speakers of Portuguese from various locations throughout Brazil (and some Portugal)". PDF transcripts are downloadable. These are the only pt-PT speakers among the pilot sources.
- **Attribution:** "Portuguese Communication Exercises, Orlando R. Kelm, COERLL, The University of Texas at Austin. Licensed CC BY. Audio excerpt."
- **Confidence:** medium-high.

## 7. COERLL Tá Falado (`coerll-ta-falado`)

- **Terms pages:** <https://coerll.utexas.edu/brazilpod/tafalado/> (footer `creativecommons.org/licenses/by/3.0`; "archived on March 2, 2026") and catalog <https://coerll.utexas.edu/coerll/oer/ta-falado/> ("License: CC-BY").
- **License:** **CC BY 3.0.**
- **Suitability: low.** These are scripted teaching dialogs, "repeated in Spanish", with pronunciation commentary. Only the Portuguese dialog part is usable, and it is scripted. Use sparingly, for Level 1 to 1+ at most.
- **Confidence:** high (license); low (DLPT fit).

## 8. COERLL Língua da Gente (`coerll-lingua-da-gente`)

- **Terms pages:** <https://linguadagente.coerll.utexas.edu/> (footer `creativecommons.org/licenses/by/3.0`) and catalog <https://coerll.utexas.edu/coerll/oer/lingua-da-gente/> ("License: CC-BY").
- **License:** **CC BY 3.0.**
- **Content:** "brief, slice-of-life dialogs" followed by English analysis. Use **only the Portuguese dialog**, never the English teaching part. Good for Level 1 to 2.
- **Confidence:** high.

## Excluded (not in the pilot)

ClicaBrasil (NC-SA), anything NC or ND, Common Voice (forbids re-hosting per the brief), MediaSpeech (YouTube-derived), RTVE, RTP, all Share-Alike sources (Radialistas, Spoken Wikipedia, LangMedia, CIEMPIESS), and the "verify later" sources (European Commission Audiovisual Service, VoxPopuli).

## What I could not verify

- The **CC BY version** for COERLL SPE, COERLL PCE and Rádio Câmara (none is stated).
- Whether **every NASA podcast guest** is a federal employee (public domain) or a contractor or outside guest.
- Whether Rádio Senado would treat a language-learning app as "cultural" use. AI transcription is not addressed by any of the three government sources.
- The **download location** for Rádio Câmara MP3s. Steven needs to find program pages by hand.
- Whether the COERLL videos contain any background music. None was seen in the pages; check while reviewing.
