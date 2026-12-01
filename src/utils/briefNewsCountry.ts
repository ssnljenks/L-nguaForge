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
