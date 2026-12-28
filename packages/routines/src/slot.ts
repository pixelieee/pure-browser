// Texts of a routine that can hold what differs from run to run. The file has the name of a parameter where its text was.

/** A piece of a text: always the same, or given by the caller at every run. */
export type Piece = { kind: "text"; text: string } | { kind: "parameter"; parameter: string };

/** A text with or without parameters in it: `Remove {who}`. */
export type Slot = Piece | { kind: "joined"; pieces: Piece[] };

/** Texts by the names of their parameters. */
export type Values = Readonly<Record<string, string>>;

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const encoded = (value: string) => [encodeURIComponent(value), encodeURIComponent(value).replaceAll("%20", "+"), encodeURI(value)];

/**
 * Puts parameters in the place of their texts. Inside a longer text only whole words of two letters or more are taken for
 * a parameter's. In an address the texts are looked for as they are written there.
 */
export function toSlot(text: string, values: Values, address = false): Slot {
  const names = Object.keys(values).filter((name) => values[name] !== "");
  const exact = names.find((name) => values[name] === text);
  if (exact !== undefined) return { kind: "parameter", parameter: exact };
  const spellings = names
    .filter((name) => (values[name] as string).length > 1)
    .flatMap((name) => [...new Set(address ? encoded(values[name] as string) : [values[name] as string])].map((spelling) => ({ name, spelling })))
    .sort((a, b) => b.spelling.length - a.spelling.length);
  if (!spellings.length) return { kind: "text", text };
  const words = new RegExp(`(?<![\\p{L}\\p{N}])(${spellings.map(({ spelling }) => escaped(spelling)).join("|")})(?![\\p{L}\\p{N}])`, "gu");
  const pieces = text
    .split(words)
    .map((part, index): Piece => {
      const parameter = index % 2 ? spellings.find(({ spelling }) => spelling === part)?.name : undefined;
      return parameter === undefined ? { kind: "text", text: part } : { kind: "parameter", parameter };
    })
    .filter((piece) => piece.kind === "parameter" || piece.text !== "");
  if (pieces.every((piece) => piece.kind === "text")) return { kind: "text", text };
  return pieces.length === 1 ? (pieces[0] as Piece) : { kind: "joined", pieces };
}

/** The pieces of a slot. */
export const piecesOf = (slot: Slot): Piece[] => (slot.kind === "joined" ? slot.pieces : [slot]);

/** The text of a slot in one run. In an address the values are encoded, so that they cannot become another part of it. */
export function fillSlot(slot: Slot, values: Values, address = false): string {
  return piecesOf(slot)
    .map((piece) => {
      if (piece.kind === "text") return piece.text;
      const value = values[piece.parameter] ?? "";
      return address ? encodeURIComponent(value) : value;
    })
    .join("");
}

/** A text with its parameters in braces, quoted unless it is nothing but one. */
export function slotText(value: Slot): string {
  if (value.kind === "parameter") return `{${value.parameter}}`;
  return JSON.stringify(
    piecesOf(value)
      .map((piece) => (piece.kind === "text" ? piece.text : `{${piece.parameter}}`))
      .join(""),
  );
}
