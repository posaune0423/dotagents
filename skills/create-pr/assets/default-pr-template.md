## ELI5

<!-- Simple high-level explanation, in plain language. No jargon. -->

## What Changed

<!-- Describe the change clearly and keep scope tight. Cover the before and after as the user experiences it, and the mechanism you changed — not just the symptom. -->

## Why

<!-- What problem does this solve, and why is this approach better than the alternatives you considered? -->

## Linked Issue

<!-- Link the issue this PR addresses if there is one. Do not open needless issues just to link them. Write N/A if none. -->

Fixes #

## Visual Proof

<!-- REQUIRED for UI / behavior changes: attach a BEFORE and AFTER that can easily be switched between. Prefer video when interaction matters. -->
<!-- If there is truly no visual or interaction change, write exactly `N/A` and briefly say why. -->
<!-- Never commit attachments to the repo; upload them (drag and drop in the PR editor, or a `gh` extension such as `gh image` when one is installed). -->

## Testing

<!-- How did you verify this? Steps a reviewer can follow. -->

- [ ] I manually tested these changes locally
- [ ] Automated tests added/updated, or explained why not below
- [ ] Every added test fails without this change

## Performance

<!-- Required. Does this change make anything run more often, do more work, or use more memory? Name hot paths, scale, and how you measured or reasoned. If you find a real performance problem, fix it in this PR. Most PRs need one line: finish the sentence below. -->

None, because

## Risk

<!-- What could this break, and for whom? Name the riskiest part and what users would see if it went wrong. Call out anything that crosses a boundary (saved data, settings, migrations, external APIs, other platforms). Say how to back it out: a plain revert, or what a revert would not undo. -->

**Level:** <!-- Low, Medium, or High -->

## Notes

<!-- REPO-SPECIFIC: the concerns reviewers in this repo must always check (e.g. security, migrations, on-chain funds, backwards compatibility). Take them from the repo's AGENTS.md / CLAUDE.md / CONTRIBUTING; write None when the repo names none. -->

## Checklist

- [ ] This PR is small and focused
- [ ] I explained what changed and why (ELI5, the before/after, the mechanism, and why over the alternatives)
- [ ] I stated the risk: what could break, for whom, and how to back it out
- [ ] Before/after screenshots or videos attached for UI changes, or `N/A` with reason
- [ ] Screenshots/videos use seeded data, fixtures or mockups only
- [ ] Self-reviewed for correctness, security, and performance
- [ ] <!-- REPO-SPECIFIC: this repo's own check commands, e.g. `bun run check` --> pass (or CI will cover; local preferred)
