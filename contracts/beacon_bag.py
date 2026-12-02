# { "Depends": "py-genlayer:1jb45aa8ynh2a9c9xn3b7qqh8sm5q93hwfp7jqmwsfhh8jpz09h6" }

import hashlib
import json
import re
from datetime import datetime, timezone

from genlayer import *


CHAIN = "52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971"
RELAYS = ("https://api.drand.sh", "https://drand.cloudflare.com")
GENESIS = 1692803367
PERIOD = 3
LEAD = 180
MAX_POPULATION = 1_000_000_000
MAX_DRAW = 1_024
BATCH = 64
SPACE = 1 << 256


def _sha(payload: bytes) -> bytes:
    return hashlib.sha256(payload).digest()


def _hex(value, characters: int) -> bool:
    return isinstance(value, str) and len(value) == characters and re.fullmatch(r"[0-9a-f]+", value) is not None


def _now() -> int:
    return int(datetime.now(timezone.utc).timestamp())


def _beacon(relay: str, round_id: int) -> tuple[str, str]:
    response = gl.nondet.web.get(f"{relay}/{CHAIN}/public/{round_id}")
    if response.status != 200 or len(response.body) > 4096:
        raise gl.vm.UserError("Quicknet relay unavailable")
    try:
        pulse = json.loads(response.body.decode("utf-8"))
        signature, randomness = pulse["signature"], pulse["randomness"]
        if type(pulse["round"]) is not int or pulse["round"] != round_id:
            raise ValueError("Round mismatch")
        if not _hex(randomness, 64) or not _hex(signature, 96) or _sha(bytes.fromhex(signature)).hex() != randomness:
            raise ValueError("Pulse mismatch")
        return signature, randomness
    except (KeyError, TypeError, ValueError, RecursionError):
        raise gl.vm.UserError("Invalid Quicknet pulse")


def _offset(seed: bytes, rank: int, remaining: int) -> int:
    # Dropping the short tail gives every remainder the same number of preimages.
    cutoff = SPACE - SPACE % remaining
    for attempt in range(32):
        word = _sha(b"BeaconBag/pick/v1\x00" + seed + rank.to_bytes(4, "big") + attempt.to_bytes(4, "big"))
        number = int.from_bytes(word, "big")
        if number < cutoff:
            return number % remaining
    raise gl.vm.UserError("Sampling exhausted its rejection limit")


class BeaconBag(gl.Contract):
    population_size: u32
    population_root: str
    sample_size: u32
    committed_at: u64
    beacon_round: u64
    published_at: u64
    signature: str
    randomness: str
    seed: str
    swaps: TreeMap[u32, u32]
    chosen: DynArray[u32]

    def __init__(self, population_size: u32, population_root: str, sample_size: u32):
        if not 1 <= population_size <= MAX_POPULATION or not 1 <= sample_size <= min(population_size, MAX_DRAW):
            raise gl.vm.UserError("Invalid population or sample size")
        if not _hex(population_root, 64) or population_root == "0" * 64:
            raise gl.vm.UserError("Expected a nonzero lowercase SHA-256 root")
        now = _now()
        if now < GENESIS:
            raise gl.vm.UserError("Transaction predates Quicknet")
        round_id = 1 + (now + LEAD - GENESIS + PERIOD - 1) // PERIOD
        self.population_size = population_size
        self.population_root = population_root
        self.sample_size = sample_size
        self.committed_at = u64(now)
        self.beacon_round = u64(round_id)
        self.published_at = u64(GENESIS + (round_id - 1) * PERIOD)
        self.signature = ""
        self.randomness = ""
        self.seed = ""

    def _load_seed(self) -> bytes:
        round_id = int(self.beacon_round)

        def observe():
            first, second = (_beacon(relay, round_id) for relay in RELAYS)
            if first != second:
                raise gl.vm.UserError("Quicknet relays disagree")
            return first[0] + first[1]

        def validate(leader):
            if not isinstance(leader, gl.vm.Return):
                return False
            try:
                return observe() == leader.calldata
            except gl.vm.UserError:
                return False

        result = gl.vm.run_nondet_unsafe(observe, validate)
        self.signature, self.randomness = result[:96], result[96:]
        seed = _sha(b"BeaconBag/seed/v1\x00" + round_id.to_bytes(8, "big") + int(self.population_size).to_bytes(4, "big")
                    + bytes.fromhex(self.population_root) + bytes.fromhex(self.randomness))
        self.seed = seed.hex()
        return seed

    @gl.public.write
    def draw(self, count: u32) -> dict:
        start = len(self.chosen)
        if not 1 <= count <= BATCH or start + count > self.sample_size:
            raise gl.vm.UserError("Draw exceeds the batch or remaining quota")
        if _now() < self.published_at:
            raise gl.vm.UserError("Quicknet round has not reached publication time")
        seed = bytes.fromhex(self.seed) if self.seed else self._load_seed()
        drawn = []
        for rank in range(start, start + count):
            remaining = int(self.population_size) - rank
            position = u32(_offset(seed, rank, remaining))
            last = u32(remaining - 1)
            picked = self.swaps[position] if position in self.swaps else position
            tail = self.swaps[last] if last in self.swaps else last
            if position != last:
                self.swaps[position] = tail
            if last in self.swaps:
                del self.swaps[last]
            self.chosen.append(picked)
            drawn.append(picked)
        return {"start": start, "indexes": drawn, "next_rank": start + count, "round": self.beacon_round, "seed": self.seed}

    @gl.public.view
    def state(self) -> dict:
        return {"population_size": self.population_size, "population_root": self.population_root, "sample_size": self.sample_size,
                "committed_at": self.committed_at, "published_at": self.published_at, "round": self.beacon_round,
                "chain": CHAIN, "signature": self.signature, "randomness": self.randomness, "seed": self.seed, "drawn": len(self.chosen)}

    @gl.public.view
    def sample(self, start: u32, limit: u32) -> list[u32]:
        if not 1 <= limit <= BATCH:
            raise gl.vm.UserError("Page limit must be between 1 and 64")
        return [self.chosen[rank] for rank in range(start, min(start + limit, len(self.chosen)))]

    @gl.public.view
    def verify_pick(self, rank: u32, record_digest: str, siblings: list[str]) -> bool:
        depth = (int(self.population_size) - 1).bit_length()
        if rank >= len(self.chosen) or len(siblings) != depth or not _hex(record_digest, 64):
            return False
        index = int(self.chosen[rank])
        digest = _sha(b"\x00" + index.to_bytes(4, "big") + bytes.fromhex(record_digest))
        for sibling in siblings:
            if not _hex(sibling, 64):
                return False
            node = bytes.fromhex(sibling)
            digest = _sha(b"\x01" + (node + digest if index & 1 else digest + node))
            index >>= 1
        return digest.hex() == self.population_root
