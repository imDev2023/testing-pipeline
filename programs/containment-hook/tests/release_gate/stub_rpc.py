#!/usr/bin/env python3
"""A JSON-RPC stand-in for a cluster, serving a release gate snapshot folder, so the tests can
run scripts/gate_snapshot.py end to end without a cluster (tests/release_gate.rs, #373).

It serves, read-only, what the snapshot holds: every account file its manifest lists, the
census (getProgramAccounts on the hook answers with its configs and validation accounts),
the holders (getProgramAccounts on Token-2022 filtered by a mint at offset 0), the clock and
the genesis hash from the manifest, and the programs given with --program <id>=<file.so>, each
as an upgradeable program account with its ProgramData, so `solana program dump` reads them.
Every account is answered in base64, whatever encoding was asked for.

    stub_rpc.py --snapshot <dir> [--program <id>=<file.so> ...]

It prints the port it listens on, on 127.0.0.1, then serves until killed.
"""

import argparse
import base64
import hashlib
import http.server
import json
import pathlib
import struct
import sys

ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
LOADER = "BPFLoaderUpgradeab1e11111111111111111111111"
CLOCK_SYSVAR = "SysvarC1ock11111111111111111111111111111111"
SYSVAR_OWNER = "Sysvar1111111111111111111111111111111111111"


def b58decode(text: str) -> bytes:
    number = 0
    for char in text:
        number = number * 58 + ALPHABET.index(char)
    raw = number.to_bytes((number.bit_length() + 7) // 8, "big") if number else b""
    return b"\0" * (len(text) - len(text.lstrip("1"))) + raw


def b58encode(raw: bytes) -> str:
    number = int.from_bytes(raw, "big")
    encoded = ""
    while number:
        number, digit = divmod(number, 58)
        encoded = ALPHABET[digit] + encoded
    return "1" * (len(raw) - len(raw.lstrip(b"\0"))) + encoded


def on_curve_free_pda(program: bytes, seeds: list) -> str:
    """The canonical program-derived address of `program` from `seeds` (ProgramData's)."""
    for bump in range(255, -1, -1):
        digest = hashlib.sha256(b"".join(seeds) + bytes([bump]) + program + b"ProgramDerivedAddress").digest()
        if not on_curve(digest):
            return b58encode(digest)
    raise SystemExit("no program address")


def on_curve(point: bytes) -> bool:
    """Whether 32 bytes decode as an ed25519 point (RFC 8032, 5.1.3)."""
    p = 2**255 - 19
    d = (-121665 * pow(121666, p - 2, p)) % p
    y = int.from_bytes(point, "little") & ((1 << 255) - 1)
    if y >= p:
        return False
    u = (y * y - 1) % p
    v = (d * y * y + 1) % p
    x = (u * pow(v, 3, p) * pow(u * pow(v, 7, p), (p - 5) // 8, p)) % p
    if (v * x * x - u) % p == 0:
        return True
    return (v * x * x + u) % p == 0


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--snapshot", required=True)
    parser.add_argument("--program", action="append", default=[])
    args = parser.parse_args()
    folder = pathlib.Path(args.snapshot)
    manifest = json.loads((folder / "manifest.json").read_text())
    accounts = {}
    for name in manifest["accounts"]:
        record = json.loads((folder / name).read_text())
        accounts[record["pubkey"]] = record["account"]
    census = set(manifest["configs"]) | set(manifest["validation_accounts"])
    holders = json.loads((folder / manifest["holders"]).read_text()) if manifest.get("holders") else {}
    for entry in args.program:
        program, path = entry.split("=", 1)
        elf = pathlib.Path(path).read_bytes()
        program_data = on_curve_free_pda(b58decode(LOADER), [b58decode(program)])
        accounts[program] = {
            "lamports": 1,
            "data": [base64.b64encode(struct.pack("<I", 2) + b58decode(program_data)).decode(), "base64"],
            "owner": LOADER,
            "executable": True,
        }
        header = struct.pack("<IQ", 3, 1) + b"\1" + b"\0" * 32
        accounts[program_data] = {
            "lamports": 1,
            "data": [base64.b64encode(header + elf).decode(), "base64"],
            "owner": LOADER,
            "executable": False,
        }
    clock = struct.pack("<QqQQq", manifest["slot"], 0, 0, 0, manifest["unix_timestamp"])
    accounts[CLOCK_SYSVAR] = {
        "lamports": 1,
        "data": [base64.b64encode(clock).decode(), "base64"],
        "owner": SYSVAR_OWNER,
        "executable": False,
    }

    def info(account: dict, data_slice: dict | None = None) -> dict:
        data = base64.b64decode(account["data"][0])
        if data_slice:
            data = data[data_slice["offset"] : data_slice["offset"] + data_slice["length"]]
        return {
            "lamports": account["lamports"],
            "data": [base64.b64encode(data).decode(), "base64"],
            "owner": account["owner"],
            "executable": account["executable"],
            "rentEpoch": 0,
            "space": len(base64.b64decode(account["data"][0])),
        }

    def answer(method: str, params: list):
        context = {"context": {"slot": manifest["slot"]}}
        options = params[1] if len(params) > 1 and isinstance(params[1], dict) else {}
        if method == "getGenesisHash":
            return manifest["genesis_hash"]
        if method == "getAccountInfo":
            account = accounts.get(params[0])
            return {**context, "value": info(account, options.get("dataSlice")) if account else None}
        if method == "getMultipleAccounts":
            return {**context, "value": [info(accounts[k]) if k in accounts else None for k in params[0]]}
        if method == "getProgramAccounts" and params[0] == manifest["program"]:
            return [{"pubkey": k, "account": info(accounts[k])} for k in sorted(census)]
        if method == "getProgramAccounts" and params[0] == TOKEN_2022:
            mint = options["filters"][0]["memcmp"]["bytes"]
            held = holders.get(mint, {}).get("accounts", [])
            return [
                {"pubkey": h["pubkey"], "account": {"lamports": 1, "data": [h["data"], "base64"], "owner": TOKEN_2022, "executable": False, "rentEpoch": 0}}
                for h in held
            ]
        if method in ("getSlot", "getBlockHeight"):
            return manifest["slot"]
        if method == "getVersion":
            return {"solana-core": "4.4.1", "feature-set": 0}
        raise KeyError(method)

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_POST(self):
            request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            batch = isinstance(request, list)
            replies = []
            for call in request if batch else [request]:
                try:
                    replies.append({"jsonrpc": "2.0", "id": call["id"], "result": answer(call["method"], call.get("params", []))})
                except KeyError as missing:
                    replies.append({"jsonrpc": "2.0", "id": call["id"], "error": {"code": -32601, "message": f"the stand-in does not serve {missing}"}})
            body = json.dumps(replies if batch else replies[0]).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_):
            pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    print(server.server_address[1], flush=True)
    server.serve_forever()


if __name__ == "__main__":
    sys.exit(main())
