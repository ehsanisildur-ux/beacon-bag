# BeaconBag

**Category** · Intelligent Contracts

BeaconBag provides auditable, without-replacement sampling for a precommitted population. An auditor can verify that a particular record belongs to a drawn slot using a Merkle witness and the contract's published sample. The first caller after the scheduled pulse starts the draw, and other callers can extend it in bounded batches.

The contract chooses a future drand Quicknet round when the population is committed. The leader and every validator independently retrieve it through two public relays, verify the round and signature-derived randomness, and compare the exact agreed pulse. That external value fixes the seed and changes every sampled index. The replay tool separately verifies the pulse's BLS signature against Quicknet's public key.

A sparse Fisher–Yates shuffle gives each remaining index an equal chance, with rejection sampling to avoid modulo bias. The persistent map and index list grow with the sample. The tests cover early calls, relay disagreement, changed pulses, multi-batch draws, and forged membership witnesses.

StudioNet finalized a 97-record commitment before Quicknet round `34479606`. Two transactions drew 12 distinct indexes. The proof replay verified all 12 record witnesses and confirmed that the contract rejected a changed record digest and a changed Merkle path.

- [Repository](https://github.com/ehsanisildur-ux/beacon-bag) · [GenVM checks](https://github.com/ehsanisildur-ux/beacon-bag/actions/runs/46958242169)
- [StudioNet contract](https://explorer-studio.genlayer.com/address/0x58DbAA22aE2AAdF5cdF217d854015d53E9eb1611) · [Deployment](https://explorer-studio.genlayer.com/tx/0x7086d446f157da092a1cb54da77d19cc3b5faf42819fc0ba6df237d9df5802b0) · [First draw](https://explorer-studio.genlayer.com/tx/0xcee793af54122a714a3058c48c7ae4422a1e27e6a031c20a9538230e80c7095c) · [Second draw](https://explorer-studio.genlayer.com/tx/0x867470ad13f808f7c5fa000d5b329f69347e5bdeed8d24a42f1a1289da0112d1)
- [Proof journal](https://github.com/ehsanisildur-ux/beacon-bag/blob/main/proofs/studionet.json) · [Hosted verification](https://github.com/ehsanisildur-ux/beacon-bag/actions/runs/46959563513)
