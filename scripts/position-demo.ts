import { ASSOCIATED_TOKEN_PROGRAM_ID } from "@solana/spl-token";
import * as anchor from "@coral-xyz/anchor";
import { Connection, Keypair, PublicKey, SystemProgram, SYSVAR_RENT_PUBKEY } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, getOrCreateAssociatedTokenAccount, getAccount, mintTo, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import * as fs from "fs";
import * as path from "path";

const POOL_ID = new PublicKey("7FDj9LyP7utHrTAucrgiY9TQK7Lg7TLP8VdDk59Pp91U");
const CLMM_PROGRAM_ID = new PublicKey("CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK");
const MEMO_PROGRAM_ID = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const CONFIG_PATH = path.join(__dirname, "..", "app", "src", "vault-config.json");

function loadHelper(name: string): any {
  const p = path.join(__dirname, name);
  return fs.existsSync(p) ? require(p) : {};
}

function getTickArrayPda(poolId: PublicKey, startIndex: number): PublicKey {
  const buf = Buffer.alloc(4);
  buf.writeInt32BE(startIndex, 0);
  return PublicKey.findProgramAddressSync(
    [Buffer.from("tick_array"), poolId.toBuffer(), buf],
    CLMM_PROGRAM_ID
  )[0];
}

function getTickArrayStart(tick: number, tickSpacing: number): number {
  const step = tickSpacing * 60;
  return Math.floor(tick / step) * step;
}

function alignTick(tick: number, tickSpacing: number): number {
  return Math.floor(tick / tickSpacing) * tickSpacing;
}

async function getTokenBalanceSafe(conn: Connection, ata: PublicKey): Promise<bigint> {
  try {
    return (await getAccount(conn, ata)).amount;
  } catch {
    return BigInt(0);
  }
}

async function main() {
  const helpers = loadHelper("helpers.ts");
  const admin: Keypair = helpers.loadAdmin
    ? helpers.loadAdmin()
    : Keypair.fromSecretKey(
        Uint8Array.from(
          JSON.parse(
            fs.readFileSync(
              process.env.ANCHOR_WALLET || `${process.env.HOME}/.config/solana/id.json`,
              "utf8"
            )
          )
        )
      );
  const connection: Connection = helpers.devnetConnection
    ? await helpers.devnetConnection()
    : new Connection("https://api.devnet.solana.com", "confirmed");

  const provider = new anchor.AnchorProvider(connection, new anchor.Wallet(admin), {
    commitment: "confirmed",
  });
  anchor.setProvider(provider);

  const idl = JSON.parse(
    fs.readFileSync(path.join(__dirname, "..", "target", "idl", "simple_vault.json"), "utf8")
  );
  const program = new anchor.Program(idl, provider);

  const cfg = fs.existsSync(CONFIG_PATH) ? JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8")) : {};
  const poolAccInfo = await connection.getAccountInfo(POOL_ID);
  if (!poolAccInfo) throw new Error("Pool not found on devnet");

  const data = poolAccInfo.data;
  const poolMint0 = new PublicKey(data.subarray(73, 105));
  const poolMint1 = new PublicKey(data.subarray(105, 137));
  const tokenVault0 = new PublicKey(data.subarray(137, 169));
  const tokenVault1 = new PublicKey(data.subarray(169, 201));

  const token0Mint = cfg.tokenMint ? new PublicKey(cfg.tokenMint) : poolMint0;
  const token1Mint = token0Mint.equals(poolMint0) ? poolMint1 : poolMint0;

  const [vaultState] = PublicKey.findProgramAddressSync(
    [Buffer.from("vault"), token0Mint.toBuffer()],
    program.programId
  );

  const tickSpacing = data.readUInt16LE(235);
  const currentTick = data.readInt32LE(269);

  const vault0Acc = await getOrCreateAssociatedTokenAccount(connection, admin, token0Mint, vaultState, true);
  const vault1Acc = await getOrCreateAssociatedTokenAccount(connection, admin, token1Mint, vaultState, true);
  const [vault0Pda] = PublicKey.findProgramAddressSync([Buffer.from("vault_tokens"), token0Mint.toBuffer()], program.programId);
  const [vault1Pda] = PublicKey.findProgramAddressSync([Buffer.from("vault_tokens"), token1Mint.toBuffer()], program.programId);
  const vault0Ata = (await connection.getAccountInfo(vault0Pda)) ? vault0Pda : vault0Acc.address;
  const vault1Ata = new PublicKey("AJqazhjDNtUSTR3bJx8zPveTb9J7GNT4uZHr9mXXzmEh");

  const vaultBAddr = new PublicKey("AJqazhjDNtUSTR3bJx8zPveTb9J7GNT4uZHr9mXXzmEh");
  const vaultBInfo = await connection.getAccountInfo(vaultBAddr);
  if (!vaultBInfo || vaultBInfo.data.length === 0) {
    const kpB = Keypair.generate();
    const { SystemProgram: SP, Transaction: Tx } = await import("@solana/web3.js");
    const { ACCOUNT_SIZE, getMinimumBalanceForRentExemptAccount, createInitializeAccountInstruction } = await import("@solana/spl-token");
    // Если vaultBAddr — PDA, создать его может только программа; если обычный токен-аккаунт — проверим ниже
  }
  const vaultBAccInfo = await connection.getAccountInfo(vaultBAddr);
  if (vaultBAccInfo && !vaultBAccInfo.owner.equals(TOKEN_PROGRAM_ID)) {
    console.log("vaultBAddr owner:", vaultBAccInfo.owner.toBase58(), "len:", vaultBAccInfo.data.length);
  }


  const adminAta0 = await getOrCreateAssociatedTokenAccount(connection, admin, token0Mint, admin.publicKey);
  const adminAta1 = await getOrCreateAssociatedTokenAccount(connection, admin, token1Mint, admin.publicKey);
  for (const [mint, adminAta, vAta, bal] of [
    [token0Mint, adminAta0.address, vault0Ata, vault0Acc.amount],
    [token1Mint, adminAta1.address, vault1Ata, vault1Acc.amount],
  ] as const) {
    if (bal < 500000n) {
      try {
        await mintTo(connection, admin, mint, vAta, admin, 1000000);
      } catch {
        const aBal = Number((await getAccount(connection, adminAta)).amount);
        if (aBal > 0) {
          const { transfer } = await import("@solana/spl-token");
          await transfer(connection, admin, adminAta, vAta, admin, Math.min(aBal, 1000000));
        }
      }
    }
  }

  const before0 = await getTokenBalanceSafe(connection, vault0Ata);
  const before1 = await getTokenBalanceSafe(connection, vault1Ata);
  console.log("До открытия — vault0:", before0.toString(), "vault1:", before1.toString(), "tick:", currentTick);

  const deltaTicks = alignTick(500, tickSpacing);
  const tickLower = alignTick(currentTick - deltaTicks, tickSpacing);
  const tickUpper = alignTick(currentTick + deltaTicks, tickSpacing);

  const positionNftMint = Keypair.generate();
  const positionNftAta = getAssociatedTokenAddressSync(
    positionNftMint.publicKey,
    vaultState,
    true,
    TOKEN_2022_PROGRAM_ID
  );
  const [personalPosition] = PublicKey.findProgramAddressSync(
    [Buffer.from("position"), positionNftMint.publicKey.toBuffer()],
    CLMM_PROGRAM_ID
  );

  const tickArrayLower = getTickArrayPda(POOL_ID, getTickArrayStart(tickLower, tickSpacing));
  const tickArrayUpper = getTickArrayPda(POOL_ID, getTickArrayStart(tickUpper, tickSpacing));


  const openSig = await (program as any).methods
    .openPosition(
      tickLower,
      tickUpper,
      getTickArrayStart(tickLower, tickSpacing),
      getTickArrayStart(tickUpper, tickSpacing),
      new anchor.BN(before0 > BigInt(0) ? (before0 / BigInt(2)).toString() : "100000"),
      new anchor.BN(before1 > BigInt(0) ? (before1 / BigInt(2)).toString() : "100000"),
      true
    )
    .accounts({
      admin: admin.publicKey,
      vaultState,
      vaultTokenAccount: vault0Ata,
      vaultTokenAccountB: vault1Ata,
      poolState: POOL_ID,
      positionNftMint: positionNftMint.publicKey,
      positionNftAccount: positionNftAta,
      personalPosition,
      tickArrayLower,
      tickArrayUpper,
      tokenVault0,
      tokenVault1,
      vault0Mint: token0Mint,
      vault1Mint: token1Mint,
      clmmProgram: CLMM_PROGRAM_ID,
      rent: SYSVAR_RENT_PUBKEY,
      systemProgram: SystemProgram.programId,
      tokenProgram: TOKEN_PROGRAM_ID,
      associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      tokenProgram2022: TOKEN_2022_PROGRAM_ID,
    })
    .signers([admin, positionNftMint])
    .rpc();
  console.log("1. open_position tx:", openSig, "range:", [tickLower, tickUpper]);

  const afterOpen0 = await getTokenBalanceSafe(connection, vault0Ata);
  const afterOpen1 = await getTokenBalanceSafe(connection, vault1Ata);

  const collectSig = await (program as any).methods
    .collectFees()
    .accounts({
      admin: admin.publicKey,
      vaultState,
      vaultTokenAccount: vault0Ata,
      vaultTokenAccountB: vault1Ata,
      poolState: POOL_ID,
      positionNftMint: positionNftMint.publicKey,
      positionNftAccount: positionNftAta,
      personalPosition,
      tokenVault0,
      tokenVault1,
      tickArrayLower,
      tickArrayUpper,
      vault0Mint: token0Mint,
      vault1Mint: token1Mint,
      clmmProgram: CLMM_PROGRAM_ID,
      tokenProgram: TOKEN_PROGRAM_ID,
      tokenProgram2022: TOKEN_2022_PROGRAM_ID,
      memoProgram: MEMO_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    })
    .signers([admin])
    .rpc();
  console.log("2. collect_fees tx:", collectSig);

  const collected0 = (await getTokenBalanceSafe(connection, vault0Ata)) - afterOpen0;
  const collected1 = (await getTokenBalanceSafe(connection, vault1Ata)) - afterOpen1;
  console.log("Комиссии — token0:", collected0.toString(), "token1:", collected1.toString());

  const closeSig = await (program as any).methods
    .closePosition()
    .accounts({
      admin: admin.publicKey,
      vaultState,
      vaultTokenAccount: vault0Ata,
      vaultTokenAccountB: vault1Ata,
      poolState: POOL_ID,
      positionNftMint: positionNftMint.publicKey,
      positionNftAccount: positionNftAta,
      personalPosition,
      tokenVault0,
      tokenVault1,
      tickArrayLower,
      tickArrayUpper,
      vault0Mint: token0Mint,
      vault1Mint: token1Mint,
      clmmProgram: CLMM_PROGRAM_ID,
      tokenProgram: TOKEN_PROGRAM_ID,
      tokenProgram2022: TOKEN_2022_PROGRAM_ID,
      memoProgram: MEMO_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    })
    .signers([admin])
    .rpc();
  console.log("3. close_position tx:", closeSig);

  const final0 = await getTokenBalanceSafe(connection, vault0Ata);
  const final1 = await getTokenBalanceSafe(connection, vault1Ata);
  console.log("Итого в vault — token0:", final0.toString(), "token1:", final1.toString());
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
