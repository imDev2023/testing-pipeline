# Staking lives in the buy wall AMM, funded by handing the reward share to the market's stake pool

A buy wall market's reward share was paid to one rewards recipient, a wallet, and the spec left room for a staking program to be that recipient later.
We decided that staking is part of the buy wall AMM itself: each market can have one stake pool, a PDA of the program, and a market streams its reward share to the pool's stakers exactly when its rewards recipient is that pool's address, named at creation or handed over by the current recipient, for good.
A permissionless keeper job, `stream_rewards`, moves the share from the market's token vault into the stake vault, where it is released linearly over 7 days to stakers in proportion to their stake.
Decided in [Buy wall AMM: staking with streamed rewards for a market's reward share](https://github.com/imDev2023/testing-pipeline/issues/315) on 2026-12-06, as a default MetalLegBob may change; the full design is in `docs/spec/pool4-for-solana.md`, "Staking".
Since 2026-12-08 ([Buy wall AMM: hardening of staking](https://github.com/imDev2023/testing-pipeline/issues/326)) an arrival no longer restarts the 7 days for everything left: it joins what is left over a window that mixes what was left and 7 days by their amounts ([`POOL4-63`](../decisions.md#pool4-63-the-streaming-curve)), and staking opens only once the rewards recipient is the stake pool ([`POOL4-62`](../decisions.md#pool4-62-how-a-markets-reward-share-reaches-its-stakers)); the decision recorded here stands.

## Considered options

- A separate staking program as the rewards recipient: it would need its own deployment, release gate and metadata, and Aviary builds its forms from a strategy's metadata, so its stake forms would live outside the market they serve.
- A new creation parameter that turns staking on: markets that exist could never use it, since no parameter changes after creation, and it would change the creation arguments every client encodes.
- Splitting the reward share between the rewards recipient and stakers: another parameter and another ledger, for a split a creator can already make by naming their own splitter.
- Detecting arrivals by the stake vault's balance, so the existing `pay_rewards` could fund the pool: donations would become rewards, and metadata forms cannot name the associated token account of a PDA, so the stake vault would have no form-computable address.

## Consequences

- The stake pool, stake positions and stake vault are accounts of the buy wall AMM, so every upgrade must keep them readable, and the release gate replays them as it replays markets ([#325](https://github.com/imDev2023/testing-pipeline/issues/325), before any later upgrade).
- Staking never touches a market's price, curve, wall, cap, guard or counters, so trading is unaffected whether or not anyone stakes.
- The keeper runner calls `stream_rewards` in place of `pay_rewards` for markets that stream to stakers.
- A rewards recipient that hands its role to the stake pool gives up the share for good.
