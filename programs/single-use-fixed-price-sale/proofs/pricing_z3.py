"""Z3 proofs of Aviary Single-use AMM (fixed-price-sale example)'s pricing maths for every input.

Kani proves the pricing in `src/pricing.rs` (its `proofs` module), but its SAT back end
cannot relate a division's output to its inputs over the full range, so its proofs about
quotients finish only for small amounts. Here Z3 proves the same statements over the
integers, for every input (docs/spec/README.md, "Test layers" 2; the property list is
docs/security/single-use-amm/maths-properties.md, whose IDs these claims carry).

What is modelled, step by step as the Rust is written:

- `fixed_price_out`: the u128 product, the floor, given by the facts that characterise it
  (`q·d <= n < (q + 1)·d`), which say exactly what `/` computes, and the `u64::try_from`;
- `fixed_price_cost`: the ceiling `div_ceil` computes, given by `c·d >= n > (c - 1)·d`;
- the sale's reserves through any buy or sale at those prices, for the refund's backing.

The link between this model and the compiled Rust is checked by tests: Kani proves the Rust
meets the same statements for small amounts, and Proptest checks them on at least 10,000
random inputs each (`tests/maths.rs`).

Run: `pip install z3-solver==5.4.1.0` (in a virtualenv), then
`python programs/single-use-fixed-price-sale/proofs/pricing_z3.py`. Exits non-zero unless every claim is
proven.
"""

import sys
import time

from z3 import And, If, Implies, Int, Not, Or, Solver, sat, unsat

U64_MAX = 2**64 - 1
U64 = 2**64
U128 = 2**128


def u64(name):
    v = Int(name)
    return v, And(v >= 0, v <= U64_MAX)


def u128(name):
    v = Int(name)
    return v, And(v >= 0, v < U128)


def floor_div(q, n, d):
    """The facts that make `q` exactly `floor(n / d)`, for d > 0."""
    return And(q * d <= n, n < (q + 1) * d)


def ceil_div(c, n, d):
    """The facts that make `c` exactly `ceil(n / d)`, for d > 0, as `div_ceil` computes it."""
    return And(c * d >= n, (c - 1) * d < n)


def nonneg(*names):
    """Fresh integer variables, each at least 0 and otherwise unbounded."""
    vs = [Int(n) for n in names]
    return vs, And(*[v >= 0 for v in vs])


RESULTS = []


def prove(name, claim, *assumptions):
    solver = Solver()
    solver.set("timeout", 600_000)
    solver.add(*assumptions)
    solver.add(Not(claim))
    started = time.monotonic()
    result = solver.check()
    took = time.monotonic() - started
    if result == unsat:
        print(f"PROVEN  {name} ({took:.1f} s)")
        RESULTS.append(True)
        return
    if result == sat:
        print(f"FAILED  {name}: counterexample {solver.model()}")
    else:
        print(f"UNKNOWN {name} ({solver.reason_unknown()})")
    RESULTS.append(False)


def sale_price(a, n, d, name):
    """`fixed_price_out` as a fresh variable for the quotient and whether it is `Some`:
    `floor(a * n / d)` when d > 0 and it fits in a u64."""
    q = Int(name)
    return q, And(Implies(d > 0, floor_div(q, a * n, d))), And(d > 0, q <= U64_MAX)


def sale_proofs():
    a, a_ok = u64("amount")
    n, n_ok = u64("numerator")
    d, d_ok = u64("denominator")
    inputs = And(a_ok, n_ok, d_ok)
    q, q_def, some = sale_price(a, n, d, "out")
    prove("N2 the product amount * numerator never overflows a u128", a * n < U128, inputs)
    prove(
        "P1 the price is None exactly when the denominator is 0 or floor(a * n / d) passes u64::MAX, which is a * n >= 2^64 * d",
        some == And(d > 0, a * n < U64 * d),
        inputs,
        q_def,
    )
    prove(
        "P1 a price that is Some never pays out more than the sale price, and by less than one unit",
        Implies(some, And(q >= 0, q * d <= a * n, a * n < (q + 1) * d)),
        inputs,
        q_def,
    )

    # P2: there and straight back, with the price parts the other way round. Covers both a
    # buy then a sale and a sale then a buy, since they swap n and d.
    back, back_def, back_some = sale_price(q, d, n, "back")
    prove(
        "P2 buying at the sale price and selling it all straight back, or the reverse, never returns more than went in",
        Implies(And(some, back_some), back <= a),
        inputs,
        q_def,
        back_def,
    )

    # P3 and P4.
    a2, a2_ok = u64("amount_2")
    q2, q2_def, some2 = sale_price(a2, n, d, "out_2")
    qs, qs_def, some_s = sale_price(a + a2, n, d, "out_sum")
    both = And(inputs, a2_ok, a + a2 <= U64_MAX, q_def, q2_def, qs_def)
    prove("P3 more in never pays out less", Implies(And(some, some2, a <= a2), q <= q2), both)
    prove(
        "P4 two trades never pay out more than one of their sum, and when the sum fits so does each part",
        Implies(some_s, And(some, some2, q + q2 <= qs)),
        both,
    )

    # P5: what a trade is charged, `fixed_price_cost(out) = ceil(out * d / n)` with the price
    # parts as `fixed_price_out` takes them (n the numerator, d the denominator).
    c = Int("charged")
    c_def = Implies(n > 0, ceil_div(c, q * d, n))
    prove(
        "P5 a trade is charged at most its amount and never less than its output costs at the sale price, so the swap only ever refunds",
        Implies(And(some, n > 0), And(c >= 0, c <= a, c * n >= q * d)),
        inputs,
        q_def,
        c_def,
    )


def backing_proofs():
    """P6: the refund's backing (BOK-02). With the token's whole supply seeded, the tokens
    outside the sale are at most those it has paid out, `out`; the money it holds, `money`,
    covers them at the sale price, `money * price_tokens >= out * price_money`, after the
    seed (both 0) and after every buy and sale; and so every holder can sell back."""
    (money, out, pm, pt), ok = nonneg("money", "paid_out", "price_money", "price_tokens")
    state = And(ok, pm > 0, pt > 0)
    backed = money * pt >= out * pm

    # A buy of `m` money: `t = floor(m * pt / pm)` tokens out, charged `ceil(t * pm / pt)`.
    (m,), m_ok = nonneg("buy_in")
    t, charged = Int("buy_out"), Int("buy_charged")
    buy = And(m_ok, floor_div(t, m * pt, pm), ceil_div(charged, t * pm, pt))
    prove(
        "P6 a buy keeps the refund backed",
        Implies(backed, (money + charged) * pt >= (out + t) * pm),
        state,
        buy,
    )

    # A sale of `s <= out` tokens: `r = floor(s * pm / pt)` money out, which the market can
    # pay, charged `ceil(r * pt / pm)` tokens.
    (s,), s_ok = nonneg("sale_in")
    r, taken = Int("sale_out"), Int("sale_charged")
    sale = And(s_ok, s <= out, floor_div(r, s * pm, pt), ceil_div(taken, r * pt, pm))
    prove(
        "P6 every holder's sale can be paid: what it pays out is at most the money the sale holds",
        Implies(backed, r <= money),
        state,
        sale,
    )
    prove(
        "P6 a sale keeps the refund backed",
        Implies(backed, And(taken <= s, (money - r) * pt >= (out - taken) * pm)),
        state,
        sale,
    )




def main():
    started = time.monotonic()
    sale_proofs()
    backing_proofs()
    print(f"{sum(RESULTS)} of {len(RESULTS)} proven in {time.monotonic() - started:.1f} s")
    return 0 if all(RESULTS) else 1


if __name__ == "__main__":
    sys.exit(main())
