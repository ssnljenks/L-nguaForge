import type {TargetLanguage} from '../types.ts';

export interface TargetNewsCountry {
  countryName: string;
  displayLabel: string;
  searchRegion: string;
  languageCode: TargetLanguage;
  languageName: 'Spanish' | 'Portuguese';
  dialectId: string;
  exampleOutlets: string[];
}

const NEWS_COUNTRY_BY_DIALECT: Record<string, TargetNewsCountry> = {
  neutral_latam: {
    countryName: 'Mexico',
    displayLabel: 'Mexico & Latin America',
    searchRegion: 'Mexico',
    languageCode: 'es',
    languageName: 'Spanish',
    dialectId: 'neutral_latam',
    exampleOutlets: ['El Universal', 'Reforma', 'Animal Político', 'El Economista'],
  },
  rioplatense: {
    countryName: 'Argentina',
    displayLabel: 'Argentina',
    searchRegion: 'Argentina',
    languageCode: 'es',
    languageName: 'Spanish',
    dialectId: 'rioplatense',
    exampleOutlets: ['La Nación', 'Infobae', 'Clarín', 'Perfil'],
  },
  caribbean: {
    countryName: 'Puerto Rico',
    displayLabel: 'Puerto Rico & Caribbean',
    searchRegion: 'Puerto Rico and the Dominican Republic',
    languageCode: 'es',
    languageName: 'Spanish',
    dialectId: 'caribbean',
    exampleOutlets: ['El Nuevo Día', 'Metro Puerto Rico', 'Listín Diario', 'Diario Libre'],
  },
  colombian_andean: {
    countryName: 'Colombia',
    displayLabel: 'Colombia',
    searchRegion: 'Colombia',
    languageCode: 'es',
    languageName: 'Spanish',
    dialectId: 'colombian_andean',
    exampleOutlets: ['El Tiempo', 'El Espectador', 'Semana', 'Portafolio'],
  },
  br_standard: {
    countryName: 'Brazil',
    displayLabel: 'Brazil',
    searchRegion: 'Brazil',
    languageCode: 'pt',
    languageName: 'Portuguese',
    dialectId: 'br_standard',
    exampleOutlets: ['Agência Brasil', 'G1', 'Folha de S.Paulo', 'Estadão'],
  },
  br_bahian: {
    countryName: 'Brazil',
    displayLabel: 'Brazil (Bahia / Northeast)',
    searchRegion: 'Bahia and Northeast Brazil',
    languageCode: 'pt',
    languageName: 'Portuguese',
    dialectId: 'br_bahian',
    exampleOutlets: ['Correio', 'A Tarde', 'G1 Bahia', 'Agência Brasil'],
  },
  br_southern: {
    countryName: 'Brazil',
    displayLabel: 'Brazil (South)',
    searchRegion: 'Southern Brazil (Rio Grande do Sul, Paraná, Santa Catarina)',
    languageCode: 'pt',
    languageName: 'Portuguese',
    dialectId: 'br_southern',
    exampleOutlets: ['Zero Hora', 'Correio do Povo', 'G1 RS', 'Gazeta do Povo'],
  },
  eu_portuguese: {
    countryName: 'Portugal',
    displayLabel: 'Portugal',
    searchRegion: 'Portugal',
    languageCode: 'pt',
    languageName: 'Portuguese',
    dialectId: 'eu_portuguese',
    exampleOutlets: ['Público', 'Observador', 'RTP Notícias', 'Expresso'],
  },
};

export function getTargetNewsCountry(language: TargetLanguage, dialectId?: string): TargetNewsCountry {
  if (dialectId) {
    const match = NEWS_COUNTRY_BY_DIALECT[dialectId];
    if (match && match.languageCode === language) {
      return match;
    }
  }
  return language === 'pt' ? NEWS_COUNTRY_BY_DIALECT.br_standard : NEWS_COUNTRY_BY_DIALECT.neutral_latam;
}

/**
 * Validates that a URL uses an explicit http:// or https:// scheme.
 * Blocks javascript:, data:, file:, or malformed URIs.
 */
export function sanitizeExternalHttpUrl(rawUrl: unknown): string {
  if (typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return '';
    }
    return parsed.href;
  } catch {
    return '';
  }
}

function tryParseJson(candidate: string): unknown | null {
  try {
    return JSON.parse(candidate);
  } catch {
    return null;
  }
}

function extractItemsArray(parsed: unknown): Record<string, unknown>[] {
  if (Array.isArray(parsed)) {
    return parsed.filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'));
  }
  if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    const list = obj.headlines ?? obj.items ?? obj.articles;
    if (Array.isArray(list)) {
      return list.filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'));
    }
  }
  return [];
}

/**
 * Extracts a JSON array (or object containing headlines/items) from Gemini grounded text.
 * Handles raw JSON, markdown ```json ... ``` blocks, or prose wrapping a JSON block.
 */
export function parseGroundedHeadlinesJson(rawText: string): Record<string, unknown>[] {
  const trimmed = rawText.trim();
  if (!trimmed) return [];

  const direct = tryParseJson(trimmed);
  if (direct !== null) {
    return extractItemsArray(direct);
  }

  // Try fenced JSON blocks first
  const fenceMatches = trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi);
  for (const match of fenceMatches) {
    const parsed = tryParseJson(match[1].trim());
    if (parsed !== null) {
      const items = extractItemsArray(parsed);
      if (items.length > 0) return items;
    }
  }

  // Fallback: locate the outermost JSON object or array
  const firstObj = trimmed.indexOf('{');
  const lastObj = trimmed.lastIndexOf('}');
  const firstArr = trimmed.indexOf('[');
  const lastArr = trimmed.lastIndexOf(']');

  const candidates: string[] = [];
  if (firstObj !== -1 && lastObj > firstObj) {
    candidates.push(trimmed.slice(firstObj, lastObj + 1));
  }
  if (firstArr !== -1 && lastArr > firstArr) {
    candidates.push(trimmed.slice(firstArr, lastArr + 1));
  }

  // Prefer whichever delimiter started earlier
  candidates.sort((a, b) => trimmed.indexOf(a) - trimmed.indexOf(b));
  for (const candidate of candidates) {
    const parsed = tryParseJson(candidate);
    if (parsed !== null) {
      const items = extractItemsArray(parsed);
      if (items.length > 0) return items;
    }
  }

  return [];
}
