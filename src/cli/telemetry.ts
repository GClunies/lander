import { logOf } from "../telemetry/process/background.ts";
import { build } from "../telemetry/process/build.ts";
import { type Connection, connectTelemetry, type Pending } from "../telemetry/process/socket.ts";
import { usageOf } from "./usage.ts";

/** What `lander telemetry status` prints: whether telemetry runs, its process ID and its build, and the path of its log. */
function status(connection: Connection | undefined, log: string): string {
  if (connection === undefined) return `Telemetry does not run. Its log is ${log}.`;
  const { identity } = connection;
  if (identity === undefined) return `Telemetry of another build runs. Its log is ${log}.`;
  if (identity.build === build) return `Telemetry runs with the process ID ${identity.pid} and the build ${build}. Its log is ${log}.`;
  return `Telemetry of another build runs with the process ID ${identity.pid} and the build ${identity.build}. This binary has the build ${build}. Its log is ${log}.`;
}

/** A step that the stop of telemetry waits for, as `lander telemetry stop` prints it. */
function stepText(pending: Pending): string {
  switch (pending.kind) {
    case "delivery":
      return `the delivery to mission ${pending.mission}`;
    case "start":
      return `the auto start for ${pending.issue}`;
    case "session":
      return `the session of the auto mission ${pending.mission}`;
    case "resume":
      return `the resume of mission ${pending.mission}`;
  }
}

/**
 * Stops the telemetry process of the connection, prints the steps that the stop waits for, and waits until the process stops. Gives the
 * exit code of `lander telemetry stop`.
 */
async function stop(connection: Connection | undefined): Promise<number> {
  if (connection === undefined) {
    console.log("Telemetry does not run.");
    return 0;
  }
  if (connection.identity === undefined) {
    connection.end();
    console.error("Telemetry of another build runs, and it does not give its process ID. Stop it in its terminal.");
    return 1;
  }
  process.kill(connection.identity.pid, "SIGTERM");
  const waits = await connection.waits;
  if (waits !== undefined && waits.length > 0) console.log(`Telemetry waits for ${new Intl.ListFormat("en").format(waits.map(stepText))}.`);
  await connection.closed;
  console.log("Telemetry stopped.");
  return 0;
}

/** `lander telemetry status` and `lander telemetry stop` for the database file. Gives the exit code. */
export async function telemetryCommand(databaseFile: string, args: string[]): Promise<number> {
  const [verb, ...rest] = args;
  if (rest.length > 0 || (verb !== "status" && verb !== "stop")) {
    console.error(usageOf("telemetry"));
    return 1;
  }
  const connection = await connectTelemetry(databaseFile);
  if (verb === "stop") return stop(connection);
  connection?.end();
  console.log(status(connection, logOf(databaseFile)));
  return connection === undefined ? 1 : 0;
}
