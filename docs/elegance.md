# Elegance rubric

Each architecture audit uses this rubric. A finding names its file, the ID of the item that it breaks, and the fix.

## E1. Deep modules

A module has a small interface and hides a large amount of behavior. The caller does not need to know how the module works.

These are signs of a finding:

- A function or a file only passes its arguments to another one.
- The interface of a module is almost as large as its body.
- A caller must call functions of a module in a fixed order to get a correct result.

## E2. One source of truth

Each value has one owner. Other code reads the value from that owner, or computes it from that owner.

These are signs of a finding:

- A column or a field stores a value that other rows already give, for example a stored stage.
- The same constant, list, or mapping is in two files.
- State is kept in a file, a log, or a cache next to SQLite.

## E3. Typed boundaries

Data from GitHub, Linear, Rex, and a harness is parsed one time, at the boundary, into a typed shape. The code inside trusts that shape.

These are signs of a finding:

- External data reaches the core as `unknown`, `any`, or a type cast with `as`.
- Code inside the core checks a field again that the parser already checked.
- Code reads state out of free text.

## E4. Reachable states only

The types and the code allow only the states that the product can reach.

These are signs of a finding:

- Code handles a state that only a test can create.
- Two booleans must stay in agreement, where one union type can hold the same facts.
- A branch handles a case that the types already make impossible.

## E5. No code that no criterion needs

Each line of code serves an acceptance criterion of an Issue, or a rule of the Brief, of `docs/product-intent`, or of `docs/architecture-intent`.

These are signs of a finding:

- An option, a parameter, or an export has no caller.
- An extension point waits for a feature that no Issue asks for.
- A shim or a re-export stays after a module moves.
