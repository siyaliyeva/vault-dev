import * as anchor from "@coral-xyz/anchor";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import {
  getOrCreateAssociatedTokenAccount,
  mintTo,
  transfer,
} from "@solana/spl-token";
import { Raydium, TickUtils } from "@raydium-io/raydium-sdk-v2";
import BN from "bn.js";
import * as fs from "fs";
import * as path from "path";

const TOKEN_PROGRAM_ID = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const TOKEN_2022_PROGRAM_ID = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const MEMO_PROGRAM_ID = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");

async function resolveTickArrays(
  clmmProgram: PublicKey,
  poolId: PublicKey,
  infoBefore: any,
  poolKeys: any,
  zeroForOne: boolean
) {
  const metas: { pubkey: PublicKey; isSigner: boolean; isWritable: boolean }[] = [];
  const pk: any = poolKeys ?? {};

  const exBitmap = pk.exBitmapAccount ?? pk.bitmapExtension;
  if (exBitmap) {
    metas.push({ pubkey: new PublicKey(exBitmap), isSigner: false, isWritable: false });
  }

  const tickSpacing = Number(infoBefore.tickSpacing ?? pk.config?.tickSpacing ?? 60);
  const currentTick = Number(infoBefore.tickCurrent ?? 0);
  const tickUtilsAny: any = TickUtils;
  const tickCount = Number(tickUtilsAny.TICK_ARRAY_SIZE ?? 60);
  const step = tickSpacing * tickCount;

  const startIndex =
    typeof tickUtilsAny.getTickArrayStartIndexByTick === "function"
      ? Number(tickUtilsAny.getTickArrayStartIndexByTick(currentTick, tickSpacing))
      : Math.floor(currentTick / step) * step;

  const offsets = zeroForOne ? [0, -step, -2 * step] : [0, step, 2 * step];

  for (const off of offsets) {
    const idx = startIndex + off;
    let pubkey: PublicKey | null = null;

    if (typeof tickUtilsAny.getTickArrayAddressByTick === "function") {
      const res = tickUtilsAny.getTickArrayAddressByTick(clmmProgram, poolId, idx, tickSpacing);
      pubkey = res instanceof PublicKey ? res : new PublicKey(res);
    } else {
      const buf = Buffer.alloc(4);
      buf.writeInt32BE(idx, 0);
      pubkey = PublicKey.findProgramAddressSync(
        [Buffer.from("tick_array"), poolId.toBuffer(), buf],
        clmmProgram
      )[0];
    }

    if (pubkey && !metas.some((m) => m.pubkey.equals(pubkey!))) {
      metas.push({ pubkey, isSigner: false, isWritable: true });
    }
  }

  return metas;
}

async function ensureVaultFunds(
  connection: Connection,
  admin: Keypair,
  tokenMintA: PublicKey,
  vaultTokenAccountA: PublicKey,
  neededAmount: number
) {
  const info = await connection.getTokenAccountBalance(vaultTokenAccountA).catch(() => null);
  const currentRaw = BigInt(info?.value?.amount ?? "0");
  console.log("Баланс vaultTokenAccountA (raw):", currentRaw.toString());

  if (currentRaw >= BigInt(neededAmount)) {
    return;
  }

  const topUp = neededAmount * 10;
  try {
    const sig = await mintTo(connection, admin, tokenMintA, vaultTokenAccountA, admin, topUp);
    console.log("Пополнили vaultTokenAccountA через mintTo, tx:", sig);
    return;
  } catch (mintErr: any) {
    console.log("mintTo в vaultTokenAccountA:", mintErr?.message?.split("\n")[0] || mintErr);
  }

  const ataA = await getOrCreateAssociatedTokenAccount(
    connection,
    admin,
    tokenMintA,
    admin.publicKey
  );
  const ataBal = BigInt((await connection.getTokenAccountBalance(ataA.address)).value.amount);

  if (ataBal < BigInt(topUp)) {
    const mintSig = await mintTo(connection, admin, tokenMintA, ataA.address, admin, topUp);
    console.log("Заминтили в ATA админа, tx:", mintSig);
  }

  const trSig = await transfer(
    connection,
    admin,
    ataA.address,
    vaultTokenAccountA,
    admin,
    topUp
  );
  console.log("Перевели в vaultTokenAccountA, tx:", trSig);
}

async function main() {
  const keyPath =
    process.env.ANCHOR_WALLET ?? path.join(process.env.HOME!, ".config", "solana", "id.json");
  const admin = Keypair.fromSecretKey(
    Uint8Array.from(JSON.parse(fs.readFileSync(keyPath, "utf8")))
  );

  const vaultCfg = JSON.parse(
    fs.readFileSync(path.join(__dirname, "..", "app", "src", "vault-config.json"), "utf8")
  );
  const poolCfg = JSON.parse(
    fs.readFileSync(path.join(__dirname, "..", "devnet-pool.json"), "utf8")
  );
  const idl = JSON.parse(
    fs.readFileSync(path.join(__dirname, "..", "target", "idl", "simple_vault.json"), "utf8")
  );

  const connection = new Connection(
    vaultCfg.rpcUrl || "https://api.devnet.solana.com",
    "confirmed"
  );
  const provider = new anchor.AnchorProvider(connection, new anchor.Wallet(admin), {
    commitment: "confirmed",
  });
  const program: any = new anchor.Program(idl as anchor.Idl, provider);

  const tokenMintA = new PublicKey(poolCfg.tokenA);
  const tokenMintB = new PublicKey(poolCfg.tokenB);
  const poolId = new PublicKey(poolCfg.poolId);
  const ammConfig = new PublicKey(poolCfg.ammConfig);
  const clmmProgram = new PublicKey(poolCfg.clmmProgram);

  const pda = (seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, program.programId)[0];
  const vaultState = pda([Buffer.from("vault"), tokenMintA.toBuffer()]);
  const vaultTokenAccountA = pda([Buffer.from("vault_tokens"), tokenMintA.toBuffer()]);
  const vaultTokenAccountB = pda([Buffer.from("vault_tokens_b"), tokenMintA.toBuffer()]);

  const amountInNum = 10_000;
  await ensureVaultFunds(connection, admin, tokenMintA, vaultTokenAccountA, amountInNum);

  const raydium = await Raydium.load({
    owner: admin,
    connection,
    cluster: "devnet",
    disableFeatureCheck: true,
    disableLoadToken: true,
    blockhashCommitment: "finalized",
  } as any);

  const { poolInfo: infoBefore, poolKeys } = await raydium.clmm.getPoolInfoFromRpc(
    poolId.toBase58()
  );
  const priceBefore = Number(infoBefore.price);
  console.log("Pool ID:", poolId.toBase58());
  console.log("Цена пула ДО свапа:", priceBefore);

  const pk: any = poolKeys;
  const observationState = new PublicKey(pk.observationId ?? pk.observationState);
  const poolVaultA = new PublicKey(pk.vault?.A ?? pk.vaultA ?? infoBefore.vault?.A);
  const poolVaultB = new PublicKey(pk.vault?.B ?? pk.vaultB ?? infoBefore.vault?.B);

  const zeroForOne = true;
  const remainingAccounts = await resolveTickArrays(
    clmmProgram,
    poolId,
    infoBefore,
    poolKeys,
    zeroForOne
  );

  const baseAccounts = {
    admin: admin.publicKey,
    vaultState,
    vaultTokenAccount: vaultTokenAccountA,
    vaultTokenAccountB,
    ammConfig,
    poolState: poolId,
    inputVault: poolVaultA,
    outputVault: poolVaultB,
    observationState,
    inputVaultMint: tokenMintA,
    outputVaultMint: tokenMintB,
    clmmProgram,
    tokenProgram: TOKEN_PROGRAM_ID,
    tokenProgram2022: TOKEN_2022_PROGRAM_ID,
    memoProgram: MEMO_PROGRAM_ID,
  };

  const amountIn = new BN(amountInNum);
  const okSig = await program.methods
    .swap(amountIn, new BN(1), zeroForOne)
    .accounts(baseAccounts)
    .remainingAccounts(remainingAccounts)
    .signers([admin])
    .rpc();

  console.log("Успешный свап:", `https://explorer.solana.com/tx/${okSig}?cluster=devnet`);

  const u64Max = new BN("18446744073709551615");
  try {
    await program.methods
      .swap(amountIn, u64Max, zeroForOne)
      .accounts(baseAccounts)
      .remainingAccounts(remainingAccounts)
      .signers([admin])
      .rpc();
    console.log("ВНИМАНИЕ: свап со slippage почему-то прошёл");
  } catch (err: any) {
    console.log(
      "Ожидаемая ошибка slippage:",
      err.logs?.slice(-4).join(" | ") || err.message
    );
  }

  const { poolInfo: infoAfter } = await raydium.clmm.getPoolInfoFromRpc(poolId.toBase58());
  const priceAfter = Number(infoAfter.price);
  console.log("Цена пула ПОСЛЕ свапа:", priceAfter);
  console.log("Изменение цены:", priceAfter - priceBefore);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
