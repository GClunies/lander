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
- `PROD-CONFIG-MENU-011` The menu changes only `config.toml`, so it never edits the `.lander.toml` of a Repo or the configuration of a harness.
