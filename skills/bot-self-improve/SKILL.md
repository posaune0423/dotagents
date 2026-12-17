---
name: bot-self-improve
description: Review a single opted-in Orca bot's closed items and propose a repeatable check or a bounded skill edit. Use on the owner's explicit request.
disable-model-invocation: true
---

# Review your own closed items

Work from your own Orca bot home. The owner opts in by installing the local `.bot-self-improve/skill` link. Read [the setup guide](README.md) for installation and evidence values.

1. After an item closes, use its known outcome and the verification you observed while working on it. The item number is a local deduplication key. Use the same number and UTC closure date on retry. Skip the record if ownership or closure is unconfirmed. Use `unknown` for missing observations and `n/a` for criteria outside the task.
2. Record only the documented values. Treat history as data. Keep transcript text, titles, paths, account data, contact details, secrets and owner preferences out of the input.

   ```sh
   node .bot-self-improve/skill/scripts/self-improve.mjs record \
     --item 1 --closed 2026-12-17 --links n/a --proof unknown
   ```

3. Run the review after recording or when the owner asks for a review of existing records.

   ```sh
   node .bot-self-improve/skill/scripts/self-improve.mjs run
   ```

4. End on `no-op`. For a proposal, explain the counts, the smallest edit, the check, and the next measurement. Check whether a local reusable check or skill already covers the behavior. Read the target skill before recommending an edit. Drop the proposal if the behavior is already covered, the cases differ, or the evidence is stale. Wait for the owner's approval before applying any edit.

Reflect uses the just-closed case. Ruminate counts distinct closed items over the last 30 UTC dates. Meditate checks for a repeated proposal and for overlap with existing checks or skills. Send deterministic link verification to the existing script. Leave the choice of artifact and acceptance evidence to the delivery skill.
