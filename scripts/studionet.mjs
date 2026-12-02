import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { abi, createAccount, createClient } from "genlayer-js";
import { studionet } from "genlayer-js/chains";
import { keccak256 } from "viem";
import { chain, drawDense, genesis, population, sha, verifiedPulse } from "./audit.mjs";

const verify = process.argv.includes("--verify");
const resume = process.argv.includes("--resume");
const path = verify ? "proofs/studionet.json" : "proofs/work/proof.json";
const endpoint = "https://studio.genlayer.com/api";
const client = createClient({ chain: studionet });
const code = await readFile("contracts/beacon_bag.py");
const sourceSha = sha(code).toString("hex");
const size = 97;
const quota = 12;
const records = population(size);
const steps = [{ label: "commit-population" }, { label: "acquire-and-draw", count: 5 }, { label: "continue-draw", count: 7 }];

async function rpc(method, params = []) {
  const response = await fetch(endpoint, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(22_000),
  });
  assert(response.ok, `RPC HTTP ${response.status}`);
  const result = await response.json();
  assert(!result.error, result.error?.message);
  return result.result;
}

async function read(operation) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (attempt === 3 || !/429|50[0234]|internal|timeout|fetch failed|temporarily|abort|timed out/i.test(String(error))) throw error;
      await sleep(3000 * (attempt + 1));
    }
  }
}

async function finalized(hash) {
  for (let attempt = 0; attempt < 95; attempt++) {
    const receipt = await read(() => rpc("eth_getTransactionByHash", [hash]));
    const status = receipt?.status_name ?? receipt?.status;
    if (status === "FINALIZED") return receipt;
    assert.notEqual(status, "CANCELED");
    await sleep(5000);
  }
  throw new Error(`Finalization timed out for ${hash}`);
}

function canonical(value) {
  if (typeof value === "bigint") return Number(value);
  if (Array.isArray(value)) return value.map(canonical);
  if (value instanceof Map) return canonical(Object.fromEntries(value));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}

const prior = verify || resume ? JSON.parse(await readFile(path, "utf8")) : null;
const revision = prior?.revision ?? process.env.BEACON_BAG_REVISION;
assert.match(revision, /^[a-f0-9]{40}$/);
if (!verify) assert.equal(process.env.BEACON_BAG_REVISION, revision);
const journal = prior ?? { network: "studionet", revision, source_sha256: sourceSha, transactions: [] };
assert.equal(journal.network, "studionet");
assert.equal(journal.source_sha256, sourceSha);
assert.equal(await read(() => rpc("eth_chainId")), "0xf22f", "StudioNet only");
if (!verify) assert.equal(BigInt(await read(() => rpc("eth_gasPrice"))), 0n);
if (verify) assert.deepEqual(journal.transactions.map(entry => entry.label), steps.map(step => step.label));
const save = () => writeFile(path, JSON.stringify(journal, null, 2) + "\n");
if (!prior) {
  await read(() => verifiedPulse(1));
  await mkdir("proofs/work", { recursive: true });
  await writeFile(path, JSON.stringify(journal, null, 2) + "\n", { flag: "wx" });
}
const view = (functionName, args = []) => read(() => client.readContract({ address: journal.contract, functionName, args })).then(canonical);

async function verifyReceipt(step, entry) {
  const receipt = await finalized(entry.hash);
  const recipient = receipt.to_address ?? receipt.recipient;
  assert.equal(receipt.hash ?? receipt.tx_id, entry.hash);
  assert.equal((receipt.from_address ?? receipt.sender).toLowerCase(), entry.sender.toLowerCase());
  const leader = receipt.consensus_data.leader_receipt[0];
  const votes = Object.values(receipt.consensus_data.votes);
  const agree = votes.filter(vote => vote === "agree").length;
  assert.equal(receipt.result_name ?? receipt.result, "MAJORITY_AGREE");
  assert(agree > votes.length / 2);
  assert(["SUCCESS", "FINISHED_WITH_RETURN"].includes(leader.execution_result));
  const checked = { status: "FINALIZED", execution: leader.execution_result, agree, votes: votes.length };
  if (!step.count) {
    if (journal.contract) assert.equal(journal.contract.toLowerCase(), recipient.toLowerCase());
    journal.contract = recipient;
    assert.deepEqual(Buffer.from(receipt.data.contract_code, "base64"), code);
    assert.equal(await read(() => client.getContractCode(recipient)), code.toString("utf8"));
  } else {
    assert.equal(recipient.toLowerCase(), journal.contract.toLowerCase());
    const result = Buffer.from(leader.result, "base64");
    assert.equal(result[0], 0);
    checked.record = canonical(abi.calldata.decode(result.subarray(1)));
    assert.equal(checked.record.indexes.length, step.count);
  }
  if (verify) {
    for (const [key, value] of Object.entries(checked)) assert.deepEqual(entry[key], value);
  } else {
    Object.assign(entry, checked);
    await save();
  }
  console.log("Finalized", entry.label, entry.hash, `${agree}/${votes.length}`);
}

async function send(step, entry) {
  if (step.count && step.label === "acquire-and-draw") {
    const state = await view("state");
    const delay = (state.published_at + 10) * 1000 - Date.now();
    if (delay > 0) {
      assert(delay < 240_000, "StudioNet clock exceeds the expected publication horizon");
      console.log("Waiting for Quicknet round", state.round);
      await sleep(delay);
    }
    await read(() => verifiedPulse(state.round));
  }
  const account = createAccount();
  entry.sender = account.address;
  const balance = () => read(() => rpc("eth_getBalance", [account.address, "latest"])).then(BigInt);
  const minimum = 1_000_000_000_000_000_000n;
  await read(async () => {
    if (await balance() < minimum) await rpc("sim_fundAccount", [account.address, 1e18]);
  });
  assert(await balance() >= minimum);
  const sender = createClient({ chain: studionet, account: {
    ...account,
    async signTransaction(tx) {
      assert.equal(tx.chainId, studionet.id);
      assert(BigInt(tx.value ?? 0) <= 250_000_000_000_000_000n);
      const signed = await account.signTransaction(tx);
      entry.evm_hash = keccak256(signed);
      await save();
      return signed;
    },
  } });
  const budget = step.label === "acquire-and-draw" ? { executionBudgetPerRound: 125_000_000_000_000_000n } : {};
  const quote = await read(() => sender.estimateTransactionFees({
    leaderTimeunitsAllocation: 100n, validatorTimeunitsAllocation: 200n, rotations: [0], ...budget,
  }));
  assert(quote.feeValue <= 250_000_000_000_000_000n);
  entry.test_fee_deposit_wei = quote.feeValue.toString();
  await save();
  const options = { fees: { distribution: quote.distribution, feeValue: quote.feeValue }, consensusMaxRotations: 0 };
  entry.hash = step.count
    ? await sender.writeContract({ ...options, address: journal.contract, functionName: "draw", args: [BigInt(step.count)], value: 0n })
    : await sender.deployContract({ ...options, code, args: [BigInt(size), records.root, BigInt(quota)] });
  assert.match(entry.hash, /^0x[\da-f]{64}$/i);
  await save();
  console.log("Submitted", entry.label, entry.hash);
}

for (const step of steps) {
  let entry = journal.transactions.find(item => item.label === step.label);
  if (entry?.evm_hash && !entry.hash) {
    const receipt = await read(() => rpc("eth_getTransactionReceipt", [entry.evm_hash]));
    assert.equal(receipt?.status, "0x1", `Inspect the previously signed transaction ${entry.evm_hash}`);
    entry.hash = entry.evm_hash;
    await save();
  }
  if (!entry?.hash) {
    assert(!verify, "Proof is missing a transaction");
    if (!entry) {
      entry = { label: step.label };
      journal.transactions.push(entry);
    }
    await send(step, entry);
  }
  await verifyReceipt(step, entry);
  if (!step.count && !verify && !journal.commit_observation) {
    const state = await view("state");
    const observed = Math.floor(Date.now() / 1000);
    assert.equal(state.drawn, 0);
    assert.equal(state.seed, "");
    assert.equal(state.population_root, records.root);
    journal.commit_observation = { state, finalized_seen_at_utc: observed, observed_before_round: observed < state.published_at };
    await save();
  }
}

const state = await view("state");
assert.equal(state.population_size, size);
assert.equal(state.population_root, records.root);
assert.equal(state.sample_size, quota);
assert.equal(state.chain, chain);
assert.equal(state.published_at, genesis + (state.round - 1) * 3);
assert(state.published_at - state.committed_at >= 180 && state.published_at - state.committed_at <= 182);
const commitment = journal.commit_observation.state;
for (const field of ["population_size", "population_root", "sample_size", "round", "chain", "published_at", "committed_at"]) {
  assert.equal(commitment[field], state[field]);
}
assert.equal(commitment.drawn, 0);
assert.equal(commitment.seed, "");
assert.equal(journal.commit_observation.observed_before_round,
  journal.commit_observation.finalized_seen_at_utc < state.published_at);
const pulse = await read(() => verifiedPulse(state.round));
assert.equal(state.randomness, pulse.randomness);
assert.equal(state.signature, pulse.signature);
const { seed, drawn } = drawDense(state, pulse.randomness);
assert.equal(state.seed, seed);
assert.equal(new Set(drawn).size, quota);
assert.equal(state.drawn, quota);
assert.deepEqual(await view("sample", [0n, 64n]), drawn);
let start = 0;
for (const entry of journal.transactions.slice(1)) {
  const { record } = entry;
  assert.equal(record.start, start);
  assert.equal(record.round, state.round);
  assert.equal(record.seed, seed);
  assert.equal(record.next_rank, start + record.indexes.length);
  assert.deepEqual(record.indexes, drawn.slice(start, record.next_rank));
  start = record.next_rank;
}
const witnesses = [];
for (let rank = 0; rank < quota; rank++) {
  const index = drawn[rank];
  const witness = records.witness(index);
  assert.equal(await view("verify_pick", [BigInt(rank), witness.digest, witness.siblings]), true);
  witnesses.push({ rank, index, ...witness });
}
const { digest, siblings } = witnesses[0];
assert.equal(await view("verify_pick", [0n, sha("altered record").toString("hex"), siblings]), false);
assert.equal(await view("verify_pick", [0n, digest, ["0".repeat(64), ...siblings.slice(1)]]), false);
const readback = { state, indexes: drawn, witnesses, invalid_witnesses_rejected: 2, bls_verified: true };
if (verify) assert.deepEqual(journal.readback, readback);
else {
  journal.readback = readback;
  await save();
}
console.log("Verified Quicknet BLS signature and sample", state.round, drawn);
