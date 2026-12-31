# Progress

Short state for the next session; git history has the details. Rewrite it, do not append. Full log until 2026-12-15: `docs/arsiv/AUTONOMOUS_PROGRESS_2026-12-15.md`.

## State after 2026-12-15
PRs #333, #334 and #335 (documentation check, context, agent efficiency) are merged. No further infrastructure phase in this repository: reusable AI tooling is developed in the separate Starter Kit (owner, 2026-12-15). Next work here is product work.

Watch during real tasks, and write the result into `docs/engineering/LESSONS.md`; do not build more for it:
- Does a fresh session use `investigate` by itself? It did not with the old wording; the new wording is untested.
- Do the model rules hold? They rest on two questions.
- Does the compaction summary keep requirements, failed attempts and the next step? Not seen on a real compaction yet.
- Are tokens and interventions really lower? Not measured.

On hold by the owner: owner confirmation for merges that change gates; the critical-finding fix.

## Current batch: `feat/ai-scope-feline-brain-mr`
Goal (owner 2026-12-31): the first AI module is the cat's head on MR; other studies and other knowledge are not mixed in.
Criteria:
- Only feline + BRAIN + MR gets an AI reading and draft. Every other case goes to the specialist (`manual_review`) with no model or LLM call, also with a demo scenario.
- A species or region in the files that contradicts the form stops the AI. The patient name decides nothing; the body part KNEE alone does not (it is often the coil).
- The draft of a cat head MR gets only sources tagged with that species and region, cat reports as examples, and cat MR lessons.
- Outside the module: rewrite, AI chat and re-analysis of a case that has a draft are refused (409); the draft stays.
- The new-case and DICOM upload screens say it before sending; a region the files do not name is asked for, not preset to brain.
Outcome: `app/ai_modules.py`, `app/routing/module_scope.py`, `tests/test_ai_modules.py`, `e2e/ai-modules.spec.ts`. Tests and browser tests run with `VETMIND_AI_MODULES=all`.
Not covered: an image whose tags look right but shows something else. A check for human and non-medical images is written on `feat/stop-non-animal-images` (no PR, conflicts with main) and is the next batch. The owner note from an approved report is still written by the AI for every species. The writer's format example names a dog (`llm/prompts.py`). Sources without tags no longer reach these drafts until an admin tags them: that is every untagged upload and all the chapter text of the imported reference book (`rag/atlas_import.py` stores it without a species); its feline figure cases still do. The screens go by the form; when the files then contradict it, the vet learns it from the case page.

## Before it: `feat/self-contradiction-stats`
Goal (owner 2026-12-25): Model Performance shows, per vision model, how often its reading fields went against its own text, from real use.
Criteria:
- `/models/review-summary` gives each model `self_check` {cases, with_fields, against_text, cases_against}: the newest answered analysis of each case, findings whose fields the check uses, and those that went against their own text (same rule as the analysis warning). No radiologist decision needed; mock, real and unverified rows stay apart as before.
- The card shows "Kendi metniyle çelişme" as against / with-fields, details in the tooltip; a dash for a model without fields or an older backend.
- Other review counts are unchanged.
Outcome: `tests/test_model_self_contradiction.py`, `selfCheck.test.ts`. Not seen on the page: the demo sign-in is not an admin, and demo models give no fields. Built on `feat/field-text-warning` (PR 554).

## Before it: `feat/field-text-warning`
Goal (owner 2026-12-25): when the vision model's own reading fields disagree with its text, the analysis says so, so the expert sees how often the model contradicted itself.
Criteria:
- `field_text_disagreements(findings)` counts findings whose counting field says the opposite of the finding's Turkish text or of another field (the check took no reading from them). Agreeing, empty, UNCLEAR and stray fields, and English text (not read) are not counted.
- The analysis gets one Turkish warning with the count (shown in the Models tab with the other warnings); none when there is no such finding. No new screen, no schema change.
- Findings without fields behave as before.
Outcome: `tests/test_field_text_warning.py` (16 tests, fail on main). Not verified with a real model run.

## Before it: `feat/phantom-v6-results`
Goal (owner 2026-12-25): the phantom run with prompt v6 is on the Model Performance page, with how well each model filled the reading fields.
Criteria:
- The saved v6 answers (school workstation, synthetic phantoms only) are scored with the final field rules and added to `backend/eval/results/`; no address in the file.
- The card shows an "Alan olarak doğru" column (right / graded, and how often a field said the opposite of its own text) only when a model gave fields; older runs look as before.
Outcome: rescoring gave the same numbers as the run itself (qwen3.5:9b 5/7, gemma4:26b 3/5, gemma4:12b 2/2, ministral-3:14b 5/9). Seen on the page in the browser. The run used the workstation's Ollama with its own settings; the file's `setup` is empty.

## Before it: `feat/structured-readings`
Goal (owner 2026-12-25): the vision model answers lateral ventricle symmetry, size, wider side and midline shift as fields of a finding, so the cross-slice conflict check does not depend on reading prose (the English rules could not be made safe, #546).
Criteria:
- `Finding` has four optional fields (`ventricle_symmetry`, `ventricle_size`, `wider_ventricle`, `midline_shift`), default empty; findings stored before read unchanged (no migration: findings live in the JSON payload). Schema version stays 1.3.0: a bump would warn "unexpected schema version" on every stored case (`report_validator.py`).
- The VLM prompt asks for them on findings about the lateral ventricles or the midline, `UNCLEAR` when the pixels do not settle it; the mapper keeps only allowed values (case and common synonyms), anything else is empty. Answers with fields merge across batches only when their four fields are the same and the merged finding (longer text kept) reads exactly as each of them; otherwise each stays, so a merge never changes what an answer with fields read (audit rounds 6-7; a test checks 3,000 random answer sequences with different texts). Answers without fields merge as on main. The merge records which finding each answer went to, and the slice trace uses that record.
- The detector takes a filled field before the text; when the finding's own text reads the other way, the finding gives no reading. Empty or `UNCLEAR` fields fall back to today's text rules. Language does not matter for fields.
- The phantom benchmark scores the fields when a model gives them, so the school workstation run can show whether models fill them right.
- Nothing changes for findings without the fields (mock models, older cached answers, other adapters).
Not in this batch: readings from `systematic_review` items (negatives live there and are merged per region across batches); showing the fields on screen.
Outcome: all criteria met in code and tests (`tests/test_structured_readings.py`, schema, phantom and runner tests). Prompt `vlm-v6-structured-readings`. A field counts only on a finding that names its structure (lateral ventricles / midline, Turkish or English; audit round 3); a ventricle field on a finding that names only the 3rd / 4th ventricle is not taken. Symmetry and wider side are cross-checked between field and Turkish text. An English text that contradicts its field cannot be caught (English text rules are off): the field wins there. Audit round 4: the phantom benchmark scores fields through the check's own function (`field_check_reading`); a midline field on a spine finding does not count; stray UNCLEAR fields on a finding about something else do not keep duplicates apart (a stray definite field does since round 11: at worst a duplicate, never a changed reading). Its differential against origin/main found findings without fields identical (readings, conflicts, merge, trace). Audit round 5: the wider side field also gives the symmetry (one side wider is asymmetric, NONE symmetric), so "symmetric" in one batch and "left wider" in another stay apart and conflict; NONE against a text naming a wider side gives no side. Audit round 6: fields that contradict each other give no reading and the text is not read; UNCLEAR symmetry does not hide what the wider side says; English spine, abdomen and heart findings do not take the midline or ventricle fields. Audit round 7: Turkish body words (karın, batın, pelvis, mesane, mediasten, boyun), septal defects, and "mid-line" spellings. Audit round 8: a brain finding keeps its midline field when it also names herniation or another body word (brain anchor); two answers merge only with the same four fields (UNCLEAR counts as empty), so the kept finding always carries every answer's fields (audit round 11: a fieldless finding could absorb an answer's fields and then merge with anything); the trace follows the merge record (tested). Audit round 9: a symmetric field gives no wider side even when the text names one; a heart finding never takes the midline field, and a bare ventricle word no longer counts as the brain; trachea, sternum and cord findings are excluded. Audit round 10: lobe, fossa, cerebellum and other brain-part names count as the brain; the phantom benchmark fills an empty location with the region as the mapper does. Audit round 11: Turkish spine words next to a brain word keep the midline field; chest, lung, liver, kidney, larynx, pharynx and esophagus findings are excluded; septum pellucidum is not a heart word; the phantom benchmark normalises the finding code as the mapper does. Audit round 12: the brain anchor keeps only words that name the brain in any veterinary report ("frontal lob", "posterior fossa", "tonsiller herniasyon"; not "kraniyal", "lob" or "tonsil" alone, which name body parts too); chest, pleura, rib, diaphragm and stomach findings are excluded; an answer whose only fields are UNCLEAR merges as one without fields; the phantom benchmark skips a finding with no description, as the mapper does. Audit round 13: a strong spine or organ word (disk, omur, lomber, abdomen, chest…) or cerebrospinal fluid keeps the midline field from counting even next to a brain word; only weak words (herniation, protrusion, cervical, neck…) give way to a brain word. When in doubt the field is ignored and the text rules read the finding as on main, which never adds a reading; a brain finding that names the spine itself therefore loses its field (round 11 had kept it).
Not done / not verified: no real model has answered the new prompt yet, so whether models fill the fields right (and agree with their own text) is unmeasured; next step is the phantom run on the school workstation (synthetic only). `http_vision.py` (remote adapter) does not pass the fields on. The fields are not shown on screen.

## Before it: `fix/532-client-address-behind-proxy`
Goal (owner 2026-12-25, found by the audit of #550): behind a TLS proxy one person's wrong passwords do not keep everybody from signing in.
Criteria:
- `VETMIND_TRUSTED_PROXY` names one proxy; the backend then sees the visitor's address. An address the visitor writes into the header is not believed.
- Not set: as before. A range, a name or anything unreadable stops the web server at start.
Tried with the real nginx image and backend on a throwaway install: unset, 20 wrong sign-ins block another visitor too (429); with `gateway` only the one who tried; a made-up entry in the header does not help. Also with a second nginx in front, trusted by its address. Not tried: TLS itself, a proxy on another machine. #532 stays open for the real mail provider.

## Before it: `chore/533-vision-server-autostart`
Goal (owner 2026-12-24, #533 #529 #532): the workstation's vision server starts by itself, the limit of analyses at once rests on a measurement, and a protected install can be opened from the runbook alone.
Criteria:
- #533: startup task, Tailscale address only, `OLLAMA_NO_CLOUD=1` kept; `stop` frees the card; while it is off the analysis goes on and names the model it could not reach. The task runs as LOCAL SERVICE and its script lies in `C:\Program Files\VetMind`, because every account may write to `C:\vetmind-train`; the two llama.cpp tasks were moved to LOCAL SERVICE too (owner, 2026-12-25). Tried on the workstation: install, crash, stop, start.
- #529: 1, 2 and 4 at once with drawn images; table in `ml/remote/README.md`. The default of 2 stays: 23 % less time than 1, while 4 gains 5 % and makes each analysis wait. A first run with other work on the machine gave wrong numbers and was measured again. The setting did not reach the container before.
- #532: every step of the runbook's section 0 tried on a throwaway protected install with a local mail server (STARTTLS and login required), ClamAV, backup, loss of all data and restore; then once more with only the values section 0 names. Backup and restore also run from Git Bash on Windows.
Not done, so #532 and #533 stay open: a real reboot of the workstation (somebody is signed in there); a real mail provider (the team has to choose the account).

## Before it: `fix/phantom-into-keeps-good-row`
Goal (owner 2026-12-25): the three minor audit findings of #535 are fixed.
- A model with no reply (every batch failed or timed out) keeps its measured row in `--into`; the models that replied are merged, all new answers also go to `unmerged-phantom-*`, exit 1. A model that never replied before may still get such a row.
- Audit 1 REJECT (checks had not finished); its minor findings are fixed too: one silent model blocked the others, `--rescore --into` ended in a traceback, two missing tests, `setup` was not cleaned of addresses on load.
- The card shows `setup`, the server setting a model was measured with.
- Tests: the refusal, `setup` in the page's data and on the card, `setup` after a merge and a rescore (this last one already worked and had no test).

## Before it: `fix/528-rq-wait-not-counted`
Goal (owner 2026-12-24, #528): with Redis (RQ), waiting for a turn costs an analysis none of its time.
Criteria:
- A job that waits longer than `VETMIND_RQ_JOB_TIMEOUT_S` still runs; an analysis that runs longer is ended and its case is closed as failed.
- However the process of an RQ analysis ends (over its limit, out of memory), the worker closes the job and its case.
- The thread backend behaves as before.
Tried with a real Redis and a forking worker in Linux containers (`tests/test_rq_job_backend_smoke.py`, skipped where there is no Redis; CI has none).
Not done: when the RQ worker itself is killed, or stopped a second time while it still finishes its job, the case stays "analyzing", as before; also when the database is away at the moment the worker closes the case. If a worker container is replaced and its slot stays taken in a shared gate file, waiting RQ jobs now wait until they are cancelled; before, they failed after the limit.

## Before it: `fix/523-ministral-pascal`
Goal (#523, owner 2026-12-24): `ministral-3:14b` answers on the school workstation and its phantom result is on the page.
Criteria: the text check answers without a crash; the phantom run is repeated for this model only and committed; the other models stay on the card.
- Cause: a known llama.cpp regression on Pascal cards (merged RMSNorm kernel, ggml-org/llama.cpp#34667), in Ollama 0.40.23 to 0.40.25. `GGML_CUDA_DISABLE_FUSION=1` avoids it; nothing was downloaded.
- Measured on a temporary Ollama on the workstation with that setting: 10/10 batches answered, 48 to 86 s each (median 62), 6/14 right, 7 self-contradictions, both lesions boxed, neither on the right side. The weakest of the four on this test.
  The single run was labelled "okul iş istasyonu"; its label was changed by hand to the saved run's "okul iş istasyonu (Tailscale)" before merging, as it is the same machine.
- `phantom_benchmark.py --into <run>` keeps the other models' rows (the page shows the newest file only), each with its own date; another machine, prompt or setting is refused and the answers go to `unmerged-phantom-*`, which the page does not read.
- Applied 2026-12-24: the setting is in the workstation's own `ollama-serve.ps1` and its Ollama was restarted. Text check there: `ministral-3:14b` and `gemma4:26b` answer. Not repeated there: requests with images, the phantom run. Not in `VETMIND_VLM_MODELS`.

## Before it: `fix/459-one-mistake-once`
Goal (owner 2026-12-25): finish the assigned issues that do not wait for data. Of #459 two limits were left.
Criteria:
- A mistake the judge lists twice (invented or missed, and also as wrong location or severity) counts once in GREEN and in the shares; an unusable answer never removes an error.
- A wrong side, level, grade or certainty gets its source from the values in the three texts, compared by rule; anything else stays unclear.
- Existing result files still open; the page explains the rule in both languages.
Done: `evaluation/repeated_errors.py`, `value_source.py`, `quotes.py`; tests in `test_error_values.py`; `docs/VRM_TEST_SETI.md`.
Audit round 1 REJECT, fixed: status "uncertain" read as a fact; a size error got its source from certainty (now a value counts only when the comment is about it); a disc missed at one level was folded into a severity error at another (now the code refuses when one names a side or level the other does not share, and one item per kind repeats a mistake).
Audit round 2 REJECT, fixed: a hedge or level that only names the finding still decided the source. Now a value is compared only when the comment states both ends of the contrast; more errors stay unclear for it.
Measured with `qwen3.5:9b` on made-up sentences (scratch script, not in the repository): repeats 24/26, the other two stay counted twice and no separate error was dropped; values 21/21, one expected answer corrected afterwards from unclear to writing (reading and expert "severe", draft "mild"). 14 questions were written after the prompts were final. First wording of the repeat question found 12/18: the judge stumbled over "not in the reference", so it now names the abnormality first.
Not done: the same on real long reports; it waits for the reference cases (#130). GREEN before 2026-12-25 is not directly comparable.

## Before it: `feat/reading-rules-english`
Goal (owner 2026-12-24): the slice-reading rules read English findings too, measured the same way as the Turkish ones.
Why: with `VETMIND_LLM_REPORT_LANGUAGE=en` the VLM writes findings in English (`vlm_vision.py`: "Write finding descriptions in English") and no reading was taken, so cross-slice conflicts were never flagged.
Criteria:
- An English sentence set (synthetic) with the Turkish set's keys and conventions; the baseline scorecard committed before any English rule.
- English findings give the four readings; no reading of Turkish text without English words changes (compared with main over the Turkish set, audit probes and 60,000 combinations). Mixed text with English words may now read.
- No reversed reading in either set; a random-combination test for English parts.
- The scorecard and the admin card count each language on its own; older scorecards still read.
Outcome (owner 2026-12-25, after audit round 4): the second criterion is NOT met. English readings are switched off (`ENGLISH_READINGS = False`); the rules, the set, the scorecard per language and the card ship.
Done:
- `app/models/reading_consistency_en.py`; `reading_consistency.py` reads a clause with no Turkish word in English only, and mixed text the Turkish rules are silent on in English as well.
- `eval/reading_rules/sentences_en.txt`: 872 sentences, 35 groups. Sets written after the rules and measured once before fixing: 488/504 (2 reversed), 214/224 (0 reversed), after audit round 1 224/244 (2 reversed, 18 invented), after audit round 2 144/160 (2 reversed, 8 invented; 7 misses kept), with the word list 96/112 (0 reversed, 16 invented, half of them our own labels); all kept, with the auditor's probes (`en-audit-1` to `en-audit-3`).
- Scorecards: before `reading-rules-20261224-204651` (English 1304/1812, only unnamed aspects right), after `reading-rules-20261224-205606` (English 2536/2536, Turkish 2649/2664, 0 reversed).
- Audit round 1 REJECT: other denials ("negative for", "absence of", "ruled out", "unlikely", "no longer seen") read as a shift; "cannot rule out", "unable to", "unclear whether", "has resolved", "0 mm" gave a firm reading; a denied comparison or "not compressed" read as symmetric. Fixed: more denials, a clause that is unsure or about a previous study gives nothing, a denied comparison or one-sided word gives nothing.
- Audit round 2 REJECT: more denial and doubt words ("not found", "not ruled out", "not certain", "if any"), "twice as wide as", "the right is not dilated, the left is". Fixed by a general rule: a part with an abnormal word and a word of denial or doubt the rules do not read gives nothing, so an unknown wording is missed, not reversed. Gate-change: the before-fix guard compares only groups the baseline measured, so held-out misses can stay in the set.
- Audit round 3 REJECT: exceptions ("apart from the right", "unlike the left"), another structure ("temporal horns"), "off midline", open contrasts, a doubt in the next sentence. Owner left the way to us; chosen: a list of known words. A finding is read in English only when every word is known; an unknown word, a "?", a doubt anywhere in the finding, an unsure or half sentence, or a statement about the ventricles or the midline that gives nothing leaves the whole finding unread. Cost: more missed readings.
- Scorecard with the word list `reading-rules-20261224-220109`: English 872 sentences, 3412/3488 right, 0 reversed, 0 invented, 76 missed.
- Audit round 4 REJECT with the word list: "There is no mass effect, midline shift or herniation." read as a shift, "not mildly enlarged" as normal size, "enlarged on the left and right" as one side wider, "absent/present" read firmly. Owner chose to ship with English off.
- Switched off: a finding with an English-only sentence (also mixed with Turkish ones) gives no reading and no conflict; "mid-line" folds only when English is on. Audit round 5 REJECT before this: dropping only the English sentence of a mixed finding let the Turkish one stand alone and raised a new conflict, and the "mid-line" fold changed the draft-text functions.
- Compared with main (scratch script): the Turkish set, the English set and 6,000 mixed texts under six locations and three codes, 135,756 finding cases: every difference is a dropped reading, none new or changed; 20,000 slice pairs: no new or changed conflict; `mentions_structure` / `reading_parts` / `sentence_readings`: no difference. `scripts/reading_rules_eval.py --english --out <outside the repository>` measures the rules switched on.
- Scorecards measured with the rules on were removed from `eval/results`; their numbers are above. Newest `reading-rules-20261224-222531` (English off): Turkish 2622/2664, as on main; English 2634/3488, only the sentences that expect no reading. The admin card compares it with the baseline `reading-rules-20261224-204651`.
Not done: conflict warnings from English findings. The durable fix is for the model to answer symmetry, size, wider side and midline as fields instead of prose (a batch of its own). Real English VLM output has never been measured; the set is written by us and the auditors. `reading_parts` reads Turkish only.

## Before it: `fix/528-queue-survives-restart`
Goal (owner 2026-12-24, #528): analyses that wait for their turn survive a server restart.
Criteria:
- Waiting jobs of a stopped process wait again in the same order and run once, also when two processes start together, when a container restarts at once (same pid or new host name), and when the owner wakes up after a takeover: only the process named on the job can start it (`change_job`, one step in the database).
- Started or cancelled jobs, and waiting jobs without `queued_at`, are closed as before.
- A quick reload (`recover_stale_jobs`) does the same.
- A database that is away for a moment when an analysis' turn comes does not fail it: it goes back to its place and the scheduler starts it again.
- Slots name their holder (`analyze_gate.py`): the slot of a process that is gone frees itself, and nobody gives back a slot of somebody else.
- One failure while taking jobs over neither loses nor blocks the others.
RQ was left for the batch above.

## Before it: `feat/request-timeout`
Goal (owner 2026-12-24): a server that takes a request and never answers does not leave the screen loading for ever.
Criteria:
- 60 s without any data ends a request; the clock starts again with every part of the answer, so a slow download goes on.
- Requests in which the server works long (`slow: true`: language model, PDF, bulk, approval, confirm) and bodies over 256 KB get 660 s, just past the proxy's 600 s. File uploads have no limit.
- The screen says the server did not answer in time; after a change it adds that the change may have been made. It counts as an outage, so the draft autosave retries.
- A cancelled request is still reported as cancelled. The token refresh and logout have the limit too.
Limits: the shape of an answer is still not checked. A stalled upload still waits.

## Before it: `fix/531-no-example-findings`
Also in this batch (#530): coverage warnings in plain Turkish; the notes for an empty model answer are English in an English report (`app/models/empty_answer_notes.py`). The model's own sentences are not translated.
Goal (owner 2026-12-24, #531): a case the real image model may not read does not look finished with example findings.
Criteria:
- `exclusive_real`: when a real model covers the study but is blocked (consent, source permission, classification, integrity, input), no mock runs; the case goes to manual review without findings or draft.
- The case page and the processing page name the reason in Turkish and English, for the vet too: codes only, in `CaseRecord.not_analyzed_reasons` and on the job, because vets do not get the findings. Code from before this batch cannot read cases and jobs stored with the new field.
- Demo with mocks only, `mixed`, and a study no real model covers behave as before.
Not done: a study outside the real model's regions still gets example findings (existing test keeps it on purpose).

## Before it: `chore/verify-parallel-pytest`
Goal (owner 2026-12-24): the local backend tests run in four parts at once.
Criteria: every test file runs in exactly one part; any failed part, or one that finds no test, fails `npm run verify` and is shown; the test count is the same; smaller machines get fewer parts.
Measured on this machine (24 threads, about 1 GB per part): one process 1147 s, four parts 298 s; 3243 passed and 164 skipped.
Also: importing the tests no longer asks the local Ollama for embeddings; parallel runs made it drop connections.

## Before it: `feat/reading-rules-scorecard` (on top of #526)
Goal (owner 2026-12-24): measure the slice-reading rules (`reading_consistency`) on a large set of synthetic Turkish report sentences with known answers, fix what the measurement finds, and show the result to admins. Three wording gaps today were found one by one in audits ("kaymamış", "gözlemlenmemektedir", "olmaksızın"); the rules were never measured as a whole. CPU only: no model server, no GPU.
Criteria:
- A sentence set in the repo (synthetic, no patient data): 500+ sentences in named groups (negation, side, size, midline, spine and other structures, abbreviations, mixed English, two claims in one sentence …). Each sentence states the expected reading for all four aspects (symmetry, size, wider side, midline); an aspect not stated must give no reading.
- A measuring tool (`scripts/reading_rules_eval.py`) runs the rules on every sentence and writes a scorecard (`eval/results/reading-rules-*.json` and `.md`): per aspect right / reversed / missed / invented, per group, and the failing sentences. Reversed readings are counted apart: they are the dangerous ones.
- A broken sentence file is refused with the line number, not skipped.
- The baseline scorecard is committed before any rule change; the scorecard after the fixes is committed too.
- Fixes for what the scorecard finds, each with a test; no reversed reading left in the set, and no sentence that read right before reads wrong after.
- Admins see the latest scorecard on Model Performance (`GET /models/reading-rules/latest`, admin only, 204 before the first run); a failed load keeps what was shown and offers a retry.
- The same tool can run on a local file outside git (for the VRM cases later), and writes nothing to git by itself.
Done: `eval/reading_rules/sentences.txt` (666 synthetic sentences, 40 groups), `app/evaluation/reading_rules.py`, `scripts/reading_rules_eval.py`, `GET /models/reading-rules/latest`, the card on Model Performance (`ReadingRulesCard`).
Scorecards: before 2040/2136 right, 8 reversed ("normal genişlikte" as enlarged; "yer değiştirmemiş", "kaymadan düzdür", "kaymayı düşündürmez" as a shift). After 2094/2136, none reversed. Two tests hold it: no reversed reading in the set; nothing that reads right in the newest committed scorecard reads wrong now (so every fix is guarded, not only the reversed ones).
Audit round 1 REJECT (8761425e): (1) fixes that were not reversals had no test: a mutation removing the "soldan" side rule passed everything; (2) the hedge words dropped the whole clause, so "Orta hat sola kaymış, takip önerilir." lost its shift. Fixed: the guard now compares with the newest scorecard (five mutations of the fixes are each caught); a hedge drops only its own comma part, "açısından" is no hedge; 11 sentences added (group bulgu-ve-oneri, ablative-only sides) and regression tests in test_reading_consistency.py. Audit round 2 APPROVE (91dcbe63) with two minor reversed readings outside the set, both already on main: "Sağ lateral ventrikül genişlememiş." read as enlarged and right-wider; "…, sağ daha geniş değil." read as right-wider. Fixed (negated widen verbs read normal; a denied side cue names no side; "daha geniş değil" says nothing about size), group genislemedi-olumsuz added, regression test fails on the old code. Newest scorecard: 552 sentences, 2166/2208, none reversed. Round 2's third minor point (no e2e for "a failed reload keeps the data") is left: the component keeps `data` on failure, as in PhantomBenchmarkCard.
Audit round 3 REJECT (5cc21d93): "Sol ventrikül sağ lateral ventrikülden daha geniş." and "…, sol lateral ventriküle kıyasla geniş." read the wider side reversed (main gave no side; my per-part side rule made it wrong); CHANGELOG said "no reversed reading left" without "in the set"; minor, already on main: "simetrisi bozulmamış" read as asymmetric. Fixed: the side compared with is also "… kıyasla / oranla / nazaran" and "sağ lateral ventrikülden"; "kıyasla geniş" is a comparison, not enlargement; "bozulmamış" is not "bozuk". Group kiyas-ayrilma-hali, regression test fails on the old code; CHANGELOG now says "in the test set". Newest scorecard: 561 sentences, 2202/2244, none reversed in the set.
Audit round 4 REJECT (67b911c6): new readings this branch made wrong outside the set: "Sağ lateral ventrikül daralmamıştır." as asymmetric; "eşit / benzer genişlikte olmayan" as symmetric; "genişliği artmış" lost (main read it, the width-noun exclusion dropped it). Fixed with group denetim-4-gerilemeler and a regression test that fails on the old code. Before asking for round 5 I compared main and this branch on a grid of 1440 generated sentences (8 subjects × 30 predicates × 6 endings): no sentence goes from normal to abnormal, no wider side flips between right and left; every reading that appears where main was silent was read by hand and is right; readings dropped are the width-noun ones main got wrong, plus "Sağ ventrikül sola göre daha geniş", fixed (a side word inside the "… göre" window). Left as known: "Kayma düşündürmez, orta hat sağa şift." reads no shift (contrived, two claims); "Lateral ventriküller simetrik, sola daha geniş." gives no symmetry (two claims, by design). Newest scorecard: 574 sentences, 2254/2296, none reversed in the set.
Audit round 5 REJECT (ad0f0b43): "genişliği normalden fazla / normal değerlerin üzerinde / normal sınırın üstünde" read as normal size ("normal" matched inside "normalden" and before "üstünde"); minor: "sağ veya / ile sol" named a side, "fazla değil" was not a denial, "soldan fazla genişlememiş" read as asymmetric. Fixed: "normal" must be the word itself and not followed by "… üzerinde / üstünde / dışında"; "normalden fazla / geniş / artmış" and "normal sınırların üzerinde" are enlargement (main also read "boyutları normal sınırın üstünde" as normal; now enlarged). Group normalden-fazla, regression test fails on the old code. Grid against main widened to 2340 sentences: the only normal→abnormal changes are the "normal sınırın üstünde / normalden fazla" ones, each read by hand and right; no wider side flips. Newest scorecard: 588 sentences, 2310/2352, none reversed in the set.
Audit round 6 REJECT (e8cd96f7): the same classes with one word more ("normal sınırların hafif üzerinde", "soldan daha geniş izlenmemektedir"). Six rounds each found a variant one word longer, so the cause was the approach (adding phrases), and round 6 is fixed with two cautious rules instead: a clause holding an exceeding word (üzerinde / üstünde / dışında / fazla / aşıyor) is never normal size; a denial after a side cue names no side. Checking these against main turned up a common, older reversal (already on main): "Lateral ventriküller asimetrik, kitle etkisi izlenmedi." read as symmetric, because a denial reached back across the comma. A comma part that ends in a predicate (-mış / -dır, simetrik, geniş, var, mevcut) is now a statement of its own; a noun-only part ("asimetri, kitle etkisi veya şift izlenmedi") is still a list item denied with the rest; a later part that denies the same aspect makes the clause undecided. Grid against main, 4230 sentences (11 subjects × 47 predicates × 9 endings): no wider side flips; no normal→abnormal change whose own part holds a denial; no abnormal→normal change without one. Left: "genişlik açısından daha geniş izlenir" no longer reads enlarged (a comparison: says nothing about size); "Orta hat (şift): izlenmedi" still missed. Newest scorecard: 609 sentences, 2394/2436, none reversed in the set.
Audit round 7 REJECT (8b55519b): the new "olma…" denial reached back over "olup" and "ve" ("Orta hat sola kaymış olup … simetrik olmayıp …" lost the shift). Cause, as in rounds 1-6: a denial reaching over a finished statement. Fixed by one rule for all joints: "olup" always closes a statement; a part ending in a predicate (or, for sides, a finding noun or değil / yok) is a statement; a comma closes a noun-only part unless the list goes on before any statement of its own; a normal word followed by "olmayıp / olmayan" is denied; a side word before a shift word is the shift's direction; a side is not carried from a denying part or into "ventriküller". New test tests/test_reading_rules_combinations.py: 42 parts with known answers, 4000 random two- and three-part sentences joined by , / ve / ; / ancak / olup / . - any reading that contradicts the parts fails; it fails on the previous commit. Measured with the same table on 3 × 60000 sentences: main reads about 15000 wrong, this branch 0. "Sol ventrikülde daralma ve hidrosefali yok" is a denied list in Turkish and counted as open. Newest scorecard: 616 sentences, 2422/2464, none reversed in the set.
Audit round 8 REJECT (e66ba3d2): "Sol lateral ventrikül, sağ lateral ventrikülün aksine geniştir." read the right as wider, "… kadar geniş" (equal) named a side; "boyutları normaldir" was no longer read (the "normal\b" of round 5); "normalin üst sınırında" read as enlarged. Fixed: aksine / tersine are reference words, "kadar" names no side and says nothing about size, "normal" may be followed by suffixes other than -den / -in, "normalin üst / alt sınırında" is normal and only "üzerinde / üstünde" exceed it. The auditor's 166 probe sentences were rerun: every difference from main is a correction or a safe miss. The combination test now has 52 parts (round 8's added) and still fails on the previous commit; 180000 sentences from its table: 0 wrong. Newest scorecard: 623 sentences, 2450/2492, none reversed in the set.
Audit round 9 REJECT (2f4379f0), one finding, a lost reading not a reversal: "Lateral ventriküller geniş, sol daha belirgin." / "genişlemiş, özellikle sağda" / "geniş olup sol tarafta daha belirgindir" named the side on main and nothing here. Fixed: a part with "daha belirgin / özellikle" and one side word takes that side when the part right before it states an enlargement (not a denied one). The combination test caught two first versions of this (a side invented after "genişlememiş", and a comma carry from "sol daha belirgin"); the carry now comes only from a bare subject, not from a statement. Combination table 55 parts; 180000 sentences 0 wrong; grid of 4230 against main: no side flips. Newest scorecard: 630 sentences, 2478/2520, none reversed in the set.
Audit round 10 REJECT (961aa275), the round-9 class one word shorter: "Lateral ventriküller geniş, sağ tarafta belirgin / olup sağda belirgindir / sağ tarafta ön plandadır" lost the side main named. Fixed in general rather than by one more word: right after an enlargement, a part that only names one side (no denial, no other structure such as "sağ frontal kitle" or "orta hat sola", no state of its own such as "sol normal") says where the enlargement is. The combination test caught that the first version also took "sol" from "…, sol normal". It also turned up "Sol ventrikülde daralma, ventriküller normalin üst sınırında ve … yok": the denial reached back over "normalin üst sınırında", now a finished statement. The auditor's 185 round-10 probe sentences: no reading main had right is wrong now. Combination table 58 parts; 180000 sentences 0 wrong; no side flips against main. Newest scorecard: 636 sentences, 2502/2544, none reversed in the set.
Audit round 11 REJECT (bf1c7ab4): the round-10 rule reversed "Lateral ventriküller geniş, sol tarafta hafif, sağ tarafta belirgin" (and "sol 12 mm, sağ 15 mm") to sol, the first side-only part. Fixed: when another part after it names a side too, the rule names none (which is wider is a matter of degree it does not read). Also: a horn ("sağ temporal horn belirgin") is part of the ventricle, not another structure; "sağdan sola" is a direction; and a part dropped for a hedge now leaves an empty place, so the rule cannot read across it (the combination test found "dilate, takip edilmeli olup … genişlememiş, sol daha belirgin" reading sol). The auditor's 166 + 185 + about 250 probe sentences: only the "sağdan sola" line changed from the round-11 run. Combination table 61 parts; 180000 sentences 0 wrong; no side flips against main. Newest scorecard: 642 sentences, 2526/2568, none reversed in the set.
Audit round 12 REJECT (65ea322e): (1) a hedge joined by "ve" / "olup" / "(" dropped the whole comma part, so "Orta hat sola kaymıştır ve kontrol önerilir" read nothing (main: shift); (2) the side-only rule's list of other structures could never be complete: "Lateral ventriküller dilate, sağ maksiller sinüste mukozal kalınlaşma" named sağ, and "dilate, sol tarafta daha az belirgin" named sol. Fixed: only the hedge's own piece is dropped (split at "ve", "olup", parentheses), leaving an empty place; the side-only rule now takes a part only when every word is on a short list of "where" words (side, taraf, yan, horn / boynuz, daha, özellikle, belirgin, fazla, ön planda, hafif / minimal but not "daha hafif", izlenmekte / gözlenmiştir, olarak). Also "orta hat düz" ends a statement, so a later "yok" no longer reaches back over it. The auditor's round-12 probe sentences: no reading main had right is wrong now; the remaining differences are sides of other findings ("sağ talamusta lezyon") now left unnamed. Combination table 65 parts; 180000 sentences 0 wrong; no side flips against main. Newest scorecard: 652 sentences, 2566/2608, none reversed in the set.
Audit round 13 REJECT (d21c2674): the round-12 word list lost sides main read ("asimetrik, sol daha belirgin", "… daha belirgin görülmektedir"), and advice after a finding ("kaymış olduğundan kontrol önerilir") dropped the finding. Owner chose to narrow the change toward main instead of more rounds. Now: (1) advice drops a piece only when it is about a possibility ("açısından / için / şüphe"); doubt ("dışlanamaz") as before; (2) the side-only word list is gone: where the parts name no side, main's own clause rule reads it, with vetoes where main read wrong (a denial or denied cue, "kadar" / equal / simetrik, "az / azal", "sağdan sola", shift pieces removed first; compared sides left out as in the parts); (3) when one side is read but a part names the other side with nothing that makes it the smaller, normal or compared one, no side. Across the 863 probe sentences of rounds 8-13: no side main named is now the other side, and no reading flipped against main except corrections. Combination table 70 parts; 180000 sentences 0 wrong; grid of 4230 against main: no side flips. Newest scorecard: 660 sentences, 2598/2640, none reversed in the set.
Audit round 14 REJECT (18e75156): (1) with the shift piece set aside, main's side rule took a lesion's side ("Sağ frontal kitle, orta hat sola kaymış, ventriküller asimetrik" → sağ; main silent); (2) advice with "için" and no comma ("kaymış olduğundan klinik korelasyon için kontrol önerilir") dropped the finding. Fixed: the shift direction counts as a named side again, as on main, and a clause naming a lesion (kitle, lezyon, infarkt, hemisfer, …) gets no side from main's rule; a hedged piece keeps what ends in a finished statement before the hedge (-mış, -dır, -mekte, olduğundan, nedeniyle). Across the probe sentences of rounds 8-14: no side flips against main; the sides no longer named are lesion sides and shift-direction pairs main did not name either. 180000 combination sentences 0 wrong; grid no side flips. Newest scorecard: 666 sentences, 2622/2664, none reversed in the set.
One step broke `test_reading_conflict_before_after` ("simetrisi" counted as a symmetric reading in the both-ways rule); found by running the 16 rule-dependent test files, fixed in the next commit.
Left, measured and named: spelling without Turkish letters (9 sentences), English sentences (24 of 26), a checklist body that is only "izlenmedi", "orta hat bir kesitte yerinde, diğerinde sağa kaymış".

## Before it: `fix/default-db-password-sources`
Goal (owner 2026-12-24): the small points left from #539.
Criteria:
- Protected mode refuses the public database password also when it comes from `.pgpass` or a service file, before any migration runs; demo mode and sqlite open no extra connection.
- The CI check stops Slack webhook addresses; the bare address without a key passes.
- The mode notes in the settings and `/auth/status` name the database password.

## Before it: `fix/default-db-password-guard`
Goal (owner 2026-12-24): two gaps from a look at secrets in the repository (no real key was found in the files or the history).
Criteria:
- Protected mode with PostgreSQL does not start with the public password `vetmind`, whichever way the address spells it; demo mode, sqlite and an own password start as before.
- The CI check also stops Slack, Hugging Face, Tailscale and fine-grained GitHub tokens, and ordinary text with these prefixes passes.
Not changed: `.ai-kit/integrity.mjs` has its own copy of the list; it comes from the Starter Kit and is changed there.

## Before it: `feat/analysis-queue`
Goal (owner, 2026-12-23): fix what a first user would trip over: a full machine, unknown waiting time, technical words in drafts, mails that never arrive.
- Waiting line: `StartQueue` in `workers/analyze_gate.py`, used by `run_queued_analyze`. Order holds within one process; several processes share only the limit. The synchronous endpoint still answers 429.
- `AnalysisTimeLeft.state = "queued"` with `ahead`, counted over all clinics (only the number leaves). `AnalysisJob.queued_at` is new: code from before this batch cannot read jobs stored with it (`extra=forbid`).
- After a restart waiting analyses are closed as before ("the server restarted"), not started again.
- Two models: time left only from three or more finished runs of the same models on studies of about the same size, never from the pace of the first model.
- `/auth/status` has `email_delivery`; an admin can verify an address and set a password without mail (existing screens).
- A finding without its own place is written as "Beyin" / "Brain" in drafts and prompts (`LLMFindingRef.location_label`); the stored finding keeps the region code.
- Not done: the warnings about coverage and metadata still use technical words; the notes are Turkish in English reports too, as before.

## Before it: `fix/rag-outage-keeps-analysis`
Goal (owner, 2026-12-23): one failed knowledge-base search must not fail a whole analysis (it did, after both models had read the study).
- `OllamaEmbeddingBackend._request` asks once more after a 5xx; if the search still fails, `LLMGateway._retrieve` gives no passages and `rag_search_limited`, which the sources box already shows (its text now covers both cases). Same for a revision.
- Unchanged: the knowledge-base page itself still shows an error when the server fails.
- The workstation's Ollama now serves the tailnet (`ml/remote/ollama-serve.ps1`); a demo with synthetic cases reads with `gemma4:26b` next to the local model.

## Before it: `fix/outage-keeps-work`
Goal (owner 2026-12-24): an outage loses no work and is named as an outage.
Criteria:
- A failed autosave retries by itself while the server is away (every 15 s and on `online`), not for refusals such as 403 or 409.
- Text that could not be saved when the case is left comes back when it is opened again in the same tab, for the same reader only; never over a changed or closed report.
- "Changed" means by somebody else: a text this reader sent whose answer was lost still counts as their own.
- An analysis whose result cannot be stored is stored when the database answers again; if the database answers but refuses it on 4 ticks, or it was cancelled, the job is closed. Approved reports stay as they are.
- The workspace says "could not load" with the reason and a retry; "not found" only when the server says 404.
- On Windows an exited process is recognised as exited (`os.kill(pid, 0)` never said so there).
Limits: kept text lives in the tab's memory (a reload asks first, then loses it); late results live in the API process (a restart closes the job as before) and need `VETMIND_BACKGROUND_JOBS`; the RQ backend is unchanged.

## Before it: `chore/auditor-coverage`
Goal (owner 2026-12-24): the auditor says for every changed file whether it was reviewed, and reads the rules of the changed areas. Two ideas from alibaba/open-code-review; the tool itself is not used.
Criteria:
- An approval that leaves a changed code file out, or gives no reason for "not reviewed", is not filed; the auditor is told which files. A rejection needs no list.
- This also holds when the reviewed content is in another checkout.
- Files left out with a reason show in `npm run verify -- --status`. Verdicts filed before this keep counting.
- `npm run verify -- --files` prints the area rules and the files to name.
Limit: the hook checks that a file is named, not that it was read.
Also: the session hook self-test failed on Windows, on main too (it overwrote a hidden file). Fixed in the test.

## Before it: `fix/revision-citation-numbers`
Goal: after a radiologist's conflict decision (#520), sentences the writer copies from the previous draft cite the right findings. `[F#]`/`[S#]` are positions; a removed finding moves the rest up, and the old draft went to the writer with its old numbers.
Criteria:
- The previous draft reaches the writer in today's numbers, through its `citation_map`; a removed finding's or passage's number is gone, not reused.
- The radiologist's note is translated the same way (it names the draft's numbers); a bare `S1` stays, it is the sacral vertebra.
- The automatic self-check round gets the first draft unchanged.
- Tests fail on the old code, one of them through the API with a real decision.
Done: `app/llm/previous_citations.py`, used in `LLMGateway.revise_draft`. #515 changes the same function: whichever lands second needs a merge.

## Before it: `fix/midline-negated-verbs` (on top of #525)
Goal (owner 2026-12-24): a denied shift verb reads as "kayma yok", not the opposite. Found by the #525 audit: "Orta hat kaymamış / kaymamıştır / kaymamaktadır / sağa kaymamıştır" read as "kayma var", because "kayma" is a prefix of "kaymamış". Common in Turkish reports.
Criteria:
- Read as "kayma yok": "kaymamış", "kaymamıştır", "kaymamaktadır", "kaymadı", "kaymıyor", "kaymaz"; "şift göstermiyor / göstermemektedir"; "belirgin şift olmaksızın düzdür".
- Still "kayma var": "kaymış", "kaymıştır", "kaydı", "orta hat kayması mevcut", "kayma izlenmektedir"; "kitle etkisi olmaksızın sola şift" (the denial comes before the shift).
- "Orta hat normal konumda değil" (two words before "değil") gives no reading.
- Each has a test that fails on the old rules.
Done: denied forms excluded from the shift words and read as normal; "göster" and "olmaksızın" added to the denials; one extra word allowed before "değil". Phantom run re-scored: no change (no model used these forms).

## Before it: `fix/midline-normal-wording`
Goal (owner 2026-12-24): the slice-reading rules read the midline the way models write it. Found by the phantom benchmark (#524): gemma4 and qwen3.5 wrote "Orta hat düzdür, şift izlenmemektedir", "Orta hat düzgün", "Orta hat yapısı korunmuş", "kayma izlenmemektedir"; the rules read none of them, so a midline conflict in these words is neither flagged nor worded by the #485 fix. The app's own prompts ask for "orta hat şifti izlenmedi", which was not read either.
Criteria:
- Read as "kayma yok": "orta hat şifti izlenmedi", "şift izlenmiyor/izlenmemektedir/yok", "kayma izlenmemektedir", "belirgin kayma yok", "orta hat düz/düzdür/düzgün", "orta hat yapısı korunmuş", "orta hatta yerleşmiştir".
- Read as "kayma var": "orta hat sağa kaymış" (as before), "orta hat şifti", "sola şift", "orta hatta kayma".
- No new false readings: "orta hat düzensiz" is not "kayma yok"; "kayma" or "şift" in a sentence not about the midline (spine "L7-S1 kayma") gives nothing; ventricle symmetry in the same sentence does not become a midline reading.
- Two batches that say "şift izlenmiyor" and "orta hat sağa kaymış" are a midline conflict, and the #485 fix words it.
- Each new reading has a test that fails on the old rules.
## Before it: `feat/phantom-model-benchmark`
Goal (owner 2026-12-24): compare the school workstation's vision models by measurement, on synthetic images whose answer is known.
Criteria:
- Drawn brain MR phantoms (no patient data, no text in the pixels), each with its answer in code: normal, right ventricle wider, both ventricles enlarged, left mass with midline shift, small left focal lesion. Same seed, same pixels.
- A runner sends each phantom's slices in batches through the real slice-reading step (same prompt, privacy check, parser) to each model, one model at a time, and keeps every answer.
- Scoring with the app's own reading rules (`reading_consistency`): per aspect right / wrong / both readings (self-contradiction) / mirrored side / silent; lesion side, mirrored, no side, missed, box on the lesion; lesions reported where none was drawn; findings on the normal phantom; "not real anatomy" refusals; failures, time-outs and timings.
- Result file `backend/eval/results/phantom-<time>.json` (+ `.md`); old runs can be scored again with today's rules.
- Admin-only `GET /models/phantom-benchmark/latest` without the models' own texts; 204 before the first run.
- A card on Model Performance with the counts per model and the wording that this is a controlled test, not clinical accuracy.
- CI runs drawing, scoring, runner (against a fake server), endpoint and card; the real run is on the school GPU and its result is committed.

Done: phantoms, scorer, runner, endpoint, card, docs. Audit 1 REJECT (a missing model's HTTP error put the server address into the result; the runner skipped the burned-in text screen): both fixed with tests that fail on the old code.
First real run (school workstation, 2026-12-24, `backend/eval/results/phantom-20261223-234443.json`, ~70 min): qwen3.5:9b 7/14 (2 self-contradictions, 3 mirrored sides, ~227 s/batch), gemma4:12b 7/14 (0 contradictions, both lesions named on the correct side, the animal's left; ~81 s/batch), gemma4:26b 5/14 (~106 s/batch), ministral-3:14b 0/14: all 10 batches failed with the workstation's llama-server crashing (`0xc0000409`), not a reading result. The three models that answered boxed both lesions; none invented a lesion.
Found while scoring:
- Models write "sentetik / placeholder" and still read: counted as noticed, not declined (fixed before the result was committed).
- Many "silent" midline readings are the app's detector, not the model: "şift izlenmiyor", "kayma izlenmemektedir", "orta hat düzdür/düzgün", "orta hat yapısı korunmuş" are not read as "kayma yok" (`reading_consistency` midline patterns). That also means a midline conflict in these words is not caught in the app (#485). Clinical behaviour: its own batch, then `--rescore` this run.
- ministral-3:14b crashes the workstation's Ollama: fixed with a setting on 2026-12-24 (#523, above).

Done: `reading_consistency` midline structure, readings and topic words (`kayma` only for the strict impression of a midline conflict). Tests for every wording above fail on the old rules; 16 test files that use these rules pass.
Audit 1 REJECT (f5399f24): "orta hat düz değil / korunmamış / normal değil" read as "kayma yok"; "orta hat ventriküller simetrik" as a midline reading; "Orta hat düzdür, L7-S1 kayma" and "şiftsiz" as a shift. Fixed with tests: a normal word followed by "değil" gives no reading; only the midline's own words (yapısı, çizgisi, konumu, a parenthesis) stand between; an abnormal word in a comma part naming a spinal level or region is not the midline's ("T2" alone is the sequence).
Rescoring showed one more, older gap: "gözlemlenmemektedir" was not a denial (qwen3.5 on the normal phantom read as a shift). Added with "tespit edilmedi"; it applies to every aspect.
Effect: #524 is on main, so the committed run is re-scored here (`--rescore`, same answers, file replaced): gemma4:12b 7 → 10/14, gemma4:26b 5 → 9/14, qwen3.5:9b 7 → 9/14 with 2 self-contradictions (normal case no longer one; mass case is a real one: "orta hat sol tarafa kaymış" in one batch, "belirgin kayma yok" in the other).

## Before it: `fix/485-reading-contradictions-fixed-wording`
Goal (#485, owner 2026-12-23): an aspect read two opposite ways across slices is worded by the code, not the writer model.
- `app/llm/opposing_readings.py` `enforce_reading_conflicts`, called in `_record_generation_metadata` next to the #484 safety-line fix, so it runs on the first draft, the automatic revision and an expert rewrite. `reading_consistency.reading_parts` cuts a sentence at `, ; /` and `olup/ancak/fakat/ama` (not inside `[F1, F2]`, not at `ve`) and gives each part's reading (Turkish only). In findings, impression and recommendations only the parts stating a reading go; the rest stays with its citations. Findings get one fixed hedged sentence (both readings, [F#]); the impression always gets a fixed hedge; another finding cited only in a sentence removed whole comes back as its own line. Never on markers alone. Idempotent.
- Audit 1 REJECT: uncited one-sided sentences stayed. Audit 2 REJECT: whole sentences citing conflict findings were removed with unrelated content (mass, cyst). Both fixed as above, with tests from the audit scenarios. Detector also fixed: "yoktur"/"değildir" are denials ("Orta hat kayması yoktur" was read as a shift and could make a false conflict).
- Audit 3 REJECT: other wordings ("simetriktir", "yer değiştirmiş", "deviasyon") and English one-sided sentences stayed. Fixed: wider word list, and `mentions_structure` (structure or reading words, Turkish/English) + one side's citations removes the parts about the structure.
- Audit 4 REJECT: uncited unknown wordings ("Ventrikül sistemi doğaldır.") stayed in the impression; before/after had no repo evidence. Owner chose the strict impression (2026-12-24): every part naming the structure or the aspect's own words goes there (`_without_topic`), the hedge stays; other findings come back. Before/after: `tests/test_reading_conflict_before_after.py` replays the two drafts gemma4:12b wrote.
- Known limit, findings only: an uncited one-sided sentence in wording the rules do not know can stay next to the fixed sentence; the grounding warning and the specialist's approval remain.
- `LLMGenerationInput.reading_conflicts` (key, label parsed from the conflict reason, readings) and `GenerationMetadata.fixed_reading_conflicts`.
- Compared before/after on a synthetic case with gemma4:12b on the school workstation (the PR shows both texts). Not tried on real cases.
- Found while trying: the workstation's Ollama runs a 4096-token context; prompts are ~4.2-4.7k tokens, so the start can be cut. Raise OLLAMA_CONTEXT_LENGTH there (then VETMIND_LLM_CONTEXT_TOKENS).
- Open: the wording needs a specialist's look (issue item); not tried on real cases.

## Before it: `feat/modules-real-registry`
Goal (owner 2026-12-23): the "Uzmanlık Modülleri" admin page shows the real model registry instead of `demoModules.ts`.
Criteria: every model registered on the server is listed (the school VLMs when `VETMIND_VLM_MODELS` sets them), real vs mock, on/off with blockers, modality/region, runs per model and conflict decisions held/not held; a failed load says so with a retry; no invented specialty cards; counts say they are not clinical evidence.
- Frontend only: `/models/readiness` + `/models/review-summary` (both existed; the summary is admin-only, like the page). `src/features/rag-admin/lib/modelInventory.ts` joins them (versions added up per model), tests next to it; `e2e/model-inventory.spec.ts`.
- `demoModules.ts` and its texts removed; README route table and `docs/modularization.md` updated.
- Not done: runs count every analysis a model took part in (re-analyses too), as the summary does; no per-specialty view, since the backend has no specialty concept.

## Before it: `feat/conflict-decisions-in-draft`
Goal (owner, 2026-12-23): when the radiologist has decided a model conflict, an AI rewrite of the draft states the reading that held instead of hedging both sides.
- `decided_findings_view` (`services/model_decisions.py`): a copy of the draft's analysis without the readings a radiologist ruled out (one model held -> the other models' findings of that conflict row; neither -> all of them) and without their conflict entries. "Cannot tell", undecided rows, withdrawn decisions and other analyses change nothing. Newest decision counts.
- `regenerate_report` uses it for the analysis behind the draft (`report_source_job_id`); the stored findings, runs and rows never change. `RevisionContext.conflict_decisions` reaches the writer as its own block naming the ruled-out readings (the previous draft predates the decision and may state them); the mock writer does not echo it. Version notes say how many decisions were applied.
- First analysis: unchanged (no decision can exist yet). The grounding check needs no change: a decided conflict is no conflict in the writer's view.
- Tried with gemma4:12b on the school workstation, synthetic case only: before the decision both readings; after "A held" only A's, nothing invented.
- Open: the rule when two reviewers decide differently (newest counts for now; the owner to choose).

## Before it: `fix/settings-keep-later-change`, with `chore/e2e-free-ports` and `auto/discoveries-1223`
Goal (owner, 2026-12-23): build the 52 accepted discoveries; allowed on the way: the Settings page and `playwright.config.ts`.
- Settings: what is changed while a save runs, also the language in the top bar, stays and can be saved (`e2e/settings-save.spec.ts`). The lost change also made `design-preview.spec.ts` fail now and then.
- Browser tests (af06ad49): ports 8000 and 5173 were fixed, so nothing started beside a development server. `scripts/e2e-ports.mjs` takes a free pair and a build is served.
- `src/shared/api/dicom.ts` (669f8305): the confirm fields are one type.
- Of the 52: 2 built, 4 false alarms, 45 not begun. The shared modality filter (d6657ac8, commit 5e1c89e2) was taken back because of the unstable settings test; it can come back once Settings is merged.
- Left as it is: after a name change the settings form loads again and a half-typed password is lost; a language picked while the English texts still download, or on another page while a save runs, can be stored as the old one; a development server only on `::1` is not noticed.

## Before it: `fix/llm-serve-script-path`
Goal (owner, 2026-12-23): bge-m3 for RAG runs on the GPU workstation and starts with the machine.
- Cause of the silent server: in `ml/remote/vmllm.ps1` a comma bound tighter than `+`, so the generated `serve.ps1` had its root path split over three lines and never started `llama-server`.
- Installed and running on port 8081; `check_embedding_server` passes from the Mac (lowest cosine 0.999999). Only `embed` is configured: `chat` (Qwen3-8B, port 8080) is downloaded, not set up.
- Not verified: the start after a reboot, and a running backend that uses the server.

## Before it: `feat/vlm-candidates`
Goal (owner, 2026-12-22): be ready to try larger vision models; measure speed and memory on the GPU workstation.
- `backend/scripts/vlm_bench.py` times the real slice-reading request with drawn slices. Results and limits: `ml/remote/README.md`, "Vision models on this card". No app code changed: a model is one entry in `VETMIND_VLM_MODELS`.
- Not known: which model reads better (needs labelled cases).
- Memory comes from `nvidia-smi`, because Ollama's own figure leaves out part of the Gemma models.

## Before it: `fix/readiness-false-blockers`
Goal (review finding, 2026-12-23): the model inventory must not call a value missing when it is configured.
- `ModelRegistryEntry` now carries `has_weights`, `has_endpoint`, `has_ct_window`, read from the adapter; only yes/no, so no path or address reaches the response. A weights path whose file is absent still counts as missing.
- A fully configured real model now has no blockers, so `ready_for_real_integration` can be true for the first time. It says these values are set, nothing more: pixel opt-in, the SHA pin and whether the entrypoint or checkpoint loads are not checked, and it is no clinical validation. Whether a switched-off pixel opt-in should be a blocker is open.
- Known: the CT window is asked only of CT-only models; a model for CT and another modality without a window is not reported (as before).

## Before it: `feat/model-conflict-resolution`
Goal (owner, 2026-12-22): when the models disagree, the radiologist records which reading holds, and a report is not approved past an undecided conflict without saying so.
- Conflict rows: `conflict_rows` / `conflict_key` in `orchestration/model_runs.py` (rows = conflicts sharing a finding, between two or more answering models; key = hash of the (model, finding) pairs). `conflicting_findings` counts these rows; the frontend matches its rows to them by members (`compareRows` → `conflictKey`).
- Decisions: `ModelDecision.kind = "conflict"` (`conflict_key`, `conflict_choice` model/none/cannot_tell, `right_model_id`), thread `job_id/key`, same append-only store and access as finding decisions; no migration. The regression set skips them; `model_review` counts them apart (`conflicts`: held/not_held/neither/cannot_tell) and never as a reviewed finding.
- Approve: undecided rows of the analysis behind the draft (`report_source_job_id`: the newest completed one; a re-analysis that runs, was cancelled or failed does not count) → 409 `model_conflicts_unresolved`, unless their keys are in `ReviewFeedback.acknowledged_model_conflicts` (audit detail `model_conflicts=N`). The dialog shows the count, links to the Models tab and approves only with its box ticked.
- Worklist: `ModelConflictMark.findings` now counts rows awaiting a decision; a conflict decision counts the mark again without touching `updated_at`; `CONFLICT_RULE` 4 recounts waiting cases once at start-up.
- Checked: backend and frontend tests, quick verify per step; in the browser on synthetic cases (decide, approve dialog, audit, Model Performance column).
- Outdated decisions (key no longer a row after a rule change): kept, listed in the Models tab under "Artık geçerli olmayan kararlar" (`outdatedConflictDecisions`), and counted nowhere: approval and the worklist match current rows, Model Performance skips them (`live_rows` in `model_review.py`). First audit rejected the batch for this; fixed.
- Model Performance counts a re-analysed case once: only the newest analysis with conflict decisions (`_newest_job`), like the finding tallies.
- Open question for the owner: one reviewer's decision resolves a row even if another reviewer decided otherwise.
- Not done: the draft writer still never sees radiologist decisions (it hedges both sides, as before). Not tried with real models or real cases.

## Before it: `chore/ai-kit-update`
Goal (owner, 2026-12-23): use the latest Starter Kit in VetMind.
- 0.3.0 to commit `06f126a`; `/autopilot` is now `/improve`, new: `/dashboard`. Limits in `.ai-kit/config.json` unchanged. VetMind's fixes in three kit files are kept.
- `pending()` of the kit lost an argument; `.claude/hooks/ai-kit.mjs` follows, and a test now fails when lessons stop reaching a session.
- Open: a live run of the hooks in a new session.

## Before it: `perf/first-load-room` (#506)
- The first load was made smaller by `48bb0465` and `4898a375`, merged after the issue was measured. `main` at `7999d826`: 153 633 of 163 840 bytes, 10 207 left. No screen code changed here.
- `npm run check:bundle` prints the total, the budget and the room left in bytes. The limit is the same.

## Before it: `feat/voxel-lesion-mask`
Goal (company request passed on by the owner, 2026-12-22): marking on MR and CT must be voxel based, not pixel based. Which use is meant (3D painting with volume, showing a mark on other slices and series, AI findings in 3D) was not answered; the first is an assumption.
- A specialist paints a lesion slice by slice (`LesionLayer.tsx`, `useLesionMasks.ts`); it is kept as runs per slice on the case (`case_lesion_masks.py`), volume only from DICOM geometry (`voxel_geometry.py`). Format, limits and reasons for no volume: `docs/VOKSEL_LEZYON.md`.
- Open: the company's answers; showing a lesion on another series (needs `FrameOfReferenceUID`, not stored yet); DICOM SEG / NIfTI export; the comparison view does not show lesions of the earlier study. Tried only on synthetic images.

## Before it: `feat/trd-report-standard`
Goal (owner, 2026-12-22): drafts follow the report-writing guide of the Turkish Society of Radiology (TRD, Belge No 001) and carry no unnecessary technical detail.
- Rules 3, 7, 16 and 17 and the section list in `app/llm/prompts.py`; `viewer_details` sends a draft that still names series / instance / bbox back once for repair. Partial-study and safety notes stay.
- PDF and screen: comparison before the conclusion, no source tags in the finished report; both have a clinical-information heading (the shared link does not).
- Tried on two synthetic cases with gemini-3.5-flash-lite (prompts v3 and v5, 2026-12-22). That showed "olağan" for structures nobody reviewed, raised certainty, repeats and empty labels: shorter spine layout, `unsupported_normals`, `certainty_upgrades`, `drop_empty_labels`; acquisition settings no longer reach the writer.
- Known: the automatic revision can hit its 45 s limit and keep the first draft (the warnings stay); a scoped "anormallik izlenmedi" is still flagged as an absence statement. Not measured on real cases or by a specialist.

## Before it: `fix/rag-search-odeme-breed`
Goal (owner, 2026-12-22): "ödeme" (payment) must not return edema, and "syringomyelia cavalier king charles" must not come back empty.
- The breed name was not the cause: "syringomyelia" and "siringomiyeli" alone were empty too. The atlas writes "syringohydromyelia"; the terms now map to it (`app/rag/query_terms.py`).
- "ödeme" is also the dative of "ödem": only clear payment wording ("fatura", "ödeme yöntemi", the word alone) is taken out, so an unlisted phrase costs a wrong source, never a missing one.

## Before it: `chore/async-tests-without-timing`
Goal: tests that act while an analysis runs must not fail on a slow machine (two did in CI on 2026-12-22).
- `held_jobs` (`backend/tests/conftest.py`) keeps the background analysis waiting until the test releases it; ten tests use it instead of a delay or a polling deadline, and an error in the analysis fails the test. No app code changed.

## Before it: `fix/usual-report-time-priority`
Goal: the usual report time on the case page never showed; the page sent the Turkish priority label and got a 422.
- `priorityToBackend` (`src/shared/lib/caseMapper.ts`) is the one place that turns the label back; `getUsualReportTime` only takes an API priority, so a label no longer compiles.

## Before it: `fix/rag-keep-dense-index`
Goal (owner, 2026-12-22): a start without Ollama must not overwrite the stored bge-m3 index.
- The hash backend that stands in for a silent server is marked (`is_fallback`); `VectorStore.load` then keeps the stored index (`read_only`), searches in memory and refuses changes (503 `rag_index_read_only`).
- Unchanged: `VETMIND_RAG_EMBEDDING=hash` converts the index, and an index that never was dense stays writable.
- Not done: the backend does not notice by itself that Ollama is back; it needs a restart.

## Before it: `fix/rag-atlas-turkish-terms`
Goal (owner, 2026-12-22): measure the knowledge-base search with written queries and see whether the bge-m3 thresholds return nothing.
- The thresholds are right and unchanged (swept on 135 queries and 58 cases). Empty and wrong results came from Turkish terms without an English one: `_EXTRA_TERMS` in `app/rag/query_terms.py`. Numbers: README, RAG section.
- `eval/rag_free_search_set.json` v2 and `eval/rag_relevance_set_atlas.json` hold the questions; `scripts/rag_search_check.py` asks them on the live store.
- Known, not fixed: "ödeme" is read as "ödem"; an English query with breed names can stay empty; the labels are not reviewed by a veterinarian.

## Before it: `feat/english-review-warnings` (on top of `fix/484-invented-safety-removed`)
Goal: the draft warnings a specialist sees follow the chosen language.
- Texts are in `draftWarnings` (tr.json, en.json); `parseWarning(raw, t)` in `src/shared/lib/grounding.ts` only matches the server's wording. A new check needs both texts and a line in `EVERY_CHECK` of its test.
- Not covered: the server's own Turkish notes (`report_validator.py`), folded under "system notes".

## Before it: `fix/484-invented-safety-removed`
Goal (#484): a "Güvenlik uyarısı" line no DICOM check raised does not stay in the AI draft, and the radiologist sees what was removed.
- `app/llm/safety_lines.py` runs on fresh AI text only, when `safety_alerts == []`. Cited sentences and pertinent negatives behind the label stay. In a revision the radiologist asked for, their own alert (in their edit or their note) stays.
- The removed wording is in `generation.removed_safety_lines`; the warning is the existing check `invented_safety`.
- Going back to code from before this batch: `GenerationMetadata` forbids unknown fields, so remove `removed_safety_lines` and `radiologist_alert` from stored drafts and report versions first.
- #485 is not started: its sentence needs a specialist's approval first (issue text).

## Before it: `chore/auth-type-errors` (on top of `chore/release-0.3.0`)
Goal: the mypy baseline is empty. The last four entries were in `api/auth.py`; an account closed while its own password change or the code step of its sign-in runs gets a 401 and no token.

## Before it: `feat/vet-sees-review-started` (PR #481)
Goal: the vet knows where a sent case stands (in the queue or started), can ask when it is late, and retypes less (owner's address in the share mail, earlier case number and note in a follow-up study).
- "Started" is the same `reviewStartedAt` that decides whether a case can be withdrawn.
- Holds `fix/protected-mode-plaintext-files` too, so both are checked and reviewed once.

## Before it: `fix/protected-mode-plaintext-files`
Goal: a protected installation that stores uploaded files unencrypted says so, in the server log and on the system status page.
- A warning, not a refusal: the disk itself may be encrypted, and running installations must keep starting.
- Test: `test_encryption_at_rest.py`, `e2e/files-not-encrypted.spec.ts`.

## Before it: `perf/first-load-room` (on top of `chore/release-0.3.0`)
Goal: room under the 160 KB first-load limit. The entry carried the text sections `cases`, `review` and `settings` for three sentences; these moved to `nav` and `analysisTasks`, and the sections load with the rest.
- Before adding a section to `coreSections.json`, look whether the entry needs more than a sentence of it.
## Before it: `chore/release-0.3.0` (PR #487)
Goal: `main` names the released version 0.3.0, and the project has one dated analysis with what to do next (owner, 2026-12-22): `docs/PROJE_ANALIZI.md`.
- The tag v0.3.0 is on ddab01b8. The logo and the design trial came later and stay under "Yayımlanmadı".
- Documents that denied encryption, ClamAV, PACS receiving and CI were corrected from the code.
- First load is 159.1 KB of 160 KB: make room before the next shared import.

## Before it: `fix/assignment-kept-after-analysis`
Goal: a finished analysis stores the assignment and the review clock with the result, and a case that comes back after a reject or revision gets a new wait.
- The pipeline worked on a copy: it picked and notified a radiologist, but the stored case stayed unassigned until the next sweep (60 s), which could pick somebody else.
- `apply_review_sla(restart=…)` existed and nobody passed it. Now `answer_review` marks the case and the next wait starts afresh; `first_report_since` keeps the report time of the first approval for the statistics.
- Analysing again without an answer of the specialist does not win time.

## Before it: `feat/admin-home`
Goal (owner, 2026-12-22): the admin's home must never look machine-made and must be easier to understand.
- One question per part: does the system run, where are the cases, what waits for the admin, how are the clinics. Rules in `adminHome.ts`. The first version had the vet's photo and pastel tiles; the owner found it too playful for an admin, and a plain white one too cold. Now: a work screen with colour (blue band with the logo's V, one colour per place), no photo or animals.
- Left out on purpose: storage, model and job details (System Status page has them), quick links (the menu has them), knowledge base numbers, the 7-day chart (now one sentence). Cases are not links: the admin role may not open `/vakalar`.
- Applies to every admin, in both designs. The owner asked for the merge on 2026-12-23; it goes in with #481 and #495.

## Before it: `feat/v-logo`
Goal (owner, 2026-12-22): the logo is only the letter V with its shadow falling behind it, flat, no gradient or gloss.
- One component, `src/shared/ui/BrandMark.tsx`; `index.html` draws the same shape for the tab icon. Seen by every account, in both designs.
- Merged (#490). Not checked: likeness to other brands' logos. Seen, not changed: the landing page header is too wide at 320 px.

## Before it: `claude/visual-direction-1c34de`
Goal (owner, 2026-12-22): try a new design (direction A) without touching the current one, by signing in as a "Dr. Tasarım"; then: its colours match the sign-in page (sky blue, white, navy).
- `tasarim@demo.local` signs in to the server as `vet@demo.local`; only the browser session knows `design: 'new'` (`src/shared/design/`). No server account: that would change active users, payouts and tests. The flag survives "Rol değiştir". Settings are the demo vet's and are saved there, except the name.
- Every rule of the look is in `newDesign.css` under `html[data-design='new']`, loaded only for that person. Components got style-less `vm-*` classes; teal in `tailwind.config.js` reads `--teal-*` with the old values as fallback.
- Checked against the build of `main` on the same data: vet, specialist and clinic owner screens are the same.
- Not merged without the owner's yes. Next: the owner tries it; then either it becomes the design for everybody or it is removed with its folder and classes.

## Before it: `fix/459-source-sees-all-reading`
Goal: the reading / writing split of #477 is right on a real run. It blamed the writer for errors that were already in the reading's checklist.
- `candidate_findings` now also holds the checklist lines, in the words the writer gets (`checklist_lines` in `app/llm/gateway.py`).
- The judge is asked per invented or missed finding and must quote the list; the code looks the quote up, because the line number was often wrong. All errors in one question changed its answers with every change of wording.
- Wrong location and severity are always unclear: two wordings of that comparison failed.
- Trial with 26 known answers: `qwen3.5:9b` 21 right, 3 unclear, 2 wrong; `qwen2.5:7b` 15, 3 and 8. A trial of the judge question, not a measure of accuracy.

## Before it: `feat/second-judge`
Goal (owner, 2026-12-21): a second judge model in the evaluation, and how far two judges agree on the drafts we have.
- `add_second_judge()` in `backend/app/evaluation/reference_eval.py`: a separate pass over the same candidates; the scores stay the first judge's. Same provider only, so the rule "real cases only to a local model" covers it.
- First small measurement: the two local judges disagree on long drafts (docs/VRM_TEST_SETI.md §4). Every report without expert grades now says so at the top.
- The report calls it consistency, not correctness. The Model Performance page does not show it.
- The question about the source of an error (#459) goes to the first judge only: its errors are the ones in the score.

## Before it: `feat/459-reading-vs-writing`
Goal (owner, 2026-12-21): the reference evaluation says how many errors come from the image reading and how many from the writing (#459).
- The judge's first question is unchanged, so GREEN stays comparable. A second question asks per error which reading finding is about the same thing; fixed rules in `app/evaluation/error_source.py` turn the answer into reading / writing / unclear.
- `run_reference_cases.py` stores the findings the draft was written from (`candidate_findings`); older sets have none and get no table.
- A failed second question makes the errors unclear and never costs the score.
- Not measured: how often the judge names the right source. That needs errors whose source an expert marked.

## Before it: `feat/withdraw-and-undo-shared`
Goal (owner, 2026-12-21, "1-2-3 ü de yap"; entries 69c50ba5, 0da6c203): the vet withdraws a sent case no specialist has started; a "shared with the owner" mark pressed by mistake is taken back within a day.
- Withdraw: `is_withdrawable` in `case_lifecycle.py` (awaiting/manual review, `review_started_at` empty). `review_started_at` is set when a specialist saves the draft or starts a manual one. The assigned specialist gets a `case_withdrawn` notice. Payload-only field, no migration (old rows read None).
- Undo shared: `DELETE /cases/{id}/report/deliver`, 24 h window (`delivery_undo_expired`), report text untouched; `canUndoDelivery` in `src/features/reports/lib/deliveryUndo.ts`.
- Tests: `test_case_delete.py`, `test_report_delivery_undo.py`, `deliveryUndo.test.ts` pass.
- Full verify passed and the audit approved cf0e7a00d7930f3e; main merged afterwards (only this note conflicted). Region/modality correction (cf6d0573) follows on `feat/correct-imaging-region`.

## Before it: `feat/reading-trace` (PR #472, merged)
Goal (owner, 2026-12-21): for every analysis it can be followed which slices went to the model and which slice a finding came from (#459, first item).
- The record is `ModelRun.reading_trace` (`app/schemas/reading_trace.py`), not part of `StructuredFindings`: the draft writer, the report and the vet never get it, and `output_sha256` does not change. Failed and timed-out readings keep it.
- It holds slice identifiers, outcome classes and the model's words. No pixels, file paths or raw error text.
- Only slices the plan chose are listed. A slice in no group was not shown to the model; the coverage counts say how many.
- Fixed on the way, because the record would have been wrong: a cited image that was not sent was silently replaced by a neighbour; a cut-off answer ended the whole analysis instead of being asked again; two batches could both name a finding "F1".
- Going back to code from before this batch: `ModelRun` forbids unknown fields, so remove `reading_trace` from the stored runs in `jobs` first.

## Before it: `feat/rule-check-vocabulary`
Goal (owner, 2026-12-21): the side, level and size rules know more wording, tested with written examples.
- All example phrases are in `backend/tests/test_rule_vocabulary.py`; a phrase a rule misses or misreads is added there first. The patterns stay in `app/llm/consistency.py`.
- A projection ("sağ lateral grafide") is no side. A shift ("orta hat sola kaymış") is compared only with a shift (`side_slip`); it still counts as the side of a finding that names no other.
- T1 / T2 stay strict (a spine word must follow) because they are sequence names; other levels also count as "L4'te" or "L4 korpusunda".
- `_sentences` no longer strips a number that opens a sentence unless it is a list number.
- `CONFLICT_RULE` 3: the same words decide opposite sides between models, so waiting cases are counted again at startup.
- Old and new rules were compared on 6665 sentences of the repository's texts: 9 differences, all correct new matches.
- A range is checked at both ends: "10-12 mm" against findings of 12 mm is a size note now.
- Not covered: numbers in words ("on iki mm"), "sağ lateral pozisyonda" (position of the patient or of the lesion), ribs, wall thickness.

## Before it: `fix/demo-rehearsal-ui` (PR #463, merged)
Goal (owner, 2026-12-21): fix what the demo rehearsal of 2026-12-17 found and the notes still listed.
- A mark with no place on the image (the demo brain model's hint) no longer offers "PDF'te görsel"; it says no figure follows. One rule, `canBeReportFigure` (`shared/lib/evidenceFigure.ts`), also in the approved report's figure picker.
- Processing page: the stepper moves to the specialist step when the job is done.
- Upload summary (test-build DICOM page): after the preview it says the suggestion waits for confirmation, not "Sınıflandırma bekleniyor".
- Sample studies: the viewer shows the 2 slices `POST /dicom/demo/{kind}` stores, not 12.
- Backend image: `fonts-dejavu-core`, so server PDFs have ş, ğ, ı, İ (the image had no fonts at all).
- The font was checked by building the image: every Turkish letter has a glyph.

## Before it: `feat/approval-warning-ack` (PR #464, merged)
Goal (owner, 2026-12-21): warnings cannot be skipped at approval; an unresolved side contradiction is asked about separately.
- Server: `_approve_ai_draft` runs `final_look` on the text being approved; every note must be in `ReviewFeedback.acknowledged_notes` (kind, section, sentence; whitespace aside) or the approval is 409 `final_look_unacknowledged` and nothing changes. Open serious check warnings are sent as `acknowledged_warnings` and recorded only: their classification lives in the frontend (`GroundingWarnings.tsx`), so the server does not enforce them.
- Recorded in `review_history`; the `review.approve` audit event gets kinds only (`notes=side; open_warnings=1`), never report text.
- Frontend: `FinalLook` puts a box on each note, the approve dialog a box for open serious warnings; the button waits until notes are loaded and all are ticked. Ticks reset each time the dialog opens.
- Found on the way: `patient_mismatches` took quoted source sentences ("yaşlı kedilerde…" [S1] / [kb-5]) as species slips; sentences citing only a source are skipped now. This also quiets the same false alarm in draft consistency warnings and the self-check round.
- Going back to code from before this batch fails on cases approved with it (`ReviewFeedback` refuses unknown fields): remove `acknowledged_notes` / `acknowledged_warnings` from `review_history` first.
- Not done: model conflicts (`case.model_conflicts`) are not part of the gate; they have no "resolved" state to check.

## Before it: `feat/analysis-time-left` (PR #450, merged)
Goal (owner, 2026-12-20): an estimated time left during an analysis, but only if it is right.
- `GET /jobs/{id}/time-left` (`services/analysis_time.py`): a range from this run's pace once a batch is finished; before that from at least 3 recent runs of the same model versions in the same clinic. Otherwise `unknown`; never a fixed guess. Nothing new is stored in the job.
- The screen asks again only when the job moves on and counts down in between (`useAnalysisTimeLeft`).
- The range is checked against one measured Gemini run (33 images, 3 batches, 112 s). Studies of a single batch show no time until 3 comparable runs exist.

## Before it: `fix/rag-empty-dense-fallback` (PR #451, merged)
Goal (owner, 2026-12-20): a brain MR draft (Gemini) had no reference passages; find why and fix it.
- Found: the knowledge base is intact (1523 chunks in `rag_chunks`). The same query with the hash fallback finds 23 passages (hydrocephalus, normal ventricular system). The draft was written at 19:50 by an earlier server process. The likely cause is the preferred bge-m3 copy: its floors (0.50, 90% of the best) can leave nothing, and an empty answer was returned without falling back.
- Fix: `PreferredRagRetriever` answers an empty bge-m3 result from the fallback; the gate stays open.
- Not verified: the cause itself, and calibrating the bge-m3 floors on real brain cases. The workstation server (Tailscale, port 8081) was unreachable on 2026-12-20. Do both when it is up.
- Since 2026-11-11 many brain drafts have 0 passages, before the preferred server existed (then local Ollama bge-m3, same floors). This fits the same cause but is not proven.
- Also merged: #452 (local checks run with worktrees and Node 22.15), #453 (sources box above the report editor).

## Before it: `feat/calmer-screens` (PR #436, merged)
Goal (owner approved the proposal, 2026-12-18): reading room, finished case with its report page, and the vet's home show less and the study larger.
- `DicomViewer` sizes the image with `fitImage` from the measured stage; points stay native pixels, so saved marks and mm do not change. Finding boxes are an SVG layer (`EvidenceLayer`), no longer painted into the canvas.
- Reading room (1280 px and wider): `html[data-room]` hides the app menu and top bar while it is open. Reject and revision are behind `MoreActions`; approval rules are unchanged.
- `CaseResult` is shown only for an approved case; before that the case page is as it was. What was sent (patient, clinical, examination) is folded there.
- Opening a report no longer sets `report_delivered_at`. A ready report therefore stays in the vet's list until "Sahibiyle paylaşıldı" is pressed. Reports opened before this change stay counted as shared: the data does not say which were really shared.
- Not tried: real multi-series studies of many hundred slices; the demo study is 128 px and one series.
- Next proposal, not approved: clinic owner's home, search (Cmd+K), new case, lists on a phone.

## Before it: `chore/visual-design-workflow` (PR #424)
Goal (owner, 2026-12-18): a light, lasting way to improve screens with Impeccable, UI/UX Pro Max and Playwright MCP, then a redesign proposal.
- Skill `visual-design`; screenshots with numbers through `e2e/visual/shots.config.ts`, kept in `artifacts/ui/` on this machine. Left out and why: `.claude/skills/visual-design/SOURCES.md`.
- The first redesign made with it is `feat/calmer-screens` (PR #436, merged).
- Not tried: the `.mcp.json` server from a fresh Claude Code session (it asks the owner once); Windows.

## Done 2026-12-19 (on main, owner's go-ahead)
- Review of PRs #396–#427: fixed a failed analysis being marked "0 model conflicts", the questions page losing the caller's own answered questions, and hidden cases listing their questions.
- Clinic self sign-up (`role: clinic_owner` + `clinic_name`; the server makes the clinic id), `GET /admin/clinics`.
- Billing: admin price list, monthly statement per clinic (screen + CSV), page `/faturalama`, owner dashboard card. No payment is taken. E2E: `e2e/billing.spec.ts`.
- Several API processes on one database: job `runner_id` + heartbeats (startup recovery leaves live replicas alone), MFA single use in `job_leases`, `VETMIND_LIVE_EVENT_BUS=db` (migration 0018 `live_events`, signed stream tickets, shared presence).
- Left on purpose: moving case `messages` / `ai_chat` out of the payload into child tables. Measured on the seeded world (2026-12-20): they are 0.5% of a ~25 KB case payload (report versions 31%, draft 29%, model input 16%), lists read the `summary` column and unread counts read `case_messages`, so a data migration would buy nothing; the questions menu count reads only cases with an open question (indexed), not changed. The analyze gate counts per host.

## Done 2026-12-20, second round (on main, owner's go-ahead)
- Dependencies: #431, #432, #434 and #438 were merged by the team; #435 (rq >= 3.1) and #430 (download-artifact v8) are on main from here. rq 2+ removed `Connection`, so `rq_worker` / `rq_gpu_worker` did not start with a current rq; CI does not install rq and could not see it. Checked with rq 3.1 + redis 8.2 on fakeredis.
- Search from anywhere: Cmd+K / Ctrl+K or "Ara" in the top bar (`shared/shell/CommandPalette.tsx`, menu in `shell/menu.tsx`). Pages of the role's menu; cases and patients through `GET /cases?q=` and `GET /patients?q=` for vet, radiologist and clinic owner. Loaded on first use; first load 157.2 KB.
- `guard.mjs`: the lookup agent's read rule now covers private folders inside `.claude/worktrees/*`. The `parallel.mjs` note was already fixed.
- mypy baseline 79 -> 4.

## Before it: `feat/questions-page` (PR #426, merged)
Goal (owner, 2026-12-18): asking the specialist and receiving the answer must be findable in the menu, for vet and radiologist.
- Page `/sorular`, count in the menu. Questions still live in the case (`info_requests`) and use its ask and reply endpoints; `services/question_inbox.py` only reads them.
- Column `questions` (migration 0017): "open", "done" or NULL. A new answer is the unread `info_request_answered` notification; opening the page marks it read.

## Before it: `feat/411-viewer-state` (PR #427, merged)
Goal (#411): a reader continues where they stopped, key images are kept, the comparison shows kept marks.
- Slice, zoom, pan and window are kept in the browser (`src/shared/lib/viewerView.ts`), per reader and case, until sign-out; at most 100 cases. Not on the server: writing the case on every scroll would collide with report saves (`row_version`). So they do not follow the reader to another computer.
- A key image is a `ViewerMark` of kind `key` without points: same author, clinic and approval rules as measurements, once per reader and slice. "Rapora ekle" puts it into a report panel (`figure_specs`).
- Every new mark must lie on a slice of the case (422 `mark_unknown_slice`).
- The comparison shows the kept marks of both studies to radiologists and admins, read only; a vet has no right to `/marks` and sees none.
- Going back to code from before this batch fails on cases with a key image (`ViewerMark.kind`): remove those marks from the payloads first.

## Before it: `fix/412-415-anatomy-key-approver` (PR #425, merged)
Goal: the four bugs #412, #413, #414 and #415.
- #412: `anatomy_key` (`llm/anatomy_dictionary.py`) matches Turkish capitals and decomposed letters. `location_key` in `models/normalizer.py` is unchanged on purpose: the model conflict rule (`CONFLICT_RULE`) depends on it.
- #415: an approval counts for the person who approved first (`first_approver` in `report_versioning.py`), also after reassignment. Without a recorded approver the assignment counts. `SUMMARY_VERSION` 2 rebuilds old list rows when they are read; no migration.
- #413, #414: `useReportVersionDiff` ties a comparison to its case and version pair. "What changed?" compares the version on screen with the nearest earlier one.

## Before it: `feat/347-viewer-state` (PR #409, merged)
Goal (#347, owner chose "finished measurements are kept"): measurements no longer disappear on reload.
- `CaseRecord.viewer_marks` holds finished distance, angle, VHS, cord and arrow marks (points in native pixels, the value the viewer showed). Stored in the case payload, so clinic scope, `row_version` retries (`mutate_case`), backups and case deletion already apply; no migration.
- Per reader: everyone with the review capability sees all marks, only the author deletes; after approval (same rule as evidence) adding and deleting is refused with 409 `marks_locked`. Vets get 403 on the endpoints and an empty list in the case.
- Saving a mark does not change `updated_at` (measuring is not case activity).
- Frontend: `DicomViewer` reports a finished mark through `onMarkFinish` and draws kept ones with `SavedMarksLayer`; `useCaseMarks` loads and saves; `ViewerMarksList` sits under the workspace viewer.
- Going back to code from before this batch fails on cases with marks (`CaseRecord` refuses unknown fields): remove `viewer_marks` from the payloads first.
- Local vitest needs an upper-case drive path (`C:\...`); from `c:\...` every suite fails with "reading 'config'".

## Before it: `feat/worklist-model-conflicts` (on top of `feat/model-agreement`)
Goal: the radiologist finds cases whose models disagree without opening each one.
- `CaseRecord.model_conflicts` = job id + number of conflicting findings, written when an analysis ends; it counts only while that job is the case's latest. `conflicting_findings` follows the rule of `agreementOf` in the frontend: change both together.
- Column `model_conflict` (migration 0015): "1", "0" or NULL = not worked out. `fill_model_conflicts` fills waiting cases at startup.
- #401: the mark carries the rule it was counted with (`ModelConflictMark.rule`, `CONFLICT_RULE` in `orchestration/model_runs.py`; older marks are 1). Bump `CONFLICT_RULE` when the rule changes: at startup waiting cases with an older rule are counted again, without touching `updated_at`; approved and closed cases keep their mark. Going back to code from before #401: remove `rule` from `model_conflicts` in the payloads first (`ModelConflictMark` refuses unknown fields).
- Seen by roles with the review capability, like the Models tab; a vet gets null, and 403 for the filter.
- Going back to older code fails on cases that have the mark (`CaseRecord` refuses unknown fields): remove the field from the payloads first.

## Before it: `feat/model-agreement` (PR #393)
Goal: the radiologist sees at once whether the models agree, and the admin sees where each one was wrong.
- `orchestration/model_runs.py`: opposite sides named only in the descriptions are a conflict (`opposing_laterality`). Same code and place with other sides, or with one text that may deny it, is a `doubt`; the row then reads "Ayrıntı farklı". Read-time only: fusion, the stored runs and the report do not change.
- `ModelAgreementLine.tsx` counts the rows of the Models tab for the latest analysis; no line when fewer than two models started.
- `model_review.py` `areas`: rated decisions per region and per finding family. A missed finding has no code, so it counts per region only; codes outside the ontology are pooled as `OTHER`.
- Limits: sides and denials are found by word lists. Findings whose location text itself differs ("Sol frontal lob" / "Sağ frontal lob") stay two rows. Tried with demo models and written examples only.

## Before it: `fix/region-required` (PR #391, merged)
Goal: when DICOM names no usable region or modality, the vet chooses it; no technical error.
- New case: `newCase/studyChoice.ts`; the suggestion cannot be accepted and submit stays off until the choice is made; nothing is preselected. Known server errors of a background task are translated by `taskErrorMessage`.
- Known limit: sent without opening the suggestion, the case still fails on the server, now with a clear text; "Yeniden dene" opens an empty form. Region and modality are not checked against each other (XR with cervical is refused by the server, as before). The test-only page `DicomUpload.tsx` keeps the old behaviour.

## Before it: `fix/pdf-evidence-labels` (PR #387, merged)
Goal: the report PDF says whose mark a figure shows, in Turkish, and names the approver.
- `report_evidence_snapshot.py`: caption = place (a region code in Turkish; otherwise as the finding states it, so a model writing English gives an English place) + the note of a radiologist who drew the mark, never a model's sentence; the line under it depends on `origin`. Only accepted marks are printed: `POST /cases/{id}/report/figures` answers 409 for a rejected one. Frozen at approval, so reports approved earlier keep their old text.
- `evidence_renderer.py`: label uses the font of `report_figures.py`, wraps and shrinks to the image. The PDF and the label need Arial Unicode, DejaVu or Liberation on the host; the Dockerfile installs none, so check Turkish letters before a container is used.
- `reports.py` looks the approver's name up when the PDF is made; without a known name it prints the account.
- Seen in the same demo rehearsal, not fixed: the demo model's mark has no image position but can be ticked for the PDF, and no figure follows; the processing page stays on "AI İşliyor" when done; the upload summary says "Sınıflandırma bekleniyor" after the preview; the sample shows 12 slices and keeps 2.
- Before it: model findings worded differently share a row (PR #382, merged). Tried with written examples only.
- Before it: #348 (PR #380, merged). Sets and limits: `docs/VRM_TEST_SETI.md` §7; a missed finding is scored only after a person fills in its `finding_code`.
- Still true: going back to code older than the radiologist leave date fails on accounts that have one (`ManagedUser` refuses unknown fields): clear the dates first. Case notes stay append-only on purpose. Later candidates: our own dialog instead of the browser's `confirm` (PR #378), measurements kept with the case (#347).

## Before it: `chore/remote-gpu-training` (PR #385, merged)
Goal: train on the Windows GPU workstation (Quadro P5000 16 GB) from the Mac over SSH.
- `ml/remote/gpu.sh` (Mac) + `vmtrain.ps1` (workstation); usage in `ml/remote/README.md`. Everything under `C:\vetmind-train`, outside the auto-synced repo; envs pin torch to the installed 2.5.1+cu124.
- Tested on the workstation with synthetic spine volumes only: CUDA training, run survives SSH exit, GPU samples, stop + `--resume`, fetch with matching sha256; `ml/tests` 13/13 in the remote env.
- Found and fixed: spine checkpoints were written in place, so a stop during save emptied `last.pt` and resume failed.
- Next: download SPIDER into `C:\vetmind-train\data` and run full spine training. X-ray classifier has no real image loader yet; clinical exports need the owner's authorization.

## Before it: `feat/case-outcome` (PR #378, merged)
Goal (owner, 2026-12-16): keep developing the product without stopping between batches; find ideas nobody asked for.
- The approval dialog quotes slips in the text itself: a side, level or size in the conclusion that the findings contradict, a species or sex that is not the patient's. It never blocks. Wording only; the words live in `app/llm/consistency.py`.
- It also shows the question the clinic asked.
- The sending vet sees how long similar reports took in the last 90 days (five reports or more).
- The clinic owner enters a radiologist's leave; automatic assignment skips them. They can enter their own in Settings (`feat/specialist-own-leave`). Going back to code from before this batch fails on accounts with a leave date (`ManagedUser` refuses unknown fields): clear the dates first.
- Clinics: the owner names the clinic once and new cases and reports carry it; a new clinic sees its first steps; the admin sees which clinics send fewer cases or none.
- Merged meanwhile: the kit activation (#374; set-up and limits: `docs/engineering/AI_KIT.md`) and the exact knowledge search (#375, reviewed afterwards). The first autopilot run is #377.
- Last package (`feat/case-outcome`): own dialogs, specialist leave, forgotten recheck reminder, outcome of the case. Day report: `docs/ENGINEERING_STATUS.md`. Case notes stay append-only on purpose. Later candidates: measurements kept with the case (#347).

## Open work
PACS P3 done (2026-12-20, d2481f0c): "already in a case" now also links after the 24-hour merge window and to a study first uploaded by hand, within the key's clinic (or the same owner).

Others:
1. #44 closed (2026-12-19): no visible Turkish left in `.tsx`; the rest are stored values and developer errors.
2. React 19 is on main (2026-12-20, redone from draft PR #325, closed 2026-12-20; its branch `chore/react-19` deleted 2026-12-21): first load 157.4 KB gzip, under the 160 KB budget with little room.
3. Debt with a ratchet: mypy baseline (empty since 2026-12-22), cross-feature imports (`scripts/quality/architecture-baseline.json`, empty since #351: page parts through `usePageParts()`).
4. #130 / #183: evaluation on the VRM reference set. Real cases: local only, no model runs on the 8 GB Mac.
5. Spine model on the GPU workstation: download SPIDER into `C:\vetmind-train\data` and run the full training (`ml/remote/README.md`). Needs the workstation online.

## Needs a person
- Dev database: patient groups "deneme" and "Pax" are ambiguous.
- GitHub: `main` has no branch protection; deferred by the owner to production readiness (2026-12-15), then a repository admin turns it on (`docs/engineering/SYSTEM.md`).

## Decisions to keep
- Who can be assigned a case has one source: `RadiologistAssigner.candidates()`, which uses `tenancy.can_access_owned`.
- No emails to pet owners (B2B product). Peer review never changes an approved report and stays hidden from the referring vet.
- Any radiologist may edit any revision lesson (shared team page).
