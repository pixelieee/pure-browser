// Command parameters, declared once and used three ways: to parse a command line, to validate a JSON call (daemon,
// MCP), and to describe the command (help text, MCP input schema).
import { PureBrowserError } from "@pure-browser/driver";

/** One parameter of a command. */
export interface Param {
  name: string;
  /** `texts` is an object of strings; on a command line `name=text`, once for each. */
  type: "string" | "number" | "boolean" | "strings" | "numbers" | "texts";
  description: string;
  required?: boolean;
  /** Taken from the next free positional argument on a command line. */
  positional?: boolean;
  /** The last positional string: takes every remaining word, joined by spaces. */
  rest?: boolean;
  enum?: readonly string[];
}

/** Parsed arguments. */
export type Args = Record<string, unknown>;

const camel = (flag: string) => flag.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
const kebab = (name: string) => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

/**
 * Parses command-line words against a parameter list. Known --options are taken from anywhere, so
 * `press Enter --target e8` works; after a bare `--` every word is positional. The last positional, when it is a
 * rest or list parameter, takes all remaining positional words. Throws INVALID_INPUT with a usage hint.
 */
export function parseArgv(words: string[], params: Param[]): Args {
  const args: Args = {};
  const positional: string[] = [];
  let optionsEnded = false;
  for (let index = 0; index < words.length; index++) {
    const word = words[index] as string;
    if (!optionsEnded && word === "--") {
      optionsEnded = true;
      continue;
    }
    if (optionsEnded || !word.startsWith("--") || word.length < 3) {
      positional.push(word);
      continue;
    }
    const [rawName, inline] = word.slice(2).split(/=(.*)/s, 2) as [string, string | undefined];
    const negated = rawName.startsWith("no-");
    const name = camel(negated ? rawName.slice(3) : rawName);
    const param = params.find((candidate) => candidate.name === name && !candidate.positional);
    if (!param) throw new PureBrowserError("INVALID_INPUT", `Unknown option --${rawName}. Put text that starts with -- after a bare --.`);
    if (param.type === "boolean") {
      args[name] = negated ? false : inline === undefined ? true : inline !== "false";
      continue;
    }
    const value = inline ?? words[++index];
    if (value === undefined) throw new PureBrowserError("INVALID_INPUT", `--${rawName} needs a value.`);
    if (param.type === "strings") args[name] = [...((args[name] as string[] | undefined) ?? []), value];
    else if (param.type === "numbers") args[name] = [...((args[name] as string[] | undefined) ?? []), ...value.split(",")];
    else if (param.type === "texts") args[name] = { ...(args[name] as Args | undefined), ...nameAndText(value, rawName) };
    else args[name] = value;
  }
  const slots = params.filter((param) => param.positional);
  for (let index = 0; index < positional.length; index++) {
    const param = slots[index];
    if (!param) throw new PureBrowserError("INVALID_INPUT", `Unexpected argument "${positional[index]}".`);
    if (param.rest || param.type === "strings") {
      const remaining = positional.slice(index);
      args[param.name] = param.type === "strings" ? remaining : remaining.join(" ");
      break;
    }
    args[param.name] = positional[index];
  }
  return validate(args, params);
}

function nameAndText(word: string, option: string): Args {
  const end = word.indexOf("=");
  if (end < 1) throw new PureBrowserError("INVALID_INPUT", `--${option} needs a name and a text, such as who=Ada.`);
  return { [word.slice(0, end)]: word.slice(end + 1) };
}

/** Checks and coerces a JSON argument object. Unknown keys are an error, so typos do not pass silently. */
export function validate(input: Args, params: Param[]): Args {
  const out: Args = {};
  for (const key of Object.keys(input)) {
    if (!params.some((param) => param.name === key)) throw new PureBrowserError("INVALID_INPUT", `Unknown argument "${key}".`);
  }
  for (const param of params) {
    const value = input[param.name];
    if (value === undefined || value === null) {
      if (param.required)
        throw new PureBrowserError(
          "INVALID_INPUT",
          `Missing ${param.positional ? `<${kebab(param.name)}>` : `--${kebab(param.name)}`}: ${param.description}`,
        );
      continue;
    }
    switch (param.type) {
      case "number": {
        const number = typeof value === "number" ? value : Number(value);
        if (!Number.isFinite(number)) throw new PureBrowserError("INVALID_INPUT", `${param.name} must be a number.`);
        out[param.name] = number;
        break;
      }
      case "boolean":
        out[param.name] = value === true || value === "true";
        break;
      case "strings":
        out[param.name] = (Array.isArray(value) ? value : [value]).map(String);
        break;
      case "numbers": {
        const numbers = (Array.isArray(value) ? value : [value]).map(Number);
        if (!numbers.every(Number.isInteger)) throw new PureBrowserError("INVALID_INPUT", `${param.name} must be whole numbers.`);
        out[param.name] = numbers;
        break;
      }
      case "texts":
        if (typeof value !== "object" || Array.isArray(value))
          throw new PureBrowserError("INVALID_INPUT", `${param.name} must be an object of texts.`);
        out[param.name] = Object.fromEntries(Object.entries(value).map(([name, text]) => [name, String(text)]));
        break;
      default:
        out[param.name] = String(value);
    }
    if (param.enum && !param.enum.includes(String(out[param.name]))) {
      throw new PureBrowserError("INVALID_INPUT", `${param.name} must be one of: ${param.enum.join(", ")}.`);
    }
  }
  return out;
}

const SCHEMA: Record<Param["type"], Record<string, unknown>> = {
  string: { type: "string" },
  number: { type: "number" },
  boolean: { type: "boolean" },
  strings: { type: "array", items: { type: "string" } },
  numbers: { type: "array", items: { type: "integer" } },
  texts: { type: "object", additionalProperties: { type: "string" } },
};

/** JSON Schema of a parameter list, for MCP tools/list. */
export function jsonSchema(params: Param[]): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  for (const param of params) {
    properties[param.name] = { ...SCHEMA[param.type], description: param.description, ...(param.enum ? { enum: param.enum } : {}) };
  }
  const required = params.filter((param) => param.required).map((param) => param.name);
  return { type: "object", properties, ...(required.length ? { required } : {}), additionalProperties: false };
}

/** One-line usage: "fill <target> <text> [--page <id>]". */
export function usage(name: string, params: Param[]): string {
  const parts = [name];
  for (const param of params) {
    if (param.positional) parts.push(param.required ? `<${kebab(param.name)}>` : `[${kebab(param.name)}]`);
  }
  for (const param of params) {
    if (param.positional) continue;
    parts.push(
      param.type === "boolean"
        ? `[--${kebab(param.name)}]`
        : `[--${kebab(param.name)} <${{ number: "n", numbers: "n,n", texts: "name=text" }[param.type as string] ?? "value"}>]`,
    );
  }
  return parts.join(" ");
}
