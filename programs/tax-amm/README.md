# Tax AMM

The tax AMM, published under the name in [`metadata.json`](metadata.json) and in the program's embedded `security.txt`, the only two places it lives ([SUITE-20](../../docs/decisions.md#suite-20-names-of-the-on-chain-products)), is a strategy for [Pipeline](https://github.com/MetalLegBob/pipeline)'s router: constant-product markets that take a buy tax and a sell tax in one chosen mint, the tax side, whichever way a trade goes.
Every tax is capped by a limit compiled into the program and can only move inside a range fixed when the market is created, by an optional tax authority that can also renounce.
Liquidity is seeded once and locked for good.
The tax is booked in the market's vault and paid out with `distribute` to the market's tax recipients and its burn, after the suite share.

The full rules are in [`docs/spec/tax-amm.md`](../../docs/spec/tax-amm.md), and the terms (tax side, tax authority, tax recipient, suite share, virtual reserve) in [`GLOSSARY.md`](../../GLOSSARY.md).

## Open to change

Every rule below is a default chosen for Pipeline's author to review, and each is one he may change.
To change one, name its ID from the [decision register](../../docs/decisions.md) in an issue, in a comment on a pull request, or in a message to the repo's owner.
Each block in the register says what else was weighed, the one place the value lives and what changing it takes.

| Area | Decisions |
| --- | --- |
| Pricing and the tax | [TAX-01](../../docs/decisions.md#tax-01-pricing-and-where-the-tax-is-taken) pricing and where the tax is taken, [TAX-02](../../docs/decisions.md#tax-02-tax-side) tax side, [TAX-15](../../docs/decisions.md#tax-15-exact-out) exact-out refused, [TAX-19](../../docs/decisions.md#tax-19-rounding) rounding |
| Limits compiled into the program | [TAX-03](../../docs/decisions.md#tax-03-highest-tax) highest tax (10%), [TAX-06](../../docs/decisions.md#tax-06-suite-share) suite share (10% of the tax), [TAX-07](../../docs/decisions.md#tax-07-suite-treasury) suite treasury, [TAX-08](../../docs/decisions.md#tax-08-number-of-recipients) up to four recipients, [TAX-16](../../docs/decisions.md#tax-16-mint-rules) mint rules |
| Who may change a market | [TAX-04](../../docs/decisions.md#tax-04-rates-and-their-ranges) rates and their ranges, [TAX-05](../../docs/decisions.md#tax-05-tax-authority) tax authority, [TAX-38](../../docs/decisions.md#tax-38-what-renouncing-leaves-in-the-market-state) renouncing, [TAX-39](../../docs/decisions.md#tax-39-emptying-a-recipient-slot-that-is-still-owed) emptying a slot still owed |
| Where the tax goes | [TAX-09](../../docs/decisions.md#tax-09-recipients-and-the-burn) recipients and the burn, [TAX-10](../../docs/decisions.md#tax-10-payout) payout, [TAX-43](../../docs/decisions.md#tax-43-which-tax-slots-distribute-pays) to [TAX-46](../../docs/decisions.md#tax-46-the-suite-treasury-and-the-slot-numbers-in-the-idl) how `distribute` pays, [TAX-48](../../docs/decisions.md#tax-48-the-burns-own-action) the burn's own action |
| Liquidity | [TAX-11](../../docs/decisions.md#tax-11-locked-liquidity) locked liquidity, [TAX-12](../../docs/decisions.md#tax-12-the-seed) the seed, [TAX-13](../../docs/decisions.md#tax-13-virtual-reserve) virtual reserve, [TAX-14](../../docs/decisions.md#tax-14-two-mints) two mints, [TAX-41](../../docs/decisions.md#tax-41-how-metadata-describes-seeding-from-another-program) and [TAX-42](../../docs/decisions.md#tax-42-how-a-seed-request-is-checked) seeding from another program |
| Accounts and layout | [TAX-17](../../docs/decisions.md#tax-17-market-addresses) market addresses, [TAX-29](../../docs/decisions.md#tax-29-program-id) program id, [TAX-30](../../docs/decisions.md#tax-30-the-market-states-layout) the market state's layout, [TAX-33](../../docs/decisions.md#tax-33-creating-the-vaults) creating the vaults, [TAX-35](../../docs/decisions.md#tax-35-the-vault-authority-in-a-swap) the vault authority in a swap |
| The containment hook | [TAX-18](../../docs/decisions.md#tax-18-counters-for-the-containment-hook) counters for the hook's unlock |
| Metadata, IDL and errors | [TAX-20](../../docs/decisions.md#tax-20-custom-actions-and-metadata) custom actions and metadata, [TAX-34](../../docs/decisions.md#tax-34-idl-and-typescript-client) IDL and client, [TAX-37](../../docs/decisions.md#tax-37-the-tax-cap-and-the-suite-share-in-the-idl) constants in the IDL, [TAX-31](../../docs/decisions.md#tax-31-how-a-refused-market-is-reported), [TAX-36](../../docs/decisions.md#tax-36-how-a-refused-seed-or-trade-is-reported) and [TAX-40](../../docs/decisions.md#tax-40-how-a-refused-tax-authority-action-is-reported) how refusals are reported |
| Safety and testing | [TAX-21](../../docs/decisions.md#tax-21-mainnet-upgrade-policy) mainnet upgrade policy, [TAX-22](../../docs/decisions.md#tax-22-security-contact) security contact, [TAX-23](../../docs/decisions.md#tax-23-compute-ceilings) compute ceilings, [TAX-24](../../docs/decisions.md#tax-24-invariants) invariants, [TAX-28](../../docs/decisions.md#tax-28-expected-canary-warns) expected Canary warns, [TAX-49](../../docs/decisions.md#tax-49-the-maths-re-checks-the-creation-rules) to [TAX-52](../../docs/decisions.md#tax-52-what-every-holder-can-exit-means-on-a-tax-market) proofs and fuzzing |
| Shared bar for every program | [BAR-20](../../docs/decisions.md#bar-20-verified-builds-of-our-programs) verified builds, [BAR-21](../../docs/decisions.md#bar-21-published-source-and-licence) published source, [BAR-22](../../docs/decisions.md#bar-22-strategy-metadata) metadata, [BAR-23](../../docs/decisions.md#bar-23-upgrade-authority-on-devnet) upgrade authority, [BAR-26](../../docs/decisions.md#bar-26-external-audits) no external audit, [SUITE-20](../../docs/decisions.md#suite-20-names-of-the-on-chain-products) the name |
| Going to devnet | [BAR-42](../../docs/decisions.md#bar-42-how-a-program-is-deployed-to-devnet) how a program is deployed to devnet, [TAX-53](../../docs/decisions.md#tax-53-the-devnet-demo-market) the devnet demo market, [TAX-54](../../docs/decisions.md#tax-54-links-that-stay-at-commits-on-main) links that stay at commits on main, [BAR-14](../../docs/decisions.md#bar-14-devnet-demo) the devnet demo |

## On devnet

Deployed and registered with Pipeline's router on devnet on 2026-11-20, upgraded on 2026-11-23 to the hardened build of [the hardening ticket](https://github.com/imDev2023/testing-pipeline/issues/67), and on 2026-12-16 to [#409](https://github.com/imDev2023/testing-pipeline/issues/409)'s build, which answers `pipeline_check_seed` and holds a seeded market's vaults by its market state, so Pipeline UBC 1.3 can launch and graduate into it ([`docs/security/tax-amm/`](../../docs/security/tax-amm/README.md), round 3; not an audit).

| | |
| --- | --- |
| Program | `J4sA9oSJKgJukRid3ZzuYppHtUT8gu1psW57J9xonW9t` ([TAX-29](../../docs/decisions.md#tax-29-program-id)) |
| Verified build | executable hash `2f5fcde5b676b47a478ba7bf8757c2d078c085eaa838d77be5f23df66b358f40`, the `solana-verify` Docker build of `62ac92c` on `main` (the earlier deploys, `410f4b3` and `274038e`, are in the record's history), recorded in [`deployments/devnet.json`](../../deployments/devnet.json) ([BAR-20](../../docs/decisions.md#bar-20-verified-builds-of-our-programs), [BAR-42](../../docs/decisions.md#bar-42-how-a-program-is-deployed-to-devnet)) |
| Upgrade authority | `Gf8tq5uEsLqAtiWSkxJqUfSMXYKHCct9UeWunLEuWsPe`, the project's one devnet upgrade authority ([BAR-23](../../docs/decisions.md#bar-23-upgrade-authority-on-devnet)) |
| Demo market | `AZP9mv7ZPKP3hjRcDP86S1nP5Uf4NrtjAL74nx3RNDFY`, created by the demo after the #409 upgrade: a demo token against wrapped SOL, taxed in wrapped SOL, 3% buy and 5% sell, two tax recipients, a tax authority ([TAX-53](../../docs/decisions.md#tax-53-the-devnet-demo-market)); its registration, creation, trades and payouts, with every signature, are in [`deployments/devnet-demo-tax-amm-409.json`](../../deployments/devnet-demo-tax-amm-409.json). The earlier demo markets still trade on the new build: `4oPAw2WtnusKZxW8aprTc1Ldk3MyhiQdBeRFmfGhFJ9c`, the one Aviary and the devnet tests use ([`deployments/devnet-demo-tax-amm.json`](../../deployments/devnet-demo-tax-amm.json)), and `C5bB3UT6vFGWCqaguWnnhCR9cqn75XYM2PfQqRGR7X3w` |
| Graduated from Pipeline UBC | `EAKN3SLU7xH7wcv1DSVS4cPqHC8JzXiotS2MqYRStr8g`, a UBC 1.3 launch whose `pipeline_check_seed` ran at launch and which graduated into the tax AMM, its market state holding both vaults ([TAX-67](../../docs/decisions.md#tax-67-who-holds-a-seeded-markets-vaults)); with a launch refused at launch, every signature is in [`deployments/devnet-demo-ubc-launch.json`](../../deployments/devnet-demo-ubc-launch.json) |
| Conformance | [`conformance/devnet.json`](conformance/devnet.json), `pipeline-check` 0.5.0 (Pipeline `e36d40b`) on the demo market: 13 pass, 0 warn, 0 fail, `exact_out_refund` skipped; the graduated market gave the same |

It stays upgradeable on devnet under one project upgrade authority, and Aviary shows it as upgradeable by a single key, like anyone else's strategy.
It was deployed while this repo was still private ([BAR-21](../../docs/decisions.md#bar-21-published-source-and-licence)); since the repo went public on 2026-11-20, its metadata and every link in it resolve at commits on `main` ([TAX-54](../../docs/decisions.md#tax-54-links-that-stay-at-commits-on-main)).

To check the deploy yourself, with `solana-verify` 0.5.2 or later and Docker, rebuild the commit as the deploy did, from an export of it and with the image it pinned, and compare the two hashes:

```sh
mkdir -p /tmp/tax-amm-62ac92c
git archive 62ac92c programs | tar -x -C /tmp/tax-amm-62ac92c
solana-verify build /tmp/tax-amm-62ac92c/programs --library-name tax_amm --arch v3 \
  --base-image solanafoundation/solana-verifiable-build@sha256:12fd4c0a0790f0fc41ef74b0cdb6bccc167ba6137eb1adb749bac649481c86bd
solana-verify get-executable-hash /tmp/tax-amm-62ac92c/programs/target/deploy/tax_amm.so
solana-verify get-program-hash -u devnet J4sA9oSJKgJukRid3ZzuYppHtUT8gu1psW57J9xonW9t
```

## Using it

- **Metadata**: [`metadata.json`](metadata.json), Pipeline's `pipeline-strategy-metadata/1`, describes market creation (`init`), seeding from another program (`seed_liquidity`) and every custom action, so a terminal can build each transaction with Pipeline's SDK.
- **IDL and client**: the Anchor IDL is [`idl/tax_amm.json`](idl/tax_amm.json), and [`scripts/client/`](scripts/client/) is a TypeScript client generated from it with Codama.
- **Demo**: [`scripts/demo.ts`](scripts/demo.ts) creates, seeds, trades and pays out markets built from the metadata, on a local validator or on devnet; [`docs/toolchain.md`](../../docs/toolchain.md) says how to build, test and run it.
- **Security**: report a vulnerability through this repo's [private vulnerability reporting](https://github.com/imDev2023/testing-pipeline/security/advisories/new).
  The program has had internal reviews only, and no external audit.

Licensed Apache-2.0, as is the whole on-chain workspace ([`programs/LICENSE`](../LICENSE)).
