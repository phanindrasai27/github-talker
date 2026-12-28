#!/usr/bin/env node
/**
 * The citation check the app did not have, and the eval that runs it on a recorded transcript.
 *
 *   node eval/cite.mjs                 # score eval/answers.jsonl against this checkout
 *   node eval/cite.mjs --json          # the same run as a machine-readable recipe
 *
 * The claim this checks is the app's own: "grounded line-numbered code citations". A citation
 * is a file, a line range and the code the answer says is there. It is right when the file
 * exists in the checkout, the range exists in the file, and the quoted code appears in those
 * lines. It is wrong otherwise, and each way of being wrong is named separately, because a
 * missing file, a range past the end of one, and a quote that does not match are three
 * different defects with three different causes.
 *
 * What this is not: it does not check that the cited lines answer the question, and it does not
 * read the model's prose. It checks grounding, which is the part that can be checked exactly,
 * and it says so in the numbers it prints.
 *
 * Exit 0 when every citation's verdict is what the fixture says it should be, 3 when one is not.
 * A fixture whose expectations are wrong is the failure this exits on: an eval that agrees with
 * whatever the code does measures nothing.
 */
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';

const ROOT = process.cwd();

function lines(file) {
  const text = readFileSync(file, 'utf8');
  return text.split('\n');
}

const squash = (s) => s.replace(/\s+/g, ' ').trim();

/** One citation, judged. `ok` is the verdict; `reason` names the defect when it is not. */
export function verifyCitation(citation, root = ROOT) {
  const { file, startLine, endLine, quote } = citation;
  if (!file || !Number.isInteger(startLine) || !Number.isInteger(endLine)) {
    return { ok: false, reason: 'malformed: a citation needs a file and two line numbers' };
  }
  const target = resolve(root, file);
  if (!target.startsWith(resolve(root) + sep)) {
    return { ok: false, reason: 'outside the checkout: the path leaves the root' };
  }
  if (!existsSync(target) || !statSync(target).isFile()) {
    return { ok: false, reason: 'no such file' };
  }
  const body = lines(target);
  if (startLine < 1 || endLine < startLine) {
    return { ok: false, reason: 'range is not a range' };
  }
  if (endLine > body.length) {
    return { ok: false, reason: `range past the end of the file (${body.length} lines)` };
  }
  if (!quote || !squash(quote)) {
    return { ok: false, reason: 'no quote: a line number with nothing in it grounds nothing' };
  }
  const span = squash(body.slice(startLine - 1, endLine).join(' '));
  if (!span.includes(squash(quote))) {
    return { ok: false, reason: 'the quoted code is not in those lines' };
  }
  return { ok: true, reason: 'the quoted code is in those lines' };
}

function main(argv) {
  const json = argv.includes('--json');
  const fixturePath = join(ROOT, 'eval/answers.jsonl');
  if (!existsSync(fixturePath)) {
    console.error('no fixture at eval/answers.jsonl');
    return 3;
  }
  const started = process.hrtime.bigint();
  const rows = readFileSync(fixturePath, 'utf8').split('\n').filter((l) => l.trim())
    .map((l) => JSON.parse(l));
  let catches = 0, catchable = 0, falseAlarms = 0, controls = 0;
  const caseByCase = [];
  for (const row of rows) {
    const verdicts = row.citations.map((c) => ({ ...c, ...verifyCitation(c) }));
    const missed = verdicts.filter((v) => v.expect === 'bad' && v.ok);
    const wrongAlarm = verdicts.filter((v) => v.expect === 'ok' && !v.ok);
    catchable += verdicts.filter((v) => v.expect === 'bad').length;
    controls += verdicts.filter((v) => v.expect === 'ok').length;
    catches += verdicts.filter((v) => v.expect === 'bad' && !v.ok).length;
    falseAlarms += wrongAlarm.length;
    caseByCase.push({
      id: row.id,
      question: row.question,
      citations: verdicts.map((v) => ({
        file: v.file, lines: `${v.startLine}-${v.endLine}`,
        expect: v.expect, ok: v.ok, reason: v.reason,
      })),
      verdict: missed.length || wrongAlarm.length ? 'mismatch' : 'as expected',
    });
  }
  const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
  const judged = catches + falseAlarms;
  const summary = {
    fixture: 'eval/answers.jsonl',
    rows: rows.length,
    citations: catchable + controls,
    catches: { caught: catches, of: catchable },
    false_alarms: { raised: falseAlarms, of: controls },
    precision: judged ? { caught: catches, of: judged, rate: +(catches / judged).toFixed(4) } : null,
    cost: 'no key, no network: 0 calls, $0',
    latency_ms: +elapsedMs.toFixed(1),
    checks: [
      'the file exists in the checkout',
      'the line range exists in the file',
      'the quoted code appears in those lines',
    ],
    not_checked: [
      'whether the cited lines answer the question (that needs a reader, and this is not one)',
      'the prose around the citation',
      'retrieval quality: this scores answers the app already produced',
    ],
  };
  if (json) {
    console.log(JSON.stringify({ summary, case_by_case: caseByCase }, null, 2));
  } else {
    console.log(`citation eval  ${summary.fixture}  against this checkout`);
    for (const row of caseByCase) {
      console.log(`  ${row.id}  ${row.verdict}  (${row.citations.length} citation(s))`);
      for (const c of row.citations) {
        if (!c.ok || c.expect === 'bad') {
          console.log(`      ${c.file}:${c.lines}  expected ${c.expect}, got ${c.ok ? 'ok' : 'bad'}: ${c.reason}`);
        }
      }
    }
    console.log(`  catches:      ${catches}/${catchable} wrong citations rejected`);
    console.log(`  false alarms: ${falseAlarms}/${controls} right citations rejected`);
    console.log(`  precision:    ${judged ? `${catches}/${judged} (${(100 * catches / judged).toFixed(1)}%)` : 'nothing flagged'}`);
    console.log(`  cost:         ${summary.cost}`);
    console.log(`  latency:      ${summary.latency_ms} ms for ${rows.length} answers`);
    console.log(`  not checked:  ${summary.not_checked.length} things, named in --json`);
  }
  const mismatches = caseByCase.filter((r) => r.verdict === 'mismatch');
  if (mismatches.length) {
    console.error(`exit 3: ${mismatches.length} of ${rows.length} answers did not behave as the fixture says`);
    return 3;
  }
  console.log(`every citation behaved as the fixture says (${rows.length} answers)`);
  return 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  process.exit(main(process.argv.slice(2)));
}
