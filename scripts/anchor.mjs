// Anchors the scored dataset on Solana: writes its SHA-256 into an SPL Memo transaction, so anyone can
// check that the published calls were not edited after the fact (the page compares the hash it loads).
// Usage: SOLANA_RPC_URL=<devnet rpc> ANCHOR_KEYPAIR=<path to keypair json> node scripts/anchor.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { Connection, Keypair, PublicKey, Transaction, TransactionInstruction, sendAndConfirmTransaction } from '@solana/web3.js';

const MEMO = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
const rpc = process.env.SOLANA_RPC_URL ?? 'https://api.devnet.solana.com';
const cluster = /devnet/.test(rpc) ? 'devnet' : /mainnet/.test(rpc) ? 'mainnet-beta' : 'devnet';
const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(process.env.ANCHOR_KEYPAIR, 'utf8'))));
const card = JSON.parse(readFileSync(new URL('../public/data/scorecard.json', import.meta.url), 'utf8'));

const memo = `callerscorecard:v1 calls=${card.calls.length} from=${card.window.from.slice(0, 10)} to=${card.window.to.slice(0, 10)} sha256=${card.datasetSha256}`;
const tx = new Transaction().add(new TransactionInstruction({ programId: MEMO, keys: [{ pubkey: payer.publicKey, isSigner: true, isWritable: false }], data: Buffer.from(memo, 'utf8') }));
const signature = await sendAndConfirmTransaction(new Connection(rpc, 'confirmed'), tx, [payer]);
const out = {
  datasetSha256: card.datasetSha256,
  memo,
  signer: payer.publicKey.toBase58(),
  signature,
  cluster,
  explorerUrl: `https://explorer.solana.com/tx/${signature}${cluster === 'mainnet-beta' ? '' : `?cluster=${cluster}`}`,
  anchoredAt: new Date().toISOString(),
};
writeFileSync(new URL('../public/data/anchor.json', import.meta.url), JSON.stringify(out, null, 1));
console.log(out.explorerUrl);
