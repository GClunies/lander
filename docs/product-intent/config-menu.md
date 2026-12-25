# Config menu

- `PROD-CONFIG-MENU-001` `,` on the board opens the config menu as a popup over the board, from under the header down to the line above the rule, and `esc` closes it.
- `PROD-CONFIG-MENU-002` The menu shows each key of `~/.config/lander/config.toml` with its value in the file, or with its default and the word `default`.
- `PROD-CONFIG-MENU-003` `j` and down move the selection down, `k` and up move it up, and `enter` changes the selected key.
- `PROD-CONFIG-MENU-004` A key with a fixed set of values shows a list of its values with `●` at the current value, and each other key shows a text input with its value.
- `PROD-CONFIG-MENU-005` In the list or in the text input, `enter` saves the value, and `esc` goes back to the keys with no change.
- `PROD-CONFIG-MENU-006` A key that takes a string gets the text as it is, and another key gets the text as a TOML value, for example `40` or `[{ path = "~/repos/data" }]`.
- `PROD-CONFIG-MENU-007` An empty text, or the value `default` in a list, removes the key, so the key gets its default.
- `PROD-CONFIG-MENU-008` Each change goes through the check of the config loader, and a bad value shows the error of the loader and writes nothing.
- `PROD-CONFIG-MENU-009` A good change writes `config.toml` with its comments and the order of its keys, and the menu shows the new value with no restart.
- `PROD-CONFIG-MENU-010` The menu reads `config.toml` each time that it opens, so it also shows a change that the user made in an editor.
- `PROD-CONFIG-MENU-011` The menu writes only `config.toml` for its keys, so it never edits the `.lander.toml` of a Repo or the configuration of a harness, and its one change to the database is the clear of a yes for every PR of a Repo (`PROD-CONFIG-MENU-013`).
- `PROD-CONFIG-MENU-012` After the keys of `config.toml`, the menu shows one row for each stored yes for every PR of a Repo, with the key `merge answer of <Repo>` and the value `auto · every PR of this Repo`, or `ignored: <file> sets <mode>` when `config.toml` or `.lander.toml` sets the merge gate of the Repo, for example `ignored: config.toml sets auto`, and the note under the selected row says what the row is and what a clear does: the agents of the Repo ask again, or, for an ignored yes, the setting of the file still decides.
- `PROD-CONFIG-MENU-013` `enter` on the row of a yes for every PR of a Repo shows a list with the current value and `clear`, `enter` on `clear` deletes the yes, the menu shows the other rows at once, and the board reads its rows again, so the state of each agent of the Repo shows the clear at once, and `esc` goes back to the rows with no change.
- `PROD-CONFIG-MENU-014` The column of the keys is as wide as the longest key of `config.toml`, so a long Repo name cuts no value of a key, and the bottom line names `enter` in the list of a yes row `choose`, because that `enter` saves nothing.
- `PROD-CONFIG-MENU-015` A `config.toml` that fails its check gives a menu with no keys, the error of the check, and each stored yes for every PR of a Repo with the last config that loaded, so the user can still clear a yes.
