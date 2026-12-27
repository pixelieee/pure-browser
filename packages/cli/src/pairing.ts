// Pairing the extension with this user's pure-browser: a copy of the extension in the state directory, with a random
// token that the daemon reads too. Chrome loads the copy, so nobody has to type or paste the token.
import { randomBytes } from "node:crypto";
import { chmod, cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SOURCE = fileURLToPath(new URL("../../extension/", import.meta.url));
const PARTS = ["manifest.json", "icons", "dist"];

/** The folder that Chrome loads the extension from. */
export function extensionFolder(home: string): string {
  return join(home, "extension");
}

/** The pairing token, or undefined before `installExtension` has run. */
export async function pairingToken(home: string): Promise<string | undefined> {
  try {
    const { token } = JSON.parse(await readFile(join(extensionFolder(home), "pairing.json"), "utf8")) as { token?: unknown };
    return typeof token === "string" && token.length >= 32 ? token : undefined;
  } catch {
    return undefined;
  }
}

/** Writes or updates the extension's folder and returns its path. An existing token is kept, so Chrome need only reload. */
export async function installExtension(home: string): Promise<string> {
  const folder = extensionFolder(home);
  const token = (await pairingToken(home)) ?? randomBytes(32).toString("hex");
  await mkdir(folder, { recursive: true, mode: 0o700 });
  await chmod(folder, 0o700);
  for (const part of PARTS) await cp(join(SOURCE, part), join(folder, part), { recursive: true, force: true });
  await writeFile(join(folder, "pairing.json"), JSON.stringify({ token }), { mode: 0o600 });
  return folder;
}
