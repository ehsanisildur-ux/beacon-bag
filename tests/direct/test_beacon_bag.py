import hashlib
import json
import re
from datetime import datetime, timezone

import pytest


CHAIN = "52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971"
RELAYS = ["https://api.drand.sh", "https://drand.cloudflare.com"]
COMMIT = "2026-01-02T00:00:00Z"


def sha(value):
    return hashlib.sha256(value).digest()


def u(value, size=4):
    return value.to_bytes(size, "big")


def tree(n):
    records = [sha(f"record-{index}".encode()) for index in range(n)]
    leaves = [sha(b"\x00" + u(index) + item) for index, item in enumerate(records)]
    leaves += [sha(b"\x02" + u(index)) for index in range(n, 1 << (n - 1).bit_length())]
    levels = [leaves]
    while len(levels[-1]) > 1:
        nodes = iter(levels[-1])
        levels.append([sha(b"\x01" + left + right) for left, right in zip(nodes, nodes, strict=True)])
    return records, levels


def witness(levels, index):
    result = []
    for level in levels[:-1]:
        result.append(level[index ^ 1].hex())
        index //= 2
    return result


def open_bag(vm, deploy, population=13, quota=13):
    vm.warp(COMMIT)
    records, levels = tree(population)
    bag = deploy("contracts/beacon_bag.py", population, levels[-1][0].hex(), quota, sdk_version="v0.2.16")
    return bag, records, levels


def reach(vm, state, delta=0):
    vm.warp(datetime.fromtimestamp(state["published_at"] + delta, timezone.utc).isoformat())


def pulse(round_id, byte="ab"):
    signature = byte * 48
    return {"round": round_id, "signature": signature, "randomness": sha(bytes.fromhex(signature)).hex()}


def provide(vm, round_id, first, second=None):
    vm.clear_mocks()
    for relay, payload in zip(RELAYS, [first, second if second is not None else first]):
        pattern = re.escape(f"{relay}/{CHAIN}/public/{round_id}")
        vm.mock_web(pattern, {"status": 200, "body": json.dumps(payload).encode()})


def dense_sample(seed, n):
    remaining, result = list(range(n)), []
    for rank in range(n):
        limit = (2**256 // len(remaining)) * len(remaining)
        attempt = 0
        while True:
            word = sha(b"BeaconBag/pick/v1\x00" + seed + u(rank) + u(attempt))
            value = int.from_bytes(word, "big")
            if value < limit:
                break
            attempt += 1
        index = value % len(remaining)
        result.append(remaining[index])
        remaining[index] = remaining[-1]
        remaining.pop()
    return result


def test_full_permutation_across_permissionless_chunks(direct_vm, direct_deploy, direct_alice, direct_bob):
    bag, _, _ = open_bag(direct_vm, direct_deploy)
    initial = bag.state()
    assert 180 <= initial["published_at"] - initial["committed_at"] <= 182
    reach(direct_vm, initial)
    beacon = pulse(initial["round"])
    provide(direct_vm, initial["round"], beacon)
    with direct_vm.prank(direct_bob):
        first = bag.draw(3)
    assert direct_vm.run_validator() is True
    direct_vm.clear_mocks()
    with direct_vm.prank(direct_alice):
        second = bag.draw(10)
    state = bag.state()
    seed = sha(b"BeaconBag/seed/v1\x00" + u(state["round"], 8) + u(state["population_size"])
               + bytes.fromhex(state["population_root"]) + bytes.fromhex(beacon["randomness"]))
    assert first["seed"] == second["seed"] == seed.hex()
    assert first["indexes"] + second["indexes"] == dense_sample(seed, 13)
    assert sorted(bag.sample(0, 64)) == list(range(13))
    assert bag.sample(11, 64) == second["indexes"][-2:]
    assert bag.sample(13, 64) == []
    with direct_vm.expect_revert("Draw exceeds the batch or remaining quota"):
        bag.draw(1)


def test_merkle_witness_binds_record_to_drawn_index(direct_vm, direct_deploy):
    bag, records, levels = open_bag(direct_vm, direct_deploy, 5, 2)
    state = bag.state()
    reach(direct_vm, state)
    provide(direct_vm, state["round"], pulse(state["round"]))
    drawn = bag.draw(2)["indexes"]
    for rank, index in enumerate(drawn):
        proof = witness(levels, index)
        assert bag.verify_pick(rank, records[index].hex(), proof)
        assert not bag.verify_pick(rank, records[(index + 1) % 5].hex(), proof)
        assert not bag.verify_pick(rank, records[index].hex(), proof[:-1])
        assert not bag.verify_pick(rank, records[index].hex(), ["0" * 64, *proof[1:]])
    assert not bag.verify_pick(2, records[0].hex(), witness(levels, 0))


def test_future_gate_and_invalid_quota_write_nothing(direct_vm, direct_deploy):
    bag, _, _ = open_bag(direct_vm, direct_deploy)
    initial = bag.state()
    reach(direct_vm, initial, -1)
    with direct_vm.expect_revert("Quicknet round has not reached publication time"):
        bag.draw(1)
    with direct_vm.expect_revert("Draw exceeds the batch or remaining quota"):
        bag.draw(0)
    assert bag.state() == initial


def test_validator_rejects_changed_pulse_even_when_both_mirrors_agree(direct_vm, direct_deploy):
    bag, _, _ = open_bag(direct_vm, direct_deploy)
    initial = bag.state()
    reach(direct_vm, initial)
    round_id = initial["round"]
    provide(direct_vm, round_id, pulse(round_id))
    bag.draw(1)
    provide(direct_vm, round_id, pulse(round_id, "cd"))
    assert direct_vm.run_validator() is False
    provide(direct_vm, round_id, pulse(round_id), pulse(round_id, "cd"))
    assert direct_vm.run_validator() is False


@pytest.mark.parametrize("error,modified", [
    ("Invalid Quicknet pulse", {"round": 0}),
    ("Invalid Quicknet pulse", {"randomness": "ff" * 32}),
    ("Quicknet relays disagree", None),
])
def test_bad_relay_leaves_bag_unseeded(direct_vm, direct_deploy, error, modified):
    bag, _, _ = open_bag(direct_vm, direct_deploy)
    state = bag.state()
    reach(direct_vm, state)
    round_id = state["round"]
    first = pulse(round_id)
    second = pulse(round_id, "cd") if modified is None else {**first, **modified}
    provide(direct_vm, round_id, first, second)
    with direct_vm.expect_revert(error):
        bag.draw(1)
    assert bag.state() == state


def test_singleton_uses_empty_proof(direct_vm, direct_deploy):
    bag, records, _ = open_bag(direct_vm, direct_deploy, 1, 1)
    initial = bag.state()
    reach(direct_vm, initial)
    provide(direct_vm, initial["round"], pulse(initial["round"]))
    assert bag.draw(1)["indexes"] == [0]
    assert bag.verify_pick(0, records[0].hex(), [])
