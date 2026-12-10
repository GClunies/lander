# Architecture intent

This folder holds the architecture rules of Lander: the layers, the boundaries, the data model, and the contracts. Read the files that your change touches before you make the change.

A conflict between the code and a rule is a bug. A behavior that no rule covers is a question for the user.

## The contract of each file

- Each file holds the rules of one area. The file name is the area in lowercase, with a hyphen between words, for example `board.md` or `review-queue.md`.
- The first line is one `#` heading. Each other line that is not empty is one rule.
- A rule is one list item. It has its ID in code font, then one statement in one sentence.
- The ID has the form `ARCH-<AREA>-<NNN>`. `<AREA>` is the file name in uppercase. `<NNN>` is a number with three digits.
- Each ID is unique and stable. A changed rule keeps its ID. A removed rule leaves a gap, and no new rule takes its number.

This is an example rule in `docs/architecture-intent/boundaries.md`:

```md
- `ARCH-BOUNDARIES-003` A layer never imports a higher layer.
```

`tests/intent-corpus.test.ts` checks the shape of each file and each ID.
