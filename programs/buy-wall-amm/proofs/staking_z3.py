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
  difference modulo 2^128 is the true one, and its pending reward fits in 64 bits;
- by induction over every sequence of any length (review of #326, Book of Knowledge's
  invariant I), with the accumulator unwrapped as an integer `A` at least every position's
  snapshot `p_i`: `2^64 × released_unsettled >= sum s_i × (A - p_i)` is kept by every step,
  so a settlement never takes more than `released_unsettled` (no exit is ever refused by it),
  the positions' pending rewards together never exceed it, and every staked position's
  difference is below 2^128 with no bound on lifetime rewards at all (the claim above leans
  on `POOL4-49`'s market-level bound; this one does not, and rewards recycled through the
  market can pass 2^64 in a long life);
- by induction, no staker is ever paid more than its exact share of what was released while
  it staked, and its shortfall is at most one unit for each settlement plus `s / 2^64` for
  each time the stream was brought up to date while it staked (the spec's "one unit for each
  settlement" is too tight for stakes near 2^64, review finding S021);
- an arrival's window, `max(1, floor((unreleased × left + amount × seconds) / (unreleased +
  amount)))`, is never shorter than what was left of the stream's window and never longer
  than `seconds`, and moves the end by at most the arrival's weighted share of what the
  window lacked (review finding S005 and round 2); the dust the last staker returns takes the
  same window.

Each floor is given by its defining inequalities (`q = floor(n / d)` exactly when `q × d <= n
< (q + 1) × d`), over the integers; products of two variables are fresh variables tied to
their factors only where a claim needs it, which keeps Z3 fast.

Run: `pip install z3-solver==5.4.1.0` (in a virtualenv), then
`python programs/buy-wall-amm/proofs/staking_z3.py`. Exits non-zero unless every claim is
proven.
"""

import sys
import time

from z3 import And, If, Implies, Int, Not, Real, Solver, Sum, ToReal, sat, unsat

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

# Induction over every sequence (review of #326): three positions, every value symbolic, the
# accumulator unwrapped. Each claim is one step: the invariant before and the step's rules
# imply it after.
N = 3
A, R = Int("A"), Int("R")
s = [Int(f"s{i}") for i in range(N)]
p = [Int(f"p{i}") for i in range(N)]
S = Sum(s)
base = [R >= 0, A >= 0] + [x >= 0 for x in s] + [And(p[i] <= A, p[i] >= 0) for i in range(N)]
I = Q * R >= Sum([s[i] * (A - p[i]) for i in range(N)])

# Bringing the stream up to date: `r` released to `S > 0`, `step = floor(r × 2^64 / S)`.
r, step = Int("r"), Int("step")
accrual = [r >= 0, S > 0, floor_of(step, r * Q, S)]
results.append(
    prove(
        "I is kept by bringing the stream up to date",
        Q * (R + r) >= Sum([s[i] * (A + step - p[i]) for i in range(N)]),
        *base, I, *accrual,
    )
)
# A settlement of position 0: `pending = floor(s0 × (A - p0) / 2^64)` leaves
# `released_unsettled` and `p0` becomes `A`.
pend = Int("pending")
settlement = [floor_of(pend, s[0] * (A - p[0]), Q)]
results.append(
    prove(
        "I is kept by a settlement",
        Q * (R - pend) >= Sum([s[i] * (A - p[i]) for i in range(1, N)]),
        *base, I, *settlement,
    )
)
results.append(
    prove(
        "a settlement never takes more than released_unsettled, so it never refuses an exit",
        pend <= R,
        *base, I, *settlement,
    )
)
# A stake change: position 0, settled (`p0 = A`), takes a new stake `s0new`, which enters
# the sum with its own difference (round 2 finding R2G-05: without the new stake in the claim,
# it followed from I alone).
s0new = Int("s0new")
results.append(
    prove(
        "I is kept when a settled position's stake changes",
        Q * R >= s0new * (A - p[0]) + Sum([s[i] * (A - p[i]) for i in range(1, N)]),
        *base, I, p[0] == A, s0new >= 0,
    )
)
results.append(
    prove(
        "I is kept when the last staker leaves and the dust returns to the stream",
        Sum([s[i] * (A - p[i]) for i in range(N)]) <= 0,
        *base, I, *[x == 0 for x in s],
    )
)
pends = [Int(f"pend{i}") for i in range(N)]
results.append(
    prove(
        "with I, the positions' pending rewards together never exceed released_unsettled",
        Sum(pends) <= R,
        *base, I, *[floor_of(pends[i], s[i] * (A - p[i]), Q) for i in range(N)],
    )
)
results.append(
    prove(
        "with I, every staked position's difference is below 2^128, whatever was streamed",
        And(*[Implies(s[i] >= 1, A - p[i] < 2**128) for i in range(N)]),
        *base, I, R < U64,
    )
)

# Each staker's exact entitlement `E`, in real numbers: what it has been paid or owed, plus
# its pending reward, never exceeds `E`, and falls short of it by less than one unit for each
# of its `n` settlements plus `c / 2^64`, where `c` grows by its stake at each accrual.
paid, owed, E, n, c = Int("paid"), Int("owed"), Real("E"), Int("n"), Int("c")
got = Q * (paid + owed) + s[0] * (A - p[0])
E_after = E + ToReal(r * s[0]) / ToReal(S)
got_after = Q * (paid + owed) + s[0] * (A + step - p[0])
results.append(
    prove(
        "no staker is paid more than its exact share: kept by bringing the stream up to date",
        ToReal(got_after) <= Q * E_after,
        *base, ToReal(got) <= Q * E, *accrual, paid >= 0, owed >= 0,
    )
)
results.append(
    prove(
        "no staker is paid more than its exact share: kept by a settlement and a payout",
        ToReal(Q * (paid + owed + pend)) <= Q * E,
        *base, ToReal(got) <= Q * E, *settlement,
    )
)
# The bound is not strict, so it holds from the start, when nothing is released or paid.
shortfall = Q * E - ToReal(got) <= ToReal(Q * n + c)
results.append(
    prove(
        "a staker's shortfall bound holds from the start",
        shortfall,
        *base, E == 0, paid == 0, owed == 0, p[0] == A, n == 0, c == 0,
    )
)
results.append(
    prove(
        "a staker's shortfall bound is kept by bringing the stream up to date",
        Q * E_after - ToReal(got_after) <= ToReal(Q * n + c + s[0]),
        *base, shortfall, *accrual, n >= 0, c >= 0,
    )
)
results.append(
    prove(
        "a staker's shortfall bound is kept by a settlement",
        Q * E - ToReal(Q * (paid + owed + pend)) <= ToReal(Q * (n + 1) + c),
        *base, shortfall, *settlement, n >= 0, c >= 0,
    )
)

# An arrival's window (review finding S005): `left` is what remained of the stream's window
# (at most `seconds`), `unreleased` what was left to release, `amount` the arrival.
u, a, left, seconds, w = (Int(x) for x in ["u", "a", "left", "seconds", "w"])
mix = [u >= 0, u < U64, a >= 1, a < U64, seconds >= 1, 0 <= left, left <= seconds,
       floor_of(w, u * left + a * seconds, u + a)]
window = If(w >= 1, w, 1)
results.append(
    prove(
        "an arrival never shortens what was left of the stream's window",
        window >= left,
        *mix,
    )
)
results.append(
    prove(
        "an arrival's window is never longer than its seconds, and at least one second",
        And(window <= seconds, window >= 1),
        *mix,
    )
)
# And it moves the end by at most the arrival's weighted share of what the window lacked,
# so a dust arrival barely moves it: the old rule, a fresh `seconds` for everything at each
# arrival, fails this (round 2 finding R2G-06). The dust the last staker returns uses the same
# window.
share = Int("share")
results.append(
    prove(
        "an arrival moves the end by at most its weighted share of what the window lacked",
        window - left <= share + 1,
        *mix,
        floor_of(share, a * (seconds - left), u + a),
    )
)

if not all(results):
    sys.exit(1)
