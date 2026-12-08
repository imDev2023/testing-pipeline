"""Z3 proofs of staking's rounding for every input.

Kani proves the staking accounting in `src/staking.rs` (its `proofs` module): every step
that only moves value between ledgers for every u64 value, and the steps with a division or
a 128-bit product on small values, since its SAT back end relates a wide division to its
inputs slowly. Here Z3 proves the rounding of those steps for every input
([Buy wall AMM: staking with streamed rewards for a market's reward
share](https://github.com/imDev2023/testing-pipeline/issues/315);
docs/spec/pool4-for-solana.md, "The stream" and "Rounding and conservation"; `POOL4-65`):

- `share_of`'s two halves, `staked × hi + floor(staked × lo / 2^64)`, are exactly the spec's
  `floor(staked × difference / 2^64)`;
- a release is never more than what is unreleased, and is all of it once the stream ends;
- the stakers' floored shares of one release never add up to more than the release, and
  fall short of it by at most one unit for each staker (the dust left in
  `released_unsettled`);
- the wrapping accumulator is exact: with every reward ever streamed below 2^64, a
  position's unsettled difference stays below 2^128 over any number of releases, so its
  difference modulo 2^128 is the true one, and its pending reward fits in 64 bits.

Each floor is given by its defining inequalities (`q = floor(n / d)` exactly when `q × d <= n
< (q + 1) × d`), over the integers; products of two variables are fresh variables tied to
their factors only where a claim needs it, which keeps Z3 fast.

Run: `pip install z3-solver==5.4.1.0` (in a virtualenv), then
`python programs/buy-wall-amm/proofs/staking_z3.py`. Exits non-zero unless every claim is
proven.
"""

import sys
import time

from z3 import And, Int, Not, Solver, Sum, sat, unsat

Q = 2**64
U64 = 2**64


def prove(name, claim, *assumptions):
    start = time.perf_counter()
    solver = Solver()
    solver.set("timeout", 600_000)
    solver.add(*assumptions)
    solver.add(Not(claim))
    result = solver.check()
    seconds = time.perf_counter() - start
    if result == unsat:
        print(f"PROVEN  {name} ({seconds:.2f} s)")
        return True
    if result == sat:
        print(f"FAILED  {name} ({seconds:.2f} s): counterexample {solver.model()}")
    else:
        print(f"UNKNOWN {name} ({seconds:.2f} s, {solver.reason_unknown()})")
    return False


def floor_of(q, n, d):
    """`q = floor(n / d)` for `d > 0`."""
    return And(q * d <= n, n < (q + 1) * d)


results = []

# `share_of`: difference = hi × 2^64 + lo; `high = staked × hi` and `low = staked × lo` are
# the two products, each a fresh variable (the claim needs only that they are non-negative).
high, low, whole, low_floor = (Int(n) for n in ["high", "low", "whole", "low_floor"])
results.append(
    prove(
        "share_of's two halves are the floor of the whole product",
        whole == high + low_floor,
        high >= 0,
        low >= 0,
        floor_of(whole, high * Q + low, Q),
        floor_of(low_floor, low, Q),
    )
)

# A release: `released = floor(unreleased × elapsed / window)`, with `elapsed = min(now, end)
# - time` and `window = end - time`, so `0 < elapsed <= window`.
unreleased, elapsed, window, released = (Int(n) for n in ["unreleased", "elapsed", "window", "released"])
release = [
    0 <= unreleased,
    unreleased < U64,
    0 < elapsed,
    elapsed <= window,
    window < 2**63,
    floor_of(released, unreleased * elapsed, window),
]
results.append(prove("a release is never more than what is unreleased", released <= unreleased, *release))
results.append(
    prove(
        "a release at the stream's end is all of it",
        released == unreleased,
        *release,
        elapsed == window,
    )
)
results.append(prove("a release is never negative", released >= 0, *release))

# One release shared among stakers: `step = floor(released × 2^64 / staked)`, and each
# staker's share `floor(stake_i × step / 2^64)`. `product_i = stake_i × step` is a fresh
# variable; the products add up to `staked × step` because the stakes add up to `staked`.
for n in (2, 3, 4):
    stakes = [Int(f"stake_{i}") for i in range(n)]
    products = [Int(f"product_{i}") for i in range(n)]
    shares = [Int(f"share_{i}") for i in range(n)]
    staked, step, total, r = Int("staked"), Int("step"), Int("total"), Int("r")
    sharing = [
        0 <= r,
        r < U64,
        staked == Sum(stakes),
        staked > 0,
        staked < U64,
        floor_of(step, r * Q, staked),
        # `total = staked × step`, the products adding up to it.
        total == Sum(products),
    ]
    for stake, product, share in zip(stakes, products, shares):
        sharing += [stake >= 0, product >= 0, floor_of(share, product, Q)]
    # `staked × step` lies within one `staked` below `r × 2^64` (the floor's definition, with
    # the product named `total`): `r × 2^64 - staked < total <= r × 2^64`.
    sharing += [total <= r * Q, total > r * Q - staked]
    results.append(
        prove(
            f"{n} stakers' shares of a release never exceed it",
            Sum(shares) <= r,
            *sharing,
        )
    )
    results.append(
        prove(
            f"{n} stakers' shares of a release fall short of it by at most one unit each",
            r - Sum(shares) <= n,
            *sharing,
        )
    )

# `total = staked × step` as the release's product: with `step = floor(r × 2^64 / staked)`,
# `step × staked` is within one `staked` below `r × 2^64`. Proved here with the product tied
# to its factors, since the claims above take it as given.
staked, step, r = Int("staked"), Int("step"), Int("r")
results.append(
    prove(
        "the release's product lies within one stake below it",
        And(step * staked <= r * Q, step * staked > r * Q - staked),
        0 <= r,
        r < U64,
        staked > 0,
        staked < U64,
        floor_of(step, r * Q, staked),
    )
)

# The wrapping accumulator: over three releases `r_k` to pools of `staked_k`, each at least the
# position's stake `s >= 1` (the position is in the pool), the steps the position sees add up
# to less than 2^128 whenever the releases do to less than 2^64. Each `step_k × s <= step_k ×
# staked_k <= r_k × 2^64`.
s = Int("s")
releases = [Int(f"r_{k}") for k in range(3)]
pools = [Int(f"staked_{k}") for k in range(3)]
steps = [Int(f"step_{k}") for k in range(3)]
wrapping = [s >= 1, Sum(releases) < U64]
for r_k, staked_k, step_k in zip(releases, pools, steps):
    wrapping += [r_k >= 0, staked_k >= s, staked_k < U64, floor_of(step_k, r_k * Q, staked_k)]
results.append(
    prove(
        "a position's unsettled difference stays below 2^128",
        Sum(steps) < 2**128,
        *wrapping,
    )
)
pending = Int("pending")
results.append(
    prove(
        "a position's pending reward fits in 64 bits",
        pending < U64,
        *wrapping,
        floor_of(pending, s * Sum(steps), Q),
    )
)

if not all(results):
    sys.exit(1)
