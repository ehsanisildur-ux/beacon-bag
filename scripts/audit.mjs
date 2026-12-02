import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { bls12_381 } from "@noble/curves/bls12-381";

export const chain = "52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971";
export const genesis = 1692803367;
export const relays = ["https://api.drand.sh", "https://drand.cloudflare.com"];
const publicKey = "83cf0f2896adee7eb8b5f01fcad3912212c437e0073e911fb90022d3e760183c8c4b450b6a0a6c3ac6a5776a2d1064510d1fec758c921cc22b0e17e63aaf4bcb5ed66304de9cf809bd274ca73bab4af5a6e9c76a4bc09e76eae8991ef5ece45a";
const DST = "BLS_SIG_BLS12381G1_XMD:SHA-256_SSWU_RO_NUL_";

export function sha(...parts) {
  const hash = createHash("sha256");
  for (const part of parts) hash.update(part);
  return hash.digest();
}

function u32(value) {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
}

function u64(value) {
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64BE(BigInt(value));
  return bytes;
}

export async function verifiedPulse(round) {
  const candidates = await Promise.all(relays.map(async relay => {
    const response = await fetch(`${relay}/${chain}/public/${round}`, { signal: AbortSignal.timeout(20_000) });
    assert(response.ok, `Quicknet relay HTTP ${response.status}`);
    const { randomness, signature, round: observed } = await response.json();
    assert.equal(observed, round);
    assert.match(signature, /^[a-f0-9]{96}$/);
    assert.equal(randomness, sha(Buffer.from(signature, "hex")).toString("hex"));
    return { randomness, signature };
  }));
  assert.deepEqual(candidates[0], candidates[1]);
  assert(bls12_381.verifyShortSignature(candidates[0].signature, sha(u64(round)), publicKey, { DST }), "Invalid Quicknet BLS signature");
  return candidates[0];
}

export function population(size) {
  const names = Array.from({ length: size }, (_, index) => `audit-item-${String(index).padStart(4, "0")}`);
  const records = names.map(name => sha(name));
  const width = 2 ** Math.ceil(Math.log2(size));
  const levels = [Array.from({ length: width }, (_, index) => index < size
    ? sha(Buffer.of(0), u32(index), records[index]) : sha(Buffer.of(2), u32(index)))];
  while (levels.at(-1).length > 1) {
    const nodes = levels.at(-1);
    levels.push(Array.from({ length: nodes.length / 2 }, (_, index) => sha(Buffer.of(1), nodes[index * 2], nodes[index * 2 + 1])));
  }
  const root = levels.at(-1)[0].toString("hex");
  const witness = index => {
    const name = names[index];
    const digest = records[index].toString("hex");
    const siblings = [];
    for (const level of levels.slice(0, -1)) {
      siblings.push(level[index ^ 1].toString("hex"));
      index = Math.floor(index / 2);
    }
    return { name, digest, siblings };
  };
  return { root, witness };
}

export function drawDense(state, entropy) {
  const seed = sha("BeaconBag/seed/v1\0", u64(state.round), u32(state.population_size),
    Buffer.from(state.population_root, "hex"), Buffer.from(entropy, "hex"));
  const remaining = Array.from({ length: state.population_size }, (_, index) => index);
  const drawn = [];
  for (let rank = 0; rank < state.sample_size; rank++) {
    const width = BigInt(remaining.length);
    const limit = (2n ** 256n / width) * width;
    let value;
    for (let attempt = 0; attempt < 32; attempt++) {
      value = BigInt(`0x${sha("BeaconBag/pick/v1\0", seed, u32(rank), u32(attempt)).toString("hex")}`);
      if (value < limit) break;
    }
    assert(value < limit);
    const index = Number(value % width);
    drawn.push(remaining[index]);
    remaining[index] = remaining.at(-1);
    remaining.pop();
  }
  return { seed: seed.toString("hex"), drawn };
}
