// The web Worker's bindings as wrangler reads them (#269): it reaches the API over a service binding,
// so its server reads carry their reader's address (src/apiTransport.server.ts, PIPESCOPE-224), the
// local run's API locally and the hosted one deployed.
import { unstable_readConfig } from "wrangler";
import { describe, expect, it } from "vitest";

const read = (env?: string) => unstable_readConfig({ config: `${import.meta.dirname}/../wrangler.jsonc`, env });
const api = (env?: string) => unstable_readConfig({ config: `${import.meta.dirname}/../../terminal-api/wrangler.jsonc`, env });

describe("terminal-web's bindings", () => {
  it("bind the hosted API as API, under the name terminal-api's devnet environment deploys", () => {
    expect(read("devnet").services).toEqual([{ binding: "API", service: api("devnet").name }]);
  });

  it("bind the local run's API as API, under the name terminal-api runs as there", () => {
    expect(read().services).toEqual([{ binding: "API", service: api().name }]);
  });

  it("bind the version it runs as CF_VERSION_METADATA, hosted and local, so it can say which commit it serves (#402)", () => {
    expect(read("devnet").version_metadata).toEqual({ binding: "CF_VERSION_METADATA" });
    expect(read().version_metadata).toEqual({ binding: "CF_VERSION_METADATA" });
  });
});
