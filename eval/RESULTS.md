# The citation eval: numbers, and the recipe that reproduces them

One command, no key, no network:

```console
$ node eval/cite.mjs
citation eval  eval/answers.jsonl  against this checkout
  catches:      4/4 wrong citations rejected
  false alarms: 0/5 right citations rejected
  precision:    4/4 (100.0%)
  cost:         no key, no network: 0 calls, $0
  latency:      0.5 ms for 9 answers
```

| measure | value |
|---|---|
| answers | 9 |
| citations judged | 9 (4 wrong by construction, 5 right) |
| catches | 4 of 4 wrong citations rejected |
| false alarms | 0 of 5 right citations rejected |
| precision | 4 of 4 |
| cost | 0 calls, $0: the checker reads the checkout |
| latency | 0.5 ms for 9 answers, measured on the run above |
| grader test | `node --test tests/eval-cite.test.mjs`, 7 tests, one per way a citation can be wrong |

**What is checked, exactly.** The file exists in the checkout; the line range exists in the file;
the quoted code appears in those lines. Each defect is named separately, because a missing file,
a range past the end, and a quote that does not match have three different causes.

**What is not checked, and this is the limit that matters.** It does not check whether the cited
lines answer the question, and it does not read the model's prose. That needs a reader, and this
is not one. The numbers above are a floor on grounding, not a measure of answer quality.

**Why the fixture is this size.** Nine answers, one per citation, four of them wrong by
construction, is enough to prove the checker goes red and to catch a regression in it. It is not
enough to estimate a rate: a percentage over four is not a rate, and this page does not print
one. Growing it means real recorded answers, and the app has none yet.

**Where the failures came from.** The four wrong citations are the four ways the app's own
grounding claim fails in practice: a file that was never indexed, a range past the end of a file,
a quote that is not in the lines it names, and a line number off by one. The last is the one a
reader would not notice, and it is the reason the check compares the quote and not only the line
number.

**Reproducing the red direction.** Change one `"expect"` in `eval/answers.jsonl` from `bad` to
`ok`, run the command, and it exits 3 naming the answer. That is how the checker is known to be
testing anything.
