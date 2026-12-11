# CLI

- `PROD-CLI-001` `lander --help` and `lander -h` print the usage of each command and exit with 0, and they open no board.
- `PROD-CLI-002` An unknown command prints the usage of each command and exits with 1.
- `PROD-CLI-003` `lander review <PR>` starts a review by hand as `/review` does in the chat box, with a URL of a PR or `owner/name#number`, and it exits with 1 and prints the reason for a refused PR.
- `PROD-CLI-004` `lander review <PR>` for a PR whose review mission runs goes to the tab of that mission at once, and when the tab is gone or its program exited, it resumes the mission in a new tab first.
