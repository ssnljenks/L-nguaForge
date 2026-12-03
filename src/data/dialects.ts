import type {TargetLanguage} from '../types.ts';

/**
 * SINGLE SOURCE OF TRUTH for the regional varieties the app offers.
 *
 * Everything that shows, sends or speaks a dialect reads it from here: the mission chip and mission sheet, Settings,
 * stored-data repair, the server prompts (via resolveTrainingContext), natural-voice style, device-voice language tags,
 * and Talk. Talk personas (src/data/tutors.ts) point at a dialect with `dialectId`; a dialect with no persona names
 * the persona Talk uses instead (`talkFallbackTutorId`) and the reason shown to the learner. Tests in
 * src/data/dialects.test.ts fail if the two lists drift apart.
 */
export interface DialectInfo {
  id: string;
  language: TargetLanguage;
  /** Full name in selectors. */
  label: string;
  /** Mission chip and compact labels. */
  short: string;
  /** BCP 47 tag for device voices and the natural-voice hint. */
  bcp47: string;
  /**
   * Only for dialects without their own Talk persona: the persona Talk uses, and why (shown in Talk setup and in the
   * mission sheet). Dialects WITH a persona must leave both unset.
   */
  talkFallbackTutorId?: string;
  talkFallbackNote?: string;
}

export const DIALECTS: readonly DialectInfo[] = [
  // Spanish. `neutral_latam` stays first: it is the default for new installs and for repaired data.
  {
    id: 'neutral_latam',
    language: 'es',
    label: 'Neutral Latin American',
    short: 'Neutral LatAm',
    bcp47: 'es-MX',
    talkFallbackTutorId: 'es-cdmx-sofia',
    talkFallbackNote:
      'No Talk partner speaks a neutral variety. You will talk with Sofía (Mexico City); set the slider to Textbook or Neutral for standard, widely understood Spanish.',
  },
  {id: 'mexican', language: 'es', label: 'Mexican (Mexico City)', short: 'Mexico', bcp47: 'es-MX'},
  {id: 'rioplatense', language: 'es', label: 'Rioplatense (Argentine)', short: 'Rioplatense', bcp47: 'es-AR'},
  {id: 'caribbean', language: 'es', label: 'Caribbean (PR / DR / CU)', short: 'Caribbean', bcp47: 'es-PR'},
  {id: 'colombian_andean', language: 'es', label: 'Colombian / Andean', short: 'Colombian', bcp47: 'es-CO'},
  // Portuguese. `br_standard` stays first (default).
  {id: 'br_standard', language: 'pt', label: 'Brazilian Standard (Sudeste)', short: 'BR Standard', bcp47: 'pt-BR'},
  {id: 'br_bahian', language: 'pt', label: 'Brazilian Bahian (Nordeste)', short: 'BR Bahian', bcp47: 'pt-BR'},
  {
    id: 'br_southern',
    language: 'pt',
    label: 'Brazilian Southern (Sul)',
    short: 'BR Sul',
    bcp47: 'pt-BR',
    talkFallbackTutorId: 'pt-rio-lucas',
    talkFallbackNote:
      'There is no Talk partner from the South of Brazil yet. You will talk with Lucas (Rio de Janeiro, Brazilian Portuguese).',
  },
  {id: 'eu_portuguese', language: 'pt', label: 'European Portuguese', short: 'EU Portuguese', bcp47: 'pt-PT'},
];

export const DIALECTS_BY_LANGUAGE: Readonly<Record<TargetLanguage, readonly DialectInfo[]>> = {
  es: DIALECTS.filter((d) => d.language === 'es'),
  pt: DIALECTS.filter((d) => d.language === 'pt'),
};

export function findDialect(language: TargetLanguage, dialectId: string | undefined | null): DialectInfo | undefined {
  return DIALECTS_BY_LANGUAGE[language].find((d) => d.id === dialectId);
}

export function getDefaultDialect(language: TargetLanguage): string {
  return DIALECTS_BY_LANGUAGE[language][0].id;
}

/** The dialect, or the language's default when the id is unknown or belongs to the other language. */
export function getDialectInfo(language: TargetLanguage, dialectId: string): DialectInfo {
  return findDialect(language, dialectId) ?? DIALECTS_BY_LANGUAGE[language][0];
}
