// `wrangler dev`'s arguments for a local run (scripts/devArgs.ts): a run without Canary's container
// tells the Worker so, or its `CanaryRun` objects construct a container the runtime refuses (#255).
import { describe, expect, it } from "vitest";
import { wranglerDevArgs } from "../scripts/devArgs";

describe("a local run's wrangler dev arguments", () => {
  it("tell the Worker Canary's container is off when the run leaves it out, however the flag is written", () => {
    expect(wranglerDevArgs(["--port", "8811", "--enable-containers=false"])).toEqual(["--port", "8811", "--enable-containers=false", "--var", "CANARY_CONTAINER_OFF:true"]);
    expect(wranglerDevArgs(["--enable-containers", "false"])).toEqual(["--enable-containers", "false", "--var", "CANARY_CONTAINER_OFF:true"]);
    expect(wranglerDevArgs(["--no-enable-containers"])).toEqual(["--no-enable-containers", "--var", "CANARY_CONTAINER_OFF:true"]);
  });

  it("leave the Worker's container on otherwise", () => {
    expect(wranglerDevArgs(["--port", "8811"])).toEqual(["--port", "8811"]);
    expect(wranglerDevArgs(["--enable-containers=true"])).toEqual(["--enable-containers=true"]);
    expect(wranglerDevArgs(["--enable-containers", "true"])).toEqual(["--enable-containers", "true"]);
  });
});
