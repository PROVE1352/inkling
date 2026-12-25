# 2933. Work in steps is not lost or done twice when the database is away for a moment

- Status: Accepted
- Date: 2026-12-25

## Context
Some work consists of several steps with a transaction each. When the database is cut off between two of them (a restart, a connection that is ended),
the request or job fails in the middle. A server that is stopped cuts work off in the same way. These places then lost something without a word:
- an index pass logged that links, text, tags, tasks or mentions could not be written, and remembered the page as indexed;
- an automation run that failed, and whose record failed too, was marked done;
- flagged content (ADR 2040) was handed to a connection although its mark could not be written, which left the connection free to write;
- an agent's edit was reported as failed when only the version after it (ADR 2180) could not be stored, and the agent sent the same text again;
- while the server stops, the body of a document waited behind the copy of the version before it, and that copy for a place among the
  transactions (ADR 2931); with every place taken the body never reached the database. The next body of the same document waited behind the index
  pass of the one before it, which needs such a place too;
- an open document could be in memory twice. Hocuspocus 2.15.3 removes a document by its name, some time after it was asked to, so the late end of
  an old one removed the one that had been opened since. People in the two did not see each other, and their stores wrote over each other. It could
  happen before; bodies that no longer wait for the index made it frequent (17 of 6,000 edits in a test);
- who opened a page right after its load had failed got the empty document of that load, and a write to it replaced the stored text with nothing;
- a page deleted for good while its document had unsaved changes stayed in memory, and its store was tried again for ever;
- while the server stops, the routes closed before the outbox stopped: an automation run that began in between noted its beginning, was refused by
  the closed app and was given up (4 of 300 in a test).

## Decision
- **Index pass** (`docIndexer.ts`): a step that fails leaves a signature no page has and the pass leaves no stamp. The next pass writes the step
  again, and the pass at boot (ADR 1924) finds the page. A new page gets the stamp `epoch`, since one without a stamp reads as current there.
  Without an edit or a restart the pass runs once more after 3 to 4.5 minutes, as the edit of the person or connection who made it. When the page
  cannot even be read then, it is tried a last time after as long again.
- **Automation run** (`automations/runner.ts`): an action is never done twice. Right before what an action writes, the outbox row notes that it
  begins (`payload.started`); what fails before that has done nothing.
  - A run that fails before its first action is tried again, after 5 s and then less often, eight times in about 18 minutes. The same when the first
    action is answered 503 `WORKSPACE_BUSY`, which says that nothing was changed.
  - A run that was cut off later is not repeated. It is recorded as failed, with the action where it stopped and whether that one may have been
    done. If even the record cannot be written the row stays pending, and whoever takes it next sees that it was begun and writes the record.
  - The record and `done` are one transaction. The claim's attempt number guards every write, so a process whose lease ended begins no action.
  - These failures do not count towards turning the rule off (ADR 2243): its author cannot fix them. After five failed runs in a row the author is
    told once that the rule is still on but fails, with the notification that also says when a rule is turned off. Counted from when the rule was last
    changed or turned on.
  - When the server stops, no run begins from the signal on and those that were claimed go back to the queue as they were. The run in progress
    has 13 s for its remaining actions, while the documents are flushed; only then the routes close. An action that did not begin by then is
    recorded as not done.
- **Flagged content** (`agentTaint.ts`): the mark is written before the content goes out, and the read fails when it cannot be.
- **Agent's edit** (`context/sectionWrite.ts`): once the text is in the page, a version that cannot be stored is logged and the edit succeeds.
- **Stopping** (`snapshotStore.ts`, `storeBodiesFirst`): bodies are stored without the copy of the version before them, also those whose copy is
  waiting already.
- **Storing** (`collab.ts`, `storeLive`): the stores of one document wait for each other's bodies only. The index passes have their own line, where at
  most one of the same author waits behind the one that runs (ADR 2935): a newer body takes its place, with its stamp and number, and everyone who
  waited for it waits for that.
  So a server write still answers after a pass that covers it, and twenty quick writes to a large page make two or three passes instead of twenty.
- **One document per page** (`collabUnload.ts`): only the document that is in the map is unloaded, once at a time. It counts as in use from the moment
  someone asks for it. One whose load failed leaves before the page is loaded again, and a document that was never loaded is never stored. Before a
  document leaves, what was typed during its last store is stored too. A test fails when the version of Hocuspocus changes, to have this read again.
- **Unsaved changes of a deleted page** (`collab.ts`, `pageIsGone`): dropped when Postgres refuses the body because it refers to no page and, asked again,
  says that there is none. When it cannot answer, the document stays and is tried again. The same for a page that never was there.
- **Deliveries** (`outbox.ts`, `deliveryStarted`): webhook, Slack and push deliveries do not need the routes and none was lost. But the stop did not
  wait for the ones in progress, so one that arrived without being noted was sent again after the restart. Now none begins from the signal on
  (`holdDeliveries`), and the stop waits for the ones in progress, up to 3 s; after a crash they are still at least once (ADR 1081).

## Alternatives considered
- **Repeating an interrupted automation run from the action where it stopped**: that action may have been done, and a second row or message is worse
  than one that is missing and reported.
- **A key that makes each action repeatable**: every route an action calls would have to know it.
- **Waiting for the index before the next body**, as before: a stop could lose the body.
- **A pass for every write**: twenty writes to a page of 1.2 MB were all answered after 39 s instead of 8 s.
- **One transaction around all steps**: the steps go through REST routes, open documents and other servers.

## Trade-offs
- One more statement per automation action.
- A run whose last action was done but whose record was cut off is reported as failed, "may or may not have been done".
- An index pass that fails twice waits for the next edit of the page or the next start. The pass at boot does not know who made the edit, so a mention
  it finds is told without a name.
- Reading flagged content fails while the database refuses writes.
- When the server stops, the automatic version of the last ten minutes before the last edits can be missing.

## Consequences
- Tests: `dbCut.db.test.ts` ends the connection that waits for the table of one step, and stops the server around an automation run;
  `shutdownStore.db.test.ts`; `webhooksGeneric.db.test.ts` for deliveries; `collabUnload.db.test.ts`; `docIndexQueue.db.test.ts`;
  `collabStoreFailure.db.test.ts`.
