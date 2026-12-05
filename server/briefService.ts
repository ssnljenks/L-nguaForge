import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {Type} from '@google/genai';
import {
  filterBriefItems,
  formatBriefLength,
  isBriefIlrLevel,
  isBriefItemDrillable,
  isBriefTopic,
  MIN_DRILL_PASSAGE_WORDS,
  SEED_BRIEF_ITEMS,
} from '../src/utils/briefLogic.ts';
import {excerptForLevel} from '../src/utils/dlptPassage.ts';
import {getMaxQuestionsForPassage, CHOICE_LETTERS, isDlptQuestionType, isDlptTrapType} from '../src/utils/dlptRules.ts';
import {isGistMainPointRating} from '../src/utils/gistLogic.ts';
import type {
  BriefDrill,
  BriefDrillQuestion,
  BriefIlrLevel,
  BriefItem,
  BriefMediaType,
  BriefTopic,
  DlptAudioOrigin,
  DlptAudioPreference,
  DlptChoiceDetail,
  DlptPassageGenre,
  DlptPoolItem,
  DlptPracticeLevel,
  DlptQuestionType,
  DlptSkill,
  DlptTrapType,
  GistFinding,
  GistGradeResult,
  GistMainPointRating,
  MilitaryDomain,
  TargetLanguage,
} from '../src/types.ts';
import {MODELS} from './config.ts';
import {extractReportedErrors} from './errorReporting.ts';
import {UserFacingError} from './errors.ts';
import {BUDGETS, type GenerateStructured, ThinkingLevel} from './gemini.ts';
import {ArticleFetcher} from './articleFetch.ts';
import {AudioSliceCache, fetchBoundedAudio, type FetchedAudioSlice, mimeTypeForAudioExtension} from './audioFetch.ts';
import {fetchFeedXml, type FeedFetchOptions, isSafeFeedUrl} from './feedFetch.ts';
import {capWordsPreservingParagraphs, parseFeedXml, type RawFeedItem} from './feedParser.ts';
import {defaultUnitBankDir, isDlptPassageGenre, loadUnitBank} from './unitBank.ts';
import {clampText, createUntrustedFence} from './untrustedContent.ts';
import {normalizeForSourceMatch} from './textMatch.ts';
import {
  type AudioLibraryClip,
  type AudioStore,
  defaultAudioLibraryDir,
  loadAudioLibrary,
  LocalAudioStore,
  preparedLevels,
} from './audioLibrary.ts';

export interface SourceFeedConfig {
  id: string;
  name: string;
  url: string;
  language: TargetLanguage;
  dialectId: string;
  mediaType: BriefMediaType;
  /** Set to false to keep a source documented in sources.json without fetching or ingesting it. Default true. */
  enabled?: boolean;
  /**
   * Text feeds only: when the RSS item is just a snippet, a drill may fetch the article page on demand (robots.txt
   * permitting) and use its opening paragraphs. Set true only after checking the publisher's terms allow it.
   */
  allowArticleFetch?: boolean;
  /** Optional content license label displayed inline on passages (e.g. "CC BY 3.0"). */
  licenseName?: string;
  /** Optional link to the content license deed (must be http/https). */
  licenseUrl?: string;
}

export interface StoredBriefItem extends BriefItem {
  /** Text feed item whose source allows an on-demand article fetch (see SourceFeedConfig.allowArticleFetch). */
  articleFetchAllowed?: boolean;
  rawContent?: string;
  transcript?: string;
  studyExcerpt?: string;
  keyVocabulary?: {term: string; english: string}[];
  /** Authentic audio origin for DLPT Listening ('broadcast_audio' from RSS or 'unit_bank_audio' from repo bank). */
  audioOrigin?: DlptAudioOrigin;
  /** Server-only canonical path inside `server/unit-bank/audio/` (never sent to clients). */
  unitBankAudioPath?: string;
  unitBankAudioMimeType?: string;
  /** Tested spoken segment window in seconds (determined by unit bank manifest or transcription). */
  audioClipStartSec?: number;
  audioClipEndSec?: number;
  audioDurationSec?: number;
  /** Reviewed audio library only: file name in the library store (never sent to clients). */
  libraryAudioFile?: string;
  /** Reviewed audio library only: approved questions per practice level, written offline. */
  libraryQuestions?: AudioLibraryClip['questions'];
  /** Credit line required by the source's license. */
  attribution?: string;
}

const MAX_CACHE_SIZE = 150;
/** RSS text shorter than this triggers an on-demand article fetch, where the source allows it. */
export const ARTICLE_FETCH_BELOW_WORDS = 150;
/** Shortest RSS text the DLPT tab can use (a level 1 passage can be a sentence or two). */
export const DLPT_MIN_SOURCE_WORDS = 15;
/** Output caps for feed-derived and model-written fields (REVIEW M-4). */
export const BRIEF_FIELD_LIMITS = {
  title: 200,
  author: 120,
  licenseName: 48,
  orientationLine: 220,
  summary: 400,
  questionStem: 300,
  choiceText: 200,
  justification: 400,
  sourceQuote: 300,
  vocabTerm: 80,
  vocabEnglish: 120,
  vocabItems: 4,
  gistFinding: 300,
  gistFindings: 6,
  gistMissing: 200,
  modelGist: 800,
} as const;
/** Minimum gap between user-triggered feed refreshes (the background job runs every 3 hours). */
export const USER_REFRESH_MIN_INTERVAL_MS = 10 * 60 * 1000;

// Study excerpts for the built-in practice stories (written for LinguaForge, not real news reports).
const SEED_EXTENDED_DATA: Record<string, {studyExcerpt: string; keyVocabulary: {term: string; english: string}[]}> = {
  'es-seed-maritime-01': {
    studyExcerpt:
      'Unidades de Guardacostas de la Armada Nacional, en coordinación con aeronaves de patrullaje marítimo internacional, lograron la interdicción de un artefacto naval tipo semisumergible en aguas del Pacífico colombiano. La embarcación, tripulada por tres personas y sin bandera visible, transportaba un cargamento ilícito a unas ochenta millas náuticas de la costa.\n\nDurante la inspección inicial se constató la presencia de compartimentos estancos sellados y sistemas rudimentarios de navegación satelital diseñados para evadir radares costeros de corto alcance. La nave fue remolcada al puerto de Buenaventura para el procedimiento judicial correspondiente y la verificación técnica del cargamento incautado, mientras el mando naval reiteró que la cooperación regional resulta indispensable frente a rutas marítimas cada vez más dispersas.',
    keyVocabulary: [
      {term: 'semisumergible', english: 'semi-submersible craft'},
      {term: 'interdicción', english: 'interdiction'},
      {term: 'compartimentos estancos', english: 'watertight compartments'},
      {term: 'millas náuticas', english: 'nautical miles'},
    ],
  },
  'es-seed-tech-02': {
    studyExcerpt:
      'La provincia de Jujuy consolida la expansión de parques solares fotovoltaicos integrados a sistemas de almacenamiento con baterías de iones de litio en la Puna argentina. El proyecto Cauchari, situado a más de cuatro mil metros sobre el nivel del mar, aprovecha uno de los índices de radiación más altos del hemisferio para inyectar energía limpia al Sistema Interconectado Nacional y reducir el consumo de combustibles importados en el norte del país.\n\nNo obstante, analistas del sector energético advierten que el entusiasmo oficial suele pasar por alto el obstáculo más costoso de la transición: la saturación de las líneas de transporte de alta tensión. Sin nuevas estaciones transformadoras ni reglas claras para repartir el costo de ampliar la red entre la nación y las provincias, los parques recién construidos corren el riesgo de limitar su despacho justo en las horas de mayor generación.\n\nPor eso, varios consultores sostienen que el verdadero examen para la matriz energética del noroeste no será instalar más paneles, sino construir previsibilidad regulatoria a largo plazo. Si las disputas tarifarias y las demoras en las licitaciones persisten, los capitales privados que hoy miran al litio y al sol de la Puna podrían desplazar sus inversiones hacia mercados vecinos con marcos contractuales más estables.',
    keyVocabulary: [
      {term: 'matriz energética', english: 'energy matrix / mix'},
      {term: 'líneas de transporte', english: 'transmission lines'},
      {term: 'previsibilidad regulatoria', english: 'regulatory predictability'},
      {term: 'almacenamiento', english: 'storage'},
    ],
  },
  'es-seed-society-03': {
    studyExcerpt:
      'El Departamento de Transportación y Obras Públicas de Puerto Rico anunció el ajuste escalonado en las tarifas del Tren Urbano y autobuses metropolitanos. Los usuarios manifestaron preocupación por el impacto presupuestario en las familias de ingresos fijos, mientras que la autoridad administradora justificó el incremento citando la necesidad urgente de modernizar el sistema de cobro electrónico y absorber el costo creciente del combustible y repuestos.',
    keyVocabulary: [
      {term: 'tarifas', english: 'fares / rates'},
      {term: 'escalonado', english: 'tiered / phased'},
      {term: 'ingresos fijos', english: 'fixed income'},
      {term: 'repuestos', english: 'spare parts'},
    ],
  },
  'es-seed-culture-04': {
    studyExcerpt:
      'Especialistas del Instituto Nacional de Antropología e Historia presentaron los avances en las obras de recimentación del patrimonio novohispano en el Centro Histórico capitalino. Las técnicas actuales combinan pilotes de control regulables con inyecciones selectivas de bentonita para contrarrestar el hundimiento diferencial provocado durante décadas por la extracción intensiva de mantos freáticos en la cuenca del Valle de México.\n\nAunque los informes oficiales destacan la precisión de la ingeniería moderna, varios restauradores entrevistados prefieren hablar de una tregua provisional antes que de una solución definitiva. Cada temporada de lluvias y cada sismo de mediana intensidad alteran nuevamente las cargas sobre muros de tezontle y cantera que nunca fueron concebidos para soportar un suelo en movimiento constante.\n\nEn el fondo, coinciden los conservadores, el debate trasciende las fachadas coloniales y apunta al modelo hidráulico de toda la metrópoli. Mientras la ciudad siga dependiendo del bombeo profundo para abastecer a millones de habitantes, los equipos de patrimonio se verán obligados a corregir una y otra vez inclinaciones estructurales que la propia expansión urbana vuelve a acelerar.',
    keyVocabulary: [
      {term: 'recimentación', english: 'underpinning / foundation repair'},
      {term: 'hundimiento diferencial', english: 'differential settling / subsidence'},
      {term: 'mantos freáticos', english: 'groundwater tables / aquifers'},
      {term: 'tregua provisional', english: 'temporary truce / reprieve'},
    ],
  },
  'pt-seed-maritime-01': {
    studyExcerpt:
      'A Marinha do Brasil deflagrou uma nova fase da Operação Amazônia Azul no Atlântico Sul, visando coibir a pesca predatória não autorizada dentro da Zona Econômica Exclusiva. Fragatas e aeronaves de patrulha realizaram abordagens e inspeções documentais em pesqueiros estrangeiros que navegavam próximos a áreas de preservação marinha.\n\nSegundo o comando de operações navais, a ação coordenada com o Ibama e com centros de monitoramento por satélite busca garantir a soberania marítima e salvaguardar a biomassa pesqueira nacional. Especialistas em direito do mar observaram ainda que a presença contínua de navios de patrulha reduz a subnotificação de embarcações que desligam seus transmissores ao se aproximar do limite das duzentas milhas náuticas.',
    keyVocabulary: [
      {term: 'pesca predatória', english: 'predatory / illegal fishing'},
      {term: 'Zona Econômica Exclusiva', english: 'Exclusive Economic Zone (EEZ)'},
      {term: 'abordagens', english: 'boardings / vessel inspections'},
      {term: 'soberania marítima', english: 'maritime sovereignty'},
    ],
  },
  'pt-seed-economy-02': {
    studyExcerpt:
      'O polo industrial de Camaçari, na Bahia, assinou novos memorandos de entendimento para a implantação de usinas de hidrogênio verde voltadas à exportação de amônia renovável para mercados europeus. Representantes do setor ressaltam que a proximidade do terminal portuário de Aratu e a abundância de parques eólicos e solares no semiárido conferem ao estado uma vantagem competitiva difícil de igualar em outras regiões.\n\nAinda assim, economistas do setor energético encaram os anúncios bilionários com cautela calculada. Memorandos não equivalem a decisões finais de investimento, e muitos projetos seguem dependentes de uma regulamentação tributária estável, bem como de certificados internacionais que comprovem a origem limpa da eletricidade usada na eletrólise ao longo de todo o ano.\n\nPara parte dos analistas, o verdadeiro dilema vai além de exportar combustível verde a baixo custo: trata-se de decidir se o país aproveitará essa cadeia para descarbonizar indústrias locais, como fertilizantes e siderurgia, ou se repetirá o papel histórico de fornecedor de insumos primários sujeito às prioridades comerciais de compradores externos.',
    keyVocabulary: [
      {term: 'hidrogênio verde', english: 'green hydrogen'},
      {term: 'memorandos de entendimento', english: 'memoranda of understanding'},
      {term: 'regulamentação tributária', english: 'tax regulation'},
      {term: 'vantagem competitiva', english: 'competitive advantage'},
    ],
  },
  'pt-seed-scitech-03': {
    studyExcerpt:
      'Investigadores do Instituto Superior Técnico de Lisboa desenvolveram novos algoritmos de inteligência artificial aplicados a imagens multiespectrais de satélite para a deteção precoce de descargas poluentes e derrames de hidrocarbonetos na costa atlântica. O sistema cruza variações sutis na refletância da superfície marítima com dados de vento e correntes, permitindo alertar a capitania dos portos em menos de vinte minutos após a passagem orbital.\n\nApesar dos resultados promissores em testes controlados, membros da equipa sublinham que a tecnologia, por si só, não substitui a fiscalização no terreno nem resolve o problema da impunidade em alto-mar. Falsos positivos provocados por algas ou nevoeiro denso ainda exigem validação humana, e muitos navios responsáveis por lavagens ilegais de tanques operam de noite, fora do alcance de sensores puramente óticos.\n\nPor essa razão, os cientistas defendem que o valor prático da plataforma dependerá menos da sofisticação do código e mais da coordenação jurídica entre autoridades costeiras europeias. Sem partilha rápida de provas admissíveis em tribunal, alertam, os relatórios de satélite correm o risco de documentar danos ambientais com precisão cirúrgica sem jamais dissuadir quem os provoca.',
    keyVocabulary: [
      {term: 'imagens multiespectrais', english: 'multispectral imagery'},
      {term: 'derrames de hidrocarbonetos', english: 'hydrocarbon / oil spills'},
      {term: 'deteção precoce', english: 'early detection'},
      {term: 'dissuadir', english: 'to deter'},
    ],
  },
  'pt-seed-society-04': {
    studyExcerpt:
      'A Defesa Civil do Rio Grande do Sul mobilizou equipes de prontidão no litoral sul após alertas meteorológicos indicando a formação de um ciclone extratropical com rajadas de vento superiores a oitenta quilômetros por hora. Municípios costeiros reforçaram a contenção de dunas e prepararam abrigos provisórios para atender famílias ribeirinhas vulneráveis a inundações.',
    keyVocabulary: [
      {term: 'ciclone extratropical', english: 'extratropical cyclone'},
      {term: 'rajadas de vento', english: 'wind gusts'},
      {term: 'prontidão', english: 'readiness / standby'},
      {term: 'famílias ribeirinhas', english: 'riverside / coastal families'},
    ],
  },
  'es-seed-economy-05': {
    studyExcerpt:
      'Tres cooperativas cafetaleras del suroeste de Antioquia anunciaron un acuerdo comercial para exportar directamente cuarenta toneladas de café de origen hacia tostadores independientes en Alemania y Países Bajos. Los productores explicaron que eliminar a los intermediarios tradicionales les permitirá cubrir el alza en los fertilizantes y financiar mejoras en las plantas de secado solar. Sin embargo, el gremio advirtió que el cumplimiento de las nuevas normas europeas de trazabilidad ambiental requerirá asesoría técnica permanente para las fincas más pequeñas.',
    keyVocabulary: [
      {term: 'intermediarios', english: 'middlemen / brokers'},
      {term: 'secado solar', english: 'solar drying'},
      {term: 'trazabilidad ambiental', english: 'environmental traceability'},
      {term: 'gremio', english: 'guild / producers association'},
    ],
  },
  'es-seed-politics-06': {
    studyExcerpt:
      'El prolongado estancamiento de la reforma al código de aguas en el Senado chileno revela menos un desacuerdo técnico sobre caudales ecológicos que una disputa de fondo sobre la descentralización fiscal. Aunque el Ejecutivo insiste en que los permisos temporales darán certidumbre jurídica tanto a las comunidades agrícolas como a las faenas mineras del norte, varios gobernadores regionales temen que la concentración de los criterios hídricos en Santiago reste margen de negociación a las provincias productoras.\n\nEn los pasillos legislativos, pocos parlamentarios se oponen abiertamente a proteger las cuencas sobreexplotadas; lo que paraliza las votaciones es quién administrará los fondos de compensación y bajo qué condiciones se renovarán las concesiones existentes. Para los analistas de política pública, invocar la urgencia ambiental se ha convertido en un recurso retórico conveniente para bloques que, en realidad, defienden equilibrios presupuestarios muy distintos.\n\nSi la comisión mixta no logra consensos verificables antes del receso legislativo, es probable que varios proyectos de inversión minera se posterguen hasta el próximo ciclo electoral. Más preocupante aún, advierten economistas consultados, es que la incertidumbre prolongada debilita la confianza de las comunidades locales, que ven pasar años de promesas técnicas sin mejoras visibles en el acceso cotidiano al agua.',
    keyVocabulary: [
      {term: 'estancamiento', english: 'stalemate / gridlock'},
      {term: 'caudales ecológicos', english: 'ecological water flows'},
      {term: 'margen de negociación', english: 'room to negotiate'},
      {term: 'recurso retórico', english: 'rhetorical device'},
    ],
  },
  'es-seed-economy-07': {
    studyExcerpt:
      'La administración del puerto de Veracruz puso en operación cuatro carriles equipados con escáneres de rayos X de alto rendimiento para inspeccionar contenedores sin abrir los sellos aduaneros. De acuerdo con la autoridad portuaria, la medida busca reducir en un treinta por ciento los tiempos de espera del autotransporte de carga que conecta el Golfo con el corredor industrial del Bajío.\n\nAl mismo tiempo, las agencias aduanales deberán remitir los manifiestos digitales con seis horas de anticipación para evitar cuellos de botella en las garitas de salida. Aunque las cámaras de comercio celebraron la inversión en tecnología no intrusiva, representantes de pequeños transportistas señalaron que la transición exigirá capacitación adicional y plataformas estables para no penalizar a quienes carecen de departamentos propios de logística.',
    keyVocabulary: [
      {term: 'sellos aduaneros', english: 'customs seals'},
      {term: 'autotransporte de carga', english: 'freight trucking'},
      {term: 'manifiestos digitales', english: 'digital cargo manifests'},
      {term: 'garitas de salida', english: 'exit checkpoints'},
    ],
  },
  'pt-seed-politics-05': {
    studyExcerpt:
      'Durante um debate em São Paulo, tributaristas e prefeitos divergiram abertamente sobre os efeitos práticos da transição para a cobrança do imposto no destino prevista na reforma tributária. Os defensores da mudança sustentam que o novo modelo encerra décadas de guerra fiscal entre municípios e favorece cidades populosas que hoje concentram consumo, mas dispõem de base industrial reduzida.\n\nPor outro lado, gestores de polos de serviços argumentam que o período de compensação pode se revelar insuficiente caso a arrecadação caia mais depressa do que o projetado nos primeiros cinco anos. Sob um discurso de responsabilidade fiscal, muitos desses municípios temem perder autonomia para financiar redes próprias de saúde e transporte justamente quando a demanda local continua crescendo.\n\nNa avaliação de economistas independentes, o impasse mostra que a reforma dificilmente será julgada apenas pela simplificação das alíquotas. O verdadeiro teste político ocorrerá quando os prefeitos precisarem explicar aos eleitores que o fim dos benefícios fiscais isolados exige cooperação federativa de longo prazo — um argumento tecnicamente sólido, mas raramente popular em anos eleitorais.',
    keyVocabulary: [
      {term: 'imposto no destino', english: 'destination-based tax'},
      {term: 'guerra fiscal', english: 'tax competition / fiscal war'},
      {term: 'polos de serviços', english: 'service-sector hubs'},
      {term: 'arrecadação', english: 'tax revenue collection'},
    ],
  },
  'pt-seed-culture-06': {
    studyExcerpt:
      'Quatro bibliotecas comunitárias da Região Metropolitana do Recife passaram a funcionar até as vinte e uma horas de segunda a sexta-feira para atender moradores que estudam ou trabalham durante o dia. Além do empréstimo gratuito de livros didáticos e literatura regional, os espaços receberam novos computadores com acesso à internet e salas silenciosas para preparação de concursos públicos. A iniciativa conta com voluntários de universidades locais que oferecem oficinas de redação duas vezes por semana.',
    keyVocabulary: [
      {term: 'empréstimo gratuito', english: 'free lending'},
      {term: 'livros didáticos', english: 'textbooks'},
      {term: 'concursos públicos', english: 'civil service exams'},
      {term: 'oficinas de redação', english: 'writing workshops'},
    ],
  },
};

export {normalizeForSourceMatch};

/**
 * Verifies that a verbatim or near-verbatim sourceQuote is genuinely grounded in sourceText.
 * Rejects hallucinated or unsupported quotes.
 */
export function isQuoteSupportedBySource(sourceQuote: string, sourceText: string): boolean {
  const normQuote = normalizeForSourceMatch(sourceQuote);
  const normSource = normalizeForSourceMatch(sourceText);
  if (normQuote.length < 6 || normSource.length < 10) return false;
  if (normSource.includes(normQuote)) return true;

  // Token-overlap check for minor punctuation/inflection differences:
  // require at least 2 meaningful tokens (>= 4 chars) and >= 65% token presence in source.
  const quoteTokens = normQuote.split(' ').filter((w) => w.length >= 4);
  if (quoteTokens.length < 2) return false;
  const sourceWordSet = new Set(normSource.split(' ').filter((w) => w.length >= 3));
  let hits = 0;
  for (const token of quoteTokens) {
    if (sourceWordSet.has(token) || normSource.includes(token)) {
      hits += 1;
    }
  }
  return hits >= 2 && hits / quoteTokens.length >= 0.65;
}

export interface DlptValidationOutcome {
  validQuestions: BriefDrillQuestion[];
  rejectedCount: number;
  rejectionReasons: string[];
}

/**
 * Strictly validates generated DLPT items against the Phase 6 schema and source grounding rules.
 * Any malformed item, missing trap tag, or item whose correct answer is unsupported by sourceText is rejected.
 */
export function validateDlptQuestions(
  rawQuestions: unknown,
  sourceText: string,
  maxCount: number,
  briefId: string
): DlptValidationOutcome {
  if (!Array.isArray(rawQuestions)) {
    return {validQuestions: [], rejectedCount: 1, rejectionReasons: ['questions is not an array']};
  }

  const validQuestions: BriefDrillQuestion[] = [];
  const rejectionReasons: string[] = [];

  for (let idx = 0; idx < rawQuestions.length; idx++) {
    const raw = rawQuestions[idx] as Record<string, unknown> | null | undefined;
    if (!raw || typeof raw !== 'object') {
      rejectionReasons.push(`item ${idx}: not an object`);
      continue;
    }

    const stem = clampText(raw.questionEnglish ?? raw.question ?? '', BRIEF_FIELD_LIMITS.questionStem);
    if (stem.length < 8) {
      rejectionReasons.push(`item ${idx}: stem too short`);
      continue;
    }

    const qType = raw.questionType;
    if (!isDlptQuestionType(qType)) {
      rejectionReasons.push(`item ${idx}: invalid questionType "${String(qType)}"`);
      continue;
    }

    const rawChoices = Array.isArray(raw.choices) ? raw.choices : null;
    if (!rawChoices || rawChoices.length !== 4) {
      rejectionReasons.push(`item ${idx}: must have exactly 4 choices`);
      continue;
    }

    const correctIndex = typeof raw.correctIndex === 'number' ? raw.correctIndex : -1;
    if (!Number.isInteger(correctIndex) || correctIndex < 0 || correctIndex > 3) {
      rejectionReasons.push(`item ${idx}: invalid correctIndex "${String(raw.correctIndex)}"`);
      continue;
    }

    const sourceQuote = clampText(raw.sourceQuote ?? '', BRIEF_FIELD_LIMITS.sourceQuote);
    if (!isQuoteSupportedBySource(sourceQuote, sourceText)) {
      rejectionReasons.push(`item ${idx}: sourceQuote not supported by passage`);
      continue;
    }

    const parsedChoices: DlptChoiceDetail[] = [];
    const seenChoiceTexts = new Set<string>();
    let choiceError: string | null = null;

    for (let cIdx = 0; cIdx < 4; cIdx++) {
      const c = rawChoices[cIdx] as Record<string, unknown> | null | undefined;
      if (!c || typeof c !== 'object') {
        choiceError = `choice ${cIdx} is not an object`;
        break;
      }
      const text = clampText(c.text ?? '', BRIEF_FIELD_LIMITS.choiceText);
      const justification = clampText(c.justification ?? '', BRIEF_FIELD_LIMITS.justification);
      if (text.length < 2) {
        choiceError = `choice ${cIdx} text is empty`;
        break;
      }
      const normText = text.toLowerCase();
      if (seenChoiceTexts.has(normText)) {
        choiceError = `duplicate choice text at ${cIdx}`;
        break;
      }
      seenChoiceTexts.add(normText);

      if (justification.length < 10) {
        choiceError = `choice ${cIdx} justification too short`;
        break;
      }

      const isCorrect = cIdx === correctIndex;
      if (isCorrect) {
        parsedChoices.push({
          label: CHOICE_LETTERS[cIdx],
          text,
          isCorrect: true,
          justification,
          trapType: null,
        });
      } else {
        const rawTrap = c.trapType;
        if (!isDlptTrapType(rawTrap)) {
          choiceError = `wrong choice ${cIdx} missing valid trapType ("${String(rawTrap)}")`;
          break;
        }
        parsedChoices.push({
          label: CHOICE_LETTERS[cIdx],
          text,
          isCorrect: false,
          justification,
          trapType: rawTrap as DlptTrapType,
        });
      }
    }

    if (choiceError) {
      rejectionReasons.push(`item ${idx}: ${choiceError}`);
      continue;
    }

    const correctJustification = parsedChoices[correctIndex].justification;
    const targetVocabulary = Array.isArray(raw.targetVocabulary)
      ? raw.targetVocabulary
          .filter((v): v is {term: unknown; english: unknown} => Boolean(v) && typeof v === 'object')
          .map((v) => ({
            term: clampText(v.term, BRIEF_FIELD_LIMITS.vocabTerm),
            english: clampText(v.english, BRIEF_FIELD_LIMITS.vocabEnglish),
          }))
          .filter((v) => v.term.length > 0 && v.english.length > 0)
          .slice(0, BRIEF_FIELD_LIMITS.vocabItems)
      : [];

    validQuestions.push({
      id: `q-${briefId}-${validQuestions.length + 1}`,
      question: stem,
      questionEnglish: stem,
      questionType: qType as DlptQuestionType,
      options: parsedChoices.map((c) => c.text),
      correctIndex,
      choices: parsedChoices,
      sourceQuote,
      explanation: correctJustification,
      rationaleEnglish: correctJustification,
      targetVocabulary,
    });

    if (validQuestions.length >= maxCount) break;
  }

  return {
    validQuestions,
    rejectedCount: rejectionReasons.length,
    rejectionReasons,
  };
}

export const NOT_DRILLABLE_MESSAGE =
  "This item has no source transcript or text to test against yet, so drills aren't available. Listen or read at the source instead.";

function assertDrillable(item: StoredBriefItem): void {
  if (!isBriefItemDrillable(item)) throw new UserFacingError(409, NOT_DRILLABLE_MESSAGE);
}

/**
 * Feed dates are free text; an unparseable one falls back to "now" instead of throwing a RangeError
 * that would drop the whole feed (REVIEW L-1).
 */
export function toIsoDateOrNow(raw: string | undefined, nowMs = Date.now()): string {
  const parsed = raw ? Date.parse(raw.trim()) : Number.NaN;
  return new Date(Number.isFinite(parsed) ? parsed : nowMs).toISOString();
}

function countWords(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

/** Keeps only vocabulary terms that actually occur in the source text (case/accents-insensitive). */
function vocabularyFromSource(raw: unknown, sourceText: string): {term: string; english: string}[] {
  if (!Array.isArray(raw)) return [];
  const haystack = normalizeForSourceMatch(sourceText);
  return raw
    .map((v) => ({
      term: clampText((v as {term?: unknown})?.term, BRIEF_FIELD_LIMITS.vocabTerm),
      english: clampText((v as {english?: unknown})?.english, BRIEF_FIELD_LIMITS.vocabEnglish),
    }))
    .filter((v) => v.term && v.english && haystack.includes(normalizeForSourceMatch(v.term)))
    .slice(0, BRIEF_FIELD_LIMITS.vocabItems);
}

/** A reviewed library clip as a DLPT item. The transcript is the passage; the questions were approved with it. */
function libraryClipToItem(clip: AudioLibraryClip): StoredBriefItem {
  return {
    id: clip.id,
    title: clip.title,
    sourceName: clip.sourceName,
    sourceUrl: clip.sourceUrl,
    ...(clip.author ? {author: clip.author} : {}),
    licenseName: clip.licenseName,
    licenseUrl: clip.licenseUrl,
    mediaType: 'audio',
    language: clip.language,
    dialectId: clip.dialectId,
    publishedAt: clip.review?.reviewedAt ?? clip.createdAt,
    ilrLevel: clip.ilrLevel,
    topic: clip.topic,
    genre: clip.genre,
    orientationLine: clip.orientationLine,
    summary: clip.summary ?? clip.orientationLine,
    matchingDomains: [],
    estimatedMinutes: Math.max(1, Math.round(clip.durationSec / 60)),
    lengthLabel: 'Real recording',
    transcript: clip.transcript,
    studyExcerpt: clip.transcript,
    keyVocabulary: [],
    drillable: true,
    sourceKind: 'audio_library',
    audioOrigin: 'library_audio',
    libraryAudioFile: clip.audioFile,
    libraryQuestions: clip.questions,
    attribution: clip.attribution,
    audioClipStartSec: 0,
    audioClipEndSec: clip.durationSec,
    audioDurationSec: clip.durationSec,
  };
}

export class BriefService {
  private cache = new Map<string, StoredBriefItem>();
  private lastRefreshedAt: string = new Date().toISOString();
  private sources: SourceFeedConfig[] = [];
  /** The refresh currently running, shared by all concurrent callers (REVIEW H-2). */
  private inFlightRefresh: Promise<{fetchedCount: number; newItemsCount: number}> | null = null;
  private lastRefreshCompletedAtMs = 0;

  private readonly fetchOptions: Pick<FeedFetchOptions, 'resolveHost' | 'fetchImpl'>;
  private readonly articles: ArticleFetcher;
  private readonly audioCache = new AudioSliceCache();
  private readonly unitBankDir: string;
  private fixtureMediaDir: string | null = null;
  /**
   * Reviewed real-audio library (DLPT Listening only). Kept apart from the feed cache so the Brief tab, drills and
   * other tabs never see these clips.
   */
  private library = new Map<string, StoredBriefItem>();
  private libraryStore: AudioStore;

  constructor(
    options: Pick<FeedFetchOptions, 'resolveHost' | 'fetchImpl'> & {
      articleFetcher?: ArticleFetcher;
      unitBankDir?: string;
      audioLibraryDir?: string;
    } = {}
  ) {
    this.fetchOptions = {resolveHost: options.resolveHost, fetchImpl: options.fetchImpl};
    this.articles =
      options.articleFetcher ?? new ArticleFetcher({resolveHost: options.resolveHost, fetchImpl: options.fetchImpl});
    this.unitBankDir = options.unitBankDir ?? defaultUnitBankDir();
    const libraryDir = options.audioLibraryDir ?? defaultAudioLibraryDir();
    this.libraryStore = new LocalAudioStore(libraryDir);
    this.initSeedData();
    this.loadSourcesConfig();
    this.loadUnitBankData();
    this.loadAudioLibraryData(libraryDir);
  }

  /** Loads the approved clips of the reviewed audio library (see server/audioLibrary.ts). */
  private loadAudioLibraryData(libraryDir: string): void {
    const {clips} = loadAudioLibrary(libraryDir);
    this.library = new Map();
    for (const clip of clips) {
      this.library.set(clip.id, libraryClipToItem(clip));
    }
  }

  /**
   * Swaps in another audio library folder (test mode uses server/fixtures/audio-library). Only approved, valid clips
   * are loaded, exactly as in production.
   */
  public useAudioLibrary(libraryDir: string): void {
    this.libraryStore = new LocalAudioStore(libraryDir);
    this.loadAudioLibraryData(libraryDir);
  }

  /** Number of approved library clips loaded (for logs and tests). */
  public audioLibrarySize(): number {
    return this.library.size;
  }

  private initSeedData(): void {
    for (const seed of SEED_BRIEF_ITEMS) {
      const ext = SEED_EXTENDED_DATA[seed.id];
      const stored: StoredBriefItem = {
        ...seed,
        studyExcerpt: ext?.studyExcerpt || seed.summary,
        transcript: seed.mediaType === 'audio' ? ext?.studyExcerpt : undefined,
        rawContent: seed.mediaType === 'text' ? ext?.studyExcerpt : undefined,
        keyVocabulary: ext?.keyVocabulary || [],
        drillable: Boolean(ext?.studyExcerpt),
        sourceKind: 'practice',
      };
      this.cache.set(seed.id, stored);
    }
  }

  private loadSourcesConfig(): void {
    try {
      const configPath = path.resolve(process.cwd(), 'server', 'sources.json');
      if (fs.existsSync(configPath)) {
        const raw = fs.readFileSync(configPath, 'utf-8');
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          this.sources = parsed.filter(
            (s) =>
              s?.enabled !== false &&
              typeof s?.id === 'string' &&
              typeof s?.name === 'string' &&
              typeof s?.url === 'string' &&
              (s.language === 'es' || s.language === 'pt') &&
              (s.mediaType === 'audio' || s.mediaType === 'text')
          );
        }
      }
    } catch {
      this.sources = [];
    }
  }

  private loadUnitBankData(): void {
    const {entries} = loadUnitBank(this.unitBankDir);
    for (const entry of entries) {
      const stored: StoredBriefItem = {
        id: entry.id,
        title: entry.title,
        sourceName: entry.sourceName,
        sourceUrl: entry.sourceUrl,
        ...(entry.author ? {author: entry.author} : {}),
        ...(entry.licenseName ? {licenseName: entry.licenseName} : {}),
        ...(entry.licenseUrl ? {licenseUrl: entry.licenseUrl} : {}),
        mediaType: entry.mediaType,
        language: entry.language,
        dialectId: entry.dialectId,
        publishedAt: entry.publishedAt,
        ilrLevel: entry.ilrLevel,
        topic: entry.topic,
        genre: entry.genre,
        orientationLine: entry.orientationLine,
        summary: entry.summary,
        matchingDomains: entry.matchingDomains,
        estimatedMinutes: 2,
        lengthLabel: entry.mediaType === 'audio' ? 'Unit audio clip' : 'Unit reading passage',
        studyExcerpt: entry.transcript || entry.text || entry.summary,
        ...(entry.transcript ? {transcript: entry.transcript} : {}),
        ...(entry.text ? {rawContent: entry.text} : {}),
        keyVocabulary: [],
        drillable: Boolean(entry.transcript || entry.text),
        sourceKind: 'unit_bank',
        ...(entry.mediaType === 'audio'
          ? {
              audioOrigin: 'unit_bank_audio' as const,
              unitBankAudioPath: entry.audioFilePath,
              unitBankAudioMimeType: entry.audioMimeType,
              audioClipStartSec: entry.startSec ?? 0,
              audioClipEndSec: entry.endSec ?? 0,
            }
          : {}),
      };
      this.cache.set(stored.id, stored);
    }
  }

  /**
   * Test mode (GEMINI_FAKE=1): serve fixed items next to the seeds and never fetch publisher feeds.
   */
  public useFixtureItems(items: readonly StoredBriefItem[], fixtureMediaDir?: string): void {
    this.sources = [];
    this.fixtureMediaDir = fixtureMediaDir ?? null;
    for (const item of items) this.cache.set(item.id, item);
  }

  public getSources(): readonly SourceFeedConfig[] {
    return this.sources;
  }

  public getLastRefreshedAt(): string {
    return this.lastRefreshedAt;
  }

  /** Synchronous URL check; DNS answers are checked per hop when fetching (REVIEW M-1). */
  public isSafeFeedUrl(urlString: string): boolean {
    return isSafeFeedUrl(urlString);
  }

  public hashUrl(url: string): string {
    return crypto.createHash('sha256').update(url.trim()).digest('hex');
  }

  private toPublicItem(item: StoredBriefItem): BriefItem {
    return {
      id: item.id,
      title: item.title,
      sourceName: item.sourceName,
      sourceUrl: item.sourceUrl,
      ...(item.author ? {author: item.author} : {}),
      ...(item.licenseName ? {licenseName: item.licenseName} : {}),
      ...(item.licenseUrl ? {licenseUrl: item.licenseUrl} : {}),
      audioUrl: item.audioUrl,
      mediaType: item.mediaType,
      language: item.language,
      dialectId: item.dialectId,
      publishedAt: item.publishedAt,
      ilrLevel: item.ilrLevel,
      topic: item.topic,
      orientationLine: item.orientationLine,
      summary: item.summary,
      matchingDomains: item.matchingDomains,
      estimatedMinutes: item.estimatedMinutes,
      lengthLabel: item.lengthLabel,
      drillable: isBriefItemDrillable(item),
      ...(item.sourceKind ? {sourceKind: item.sourceKind} : {}),
    };
  }

  public getFeed(options: Parameters<typeof filterBriefItems>[1]): {items: BriefItem[]; lastRefreshedAt: string} {
    const allItems = Array.from(this.cache.values());
    const filtered = filterBriefItems(allItems, options);
    // Sort by publication date descending
    filtered.sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime());

    // Scrub internal server-only properties for client feed safety
    const publicItems: BriefItem[] = filtered.map((item) => this.toPublicItem(item));

    return {
      items: publicItems,
      lastRefreshedAt: this.lastRefreshedAt,
    };
  }

  private lookupItem(id: string): StoredBriefItem | undefined {
    return this.cache.get(id);
  }

  public getItemById(id: string): StoredBriefItem | undefined {
    return this.lookupItem(id);
  }

  /** DLPT routes only: an item from the reviewed audio library or the shared cache. */
  public getDlptItem(id: string): StoredBriefItem | undefined {
    return this.library.get(id) ?? this.lookupItem(id);
  }

  /**
   * True when an item can be streamed as authentic native audio in DLPT Listening. Only prepared recordings qualify:
   * the verified transcript must already exist, because real audio is never transcribed while a learner waits.
   */
  public isRealAudioCandidate(item: StoredBriefItem | undefined): boolean {
    if (!item || item.mediaType !== 'audio' || item.sourceKind === 'practice') return false;
    if (countWords(item.transcript ?? '') < DLPT_MIN_SOURCE_WORDS) return false;
    if (item.sourceKind === 'audio_library') {
      // Validated (approved, file present, licence checked) when the library was loaded.
      return Boolean(item.libraryAudioFile) && this.library.get(item.id) === item;
    }
    if (item.sourceKind === 'unit_bank') {
      return Boolean(item.unitBankAudioPath && item.unitBankAudioMimeType);
    }
    if (item.audioOrigin === 'broadcast_audio' || item.sourceKind === 'feed') {
      if (!item.audioUrl) return false;
      if (isSafeFeedUrl(item.audioUrl)) return true;
      if (this.fixtureMediaDir && item.audioUrl.startsWith('/__fixtures/')) return true;
    }
    return false;
  }

  /**
   * Resolves a bounded authentic audio slice for either a Shared Unit Bank file or an allowlisted
   * broadcast podcast item. Never accepts caller-supplied paths or URLs.
   */
  public async resolveAudioSlice(item: StoredBriefItem): Promise<FetchedAudioSlice> {
    if (!this.isRealAudioCandidate(item)) {
      throw new UserFacingError(404, 'Audio recording is not available for this passage.');
    }

    if (item.sourceKind === 'audio_library' && item.libraryAudioFile) {
      const {buffer, mimeType} = await this.libraryStore.read(item.libraryAudioFile);
      return {buffer, mimeType, truncated: false};
    }

    if (item.sourceKind === 'unit_bank' && item.unitBankAudioPath && item.unitBankAudioMimeType) {
      const audioRoot = path.resolve(this.unitBankDir, 'audio');
      const realRoot = fs.realpathSync(audioRoot);
      const realFile = fs.realpathSync(item.unitBankAudioPath);
      const prefix = realRoot.endsWith(path.sep) ? realRoot : `${realRoot}${path.sep}`;
      if (!realFile.startsWith(prefix)) {
        throw new UserFacingError(404, 'Audio recording is not available for this passage.');
      }
      const buffer = fs.readFileSync(realFile);
      return {buffer, mimeType: item.unitBankAudioMimeType, truncated: false};
    }

    if (this.fixtureMediaDir && item.audioUrl?.startsWith('/__fixtures/')) {
      const filename = path.basename(item.audioUrl.slice('/__fixtures/'.length));
      const mimeType = mimeTypeForAudioExtension(filename);
      if (!filename || !mimeType) {
        throw new UserFacingError(404, 'Fixture audio recording is unavailable.');
      }
      const root = path.resolve(this.fixtureMediaDir);
      const target = path.resolve(root, filename);
      const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
      if (!target.startsWith(prefix) || !fs.existsSync(target)) {
        throw new UserFacingError(404, 'Fixture audio recording is unavailable.');
      }
      return {buffer: fs.readFileSync(target), mimeType, truncated: false};
    }

    if (item.audioUrl && isSafeFeedUrl(item.audioUrl)) {
      const cached = this.audioCache.get(item.id);
      if (cached) return cached;
      const slice = await fetchBoundedAudio(item.audioUrl, this.fetchOptions);
      this.audioCache.set(item.id, slice);
      return slice;
    }

    throw new UserFacingError(404, 'Audio recording is not available for this passage.');
  }

  /**
   * DLPT tab pool: real RSS text items, shared unit bank items, and (for Listening) authentic broadcast/unit audio.
   * Authentic audio items come first for Listening when available. Labelled practice passages are served only when
   * no usable real passage exists and `audioPreference !== 'real_only'`.
   */
  public getDlptPool(options: {
    language: TargetLanguage;
    topic?: BriefTopic | 'all';
    workFilter?: boolean;
    userDomain?: MilitaryDomain;
    level?: DlptPracticeLevel;
    skill?: DlptSkill;
    audioPreference?: DlptAudioPreference;
  }): {items: StoredBriefItem[]; practiceFallback: boolean; droppedTooShortCount: number; realAudioCount: number} {
    const skill: DlptSkill = options.skill ?? 'reading';
    const audioPreference: DlptAudioPreference = options.audioPreference ?? 'prefer_real';
    const allItems = Array.from(this.cache.values());

    const realAudio: StoredBriefItem[] = [];
    if (skill === 'listening') {
      const audioCandidates = filterBriefItems(allItems, {
        language: options.language,
        mediaType: 'audio',
        topic: options.topic ?? 'all',
        workFilter: options.workFilter,
        userDomain: options.userDomain,
      }) as StoredBriefItem[];

      const libraryCandidates = filterBriefItems(Array.from(this.library.values()), {
        language: options.language,
        mediaType: 'audio',
        topic: options.topic ?? 'all',
        workFilter: options.workFilter,
        userDomain: options.userDomain,
      }) as StoredBriefItem[];

      for (const item of [...libraryCandidates, ...audioCandidates]) {
        if (!this.isRealAudioCandidate(item)) continue;
        realAudio.push(item);
      }
      // Reviewed library clips first, then the unit's own bank, then anything else.
      const rank = (item: StoredBriefItem) =>
        item.sourceKind === 'audio_library' ? 0 : item.sourceKind === 'unit_bank' ? 1 : 2;
      realAudio.sort((a, b) => rank(a) - rank(b) || b.publishedAt.localeCompare(a.publishedAt));

      if (audioPreference === 'real_only') {
        return {
          items: realAudio,
          practiceFallback: false,
          droppedTooShortCount: 0,
          realAudioCount: realAudio.length,
        };
      }
    }

    const filtered = filterBriefItems(allItems, {
      language: options.language,
      mediaType: 'text',
      topic: options.topic ?? 'all',
      workFilter: options.workFilter,
      userDomain: options.userDomain,
    }) as StoredBriefItem[];

    const rawTextOf = (item: StoredBriefItem) => item.rawContent || item.studyExcerpt || '';
    const isUsableNow = (item: StoredBriefItem): boolean => {
      const text = rawTextOf(item);
      if (options.level) {
        return excerptForLevel(text, options.level, skill, item.language) !== null;
      }
      return countWords(text) >= DLPT_MIN_SOURCE_WORDS;
    };

    const allReal = filtered.filter((item) => item.sourceKind !== 'practice');
    const readyReal: StoredBriefItem[] = [];
    const fetchableReal: StoredBriefItem[] = [];
    let droppedTooShortCount = 0;

    for (const item of allReal) {
      if (isUsableNow(item)) {
        readyReal.push(item);
      } else if (item.articleFetchAllowed) {
        fetchableReal.push(item);
      } else {
        droppedTooShortCount += 1;
      }
    }

    const combinedReal = [...realAudio, ...readyReal, ...fetchableReal];
    if (combinedReal.length > 0) {
      return {
        items: combinedReal,
        practiceFallback: false,
        droppedTooShortCount,
        realAudioCount: realAudio.length,
      };
    }

    const practice = filtered.filter(
      (item) =>
        item.sourceKind === 'practice' &&
        isBriefItemDrillable(item) &&
        (!options.level || excerptForLevel(rawTextOf(item), options.level, skill, item.language) !== null)
    );
    return {items: practice, practiceFallback: practice.length > 0, droppedTooShortCount, realAudioCount: 0};
  }

  /** Public metadata for a DLPT pool item (no text or server paths). */
  public toDlptPoolItem(item: StoredBriefItem): DlptPoolItem {
    const hasRealAudio = this.isRealAudioCandidate(item);
    return {
      id: item.id,
      title: item.title,
      sourceName: item.sourceName,
      sourceUrl: item.sourceUrl,
      ...(item.author ? {author: item.author} : {}),
      ...(item.licenseName ? {licenseName: item.licenseName} : {}),
      ...(item.licenseUrl ? {licenseUrl: item.licenseUrl} : {}),
      sourceKind: item.sourceKind ?? 'feed',
      language: item.language,
      dialectId: item.dialectId,
      ilrLevel: item.ilrLevel,
      topic: item.topic,
      publishedAt: item.publishedAt,
      orientationLine: item.orientationLine,
      summary: item.summary,
      ...(hasRealAudio ? {hasRealAudio: true} : {}),
      ...(hasRealAudio && item.audioOrigin ? {audioOrigin: item.audioOrigin} : {}),
      ...(item.genre ? {genre: item.genre} : {}),
      ...(item.sourceKind === 'audio_library' && item.libraryQuestions
        ? {preparedLevels: preparedLevels({questions: item.libraryQuestions})}
        : {}),
      ...(item.attribution ? {attribution: item.attribution} : {}),
    };
  }

  /**
   * The real source text for a DLPT passage, unmodified: the publisher's RSS text, or (when the source allows it and
   * the snippet is short) the opening paragraphs of the article, fetched on demand and kept only in memory for an
   * hour. Practice items return their labelled practice text. Never throws; any fetch failure falls back to RSS.
   */
  public async resolveSourceText(
    item: StoredBriefItem
  ): Promise<{text: string; source: 'rss' | 'article' | 'practice' | 'transcript'}> {
    if (item.sourceKind === 'practice') {
      return {text: (item.rawContent || item.transcript || item.studyExcerpt || '') as string, source: 'practice'};
    }
    if (item.mediaType === 'audio') {
      return {text: (item.transcript || '') as string, source: 'transcript'};
    }
    const rss = (item.rawContent || item.studyExcerpt || '') as string;
    if (item.articleFetchAllowed && item.sourceUrl && countWords(rss) < ARTICLE_FETCH_BELOW_WORDS) {
      const article = await this.articles.fetchExcerpt(item.sourceUrl);
      if (article && article.words > countWords(rss)) return {text: article.text, source: 'article'};
    }
    return {text: rss, source: 'rss'};
  }

  /**
   * Generates strict DLPT-format multiple-choice questions for a cached brief item.
   * Caps count by language and skill: Listening <= 3; Reading ES <= 5, PT <= 4.
   * Strictly validates schema, trap types, justifications, and source-quote grounding.
   */
  public async generateDrill(briefId: string, generate: GenerateStructured): Promise<BriefDrill> {
    const item = this.lookupItem(briefId);
    if (!item) {
      throw new UserFacingError(404, `Brief item "${briefId}" not found.`);
    }

    assertDrillable(item);
    const maxQuestions = getMaxQuestionsForPassage(item.language, item.mediaType);
    // The passage is never written by the model: the publisher's RSS text or article paragraphs, a transcript, or a
    // labelled LinguaForge practice passage. The model only writes questions and options about it.
    const {text: passageText, source: passageSource} = await this.resolveDrillPassage(item);
    const skillLabel = item.mediaType === 'audio' ? 'Listening' : 'Reading';

    const fence = createUntrustedFence();
    const prompt = `You are a senior Defense Language Proficiency Test (DLPT5) item writer creating authentic ${skillLabel} comprehension items in English for an ILR Level ${item.ilrLevel} ${item.language === 'es' ? 'Spanish' : 'Portuguese'} passage.

${fence.notice}

ORIENTATION LINE:
${fence.wrap('ORIENTATION', item.orientationLine)}

SOURCE PASSAGE (target language):
${fence.wrap('SOURCE_PASSAGE', passageText)}

STRICT DLPT5 ITEM REQUIREMENTS:
1. Write exactly ${maxQuestions} questions in English (${item.mediaType === 'audio' ? 'listening: up to 3' : item.language === 'es' ? 'Spanish reading: up to 5' : 'Portuguese reading: up to 4'}).
2. Mix question types across the set using ONLY these enum values for questionType:
   - "main_idea"
   - "detail"
   - "inference"
   - "vocabulary_in_context"
   - "speaker_attitude"
3. Mix complete English questions and DLPT-style incomplete statements (e.g., "According to the speaker, the new measure is primarily intended to...").
4. Each question MUST have:
   - "choices": an array of EXACTLY 4 distinct English choices (index 0=A, 1=B, 2=C, 3=D).
   - "correctIndex": integer 0, 1, 2, or 3 identifying the ONE choice unambiguously supported by the source passage.
   - "sourceQuote": an EXACT verbatim phrase (5 to 20 words) copied word-for-word from the SOURCE PASSAGE above that proves the correct answer. Never paraphrase or invent words not in the passage.
   - For EVERY choice in "choices":
     * "text": the English option text.
     * "justification": 1-2 crisp sentences in English referencing/quoting the source passage explaining why it is correct OR why it is a trap.
     * "trapType": for the ONE correct choice set "none"; for EACH of the 3 wrong choices pick the most accurate distractor tag from:
       - "mentioned_not_answer": repeats words from the passage but answers a different question
       - "not_in_passage": introduces information that never appears in the passage
       - "true_not_answer": is stated in the passage and true, but does not answer the question asked
       - "wrong_detail": distorts a number, actor, cause, place or polarity that the passage states
       - "over_inference": stretches beyond what the passage supports (extreme or unsupported conclusion)
   - "targetVocabulary": 1 to 3 key target-language terms from the passage central to this question, with English glosses.
5. Never write a question whose correct answer relies on outside world knowledge not stated or clearly implied in the source passage.`;

    const schema = {
      type: Type.OBJECT,
      properties: {
        orientationLine: {type: Type.STRING},
        questions: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              questionEnglish: {type: Type.STRING},
              questionType: {type: Type.STRING},
              correctIndex: {type: Type.INTEGER},
              sourceQuote: {type: Type.STRING},
              choices: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    text: {type: Type.STRING},
                    justification: {type: Type.STRING},
                    trapType: {type: Type.STRING},
                  },
                  required: ['text', 'justification', 'trapType'],
                },
              },
              targetVocabulary: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    term: {type: Type.STRING},
                    english: {type: Type.STRING},
                  },
                  required: ['term', 'english'],
                },
              },
            },
            required: ['questionEnglish', 'questionType', 'correctIndex', 'sourceQuote', 'choices', 'targetVocabulary'],
          },
        },
      },
      required: ['questions'],
    };

    const response = await generate({
      model: MODELS.standard,
      contents: prompt,
      thinkingLevel: ThinkingLevel.LOW,
      responseSchema: schema,
      emptyMessage: 'Could not generate DLPT questions for this passage.',
      budget: BUDGETS.standard,
    });

    const validation = validateDlptQuestions(response.questions, passageText, maxQuestions, item.id);
    if (validation.validQuestions.length === 0) {
      throw new UserFacingError(
        502,
        'Generated DLPT items failed strict source-support verification. Please retry to generate a verified set.'
      );
    }

    const generatedOrientation = clampText(response.orientationLine, BRIEF_FIELD_LIMITS.orientationLine);
    const orientation = generatedOrientation.length >= 12 ? generatedOrientation : item.orientationLine;

    return {
      briefId: item.id,
      language: item.language,
      dialectId: item.dialectId,
      mediaType: item.mediaType,
      sourceName: item.sourceName,
      sourceUrl: item.sourceUrl,
      ...(item.author ? {author: item.author} : {}),
      ...(item.licenseName ? {licenseName: item.licenseName} : {}),
      ...(item.licenseUrl ? {licenseUrl: item.licenseUrl} : {}),
      audioUrl: item.audioUrl,
      targetIlrLevel: item.ilrLevel,
      ilrLevel: item.ilrLevel,
      title: item.title,
      orientationLine: orientation,
      questions: validation.validQuestions,
      // Exactly the passage the questions were written for, so the learner reads what was tested.
      studyExcerpt: passageText,
      passageSource,
      ...(item.sourceKind ? {sourceKind: item.sourceKind} : {}),
    };
  }

  /**
   * The drill passage, unmodified. RSS text items whose feed carries only a short snippet use the article's opening
   * paragraphs when the source allows an on-demand fetch (robots.txt checked, memory-only cache); on any failure the
   * snippet is used, and a snippet too short to test is refused with a link to the source.
   */
  private async resolveDrillPassage(
    item: StoredBriefItem
  ): Promise<{text: string; source: NonNullable<BriefDrill['passageSource']>}> {
    if (item.sourceKind === 'practice') {
      return {text: (item.transcript || item.rawContent || item.studyExcerpt) as string, source: 'practice'};
    }
    if (item.mediaType === 'audio') {
      return {text: (item.transcript || item.rawContent || item.studyExcerpt) as string, source: 'transcript'};
    }
    const rss = (item.rawContent || item.studyExcerpt || '') as string;
    if (item.articleFetchAllowed && item.sourceUrl && countWords(rss) < ARTICLE_FETCH_BELOW_WORDS) {
      const article = await this.articles.fetchExcerpt(item.sourceUrl);
      if (article && article.words > countWords(rss) && article.words >= MIN_DRILL_PASSAGE_WORDS) {
        return {text: article.text, source: 'article'};
      }
    }
    if (countWords(rss) < MIN_DRILL_PASSAGE_WORDS) {
      throw new UserFacingError(
        409,
        `This feed only carries a short snippet of the story, too short for a drill. Read it at ${item.sourceName}.`
      );
    }
    return {text: rss, source: 'rss'};
  }

  /**
   * Grades a learner's 3-sentence English gist against the server-side source transcript.
   * Highlights additions (unsupported claims not in the source) as the highest-severity fidelity error.
   */
  public async gradeGist(briefId: string, summary: string, generate: GenerateStructured): Promise<GistGradeResult> {
    const item = this.lookupItem(briefId);
    if (!item) {
      throw new UserFacingError(404, `Brief item "${briefId}" not found.`);
    }

    assertDrillable(item);
    if (!item.transcript) {
      throw new UserFacingError(409, NOT_DRILLABLE_MESSAGE);
    }
    const transcript = item.transcript;
    const cleanedSummary = summary.trim();
    const fallbackQuote = transcript.split(/(?<=[.!?])\s+/)[0]?.slice(0, 140) || transcript.slice(0, 140);

    // Deterministic result when auto-submitted empty at 0:00
    if (cleanedSummary.length === 0) {
      return {
        briefId: item.id,
        mainPoint: 'missed',
        keyDetails: {
          found: 0,
          total: 3,
          missing: ['Main topic and core actors', 'Key event or action reported', 'Outcome or operational context'],
        },
        additions: [],
        omissions: [
          {
            description:
              'No summary was entered before the 60-second timer expired, so the main point and key details were omitted.',
            sourceQuote: fallbackQuote,
          },
        ],
        distortions: [],
        modelGist: item.summary,
        studyExcerpt: item.studyExcerpt || transcript,
      };
    }

    const fence = createUntrustedFence();
    const prompt = `You are a senior intelligence & foreign-language fidelity grader evaluating a learner's English gist summary against a ${item.language === 'es' ? 'Spanish' : 'Portuguese'} audio broadcast transcript (ILR Level ${item.ilrLevel}).

${fence.notice}

ORIENTATION LINE:
${fence.wrap('ORIENTATION', item.orientationLine)}

SOURCE TRANSCRIPT (ground truth):
${fence.wrap('SOURCE_TRANSCRIPT', transcript)}

LEARNER'S ENGLISH SUMMARY:
${fence.wrap('LEARNER_SUMMARY', cleanedSummary)}

GRADING RULES (STRICT FIDELITY):
1. mainPoint: "captured" if the core message is accurate, "partial" if incomplete or unfocused, "missed" if absent or wrong.
2. keyDetails: identify 3 to 5 essential concrete details from the transcript (total), count how many the learner accurately included (found <= total), and list concise descriptions of any missing details in missing[].
3. additions[] (MOST SERIOUS ERROR): list EVERY claim, fact, actor, number, motive, or conclusion the learner stated that is NOT supported by the source transcript.
   - For each addition, include:
     * "description": concise 1-sentence explanation of what was added without source support.
     * "learnerSpan": the EXACT verbatim phrase copied word-for-word from LEARNER'S ENGLISH SUMMARY containing the unsupported addition so it can be highlighted.
     * "sourceQuote": a short verbatim quote (5-20 words) from SOURCE TRANSCRIPT showing what the source actually focused on (or closest relevant line).
4. omissions[]: list important facts from the source transcript left out of the learner's summary, each with "description" and a short verbatim "sourceQuote" from SOURCE TRANSCRIPT.
5. distortions[]: list facts from the source transcript that the learner misstated (wrong number, actor, location, polarity, or cause), each with "description", exact "learnerSpan" from the learner's text, and short verbatim "sourceQuote" from SOURCE TRANSCRIPT.
6. If there are no errors in a category, return an empty array [] for that category. Never invent fake errors when the summary is faithful.
7. modelGist: write an ideal, strictly faithful 3-sentence English gist covering only what is stated in the source transcript.`;

    const findingSchema = {
      type: Type.OBJECT,
      properties: {
        description: {type: Type.STRING},
        learnerSpan: {type: Type.STRING},
        sourceQuote: {type: Type.STRING},
      },
      required: ['description', 'sourceQuote'],
    };

    const schema = {
      type: Type.OBJECT,
      properties: {
        mainPoint: {type: Type.STRING},
        keyDetails: {
          type: Type.OBJECT,
          properties: {
            found: {type: Type.INTEGER},
            total: {type: Type.INTEGER},
            missing: {type: Type.ARRAY, items: {type: Type.STRING}},
          },
          required: ['found', 'total', 'missing'],
        },
        additions: {type: Type.ARRAY, items: findingSchema},
        omissions: {type: Type.ARRAY, items: findingSchema},
        distortions: {type: Type.ARRAY, items: findingSchema},
        modelGist: {type: Type.STRING},
      },
      required: ['mainPoint', 'keyDetails', 'additions', 'omissions', 'distortions', 'modelGist'],
    };

    const response = await generate({
      model: MODELS.standard,
      contents: prompt,
      thinkingLevel: ThinkingLevel.LOW,
      responseSchema: schema,
      emptyMessage: 'Could not grade the gist summary right now.',
      budget: BUDGETS.standard,
    });

    const mainPoint: GistMainPointRating = isGistMainPointRating(response.mainPoint) ? response.mainPoint : 'partial';

    const rawDetails =
      response.keyDetails && typeof response.keyDetails === 'object'
        ? (response.keyDetails as Record<string, unknown>)
        : {};
    const total = Math.max(1, Math.min(8, Math.round(Number(rawDetails.total) || 3)));
    const found = Math.max(0, Math.min(total, Math.round(Number(rawDetails.found) || 0)));
    const missing = Array.isArray(rawDetails.missing)
      ? rawDetails.missing
          .map((m) => clampText(m, BRIEF_FIELD_LIMITS.gistMissing))
          .filter(Boolean)
          .slice(0, BRIEF_FIELD_LIMITS.gistFindings)
      : [];

    const sanitizeFindings = (rawList: unknown, includeLearnerSpan: boolean): GistFinding[] => {
      if (!Array.isArray(rawList)) return [];
      const out: GistFinding[] = [];
      for (const entry of rawList.slice(0, BRIEF_FIELD_LIMITS.gistFindings)) {
        if (!entry || typeof entry !== 'object') continue;
        const rec = entry as Record<string, unknown>;
        const description = clampText(rec.description, BRIEF_FIELD_LIMITS.gistFinding);
        if (!description) continue;
        const sourceQuote = clampText(rec.sourceQuote, BRIEF_FIELD_LIMITS.gistFinding) || fallbackQuote;
        const claimedSpan = includeLearnerSpan ? clampText(rec.learnerSpan, BRIEF_FIELD_LIMITS.gistFinding) : '';
        // A span that is not actually in the learner's text cannot be highlighted and may be invented: drop it, keep the finding.
        const rawSpan =
          claimedSpan && normalizeForSourceMatch(cleanedSummary).includes(normalizeForSourceMatch(claimedSpan))
            ? claimedSpan
            : '';
        out.push({
          description,
          sourceQuote,
          ...(rawSpan ? {learnerSpan: rawSpan} : {}),
        });
      }
      return out;
    };

    const additions = sanitizeFindings(response.additions, true);
    const omissions = sanitizeFindings(response.omissions, false);
    const distortions = sanitizeFindings(response.distortions, true);
    const generatedGist = clampText(response.modelGist, BRIEF_FIELD_LIMITS.modelGist);
    const modelGist = generatedGist.length >= 15 ? generatedGist : item.summary;

    const rawErrors = [
      ...additions.map((f) => ({
        key: 'addition',
        wrong: f.learnerSpan || f.description,
        fix: `Remove unsupported claim — source states: "${f.sourceQuote}"`,
        quote: f.sourceQuote,
      })),
      ...omissions.map((f) => ({
        key: 'omission',
        wrong: `Omitted: ${f.description}`,
        fix: `Include key fact: "${f.sourceQuote}"`,
        quote: f.sourceQuote,
      })),
      ...distortions.map((f) => ({
        key: 'distortion',
        wrong: f.learnerSpan || f.description,
        fix: `Align with source: "${f.sourceQuote}"`,
        quote: f.sourceQuote,
      })),
    ];

    const errors = extractReportedErrors(rawErrors, item.language, 12);

    return {
      briefId: item.id,
      mainPoint,
      keyDetails: {found, total, missing},
      additions,
      omissions,
      distortions,
      modelGist,
      studyExcerpt: item.studyExcerpt || transcript,
      errors,
    };
  }

  /**
   * Refreshes feeds from safe open-source RSS/Atom sources.
   */
  public refreshFeeds(generate?: GenerateStructured): Promise<{fetchedCount: number; newItemsCount: number}> {
    // Single-flight: concurrent callers share one run instead of fetching and analyzing items twice.
    if (!this.inFlightRefresh) {
      this.inFlightRefresh = this.runRefresh(generate).finally(() => {
        this.inFlightRefresh = null;
        this.lastRefreshCompletedAtMs = Date.now();
      });
    }
    return this.inFlightRefresh;
  }

  /**
   * User-triggered refresh (POST /api/brief/refresh): joins a running refresh, and otherwise does
   * nothing if the last one finished less than `minIntervalMs` ago, so the public endpoint cannot be
   * used to hammer publishers or multiply Gemini analysis cost (REVIEW H-2).
   */
  public requestRefresh(
    generate: GenerateStructured | undefined,
    minIntervalMs = USER_REFRESH_MIN_INTERVAL_MS,
    nowMs = Date.now()
  ): Promise<{fetchedCount: number; newItemsCount: number; skipped?: boolean}> {
    if (this.inFlightRefresh) return this.inFlightRefresh;
    if (this.lastRefreshCompletedAtMs > 0 && nowMs - this.lastRefreshCompletedAtMs < minIntervalMs) {
      return Promise.resolve({fetchedCount: 0, newItemsCount: 0, skipped: true});
    }
    return this.refreshFeeds(generate);
  }

  private async runRefresh(generate?: GenerateStructured): Promise<{fetchedCount: number; newItemsCount: number}> {
    let fetchedCount = 0;
    let newItemsCount = 0;

    const safeSources = this.sources.filter((source) => this.isSafeFeedUrl(source.url));
    const fetchedBySource = await Promise.all(
      safeSources.map(async (source) => {
        try {
          const items = await this.fetchFeedItems(source);
          return {source, items};
        } catch {
          // Individual feed failure should never crash the refresh job
          return {source, items: [] as RawFeedItem[]};
        }
      })
    );

    const pending: Array<{rawItem: RawFeedItem; source: SourceFeedConfig; hashId: string}> = [];
    for (const {source, items} of fetchedBySource) {
      fetchedCount += items.length;
      // Full-article feeds (>= 150 words in RSS text) supply multi-paragraph Level 2+/3 passages,
      // so ingest up to 12 items from them while keeping short-teaser feeds capped at 6 and audio at 3.
      const hasFullArticles = source.mediaType === 'text' && items.some((it) => countWords(it.description) >= 150);
      const maxPerFeed = source.mediaType === 'audio' ? 3 : hasFullArticles ? 12 : 6;
      for (const rawItem of items.slice(0, maxPerFeed)) {
        const hashId = `${source.language}-${source.mediaType}-${this.hashUrl(rawItem.link).slice(0, 16)}`;
        if (this.cache.has(hashId)) {
          continue; // Already processed once!
        }
        pending.push({rawItem, source, hashId});
      }
    }

    // Analyze in small concurrent batches so cold starts populate quickly without spiking API rate limits.
    const batchSize = generate ? 4 : pending.length || 1;
    for (let i = 0; i < pending.length; i += batchSize) {
      const batch = pending.slice(i, i + batchSize);
      const analyzedBatch = await Promise.all(
        batch.map(({rawItem, source, hashId}) => this.analyzeItem(rawItem, source, hashId, generate))
      );
      for (let j = 0; j < analyzedBatch.length; j += 1) {
        const analyzed = analyzedBatch[j];
        if (analyzed) {
          this.cache.set(batch[j].hashId, analyzed);
          newItemsCount++;
        }
      }
    }

    this.pruneCache();
    this.lastRefreshedAt = new Date().toISOString();
    return {fetchedCount, newItemsCount};
  }

  private async fetchFeedItems(source: SourceFeedConfig): Promise<RawFeedItem[]> {
    const xml = await fetchFeedXml(source.url, this.fetchOptions);
    return this.parseXmlFeed(xml, source.mediaType);
  }

  public parseXmlFeed(xml: string, mediaType: BriefMediaType): RawFeedItem[] {
    return parseFeedXml(xml, mediaType);
  }

  private capWords(text: string, maxWords: number): string {
    return capWordsPreservingParagraphs(text, maxWords);
  }

  private async analyzeItem(
    raw: RawFeedItem,
    source: SourceFeedConfig,
    id: string,
    generate?: GenerateStructured
  ): Promise<StoredBriefItem | null> {
    // REVIEW C-2: the passage is the publisher's own text, never model-written. Audio items have no
    // transcript (the model never hears the audio), so they are not drillable until one exists.
    const publisherText = this.capWords(raw.description, 500);
    const title = clampText(raw.title, BRIEF_FIELD_LIMITS.title);
    const fallbackSummary = clampText(raw.description, 200) || title;
    const passage = source.mediaType === 'text' ? publisherText : undefined;
    const articleFetchAllowed =
      source.mediaType === 'text' && source.allowArticleFetch === true && isSafeFeedUrl(raw.link ?? '');
    // A snippet too short to test can still be drilled if the article page may be fetched when the drill opens.
    const drillable =
      Boolean(passage) && (countWords(passage as string) >= MIN_DRILL_PASSAGE_WORDS || articleFetchAllowed);
    const isLongAudio =
      source.mediaType === 'audio' && typeof raw.durationSeconds === 'number' && raw.durationSeconds > 150;
    const baseEstimatedMins = isLongAudio
      ? 2
      : source.mediaType === 'audio' && typeof raw.durationSeconds === 'number'
        ? Math.max(1, Math.min(3, Math.round(raw.durationSeconds / 60)))
        : 2;

    const author = raw.author ? clampText(raw.author, BRIEF_FIELD_LIMITS.author) || undefined : undefined;
    const licenseName = source.licenseName
      ? clampText(source.licenseName, BRIEF_FIELD_LIMITS.licenseName) || undefined
      : undefined;
    const licenseUrl = source.licenseUrl && isSafeFeedUrl(source.licenseUrl) ? source.licenseUrl.trim() : undefined;

    const fallbackItem: StoredBriefItem = {
      id,
      title,
      sourceName: source.name,
      sourceUrl: raw.link,
      ...(author ? {author} : {}),
      ...(licenseName ? {licenseName} : {}),
      ...(licenseUrl ? {licenseUrl} : {}),
      audioUrl: raw.audioUrl,
      mediaType: source.mediaType,
      language: source.language,
      dialectId: source.dialectId,
      publishedAt: toIsoDateOrNow(raw.pubDate),
      ilrLevel: '2+',
      topic: 'society',
      orientationLine: `This passage is from a ${source.language === 'es' ? 'Spanish' : 'Portuguese'} news source.`,
      summary: fallbackSummary,
      matchingDomains: [],
      estimatedMinutes: baseEstimatedMins,
      lengthLabel: isLongAudio ? 'First ~2 min segment' : formatBriefLength(source.mediaType, baseEstimatedMins),
      studyExcerpt: publisherText,
      rawContent: passage,
      drillable,
      sourceKind: 'feed',
      ...(source.mediaType === 'audio' && raw.audioUrl
        ? {
            audioOrigin: 'broadcast_audio' as const,
            genre: 'news_broadcast' as const,
            ...(typeof raw.durationSeconds === 'number' && raw.durationSeconds > 0
              ? {audioDurationSec: raw.durationSeconds}
              : {}),
          }
        : {}),
      ...(articleFetchAllowed ? {articleFetchAllowed} : {}),
    };

    if (!generate) {
      return fallbackItem;
    }

    const fence = createUntrustedFence();
    const prompt = `Analyze this authentic news item in ${source.language === 'es' ? 'Spanish' : 'Portuguese'} for language training.
${fence.notice}

Source: ${source.name}
Media Type: ${source.mediaType}${isLongAudio ? ' (longer than 2.5 min: focus only on the opening ~2 min segment)' : ''}
Title:
${fence.wrap('FEED_TITLE', title)}
Description / Excerpt:
${fence.wrap('FEED_DESCRIPTION', publisherText)}

Produce a structured evaluation:
1. ilrLevel: Select one of '1', '1+', '2', '2+', '3', '3+' for how hard the text is to read. Level 1 = short, simple, predictable text (announcements, notices, one simple fact). Level 1+ = short factual news in plain language. Level 2 = concrete facts and events in straightforward news style. Level 2+ = longer factual reporting with some explanation or opinion. Level 3 = hypothesis, opinion, policy, abstract analysis, dense vocabulary. Level 3+ = highly idiomatic, allusive or specialized argument.
2. topic: Select one of 'society', 'politics', 'economy', 'culture', 'scitech', 'security'.
3. orientationLine: An authentic DLPT-style English orientation line of one sentence (e.g. "This passage is from a Chilean radio broadcast discussing environmental regulations.").
4. summary: A concise, neutral English summary of at most 2 sentences describing only what the item reports.
5. matchingDomains: Identify any applicable operational domains from: ['maritime_surveillance', 'aviation_logistics', 'c2_comms', 'delegation_hosting', 'general_policy']. If purely general news, return empty array [].
6. keyVocabulary: 2 to 4 notable vocabulary items that appear VERBATIM in the Description / Excerpt above, with English translations.
7. estimatedMinutes: Number of minutes (1 to 3).`;

    const schema = {
      type: Type.OBJECT,
      properties: {
        ilrLevel: {type: Type.STRING},
        topic: {type: Type.STRING},
        orientationLine: {type: Type.STRING},
        summary: {type: Type.STRING},
        matchingDomains: {
          type: Type.ARRAY,
          items: {type: Type.STRING},
        },
        keyVocabulary: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              term: {type: Type.STRING},
              english: {type: Type.STRING},
            },
            required: ['term', 'english'],
          },
        },
        estimatedMinutes: {type: Type.INTEGER},
      },
      required: ['ilrLevel', 'topic', 'orientationLine', 'summary', 'estimatedMinutes'],
    };

    try {
      const result = await generate({
        model: MODELS.fastLookup,
        contents: prompt,
        thinkingLevel: ThinkingLevel.MINIMAL,
        responseSchema: schema,
        emptyMessage: 'Brief analysis failed.',
        budget: BUDGETS.background,
        bestEffort: true,
      });

      const ilrLevel: BriefIlrLevel = isBriefIlrLevel(result.ilrLevel) ? result.ilrLevel : '2+';
      const topic: BriefTopic = isBriefTopic(result.topic) ? result.topic : 'society';
      const mins = isLongAudio ? 2 : Math.max(1, Math.min(3, Number(result.estimatedMinutes) || baseEstimatedMins));
      const domains = Array.isArray(result.matchingDomains)
        ? ([
            ...new Set(
              result.matchingDomains.filter((d: unknown) =>
                [
                  'maritime_surveillance',
                  'aviation_logistics',
                  'c2_comms',
                  'delegation_hosting',
                  'general_policy',
                ].includes(String(d))
              )
            ),
          ] as MilitaryDomain[])
        : [];

      return {
        ...fallbackItem,
        ilrLevel,
        topic,
        orientationLine:
          clampText(result.orientationLine, BRIEF_FIELD_LIMITS.orientationLine) ||
          `This passage is from a ${source.name} segment.`,
        summary: clampText(result.summary, BRIEF_FIELD_LIMITS.summary) || fallbackSummary,
        matchingDomains: domains,
        estimatedMinutes: mins,
        lengthLabel: isLongAudio ? 'First ~2 min segment' : formatBriefLength(source.mediaType, mins),
        keyVocabulary: vocabularyFromSource(result.keyVocabulary, publisherText),
      };
    } catch {
      return fallbackItem;
    }
  }

  private pruneCache(): void {
    if (this.cache.size <= MAX_CACHE_SIZE) return;
    const entries = Array.from(this.cache.entries());
    entries.sort((a, b) => new Date(b[1].publishedAt).getTime() - new Date(a[1].publishedAt).getTime());
    // Keep top MAX_CACHE_SIZE plus never evict repo-managed unit_bank or built-in practice entries.
    const toKeep = new Set(entries.slice(0, MAX_CACHE_SIZE).map((e) => e[0]));
    for (const [id, item] of this.cache.entries()) {
      if (item.sourceKind === 'unit_bank' || item.sourceKind === 'practice') continue;
      if (!toKeep.has(id)) {
        this.cache.delete(id);
      }
    }
  }
}

export const globalBriefService = new BriefService();
