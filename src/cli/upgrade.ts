import { connectGitHub, type GitHub, GitHubError, RateLimited } from "../telemetry/github.ts";
import { version } from "../telemetry/process/build.ts";
import { latestIfNewer } from "../telemetry/process/release.ts";
import { install, NotInstalled } from "../telemetry/process/upgrade.ts";
import { usageOf } from "./usage.ts";

/**
 * `lander upgrade`: reads the latest release of Lander with no sign-in, and when it is newer than `current`, the version of this binary,
 * installs it over the binary at `installed`. Gives the exit code with one line: 0 when Lander is the latest version or the install
 * worked, and 1 for an argument, a source build, a read that fails, or an install that fails, which leaves the binary unchanged. The next
 * board stops telemetry of the old build and starts telemetry of the new build.
 */
export async function upgradeCommand(args: string[], current = version, github: GitHub = connectGitHub(null, fetch, Date.now), installed = process.execPath): Promise<number> {
  if (args.length > 0) {
    console.error(usageOf("upgrade"));
    return 1;
  }
  if (current === "source") {
    console.error("A source build does not upgrade. Pull the checkout, and run bun run build again.");
    return 1;
  }
  try {
    const latest = await latestIfNewer(github, current);
    if (latest === null) {
      console.log(`Lander ${current} is the latest version.`);
      return 0;
    }
    await install(latest, installed);
    console.log(`Lander upgraded from ${current} to ${latest.version}.`);
    return 0;
  } catch (error) {
    if (error instanceof RateLimited) console.error(`GitHub accepts no request before ${new Date(error.until).toISOString()}. Run lander upgrade again then.`);
    else if (error instanceof GitHubError || error instanceof NotInstalled) console.error(error.message);
    else throw error;
    return 1;
  }
}
