import type {DlptQuestionType} from '../types.ts';

/** Labels for the five DLPT question types. `speaker_attitude` covers the author's or speaker's tone or purpose. */
export const DLPT_QUESTION_TYPE_LABELS: Record<DlptQuestionType, string> = {
  main_idea: 'Main idea',
  detail: 'Detail',
  inference: 'Inference',
  speaker_attitude: 'Tone or purpose',
  vocabulary_in_context: 'Vocabulary in context',
};

export function questionTypeLabel(type: DlptQuestionType): string {
  return DLPT_QUESTION_TYPE_LABELS[type] ?? type;
}
