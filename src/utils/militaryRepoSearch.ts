import {MILITARY_DICT_BY_LANGUAGE, type MilitaryDictEntry} from '../data/militaryDictionary';
import {
  ALL_MILITARY_REPO_ITEMS,
  getSpecialtyInfo,
  OFFLINE_MILITARY_SCRIPTS,
  type MilitaryRepoKind,
  type MilitarySpecialty,
  type OfflineMilitaryEntry,
  type OfflineMilitaryScript,
} from '../data/militaryRepo';
import type {MilitaryDomain, TalkHowDoLocalsSayOption, TargetLanguage, TotResult} from '../types';

const ENGLISH_STOP_WORDS = new Set([
  'a',
  'an',
  'the',
  'to',
  'of',
  'in',
  'on',
  'for',
  'is',
  'are',
  'be',
  'was',
  'were',
  'with',
  'we',
  'i',
  'you',
  'they',
  'my',
  'our',
  'your',
  'have',
  'has',
  'need',
  'want',
  'say',
  'this',
  'that',
  'it',
  'there',
  'at',
  'by',
  'from',
  'as',
  'or',
  'and',
  'do',
  'does',
  'did',
  'can',
  'could',
  'would',
  'should',
  'please',
  'about',
  'into',
  'out',
  'up',
]);

const GENERIC_SINGLE_TOKENS = new Set([
  'air',
  'line',
  'check',
  'call',
  'base',
  'run',
  'test',
  'plan',
  'link',
  'data',
  'net',
  'unit',
  'team',
  'force',
  'zone',
  'area',
  'time',
  'fuel',
  'part',
  'parts',
  'crew',
  'wing',
  'flight',
  'radio',
  'status',
  'ready',
  'clear',
  'hold',
  'stop',
  'go',
  'wait',
  'send',
  'copy',
  'over',
  'down',
  'back',
  'load',
  'port',
  'ship',
  'ground',
  'brief',
  'support',
  'control',
  'system',
  'network',
  'mission',
  'order',
  'report',
  'target',
  'fire',
]);

export function normalizeRepoText(text: string): string {
  return String(text ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[/\-_]+/g, ' ')
    .replace(/[¿¡.,!?;:"'()[\]]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function stripEnglishQuestionWrapper(rawQuery: string): string {
  let cleaned = normalizeRepoText(rawQuery);
  cleaned = cleaned
    .replace(
      /^(?:how do i say|how do you say|how do locals say|how would you say|how would locals say|how to say|what is the word for|whats the word for|what is the term for|whats the term for|what is|whats|translate)\s+/,
      ''
    )
    .replace(/\s+(?:in spanish|in portuguese|en espanol|em portugues|please)$/, '')
    .replace(/^(?:a|an|the|to)\s+/, '')
    .trim();
  return cleaned;
}

export function mapDomainToSpecialty(domain: MilitaryDomain): MilitarySpecialty {
  switch (domain) {
    case 'aviation_logistics':
      return 'flight_ops';
    case 'c2_comms':
      return 'radios_comms';
    case 'maritime_surveillance':
      return 'radar_isr';
    case 'delegation_hosting':
    case 'general_policy':
    default:
      return 'general_joint';
  }
}

function extractAcronymsFromText(raw: string): string[] {
  const matches = raw.match(/\b[A-Z]{2,7}(?:-[0-9A-Z]{1,3})?\b/g) ?? [];
  return Array.from(new Set(matches.map((m) => normalizeRepoText(m)).filter(Boolean)));
}

function splitVariants(raw: string): string[] {
  return raw
    .split(/\s*\/\s*/)
    .map((part) => part.replace(/\([^)]*\)/g, ' ').trim())
    .map((part) => normalizeRepoText(part))
    .filter(Boolean);
}

interface IndexedMilitaryEntry {
  entry: OfflineMilitaryEntry;
  normTerm: string;
  termVariants: string[];
  normAlt: string;
  altVariants: string[];
  normMeaning: string;
  meaningVariants: string[];
  normAliases: string[];
  acronyms: Set<string>;
  englishTokens: Set<string>;
  allSearchableText: string;
}

const combinedEntriesCache: Partial<Record<TargetLanguage, OfflineMilitaryEntry[]>> = {};
const indexedEntriesCache: Partial<Record<TargetLanguage, IndexedMilitaryEntry[]>> = {};

function buildCombinedEntries(language: TargetLanguage): OfflineMilitaryEntry[] {
  const byTermKey = new Map<string, OfflineMilitaryEntry>();

  // 1. Add rich bilingual Air Force / joint repo entries first so they take priority on deduplication
  for (const item of ALL_MILITARY_REPO_ITEMS) {
    const localized = item[language];
    const key = normalizeRepoText(localized.term);
    if (!key) continue;
    byTermKey.set(key, {
      id: item.id,
      term: localized.term,
      alt: localized.alt,
      meaning: item.english,
      aliases: item.aliases ?? [],
      register: item.register,
      note: localized.note,
      example: localized.example,
      category: 'Operational/Military Terms',
      domain: item.domain,
      specialty: item.specialty,
      kind: item.kind,
      ...(localized.needsReview ? {needsReview: localized.needsReview} : {}),
    });
  }

  // 2. Merge legacy foundational MILITARY_DICT_BY_LANGUAGE entries when not already superseded
  const legacyEntries: MilitaryDictEntry[] = Object.values(MILITARY_DICT_BY_LANGUAGE[language]);
  for (const leg of legacyEntries) {
    const key = normalizeRepoText(leg.term);
    if (!key || byTermKey.has(key)) continue;
    byTermKey.set(key, {
      id: `legacy-${language}-${key.replace(/\s+/g, '-')}`,
      term: leg.term,
      meaning: leg.meaning,
      aliases: [],
      register: leg.register,
      note: leg.note,
      category: leg.category,
      domain: leg.domain,
      specialty: mapDomainToSpecialty(leg.domain),
      kind: key.includes(' ') ? 'phrase' : 'term',
    });
  }

  return Array.from(byTermKey.values()).sort((a, b) => a.term.localeCompare(b.term, language));
}

function getIndexedEntries(language: TargetLanguage): IndexedMilitaryEntry[] {
  if (indexedEntriesCache[language]) return indexedEntriesCache[language]!;
  const entries = getCombinedMilitaryEntries(language);
  const indexed: IndexedMilitaryEntry[] = entries.map((entry) => {
    const normTerm = normalizeRepoText(entry.term);
    const termVariants = Array.from(new Set([normTerm, ...splitVariants(entry.term)]));
    const normAlt = entry.alt ? normalizeRepoText(entry.alt) : '';
    const altVariants = entry.alt ? Array.from(new Set([normAlt, ...splitVariants(entry.alt)])) : [];
    const normMeaning = normalizeRepoText(entry.meaning);
    const meaningVariants = Array.from(new Set([normMeaning, ...splitVariants(entry.meaning)]));
    const normAliases = entry.aliases.map((a) => normalizeRepoText(a)).filter(Boolean);

    const acronyms = new Set<string>([
      ...extractAcronymsFromText(entry.term),
      ...extractAcronymsFromText(entry.alt ?? ''),
      ...extractAcronymsFromText(entry.meaning),
      ...entry.aliases.flatMap((a) => extractAcronymsFromText(a)),
    ]);

    // Also treat short explicit single-word aliases (e.g., "jtac", "fod", "ppr", "nvg") as acronyms/codes
    for (const a of normAliases) {
      if (!a.includes(' ') && a.length >= 2 && a.length <= 6) {
        acronyms.add(a);
      }
    }

    const englishSource = [entry.meaning, ...entry.aliases].map((s) => normalizeRepoText(s)).join(' ');
    const englishTokens = new Set(
      englishSource
        .split(' ')
        .map((t) => t.trim())
        .filter((t) => t.length >= 2 && !ENGLISH_STOP_WORDS.has(t))
    );

    const allSearchableText = normalizeRepoText(
      [entry.term, entry.alt ?? '', entry.meaning, ...entry.aliases, entry.note, entry.example ?? ''].join(' ')
    );

    return {
      entry,
      normTerm,
      termVariants,
      normAlt,
      altVariants,
      normMeaning,
      meaningVariants,
      normAliases,
      acronyms,
      englishTokens,
      allSearchableText,
    };
  });

  indexedEntriesCache[language] = indexed;
  return indexed;
}

export function getCombinedMilitaryEntries(language: TargetLanguage): OfflineMilitaryEntry[] {
  if (!combinedEntriesCache[language]) {
    combinedEntriesCache[language] = buildCombinedEntries(language);
  }
  return combinedEntriesCache[language]!;
}

/**
 * Resolves a tapped target-language word or short multi-word term against the expanded offline military repository.
 */
export function lookupMilitaryRepoWord(language: TargetLanguage, candidates: string[]): OfflineMilitaryEntry | null {
  if (!candidates.length) return null;
  const normalizedCandidates = Array.from(new Set(candidates.map((c) => normalizeRepoText(c)).filter(Boolean)));
  if (!normalizedCandidates.length) return null;

  const indexed = getIndexedEntries(language);

  // Pass 1: exact match on term, term variant, alt variant, or acronym
  for (const cand of normalizedCandidates) {
    for (const item of indexed) {
      if (
        item.normTerm === cand ||
        item.termVariants.includes(cand) ||
        (item.normAlt && (item.normAlt === cand || item.altVariants.includes(cand))) ||
        item.acronyms.has(cand)
      ) {
        return item.entry;
      }
    }
  }

  // Pass 2: match single-token significant headword when tapping a standalone military noun/acronym
  for (const cand of normalizedCandidates) {
    if (cand.length < 4 || cand.includes(' ')) continue;
    for (const item of indexed) {
      const termWords = item.normTerm.split(' ');
      if (termWords.length === 1 && termWords[0] === cand) {
        return item.entry;
      }
    }
  }

  return null;
}

export interface MilitaryRepoSearchOptions {
  specialty?: 'all' | MilitarySpecialty;
  kind?: 'all' | MilitaryRepoKind;
  limit?: number;
}

/**
 * Bidirectional ranked search (English <-> Spanish/Portuguese + acronyms) across the offline military repository.
 */
export function searchMilitaryRepository(
  language: TargetLanguage,
  query: string,
  options: MilitaryRepoSearchOptions = {}
): OfflineMilitaryEntry[] {
  const {specialty = 'all', kind = 'all', limit} = options;
  const indexed = getIndexedEntries(language).filter((item) => {
    if (specialty !== 'all' && item.entry.specialty !== specialty) return false;
    if (kind !== 'all' && item.entry.kind !== kind) return false;
    return true;
  });

  const clean = stripEnglishQuestionWrapper(query);
  const rawNorm = normalizeRepoText(query);
  if (!clean && !rawNorm) {
    const all = indexed.map((i) => i.entry);
    return typeof limit === 'number' ? all.slice(0, limit) : all;
  }

  const q = clean || rawNorm;
  const tokens = q.split(' ').filter((t) => t.length >= 2 && !ENGLISH_STOP_WORDS.has(t));

  const scored: Array<{entry: OfflineMilitaryEntry; score: number}> = [];

  for (const item of indexed) {
    let score = 0;

    if (
      item.normTerm === q ||
      item.normMeaning === q ||
      item.termVariants.includes(q) ||
      item.meaningVariants.includes(q) ||
      item.normAliases.includes(q) ||
      item.acronyms.has(q)
    ) {
      score = 100;
    } else if (
      item.normTerm.includes(q) ||
      item.normAlt.includes(q) ||
      item.normMeaning.includes(q) ||
      item.normAliases.some((a) => a.includes(q))
    ) {
      score = 80;
    } else if (tokens.length > 0 && tokens.every((t) => item.allSearchableText.includes(t))) {
      score = 65;
    } else if (item.allSearchableText.includes(q)) {
      score = 55;
    } else if (tokens.length >= 2) {
      const hits = tokens.filter((t) => item.allSearchableText.includes(t)).length;
      if (hits >= Math.ceil(tokens.length * 0.6)) {
        score = 35 + hits * 5;
      }
    }

    if (score > 0) {
      scored.push({entry: item.entry, score});
    }
  }

  scored.sort((a, b) => b.score - a.score || a.entry.term.localeCompare(b.entry.term, language));
  const results = scored.map((s) => s.entry);
  return typeof limit === 'number' ? results.slice(0, limit) : results;
}

export interface OfflineMilitaryPhraseMatch {
  tot: TotResult;
  options: TalkHowDoLocalsSayOption[];
  matchedEntries: OfflineMilitaryEntry[];
  confidence: 'exact' | 'high';
}

function scoreEnglishPhraseMatch(item: IndexedMilitaryEntry, cleanedQuery: string, queryTokens: string[]): number {
  // 1. Exact meaning, variant, alias, or acronym match
  if (
    item.normMeaning === cleanedQuery ||
    item.meaningVariants.includes(cleanedQuery) ||
    item.normAliases.includes(cleanedQuery) ||
    item.acronyms.has(cleanedQuery)
  ) {
    return 100;
  }

  // 2. Query directly contains an explicit multi-word alias or full meaning (e.g., "we have a hydraulic leak")
  for (const phrase of [...item.meaningVariants, ...item.normAliases]) {
    if (phrase.includes(' ') && phrase.length >= 6 && cleanedQuery.includes(phrase)) {
      return 94;
    }
  }

  // 3. Query is a substantial phrase contained inside an alias or meaning (e.g. "hydraulic leak" inside "hydraulic leak / pressure loss")
  if (cleanedQuery.length >= 5) {
    for (const phrase of [...item.meaningVariants, ...item.normAliases]) {
      if (phrase.includes(cleanedQuery)) {
        const coverage = cleanedQuery.length / Math.max(1, phrase.length);
        if (cleanedQuery.includes(' ') || coverage >= 0.45) {
          return 90;
        }
      }
    }
  }

  // 4. Explicit acronym present inside a multi-word query (e.g., "how do I say JTAC", "request PPR", "FOD walk")
  if (queryTokens.length >= 1 && queryTokens.length <= 5) {
    for (const tok of queryTokens) {
      if (tok.length >= 3 && item.acronyms.has(tok)) {
        // Prefer entries where other query tokens also overlap, or single/two-token acronym lookups
        const overlap = queryTokens.filter((t) => item.englishTokens.has(t) || item.acronyms.has(t)).length;
        if (overlap === queryTokens.length) return 95;
        if (queryTokens.length <= 2) return 86;
      }
    }
  }

  // 5. Multi-token query where ALL significant English tokens appear in entry's English meaning/aliases
  if (queryTokens.length >= 2) {
    const matched = queryTokens.filter((tok) => item.englishTokens.has(tok) || item.acronyms.has(tok)).length;
    if (matched === queryTokens.length) {
      return 84;
    }
    // High overlap when 3+ tokens and at least 75% match with at least 2 domain tokens
    if (queryTokens.length >= 3 && matched >= 2 && matched / queryTokens.length >= 0.75) {
      return 78;
    }
  }

  // 6. Single-token technical lookup (e.g., "avionics", "hoist", "brownout", "loadmaster", "squawk", "jamming")
  if (queryTokens.length === 1) {
    const tok = queryTokens[0];
    if (tok.length >= 5 && !GENERIC_SINGLE_TOKENS.has(tok)) {
      // Must be a primary token in the meaning or aliases
      for (const variant of [...item.meaningVariants, ...item.normAliases]) {
        const variantWords = variant.split(' ');
        if (variantWords.includes(tok) && variantWords.length <= 3) {
          return 80;
        }
      }
    }
  }

  return 0;
}

/**
 * High-precision English -> Target Language lookup for "How do locals say…" (Talk) and "Stuck? Hold for a hint" (OPI).
 * Returns null for casual non-military phrases so everyday conversation still falls through to AI.
 */
export function lookupOfflineMilitaryPhrase(
  language: TargetLanguage,
  englishQuery: string
): OfflineMilitaryPhraseMatch | null {
  const cleaned = stripEnglishQuestionWrapper(englishQuery);
  if (!cleaned) return null;

  const queryTokens = cleaned
    .split(' ')
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !ENGLISH_STOP_WORDS.has(t));

  if (queryTokens.length === 0) return null;

  const indexed = getIndexedEntries(language);
  const scored: Array<{entry: OfflineMilitaryEntry; score: number}> = [];

  for (const item of indexed) {
    const score = scoreEnglishPhraseMatch(item, cleaned, queryTokens);
    if (score >= 78) {
      scored.push({entry: item.entry, score});
    }
  }

  if (scored.length === 0) return null;

  scored.sort((a, b) => b.score - a.score || a.entry.term.localeCompare(b.entry.term, language));

  const topMatches = scored.slice(0, 3).map((s) => s.entry);
  const primary = topMatches[0];
  const primarySpecialty = getSpecialtyInfo(primary.specialty).shortLabel;

  const tot: TotResult = {
    targetPhrase: primary.term,
    alternativeFormal: primary.alt || topMatches[1]?.term || '',
    registerNote: `${primarySpecialty} · ${primary.register} — ${primary.note}`,
    exampleSentence: primary.example || primary.note,
    category: primary.category,
  };

  const options: TalkHowDoLocalsSayOption[] = [];
  const seenExpressions = new Set<string>();

  for (const entry of topMatches) {
    const key = normalizeRepoText(entry.term);
    if (!seenExpressions.has(key)) {
      seenExpressions.add(key);
      const specLabel = getSpecialtyInfo(entry.specialty).shortLabel;
      options.push({
        expression: entry.term,
        kind: entry.kind === 'term' ? 'word' : 'phrase',
        literalOrContext: `${entry.meaning} (${specLabel})`,
        nuance: `${entry.register}. ${entry.note}`,
        example: entry.example || '',
      });
    }
    if (entry.alt && options.length < 3) {
      const altKey = normalizeRepoText(entry.alt);
      if (!seenExpressions.has(altKey)) {
        seenExpressions.add(altKey);
        const specLabel = getSpecialtyInfo(entry.specialty).shortLabel;
        options.push({
          expression: entry.alt,
          kind: entry.alt.includes(' ') ? 'phrase' : 'word',
          literalOrContext: `Alternative phrasing for "${entry.meaning}" (${specLabel})`,
          nuance: entry.note,
          example: entry.example || '',
        });
      }
    }
    if (options.length >= 3) break;
  }

  return {
    tot,
    options: options.slice(0, 3),
    matchedEntries: topMatches,
    confidence: scored[0].score >= 90 ? 'exact' : 'high',
  };
}

export function getOfflineMilitaryScripts(
  language: TargetLanguage,
  specialty: 'all' | MilitarySpecialty = 'all'
): OfflineMilitaryScript[] {
  return OFFLINE_MILITARY_SCRIPTS.filter((script) => specialty === 'all' || script.specialty === specialty).map(
    (script) => ({
      id: script.id,
      specialty: script.specialty,
      domain: script.domain,
      title: script.title,
      context: script.context,
      keyTerms: script.keyTerms[language],
      turns: script.turns[language],
    })
  );
}
