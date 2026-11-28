#!/usr/bin/env python3
"""Counterflow's display figures worked out independently of Aviary (#235).

A second implementation of "Counterflow for integrators", sections 3 and 4 (its terminal guide:
https://gist.github.com/rkatti90/ae33559f9c3aa5d41e03686c489ce9f6), written in Python's integers
from the guide's formulas alone and sharing no code with Aviary's TypeScript
(apps/terminal-api/src/products/counterflow), so the market page's figures can be checked against it.

    python3 counterflow-reference.py --fixture <pools.json>          # the recorded pools
    python3 counterflow-reference.py --rpc <url> <market> [<holder>]  # one market read now
    ... --now <unix seconds>                                         # with rent accrued to that second instead of the clock read

It prints one JSON object per market: X's price, the seed price and BEAR's price, each to 8
significant figures, BEAR outstanding, the load, the regime and the capacity left in QUOTE atoms,
and on a pool with rent the accrued H, the rent a day, when rent stops and what a holding stands for.
"""
import base64
import json
import math
import sys
import urllib.request
from decimal import Decimal, getcontext

getcontext().prec = 60
TWO64 = 1 << 64
B = 10_000
B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
CLOCK = "SysvarC1ock11111111111111111111111111111111"


def b58(raw: bytes) -> str:
    n = int.from_bytes(raw, "big")
    out = ""
    while n:
        n, r = divmod(n, 58)
        out = B58[r] + out
    return "1" * (len(raw) - len(raw.lstrip(b"\0"))) + out


def u(data: bytes, at: int, size: int, signed: bool = False) -> int:
    return int.from_bytes(data[at:at + size], "little", signed=signed)


def sig(num: int, den: int, digits: int = 8) -> str:
    """num/den to `digits` significant figures, rounded half up."""
    value = Decimal(num) / Decimal(den)
    exponent = value.adjusted()
    q = Decimal(1).scaleb(exponent - digits + 1)
    text = format(value.quantize(q, rounding="ROUND_HALF_UP"), "f")
    return text.rstrip("0").rstrip(".") if "." in text else text


def decay(rho: int, e: int) -> int:
    d, b = TWO64, TWO64 - rho
    while e > 0 and d > 0:
        if e & 1:
            d = d * b // TWO64
        e //= 2
        if e > 0:
            b = b * b // TWO64
    return d


def figures(pool: bytes, dq: int, dx: int, now: int, holding: int | None) -> dict:
    status = pool[342]
    y0, q0, y, n = (u(pool, o, 8) for o in (296, 304, 312, 320))
    r_max, kappa, fee = (u(pool, o, 2) for o in (336, 338, 340))
    rent = bool(status & 0x40)
    if rent:
        assert status == 0xC2 and len(pool) == 441 and pool[345] == 1 and not any(pool[403:441])
    else:
        assert status in (0, 1, 2, 0x80, 0x81, 0x82)
    k = y0 * q0
    out = {"status": hex(status), "y0": y0, "q0": q0, "y": y, "N": n, "fee_bps": fee, "kappa_bps": kappa, "r_max_bps": r_max}
    out["x_price"] = sig(k * 10**dx, y * y * 10**dq)
    out["seed_price"] = sig(q0 * 10**dx, y0 * 10**dq)
    tracking = n == 0 or n * y**3 <= r_max * y0**4 // B
    out["regime"] = "tracking" if tracking else "capacity"
    out["load_ppm"] = n * y**3 * 1_000_000 // y0**4
    # Capacity left before the mint cap, in QUOTE atoms the pool receives.
    x_r = y - n * y**4 // y0**4
    q_req = -(-q0 * (y0**4 + 2 * n * y**3) // (y * y0**3))
    q_cap = y0 * q0 * (B + 2 * kappa) * (B - kappa) // (B * B * x_r)
    net = q_cap - q_req
    capped = n * y**3 >= kappa * y0**4 // B
    out["capacity_left"] = 0 if (not tracking or capped or net <= 0) else -(-(net + 1) * B // (B - fee)) - 1
    if not rent:
        out["bear_outstanding"] = n
        out["bear_price"] = sig(q0 * y * y * 10**dx, y0**3 * 10**dq)
        return out
    rho, s, kk, c, h, t = u(pool, 346, 8), u(pool, 354, 8), pool[362], u(pool, 363, 8), u(pool, 371, 16), u(pool, 387, 8, True)
    f = s * (1 << (64 - kk))
    h2 = h
    if not (now <= t or c == 0 or h <= c * f):
        h2 = max(h * decay(rho, now - t) // TWO64, c * f)
    x = Decimal(rho) / TWO64
    rate_second = -(Decimal(1) - x).ln()
    out.update({"rho": rho, "S": s, "k": kk, "C": c, "H": h, "t": t, "now": now, "H_accrued": h2, "bear_outstanding": c})
    out["rent_a_day_percent"] = sig(int((86_400 * (x + x * x / 2)) * 10**30), 10**28, 4)
    if c == 0:
        out["bear_price"] = sig(q0 * y * y * s * 10**3, y0**3 * 10**dq)
        out["rent_stops"] = None
        out["rent_days_after_first_short"] = sig(int(Decimal(24) * Decimal(2).ln() / (rate_second * 86_400) * 10**20), 10**20, 6)
    else:
        out["bear_price"] = sig(q0 * y * y * h2 * 10**3, y0**3 * c * TWO64 * 10**dq)
        stopped = h2 <= c * f
        out["rent_stopped"] = stopped
        out["rent_stops"] = None if stopped else now + int(((Decimal(h2) / (c * f)).ln() / rate_second).to_integral_value(rounding="ROUND_CEILING"))
        out["units_per_atom"] = sig(h2, c * TWO64)
    if holding is not None and c > 0:
        units = holding * h2 // (c * TWO64)
        out["holding"] = {"atoms": holding, "units": units, "value_quote_atoms": units * q0 * y * y // y0**3, "starting_bear_atoms": sig(units, s, 8)}
    return out


def rpc(url: str, method: str, params: list):
    req = urllib.request.Request(url, json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode(), {"content-type": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)["result"]


def main(argv: list[str]) -> None:
    if argv[:1] == ["--fixture"]:
        for name, p in json.load(open(argv[1])).items():
            pool = base64.b64decode(p["poolData"])
            now = u(base64.b64decode(p["clock"]), 32, 8, True)
            print(json.dumps({"name": name, **figures(pool, p["mints"][0]["decimals"], p["mints"][1]["decimals"], now, None)}))
        return
    at = None
    if "--now" in argv:
        i = argv.index("--now")
        at = int(argv[i + 1])
        argv = argv[:i] + argv[i + 2:]
    url, market = argv[1], argv[2]
    holder = argv[3] if len(argv) > 3 else None
    info = rpc(url, "getAccountInfo", [market, {"encoding": "base64"}])
    pool_address = b58(base64.b64decode(info["value"]["data"][0])[40:72])
    read = rpc(url, "getMultipleAccounts", [[pool_address, CLOCK], {"encoding": "base64", "commitment": "confirmed"}])
    pool = base64.b64decode(read["value"][0]["data"][0])
    now = at if at is not None else u(base64.b64decode(read["value"][1]["data"][0]), 32, 8, True)
    mints = [b58(pool[o:o + 32]) for o in (8, 40, 72)]
    decimals = [base64.b64decode(a["data"][0])[44] for a in rpc(url, "getMultipleAccounts", [mints, {"encoding": "base64"}])["value"]]
    holding = None
    if holder:
        accounts = rpc(url, "getTokenAccountsByOwner", [holder, {"mint": mints[2]}, {"encoding": "jsonParsed", "commitment": "confirmed"}])["value"]
        holding = sum(int(a["account"]["data"]["parsed"]["info"]["tokenAmount"]["amount"]) for a in accounts)
    print(json.dumps({"market": market, "pool": pool_address, "slot": read["context"]["slot"], **figures(pool, decimals[0], decimals[1], now, holding)}))


if __name__ == "__main__":
    main(sys.argv[1:])
