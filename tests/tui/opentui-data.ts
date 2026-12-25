import { getDataPaths } from "@opentui/core";
import { tmpdir } from "node:os";

// OpenTUI reads XDG_DATA_HOME one time, at the first read of its data folder, where its tree-sitter client makes its folders. So the
// in-process tests use a folder in the temp root of the run, which the end of the run removes, and the variable of the user comes back
// for each process that a test starts. `openScreen` gives the board the data folder of its home folder. The preload of the temp root
// runs first and sets the temp folder to the root.
const user = process.env.XDG_DATA_HOME;
process.env.XDG_DATA_HOME = tmpdir();
if (!getDataPaths().globalDataPath.startsWith(tmpdir())) throw new Error("OpenTUI read its data folder before the preload of the TUI tests.");
if (user === undefined) delete process.env.XDG_DATA_HOME;
else process.env.XDG_DATA_HOME = user;
