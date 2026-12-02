# BeaconBag

**Draw verifiable audit samples from a population committed before the randomness is published.**

[![GenVM checks](https://github.com/ehsanisildur-ux/beacon-bag/actions/workflows/checks.yml/badge.svg)](https://github.com/ehsanisildur-ux/beacon-bag/actions/workflows/checks.yml)
[Contract](contracts/beacon_bag.py) · [Direct tests](tests/direct) · [Submission](SUBMISSION.md)

[StudioNet contract](https://explorer-studio.genlayer.com/address/0x58DbAA22aE2AAdF5cdF217d854015d53E9eb1611) · [Proof journal](proofs/studionet.json) · [Hosted verification](https://github.com/ehsanisildur-ux/beacon-bag/actions/runs/46959563513)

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

The contract's trust model uses GenLayer consensus and agreement across both relays. The proof runner also verifies the BLS signature independently against Quicknet's pinned public key. Auditors agree on a public contract address and verify that the population commitment finalizes before the pulse. The population curator is responsible for completeness and for making committed records and witnesses available. Each identical population root, size, and round yields the same permutation prefix across deployments and batch sizes. [Quicknet parameters](https://docs.drand.love/blog/2023/10/16/quicknet-is-live/)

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

## StudioNet proof

The hosted runner observed the 97-record commitment finalized 143 seconds before the scheduled pulse. Using Quicknet round `34479606`, two callers drew `[65, 7, 28, 3, 94, 10, 31, 43, 45, 23, 90, 0]`. Replay verified the BLS signature and all 12 membership witnesses. The contract rejected a changed record digest and a changed Merkle path.

| Transaction | Result | Agree votes |
| --- | --- | ---: |
| [Commit population](https://explorer-studio.genlayer.com/tx/0x7086d446f157da092a1cb54da77d19cc3b5faf42819fc0ba6df237d9df5802b0) | Deployment finalized | 3/5 |
| [Acquire pulse and draw](https://explorer-studio.genlayer.com/tx/0xcee793af54122a714a3058c48c7ae4422a1e27e6a031c20a9538230e80c7095c) | Five indexes drawn | 3/5 |
| [Continue draw](https://explorer-studio.genlayer.com/tx/0x867470ad13f808f7c5fa000d5b329f69347e5bdeed8d24a42f1a1289da0112d1) | Seven more indexes drawn | 4/5 |

```sh
npm ci
npm run verify
```

## Checks

```sh
python -m pip install -r requirements-dev.txt
genvm-lint download --version v0.2.16
genvm-lint check contracts/beacon_bag.py
python -m pytest tests/direct -q
```
