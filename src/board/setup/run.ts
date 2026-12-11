import { ConfigError } from "../../core/config/field.ts";
import { changeSettings, readDraft } from "../../core/config/settings.ts";
import type { AbsolutePath } from "../../core/config/user-file.ts";
import type { SetupSources } from "../../telemetry/setup.ts";
import { completeFolder, pressSetup, questionOf, type Setup, startSetup, withCheck, withFact, withResult, withText } from "./flow.ts";
import { factKey, type Need } from "./questions.ts";

/** Where the setup lives: the board keeps it in a signal, and undefined is no setup. */
type State = { get(): Setup | undefined; set(setup: Setup | undefined): void };

/** What the setup needs from the board: `config.toml`, the sources of the options, the Repos of the config, and what the board does after the write. */
type Runner = {
  readonly file: string;
  readonly sources: SetupSources;
  readonly repos: () => readonly { readonly name: string; readonly path: AbsolutePath }[];
  /** Reads `config.toml` again, so that the board uses the new values with no restart. */
  readonly written: () => Promise<void>;
};

/**
 * Runs the setup in the chat box: it opens the setup on `config.toml`, gives it the keys, reads the facts that its questions need, checks
 * each typed text with the check of the loader, and writes `config.toml` one time, after the yes. Then it runs the checks of `lander doctor`.
 * It calls no harness. `failed` gets an error of the loader before the first question.
 */
export function setupRunner(runner: Runner, state: State, failed: (error: string) => void) {
  const checking = new Set<string>();
  const update = (change: (setup: Setup) => Setup) => {
    const setup = state.get();
    if (setup !== undefined) state.set(change(setup));
  };
  const read = (need: Need): Promise<readonly string[] | Awaited<ReturnType<SetupSources["skills"]>>> => {
    switch (need.kind) {
      case "skills":
        return runner.sources.skills(runner.repos());
      case "remotes":
        return runner.sources.remotes(need.folder);
      case "labels":
        return runner.sources.labels(need.repositories);
      case "teams":
        return runner.sources.teams();
    }
  };
  /** Starts the read of the fact that the question needs, and the check of the typed text. */
  const follow = () => {
    const setup = state.get();
    const question = setup === undefined ? undefined : questionOf(setup);
    if (setup === undefined || question === undefined) return;
    const need = question.needs;
    if (need !== undefined && !setup.facts.has(factKey(need))) {
      state.set(withFact(setup, need, { kind: "loading" }));
      read(need)
        .then(
          (value) => ({ kind: "ready", value }) as const,
          (error: Error) => ({ kind: "failed", error: error.message }) as const,
        )
        .then((fact) => {
          update((current) => withFact(current, need, fact));
          follow();
        });
    }
    const { text, check } = setup.input;
    if (question.ask.kind !== "text" || text === "" || check !== undefined || checking.has(text)) return;
    checking.add(text);
    question.ask.check(text).then((fault) => {
      checking.delete(text);
      update((current) => withCheck(current, text, fault));
    });
  };
  const write = (texts: ReadonlyMap<string, string>) =>
    changeSettings(runner.file, texts)
      .then(runner.written)
      .then(
        () => {
          update((current) => withResult(current, { kind: "written", findings: undefined }));
          return runner.sources.doctor().then((findings) => update((current) => withResult(current, { kind: "written", findings })));
        },
        (error: unknown) => {
          if (!(error instanceof ConfigError)) throw error;
          update((current) => withResult(current, { kind: "refused", error: error.message }));
        },
      );
  return {
    open() {
      readDraft(runner.file).then(
        (draft) => {
          state.set(startSetup(draft));
          follow();
        },
        (error: unknown) => {
          if (!(error instanceof ConfigError)) throw error;
          failed(error.message);
        },
      );
    },
    /**
     * Gives the key with the name to the setup, and tells whether the setup took it. `typed` gives the text after the key in the text input.
     * `tab` completes the folder of a folder question, and the setup does not take it in each other question, so it goes back to the board.
     */
    press(name: string, typed: (text: string) => string): boolean {
      const setup = state.get();
      if (setup === undefined) return false;
      const question = questionOf(setup);
      if (name === "tab") {
        if (question?.ask.kind !== "text" || !question.ask.folder || setup.result !== undefined) return false;
        completeFolder(setup.input.text).then((text) => {
          update((current) => withText(current, text));
          follow();
        });
        return true;
      }
      const press = pressSetup(setup, name, typed);
      if (press.kind === "stop") state.set(undefined);
      if (press.kind === "write") write(press.texts);
      if (press.kind === "setup") state.set(press.setup);
      follow();
      return true;
    },
  };
}
