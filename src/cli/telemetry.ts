import { logOf } from "../telemetry/process/background.ts";
import { build } from "../telemetry/process/build.ts";
import { type Connection, connectTelemetry } from "../telemetry/process/socket.ts";
import { usageOf } from "./usage.ts";

/** What `lander telemetry status` prints: whether telemetry runs, its process ID and its build, and the path of its log. */
function status(connection: Connection | undefined, log: string): string {
  if (connection === undefined) return `Telemetry does not run. Its log is ${log}.`;
  const { identity } = connection;
  if (identity === undefined) return `Telemetry of another build runs. Its log is ${log}.`;
  if (identity.build === build) return `Telemetry runs with the process ID ${identity.pid} and the build ${build}. Its log is ${log}.`;
  return `Telemetry of another build runs with the process ID ${identity.pid} and the build ${identity.build}. This binary has the build ${build}. Its log is ${log}.`;
}

/** Stops the telemetry process of the connection, and waits until it stops. Gives the exit code of `lander telemetry stop`. */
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
