// What a caller lets pure-browser do beyond driving pages. The limits come from the environment of the CLI or the MCP
// server, so a user sets them where the agent is configured; no command and no page can change them. The daemon
// checks every command against them before it runs.
import { lstat, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, parse, basename, relative, resolve } from "node:path";
import { PureBrowserError, actions } from "@pure-browser/driver";

/** The limits of one caller, sent along with each command. */
export interface Limits {
  /** The only folder that `upload` reads from and `screenshot --out` writes to; relative paths start here. */
  folder?: string;
  /** From PURE_BROWSER_ALLOW: "eval", "outside-files", and URL schemes such as "file:". */
  allow: string[];
}

const SCHEMES = ["http:", "https:", "about:"];
const refuse = (message: string) => new PureBrowserError("NOT_ALLOWED", message);

/**
 * Reads the limits of a caller. The folder is PURE_BROWSER_DIR, else the working folder; but not the home folder or
 * the root of a drive, where a program lands when nobody chose a folder: from there everything would be inside.
 */
export function limitsFrom(env: NodeJS.ProcessEnv, cwd: string, home = homedir()): Limits {
  const allow = (env.PURE_BROWSER_ALLOW ?? "").split(",").map((word) => word.trim().toLowerCase());
  const known = allow.filter(Boolean);
  const wrong = known.find((word) => word !== "eval" && word !== "outside-files" && !/^[a-z][a-z0-9+.-]*:$/.test(word));
  if (wrong !== undefined)
    throw new PureBrowserError(
      "INVALID_INPUT",
      `PURE_BROWSER_ALLOW does not know "${wrong}". Use eval, outside-files or a URL scheme such as file:.`,
    );
  if (env.PURE_BROWSER_DIR) return { folder: resolve(cwd, env.PURE_BROWSER_DIR), allow: known };
  const nowhere = parse(cwd).root === cwd || relative(home, cwd) === "";
  return nowhere ? { allow: known } : { folder: cwd, allow: known };
}

/** Reads limits from a request. What is missing or malformed allows nothing. */
export function limitsOf(value: unknown): Limits {
  const { folder, allow } = (value ?? {}) as { folder?: unknown; allow?: unknown };
  return {
    ...(typeof folder === "string" && isAbsolute(folder) ? { folder } : {}),
    allow: Array.isArray(allow) ? allow.filter((word) => typeof word === "string") : [],
  };
}

/** Throws unless the caller may run scripts in the page. */
export function admitScript(limits: Limits): void {
  if (!limits.allow.includes("eval")) throw refuse("`eval` is off. Ask the user; they can allow it with PURE_BROWSER_ALLOW=eval.");
}

/** The URL to open, in full. Throws unless its scheme is http, https or about, or the user allowed it. */
export function admitUrl(input: string, limits: Limits): string {
  const url = actions.normalizeUrl(input);
  const { protocol } = new URL(url);
  if (SCHEMES.includes(protocol) || limits.allow.includes(protocol)) return url;
  throw refuse(
    `Only http, https and about addresses are opened, not ${protocol} Ask the user; they can allow it with PURE_BROWSER_ALLOW=${protocol}`,
  );
}

function isInside(folder: string, path: string): boolean {
  const way = relative(folder, path);
  return way !== ".." && !/^\.\.[\\/]/.test(way) && !isAbsolute(way);
}

/**
 * The absolute path of a file that the caller may read, or may write with `write`. Links are followed before the check,
 * so that one inside the folder cannot lead out of it.
 */
export async function admitFile(file: string, limits: Limits, write = false): Promise<string> {
  const path = resolve(limits.folder ?? "/", file);
  if (limits.allow.includes("outside-files")) {
    if (limits.folder || isAbsolute(file)) return path;
    throw refuse(`Give an absolute path: there is no working folder to start ${JSON.stringify(file)} from.`);
  }
  if (!limits.folder) throw refuse("There is no working folder to limit files to. Ask the user; they can name one with PURE_BROWSER_DIR.");
  const real = (existing: string) =>
    realpath(existing).catch(() => {
      throw new PureBrowserError("INVALID_INPUT", `File or folder not found: ${existing}.`);
    });
  const folder = await real(limits.folder);
  // First by name, so that a path outside is refused whether or not something is there.
  if (isInside(limits.folder, path) || isInside(folder, path)) {
    const target = write ? join(await real(dirname(path)), basename(path)) : await real(path);
    // A new file has no real path of its own yet; one that is a link would be written through.
    const link = write && (await lstat(path).catch(() => undefined))?.isSymbolicLink();
    if (!link && isInside(folder, target)) return path;
  }
  throw refuse(
    `${path} is outside the working folder ${limits.folder}. Ask the user; they can name another folder with PURE_BROWSER_DIR, or allow any with PURE_BROWSER_ALLOW=outside-files.`,
  );
}
