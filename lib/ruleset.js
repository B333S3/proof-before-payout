// The frozen acceptance ruleset, shared by coordinator (creation) and
// verifier (verdict). Its keccak256 is stored on chain at task creation;
// the verifier must present the same hash or verify() reverts.
//
// Canonical result JSON (v3): the exact byte layout the result hash covers.
// Fixed key order, no whitespace, numbers as decimals, hashes lowercase hex.
// Any reviewer can rebuild it from the published artifact + test output and
// recompute the hash. The contract stores the hash; it does not (and cannot)
// prove the tests ran — the binding is evidence, not execution proof.
import { ethers } from 'ethers';

export const RULESET_TEXT =
  'fib(0)=0;fib(1)=1;fib(10)=55;fib(20)=6765;fib(-1) raises ValueError';
export const RULESET_HASH = ethers.keccak256(ethers.toUtf8Bytes(RULESET_TEXT));

export function canonicalResult(taskId, attemptNumber, artifactHash, rulesetHash, results, samples = []) {
  const parts = results.map(
    (r) => `{"id":"${r.id}","pass":${r.pass ? 'true' : 'false'},"error":${r.error ? JSON.stringify(r.error) : 'null'}}`
  );
  const sampleParts = samples.map(
    (x) => `{"n":${x.n},"output":${x.output === null || x.output === undefined ? 'null' : x.output}}`
  );
  return (
    `{"task_id":${taskId},"attempt":${attemptNumber},` +
    `"artifact_hash":"${artifactHash.toLowerCase()}","ruleset_hash":"${rulesetHash.toLowerCase()}",` +
    `"results":[${parts.join(',')}],"samples":[${sampleParts.join(',')}]}`
  );
}

export function resultHash(taskId, attemptNumber, artifactHash, rulesetHash, results, samples = []) {
  return ethers.keccak256(
    ethers.toUtf8Bytes(canonicalResult(taskId, attemptNumber, artifactHash, rulesetHash, results, samples))
  );
}
