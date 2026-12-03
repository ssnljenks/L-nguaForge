/**
 * Prints NATIVE-REVIEW.md Part B (Talk local words) from the data, for regenerating that section after a review:
 *   npx tsx scripts/talk-native-review.ts > /tmp/partB.md   then paste it between the Part B intro and the developer note.
 */
import {DIALECTS} from '../src/data/dialects.ts';
import {REGISTER_GUIDES} from '../src/data/talkRegister.ts';
import {TUTORS} from '../src/data/tutors.ts';

const QUESTIONS: Record<string, string[]> = {
  mexican: [
    'Sofía is also used when the learner picks "Neutral Latin American" (no neutral persona exists). Is a Mexico City speaker a reasonable stand-in at the Textbook/Neutral positions?',
    'Are "¿neta?", "sale", "ni modo", "nomás" and "pa\'" natural for a friendly woman in her late 20s from Roma Norte, and none of them rude?',
    'Is "güey" right on the never-say list for a learner app (common among friends, but can read as rude)?',
  ],
  rioplatense: [
    'The tutor keeps voseo even at Textbook (vos tenés, contame), because it is standard in Argentina. Is that what a Buenos Aires teacher would do?',
    '"quilombo" is in the persona list. Is it OK for a tutor to use with a stranger, or should it move to never-say?',
    'Is "colectivo" the right standard word for "bondi"?',
  ],
  colombian_andean: [
    'Open question from the earlier eval: should Valeria address a new friend with usted (Paisa norm among friends?) or vos? The persona says "voseo & usted blend".',
    '"charro" = funny/odd and "amañado" = settled in: correct for Medellín?',
    'Is "marica" (friendly "dude") correctly on the never-say list?',
  ],
  caribbean: [
    '"guagua" is glossed "bus / SUV / van". Is "SUV / van" right in Puerto Rico, or only "bus"?',
    'How should clipped forms be written in chat: "pa\'", "to\'", "na\'"?',
    '"bicho" is on the never-say list because it is vulgar in Puerto Rico. Correct?',
  ],
  br_standard: [
    'The dialect is labelled "Brazilian Standard (Sudeste)" but Lucas is a Carioca. Is Carioca slang ("sinistro", "partiu") acceptable as the "standard Brazilian" Talk partner, or should he tone it down?',
    'Are "cê", "tô", "tá", "pra", "pro" the clipped forms a Rio speaker would write in chat?',
  ],
  br_bahian: [
    '"arretado" may be more typical of Pernambuco than Salvador. Keep it for Camila?',
    '"barril" glossed "intense, tough": correct for Salvador today?',
    '"porra" is very common in Bahia but is kept on the never-say list. Agree?',
  ],
  eu_portuguese: [
    'Are "porreiro", "bué", "malta", "ya" current in Lisbon for someone in their 30s, and none of them rude?',
    'Is "tá" (for está) acceptable as a spoken/chat form at the Colloquial/Street positions in Portugal?',
    'Is "desenrascar" in the persona list correct and natural?',
  ],
};

const lines: string[] = [];
const counters: Record<string, number> = {es: 0, pt: 0};
for (const d of DIALECTS.filter((x) => REGISTER_GUIDES[x.id])) {
  const g = REGISTER_GUIDES[d.id];
  const tutor = TUTORS.find((t) => t.dialectId === d.id)!;
  const prefix = d.language === 'es' ? 'TK-ES' : 'TK-PT';
  const n = ++counters[d.language];
  lines.push(`### ${prefix}-${n}. ${d.label}: ${tutor.name} (${tutor.city})`, '');
  lines.push(`- **Grammar the tutor keeps at every slider position:** ${g.constantGrammar}`);
  lines.push(`- **Never said (rude or vulgar):** ${g.neverSay.join(', ')}`);
  lines.push('- **Questions:**');
  for (const q of QUESTIONS[d.id] ?? []) lines.push(`  - ${q} ☐ Yes · ☐ No · Comment: ____________`);
  lines.push(
    '',
    '| # | Word or phrase | Meaning shown | Where | ☐ OK | Change to / comment |',
    '|---|---|---|---|---|---|'
  );
  const rows = new Map<string, {term: string; meaning: string; where: string[]}>();
  const row = (term: string, meaning: string, where: string) => {
    const key = term
      .toLowerCase()
      .replace(/[¿?¡!]/g, '')
      .trim();
    const prev = rows.get(key);
    if (prev) prev.where.push(where);
    else rows.set(key, {term, meaning, where: [where]});
  };
  for (const ex of tutor.slangExamples.filter((e) => e.needsReview))
    row(ex.term, `${ex.meaning} — _"${ex.example}"_`, 'persona list');
  for (const w of g.localWords.filter((x) => x.needsReview)) row(w.term, w.meaning, 'Casual and up');
  for (const w of g.clippedForms.filter((x) => x.needsReview)) row(w.term, w.meaning, 'Colloquial, Street');
  for (const s of g.standardSwaps.filter((x) => x.needsReview))
    row(`${s.local} → ${s.standard}`, 'standard word used instead at Textbook/Neutral', 'Textbook, Neutral');
  let i = 0;
  for (const r of rows.values())
    lines.push(
      `| ${++i} | ${r.term.replace(/\|/g, '/')} | ${r.meaning.replace(/\|/g, '/')} | ${r.where.join('; ')} | ☐ | |`
    );
  lines.push('');
}
console.log(lines.join('\n'));
