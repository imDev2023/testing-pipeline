"""Z3 proofs of __PUBLIC_NAME__'s pricing maths for every input.

Kani proves the pricing in `src/pricing.rs` (its `proofs` module), but its SAT back end
cannot relate a division's output to its inputs over the full range, so its proofs about
quotients finish only for small amounts. Here Z3 proves the same statements over the
integers, for every input (docs/spec/README.md, "Test layers" 2; the property list is
docs/security/single-use-amm/maths-properties.md, whose IDs these claims carry).

What is modelled, step by step as the Rust is written:

# @only time-gated allowlisted
- `mul_div`: its 256-bit product (the 64-bit halves, both overflowing additions and the
  carries into `hi`) and one step of its long division (the carry bit and the wrapping
  subtraction), which together with the base case and the conclusion below prove the whole
  loop by induction;
- `out_given_in`: the fee taken off the input in basis points, the denominator, and the
  floor, given by the facts that characterise it (`q·d <= n < (q + 1)·d`), which say exactly
  what `/` computes.
# @end
# @only fixed-price-sale
- `fixed_price_out`: the u128 product, the floor, given by the facts that characterise it
  (`q·d <= n < (q + 1)·d`), which say exactly what `/` computes, and the `u64::try_from`;
- `fixed_price_cost`: the ceiling `div_ceil` computes, given by `c·d >= n > (c - 1)·d`;
- the sale's reserves through any buy or sale at those prices, for the refund's backing.
# @end

The link between this model and the compiled Rust is checked by tests: Kani proves the Rust
meets the same statements for small amounts, and Proptest checks them on at least 10,000
random inputs each (`tests/maths.rs`).

Run: `pip install z3-solver==5.4.1.0` (in a virtualenv), then
`python programs/__CRATE__/proofs/pricing_z3.py`. Exits non-zero unless every claim is
proven.
"""

import sys
import time

from z3 import And, If, Implies, Int, Not, Or, Solver, sat, unsat

U64_MAX = 2**64 - 1
U64 = 2**64
U128 = 2**128
# @only time-gated allowlisted
BPS = 10_000
# `config::MAX_FEE_BPS`: policy values live only in the program's config module, so
# `read_constants` reads it from there and this file never disagrees with the program.
MAX_FEE_BPS = None


def read_constants():
    """Reads the policy values this file needs from `src/config.rs`, their one place."""
    import pathlib
    import re

    config = (pathlib.Path(__file__).resolve().parent.parent / "src" / "config.rs").read_text()
    found = re.search(r"pub const MAX_FEE_BPS: \w+ = ([0-9_]+);", config)
    if not found:
        sys.exit("MAX_FEE_BPS not found in src/config.rs")
    return int(found.group(1).replace("_", ""))


# @end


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


# @only time-gated allowlisted
def mul_div_proofs():
    """`mul_div(a, b, d)` returns floor(a * b / d) whenever that fits in a u128."""
    a1, a1_ok = u64("a1")
    a0, a0_ok = u64("a0")
    b1, b1_ok = u64("b1")
    b0, b0_ok = u64("b0")
    # `(a1 * b0).overflowing_add(a0 * b1)`: the sum wraps at 2^128, its carry a bool.
    mid, mid_carry = Int("mid"), Int("mid_carry")
    mid_facts = And(
        a1 * b0 + a0 * b1 == mid + mid_carry * U128, mid >= 0, mid < U128, Or(mid_carry == 0, mid_carry == 1)
    )
    # `mid << 64` keeps mid's low 64 bits, shifted; `mid >> 64` is its high half.
    mid_high, mid_low = Int("mid_high"), Int("mid_low")
    mid_split = And(mid == mid_high * U64 + mid_low, mid_low >= 0, mid_low < U64, mid_high >= 0)
    # `(a0 * b0).overflowing_add(mid << 64)`.
    lo, lo_carry = Int("lo"), Int("lo_carry")
    lo_facts = And(a0 * b0 + mid_low * U64 == lo + lo_carry * U128, lo >= 0, lo < U128, Or(lo_carry == 0, lo_carry == 1))
    hi = a1 * b1 + mid_high + mid_carry * U64 + lo_carry
    # The additions into `hi` are checked (overflow-checks), so every partial sum must fit.
    hi_fits = And(a1 * b1 + mid_high < U128, a1 * b1 + mid_high + mid_carry * U64 < U128, hi < U128)
    prove(
        "M1 mul_div's 256-bit product is exact, hi * 2^128 + lo == a * b, and hi never overflows",
        And(hi * U128 + lo == (a1 * U64 + a0) * (b1 * U64 + b0), hi_fits),
        a1_ok,
        a0_ok,
        b1_ok,
        b0_ok,
        mid_facts,
        mid_split,
        lo_facts,
    )

    # The long division of (hi, lo) by d, one bit of lo at a time from the top. Invariant
    # before the step for bit k: floor(N / 2^(k+1)) == quotient_so_far * d + remainder,
    # remainder < d, where N = hi * 2^128 + lo and quotient_so_far holds the bits above k.
    # One step, as written: carry = remainder >> 127; remainder = (remainder << 1) | bit;
    # if carry == 1 || remainder >= d { remainder = remainder.wrapping_sub(d); set bit k }.
    d, d_ok = u128("d")
    r = Int("remainder")
    bit = Int("bit")
    carry = r / 2**127
    shifted = (2 * r) % U128 + bit  # `<< 1` drops the top bit; the low bit was 0, so `|` adds
    take = Or(carry == 1, shifted >= d)
    new_r = If(take, (shifted - d) % U128, shifted)  # `wrapping_sub`
    whole = 2 * r + bit  # the true value the step works on
    prove(
        "M2 one long-division step: it takes d exactly when 2r + bit >= d, leaving 2r + bit - d < d",
        And(take == (whole >= d), new_r == If(whole >= d, whole - d, whole), new_r < d, new_r >= 0),
        d_ok,
        d >= 1,
        r >= 0,
        r < d,
        Or(bit == 0, bit == 1),
    )
    # The step keeps the invariant: floor(N / 2^k) == 2 * floor(N / 2^(k+1)) + bit k of N.
    above, q_so_far = Int("floor_n_above"), Int("quotient_so_far")
    prove(
        "M2 the step keeps floor(N / 2^k) == quotient * d + remainder, remainder < d",
        2 * above + bit == (2 * q_so_far + If(whole >= d, 1, 0)) * d + If(whole >= d, whole - d, whole),
        above == q_so_far * d + r,
        d >= 1,
        r >= 0,
        r < d,
        q_so_far >= 0,
        Or(bit == 0, bit == 1),
    )
    # Base: before bit 127, floor(N / 2^128) == hi == 0 * d + hi, and the loop is entered
    # only when hi < d. Conclusion: after bit 0, N == quotient * d + remainder with
    # remainder < d, so quotient == floor(N / d), and it fits in 128 bits because N < d * 2^128
    # exactly when hi < d. (`hi == 0` divides lo directly; `hi >= d` saturates.)
    n_hi, n_lo = Int("n_hi"), Int("n_lo")
    prove(
        "M3 floor((hi * 2^128 + lo) / d) < 2^128 exactly when hi < d",
        ((n_hi * U128 + n_lo) / d < U128) == (n_hi < d),
        d >= 1,
        n_hi >= 0,
        n_lo >= 0,
        n_lo < U128,
    )


def out_given_in(r_in, r_out, a, f, name):
    """`out_given_in(r_in, r_out, a, f)` as a fresh variable, the facts that define it, and
    the input after the fee: `floor(r_out * a(B - f) / (r_in * B + a(B - f)))`, 0 when the
    denominator is."""
    x = Int(f"{name}_in_after_fee")
    q = Int(name)
    den = r_in * BPS + x
    facts = And(x == a * (BPS - f), If(den == 0, q == 0, floor_div(q, r_out * x, den)))
    return q, x, facts


def curve(e_in, e_out, x, name):
    """The curve the price is, on scaled reserves: `floor(e_out * x / (e_in + x))`, 0 when
    the denominator is."""
    q = Int(name)
    return q, If(e_in + x == 0, q == 0, floor_div(q, e_out * x, e_in + x))


def fee_ok(*fees):
    return And(*[And(f >= 0, f <= MAX_FEE_BPS) for f in fees])


def out_given_in_proofs():
    r_in, r_in_ok = u64("reserve_in")
    r_out, r_out_ok = u64("reserve_out")
    a, a_ok = u64("amount")
    f = Int("fee_bps")
    inputs = And(r_in_ok, r_out_ok, a_ok, fee_ok(f))
    q, x, q_def = out_given_in(r_in, r_out, a, f, "out")

    # N1's arithmetic: `amount * (BPS - fee)` and `reserve_in * BPS + that` never overflow a
    # u128 for any fee up to 100%; the subtraction never underflows.
    any_fee = And(f >= 0, f <= BPS)
    prove(
        "M4 the fee and the denominator fit in a u128 for every input and fee up to 100%",
        And(BPS - f >= 0, a * (BPS - f) < U128, r_in * BPS + a * (BPS - f) < U128),
        r_in_ok,
        a_ok,
        any_fee,
    )
    # mul_div(r_out, x, den): its quotient is at most r_out, so it never saturates and the
    # `as u64` never truncates.
    prove(
        "M4 out_given_in's mul_div never saturates and its quotient fits in a u64",
        And(q >= 0, q <= r_out, q <= U64_MAX),
        inputs,
        q_def,
    )
    prove(
        "C1 a trade never pays out the whole output side of a two-sided market, and nothing in pays out nothing",
        And(q <= r_out, Implies(And(r_in > 0, r_out > 0), q < r_out), Implies(a == 0, q == 0)),
        inputs,
        q_def,
    )
    prove(
        "S1 a swap never lowers the product of the reserves: (r_in + a)(r_out - out) >= r_in * r_out",
        (r_in + a) * (r_out - q) >= r_in * r_out,
        inputs,
        q_def,
    )

    # S2 from the curve's monotonicity in its input (L1), with the fee's input after fee.
    (e_in, e_out, c, c2), ok = nonneg("e_in", "e_out", "c", "c_2")
    y, y_def = curve(e_in, e_out, c, "y")
    y2, y2_def = curve(e_in, e_out, c2, "y_2")
    prove("L1 the curve's output never falls as its input rises", Implies(c <= c2, y <= y2), ok, y_def, y2_def)
    # L2: on the curve, a deeper input reserve never pays out more.
    e_in2 = Int("e_in_2")
    y3, y3_def = curve(e_in2, e_out, c, "y_3")
    prove(
        "L2 the curve's output never rises as its input reserve rises",
        Implies(e_in <= e_in2, y3 <= y),
        ok,
        e_in2 >= 0,
        y_def,
        y3_def,
    )

    a2, a2_ok = u64("amount_2")
    f2 = Int("fee_bps_2")
    q2, x2, q2_def = out_given_in(r_in, r_out, a2, f, "out_2")
    q3, x3, q3_def = out_given_in(r_in, r_out, a, f2, "out_3")

    def l1(lo, lo_in, hi, hi_in):
        """An instance of L1 on the market's curve, `e_in = r_in * B`."""
        return Implies(And(lo_in >= 0, lo_in <= hi_in), lo <= hi)

    prove(
        "S2 the output never falls as the input rises",
        Implies(a <= a2, q <= q2),
        inputs,
        a2_ok,
        q_def,
        q2_def,
        l1(q, x, q2, x2),
    )
    prove(
        "S2 the output never rises as the fee rises",
        Implies(f <= f2, q3 <= q),
        inputs,
        fee_ok(f2),
        q_def,
        q3_def,
        l1(q3, x3, q, x),
    )


def split_and_round_trip_proofs():
    # L3, the curve's split (the tax AMM's L6): out(x1) + out(x2 after x1) <= out(x1 + x2).
    (e_in, e_out, x1, x2), ok = nonneg("e_in", "e_out", "x1", "x2")
    o1, o1_def = curve(e_in, e_out, x1, "o1")
    o2, o2_def = curve(e_in + x1, e_out - o1, x2, "o2")
    o, o_def = curve(e_in, e_out, x1 + x2, "o_whole")
    prove(
        "L3 the curve: out(x1) + out(x2 after x1) <= out(x1 + x2)",
        o1 + o2 <= o,
        ok,
        o1_def,
        o2_def,
        o_def,
        o1 <= e_out,
    )

    # S3: the market keeps the first trade's whole input, fee included, so the second trade
    # meets a reserve at least as deep as the curve's own: L2 then L3.
    r_in, r_in_ok = u64("reserve_in")
    r_out, r_out_ok = u64("reserve_out")
    a1, a1_ok = u64("first")
    a2, a2_ok = u64("second")
    f = Int("fee_bps")
    inputs = And(r_in_ok, r_out_ok, a1_ok, a2_ok, fee_ok(f), a1 + a2 <= U64_MAX, r_in + a1 <= U64_MAX)
    one, c1, one_def = out_given_in(r_in, r_out, a1, f, "one")
    two, c2, two_def = out_given_in(r_in + a1, r_out - one, a2, f, "two")
    single, cs, single_def = out_given_in(r_in, r_out, a1 + a2, f, "single")
    # The curve's own second leg, on the reserve the curve alone would leave.
    two_curve, two_curve_def = curve(r_in * BPS + c1, r_out - one, c2, "two_curve")
    prove(
        "S3 two trades in the same direction never pay out more than one of their sum",
        one + two <= single,
        inputs,
        one_def,
        two_def,
        single_def,
        two_curve_def,
        # C1 for the first leg (proven above): its output is at most the reserve.
        one >= 0,
        one <= r_out,
        # L2, guarded by its preconditions: the market's second-leg reserve (r_in + a1) * B
        # is at least the curve's r_in * B + c1.
        Implies(
            And(r_in * BPS + c1 >= 0, r_out - one >= 0, c2 >= 0, r_in * BPS + c1 <= (r_in + a1) * BPS),
            two <= two_curve,
        ),
        # L3, guarded by its preconditions, with x1 = c1 and x2 = c2.
        Implies(And(r_in * BPS >= 0, r_out >= 0, c1 >= 0, c2 >= 0, one <= r_out), one + two_curve <= single),
    )

    # S4: a round trip never returns more than went in. The first leg pays out at most what
    # the fee-free curve would, `out <= r_out * a / (r_in + a)` (L4), and the leg back at most
    # `(r_in + a) * out / r_out`, which is then at most a (L5).
    a, a_ok = u64("amount")
    inputs = And(r_in_ok, r_out_ok, a_ok, fee_ok(f), r_in + a <= U64_MAX)
    out, cx, out_def = out_given_in(r_in, r_out, a, f, "out")
    back, cb, back_def = out_given_in(r_out - out, r_in + a, out, f, "back")
    prove(
        "L4 the first leg pays out no more than the fee-free curve: out * (r_in + a) <= r_out * a",
        out * (r_in + a) <= r_out * a,
        inputs,
        out_def,
        out >= 0,
        out <= r_out,
    )
    prove(
        "L5 the leg back pays out no more than the fee-free curve: back * r_out <= (r_in + a) * out",
        back * r_out <= (r_in + a) * out,
        inputs,
        out_def,
        back_def,
        out >= 0,
        out <= r_out,
        back >= 0,
    )
    prove(
        "S4 trading a and all of its output straight back never returns more than a",
        back <= a,
        inputs,
        out >= 0,
        out <= r_out,
        back >= 0,
        out_def,
        back_def,
        # Instances of L4 and L5, proven above for these inputs.
        out * (r_in + a) <= r_out * a,
        back * r_out <= (r_in + a) * out,
    )


# @end
# @only fixed-price-sale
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


# @end


def main():
    started = time.monotonic()
    # @only time-gated allowlisted
    global MAX_FEE_BPS
    MAX_FEE_BPS = read_constants()
    print(f"MAX_FEE_BPS = {MAX_FEE_BPS} (src/config.rs)")
    mul_div_proofs()
    out_given_in_proofs()
    split_and_round_trip_proofs()
    # @end
    # @only fixed-price-sale
    sale_proofs()
    backing_proofs()
    # @end
    print(f"{sum(RESULTS)} of {len(RESULTS)} proven in {time.monotonic() - started:.1f} s")
    return 0 if all(RESULTS) else 1


if __name__ == "__main__":
    sys.exit(main())
