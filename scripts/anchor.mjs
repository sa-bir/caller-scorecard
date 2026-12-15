// Anchors the scored dataset on Solana: writes its hash into an SPL Memo transaction, so anyone can check
// that the published calls were not edited after the fact.
//
// What is hashed: SHA-256 of JSON.stringify(calls) (UTF-8), `calls` being the array in
// public/data/scorecard.json. The page recomputes it in the browser and compares it with the memo text.
//
// Usage:
//   SOLANA_RPC_URL=<devnet rpc> ANCHOR_KEYPAIR=<path to keypair json> node scripts/anchor.mjs
//       sends the memo and writes public/data/anchor.json (keep the keypair file outside the repo)
//   node scripts/anchor.mjs --verify
//       reads the transaction named in anchor.json back from the chain and compares its memo with the dataset
import { readFileSync, writeFileSync } from 'node:fs';
import { Connection, Keypair, PublicKey, Transaction, TransactionInstruction, sendAndConfirmTransaction } from '@solana/web3.js';
import { hashCalls } from './dataset.mjs';

const MEMO = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
const anchorUrl = new URL('../public/data/anchor.json', import.meta.url);
const card = JSON.parse(readFileSync(new URL('../public/data/scorecard.json', import.meta.url), 'utf8'));
const sha = hashCalls(card.calls);
if (sha !== card.datasetSha256) throw new Error(`scorecard.json says ${card.datasetSha256} but its calls hash to ${sha}: rebuild before anchoring`);

/** The memo text of a confirmed transaction, read back from the chain. */
async function memoOf(connection, signature) {
  // A transaction confirmed through one RPC node can take a few seconds to be readable from another: retry.
  let tx = null;
  for (let attempt = 0; attempt < 10 && !tx; attempt++) {
    if (attempt) await new Promise((done) => setTimeout(done, 2000));
    tx = await connection.getParsedTransaction(signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 });
  }
  if (!tx) throw new Error(`transaction ${signature} not found`);
  const ix = tx.transaction.message.instructions.find((i) => i.programId.equals(MEMO));
  return typeof ix?.parsed === 'string' ? ix.parsed : null;
}

if (process.argv.includes('--verify')) {
  const a = JSON.parse(readFileSync(anchorUrl, 'utf8'));
  const rpc = process.env.SOLANA_RPC_URL ?? (a.cluster === 'mainnet-beta' ? 'https://api.mainnet-beta.solana.com' : 'https://api.devnet.solana.com');
  const memo = await memoOf(new Connection(rpc, 'confirmed'), a.signature);
  const onChain = memo === a.memo;
  const current = memo?.endsWith(`sha256=${sha}`) ?? false;
  console.log(JSON.stringify({ signature: a.signature, memoOnChain: memo, sameAsAnchorJson: onChain, datasetSha256: sha, anchorsThisDataset: current }, null, 1));
  process.exit(onChain && current ? 0 : 1);
}

const rpc = process.env.SOLANA_RPC_URL ?? 'https://api.devnet.solana.com';
const cluster = /mainnet/.test(rpc) ? 'mainnet-beta' : 'devnet';
if (!process.env.ANCHOR_KEYPAIR) throw new Error('ANCHOR_KEYPAIR=<path to a keypair json, kept outside the repo> is required');
const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(process.env.ANCHOR_KEYPAIR, 'utf8'))));

const memo = `callerscorecard:v1 calls=${card.calls.length} from=${card.window.from.slice(0, 10)} to=${card.window.to.slice(0, 10)} sha256=${sha}`;
const tx = new Transaction().add(new TransactionInstruction({ programId: MEMO, keys: [{ pubkey: payer.publicKey, isSigner: true, isWritable: false }], data: Buffer.from(memo, 'utf8') }));
const connection = new Connection(rpc, 'confirmed');
const signature = await sendAndConfirmTransaction(connection, tx, [payer]);
// Read it back before publishing the link: the memo on chain must be the text just sent.
const back = await memoOf(connection, signature);
if (back !== memo) throw new Error(`memo read back from ${signature} differs: ${back}`);
const out = {
  datasetSha256: sha,
  memo,
  signer: payer.publicKey.toBase58(),
  signature,
  cluster,
  explorerUrl: `https://explorer.solana.com/tx/${signature}${cluster === 'mainnet-beta' ? '' : `?cluster=${cluster}`}`,
  anchoredAt: new Date().toISOString(),
};
writeFileSync(anchorUrl, JSON.stringify(out, null, 1));
console.log(out.explorerUrl);
