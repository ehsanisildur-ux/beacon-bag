# BeaconBag

**Category** · Intelligent Contracts

BeaconBag provides auditable, without-replacement sampling for a precommitted population. An auditor can verify that a particular record belongs to a drawn slot using a Merkle witness and the contract's published sample. The first caller after the scheduled pulse starts the draw, and other callers can extend it in bounded batches.

The contract chooses a future drand Quicknet round when the population is committed. The leader and every validator independently retrieve it through two public relays, verify the round and signature-derived randomness, and compare the exact agreed pulse. That external value fixes the seed and changes every sampled index. The replay tool separately verifies the pulse's BLS signature against Quicknet's public key.

A sparse Fisher–Yates shuffle gives each remaining index an equal chance, with rejection sampling to avoid modulo bias. The persistent map and index list grow with the sample. The tests cover early calls, relay disagreement, changed pulses, multi-batch draws, and forged membership witnesses.
