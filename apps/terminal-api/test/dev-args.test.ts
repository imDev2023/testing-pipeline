// `wrangler dev`'s arguments and environment for a local run (scripts/devArgs.ts): a run without Canary's
// container tells the Worker so, or its `CanaryRun` objects construct a container the runtime refuses (#255);
// and the owner's secrets that direnv puts in every shell reach the Worker only through a named switch (#365).
import { describe, expect, it } from "vitest";
import { ownerSecrets, readRequiredSecrets, wranglerDevArgs } from "../scripts/devArgs";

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

describe("the owner's secrets a local run takes from the shell", () => {
  // Every value the project's .env holds that wrangler would pass to the Worker from the shell: direnv puts them in each shell.
  const shell = {
    RPC_URL: "http://127.0.0.1:8799",
    GH_ACTIONS_TOKEN: "github_pat_x",
    TELEGRAM_BOT_TOKEN: "9084483006:secret",
    TELEGRAM_WEBHOOK_SECRET: "webhook-secret",
    CANARY_ATTESTER: "[1,2,3]",
  };

  it("are none unless a named switch asks for them, so the suite's API never runs as the real bot, dispatches builds or attests", () => {
    expect(ownerSecrets(shell)).toEqual({ GH_ACTIONS_TOKEN: "", TELEGRAM_BOT_TOKEN: "", TELEGRAM_WEBHOOK_SECRET: "", CANARY_ATTESTER: "" });
  });

  it("are each taken with its own switch, and only that one", () => {
    expect(ownerSecrets({ ...shell, TERMINAL_API_VERIFIED_BUILDS: "1" })).toEqual({ GH_ACTIONS_TOKEN: "github_pat_x", TELEGRAM_BOT_TOKEN: "", TELEGRAM_WEBHOOK_SECRET: "", CANARY_ATTESTER: "" });
    expect(ownerSecrets({ ...shell, TERMINAL_API_TELEGRAM: "1" })).toEqual({ GH_ACTIONS_TOKEN: "", TELEGRAM_BOT_TOKEN: "9084483006:secret", TELEGRAM_WEBHOOK_SECRET: "webhook-secret", CANARY_ATTESTER: "" });
    expect(ownerSecrets({ ...shell, TERMINAL_API_CANARY_ATTESTER: "1" })).toEqual({ GH_ACTIONS_TOKEN: "", TELEGRAM_BOT_TOKEN: "", TELEGRAM_WEBHOOK_SECRET: "", CANARY_ATTESTER: "[1,2,3]" });
    // A switch set to anything but 1 is off.
    expect(ownerSecrets({ ...shell, TERMINAL_API_TELEGRAM: "true" }).TELEGRAM_BOT_TOKEN).toBe("");
  });

  it("follow the Worker's declared secrets: one declared later is left out until it is given a switch, and RPC_URL is the run's own", () => {
    const required = readRequiredSecrets();
    expect(required).toContain("RPC_URL");
    expect(Object.keys(ownerSecrets(shell)).sort()).toEqual(required.filter((name) => name !== "RPC_URL").sort());
    expect(ownerSecrets({ ...shell, NEW_SECRET: "x", TERMINAL_API_TELEGRAM: "1" }, [...required, "NEW_SECRET"]).NEW_SECRET).toBe("");
  });
});
