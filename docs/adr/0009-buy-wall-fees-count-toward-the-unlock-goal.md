# A buy wall market can be a home market, and the hook trusts its fee counter

ADR 0006 made the home market's strategy count the unlock goal, and left home markets on other strategies unplanned.
When the owner released the map's last items on 2026-12-06, [Containment hook: buy wall markets as home markets](https://github.com/imDev2023/testing-pipeline/issues/316) settled the second strategy.
We decided that a contained token's home market may be a buy wall AMM market, that the hook then reads that market's `fees_collected`, every fee its router swaps took, in lamports of wrapped SOL, and that the buy wall AMM's seed admits a token whose transfer hook is the containment hook with the mint's unlock PDA as its authority, by the tax AMM's own rule.
So the frozen hook trusts a second program's counter, and that program is frozen with it.

## Considered options

- The buy wall market's SOL volume (`volume[1]`) instead of its fees: a market's fee is fixed at creation and never below 0.25%, so the two are proportional and neither can be faked in a low-fee window, but the fees keep one meaning for the goal across both strategies (what traders paid the market, in its quote mint) and make the cost of forcing an unlock read straight off the fee.
- The buy wall AMM reading the hook's config at the seed, to admit only a token bound to the market being seeded: the hook already refuses the seed's transfer into any other vault, so the check would repeat the hook's rule in a second program, and it would make each program's crate depend on the other's.
- A field in the config naming the home market's strategy: the config's version 1 layout is frozen while any token is bound (`HOOK-46`), and the strategy is already known from the program that owns the recorded market state, which only that program can write.
- Letting staking move a contained token, by allowing the stake vault: a stake can come from an account the staker is only a delegate of and goes back to the staker's own account, which would move the token between two wallets with no trade.

## Consequences

- The hook, the tax AMM and the buy wall AMM are coupled: `fees_collected`'s place in the buy wall market state and its layout version are part of the hook's contract, a buy wall build that deploys another layout version fails the hook's build until the hook is reviewed against it, and the three programs are frozen together before mainnet.
- A buy wall home market's fee recipient reaches the goal for less than the goal at most fees, since it gets its part of the fee back; the rate and the split never change after creation, so that cost is fixed and Aviary shows it.
- A contained token's holders cannot stake it until the unlock, and a market whose reward share goes to its stakers holds that share until then.
