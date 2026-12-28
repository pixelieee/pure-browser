// Wire constants, duplicated from @pure-browser/protocol because the extension ships without a bundler and imports
// nothing at run time. test/wire.test.mjs fails when the two copies drift apart.

/** Must equal WIRE_PROTOCOL in @pure-browser/protocol. */
export const WIRE_PROTOCOL = 3;

/** Must equal EXTENSION_PORTS in @pure-browser/protocol. */
export const EXTENSION_PORTS: readonly number[] = [47290, 47291, 47292, 47293, 47294, 47295, 47296, 47297];

/** Must equal EXTENSION_PATH in @pure-browser/protocol. */
export const EXTENSION_PATH = "/pure-browser/extension";

/** Must equal proofText in @pure-browser/protocol. */
export function proofText(side: "host" | "extension", port: number, extensionNonce: string, hostNonce: string): string {
  return `pure-browser ${WIRE_PROTOCOL} ${side} ${port} ${extensionNonce} ${hostNonce}`;
}
