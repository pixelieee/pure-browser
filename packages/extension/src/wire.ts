// Wire constants, duplicated from @webhand/protocol because the extension ships without a bundler and imports nothing
// at run time. test/wire.test.mjs fails when the two copies drift apart.

/** Must equal WIRE_PROTOCOL in @webhand/protocol. */
export const WIRE_PROTOCOL = 2;

/** Must equal EXTENSION_PORTS in @webhand/protocol. */
export const EXTENSION_PORTS: readonly number[] = [47290, 47291, 47292, 47293, 47294, 47295, 47296, 47297];

/** Must equal EXTENSION_PATH in @webhand/protocol. */
export const EXTENSION_PATH = "/webhand/extension";

/** Must equal proofText in @webhand/protocol. */
export function proofText(side: "host" | "extension", port: number, extensionNonce: string, hostNonce: string): string {
  return `webhand ${WIRE_PROTOCOL} ${side} ${port} ${extensionNonce} ${hostNonce}`;
}
