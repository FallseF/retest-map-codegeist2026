import type { CaseRecord } from '../../src/engine';
import { ALICE, callOk } from './invoke';

/** The widest case the app accepts through its own forms: Japanese text, 3 bytes per character. */
export async function buildLargeJapaneseCase(): Promise<CaseRecord> {
  const { case: record } = await callOk(ALICE, 'createCase', { title: '軟体アクチュエータ試験台'.repeat(10), subject: '試験'.repeat(60) });
  const caseId = record.id;
  let view: any;
  for (let number = 1; number <= 40; number += 1) {
    view = await callOk(ALICE, 'saveComponent', {
      caseId,
      name: `${'曲げ計測治具'.repeat(12)}${number}`,
      currentRevision: `${number}`.padEnd(40, '現行版'),
      candidateRevisions: Array.from({ length: 20 }, (_, index) => `${number}-${index + 1}`.padEnd(40, '改訂')),
    });
  }
  return view.case;
}
