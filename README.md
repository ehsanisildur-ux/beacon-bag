# BeaconBag

**Draw verifiable audit samples from a population committed before the randomness is published.**

[![GenVM checks](https://github.com/ehsanisildur-ux/beacon-bag/actions/workflows/checks.yml/badge.svg)](https://github.com/ehsanisildur-ux/beacon-bag/actions/workflows/checks.yml)
[Contract](contracts/beacon_bag.py) · [Direct tests](tests/direct) · [Submission](SUBMISSION.md)

An audit coordinator commits the order and size of a population with a Merkle root. BeaconBag fixes a future public randomness round at deployment, then lets anyone advance the sample. Auditors can verify that a displayed record is the record committed at a drawn index.

```mermaid
flowchart LR
    P[Commit population root and sample quota] --> F[Fix future Quicknet round]
    F --> L[Leader fetches both relays]
    F --> V[Validators independently fetch both relays]
    L --> A{Exact pulse agreement}
    V --> A
    A --> S[Derive seed and advance sparse shuffle]
    S --> I[Read sampled indexes]
    P --> M[Verify record against committed root]
    I --> M
```

## Contract flow

| Method | Effect |
| --- | --- |
| Deploy with `population_size`, `population_root`, `sample_size` | Commit one ordered population and the first Quicknet round at least 180 seconds after the deployment transaction timestamp. |
| `draw(count)` | Append the next 1–64 indexes. The first successful draw acquires the pulse and fixes the seed. |
| `state()` | Read the commitment, round schedule, agreed pulse, seed, and sample cursor. |
| `sample(start, limit)` | Read up to 64 drawn indexes by zero-based rank. |
| `verify_pick(rank, record_digest, siblings)` | Check a Merkle witness for the index stored at that rank. |

The first draw independently fetches the same Quicknet pulse through the drand and Cloudflare relays. Each node checks the exact round number and that the randomness equals the SHA-256 digest of the 48-byte signature. The relay responses must agree on both signature bytes and randomness. A validator refetches both and compares its complete normalized observation with the leader. A failed observation leaves the draw untouched. [drand HTTP API](https://docs.drand.love/developer/API-v1/drand-http-api/) · [GenLayer equivalence](https://docs.genlayer.com/developers/intelligent-contracts/equivalence-principle)

The contract's trust model uses GenLayer consensus and agreement across both relays. The proof runner also verifies the BLS signature independently against Quicknet's pinned public key. Auditors agree on a public contract address and population commitment before the pulse and check finality before accepting a draw. The population curator is responsible for completeness and for making committed records and witnesses available. Each identical population root, size, and round yields the same permutation prefix across deployments and batch sizes. [Quicknet parameters](https://docs.drand.love/blog/2023/10/16/quicknet-is-live/)

## Deterministic replay

The permutation uses sparse Fisher–Yates. A map stores only entries moved by earlier draws, so contract storage grows with the sample rather than the population. The population limit is one billion indexes, and the sample limit is 1,024. Rejection sampling removes modulo bias at each rank. An independent runner uses a dense shuffle for the demo and compares the entire sample.

| Value | Bytes hashed with SHA-256 |
| --- | --- |
| Seed | `BeaconBag/seed/v1\0` + round (`u64`) + population size (`u32`) + root + randomness |
| Draw word | `BeaconBag/pick/v1\0` + seed + rank (`u32`) + rejection attempt (`u32`) |
| Population leaf | `0x00` + index (`u32`) + 32-byte record digest |
| Parent | `0x01` + left hash + right hash |
| Padding leaf | `0x02` + padding index (`u32`) |

All integers are big-endian. The ordered population is padded to the next power of two. The witness lists sibling hashes from the leaf upward, with the recorded index determining left and right at each level.

## Checks

```sh
python -m pip install -r requirements-dev.txt
genvm-lint download --version v0.2.16
genvm-lint check contracts/beacon_bag.py
python -m pytest tests/direct -q
```
