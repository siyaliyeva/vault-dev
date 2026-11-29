import * as anchor from "@coral-xyz/anchor";
import { PublicKey, Keypair, Connection } from "@solana/web3.js";
import { getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import * as fs from "fs";
import * as path from "path";

async function main() {
  const keyPath = process.env.HOME + "/.config/solana/id.json";
  const admin = Keypair.fromSecretKey(
    Uint8Array.from(JSON.parse(fs.readFileSync(keyPath, "utf8")))
  );
  const cfg = JSON.parse(
    fs.readFileSync(path.join(__dirname, "..", "app", "src", "vault-config.json"), "utf8")
  );
  const idl = JSON.parse(
    fs.readFileSync(path.join(__dirname, "..", "target", "idl", "simple_vault.json"), "utf8")
  );

  const connection = new Connection("https://api.devnet.solana.com", "confirmed");
  const provider = new anchor.AnchorProvider(connection, new anchor.Wallet(admin), {
    commitment: "confirmed",
  });
  const program: any = new anchor.Program(idl as anchor.Idl, provider);

  const tokenMint = new PublicKey(cfg.tokenMint);
  const pda = (seeds: Buffer[]) =>
    PublicKey.findProgramAddressSync(seeds, program.programId)[0];

  const vaultState = pda([Buffer.from("vault"), tokenMint.toBuffer()]);
  const vaultTokenAccount = pda([Buffer.from("vault_tokens"), tokenMint.toBuffer()]);
  const shareMint = pda([Buffer.from("share_mint"), tokenMint.toBuffer()]);
  const userCard = pda([
    Buffer.from("user_card"),
    vaultState.toBuffer(),
    admin.publicKey.toBuffer(),
  ]);

  console.log("Программа:", program.programId.toBase58());
  console.log("Vault:", vaultState.toBase58());
  console.log("Карточка:", userCard.toBase58());

  const userToken = await getOrCreateAssociatedTokenAccount(
    connection, admin, tokenMint, admin.publicKey
  );
  const userShare = await getOrCreateAssociatedTokenAccount(
    connection, admin, shareMint, admin.publicKey
  );
  await mintTo(connection, admin, tokenMint, userToken.address, admin, 100_000_000);
  console.log("Выпущено 100 тестовых токенов");

  if (!(await connection.getAccountInfo(userCard))) {
    const sig = await program.methods
      .createUserCard()
      .accounts({ vaultState, userCard, user: admin.publicKey } as any)
      .rpc();
    console.log("create_user_card:", sig);
  } else {
    console.log("Карточка уже есть");
  }

  const depositSig = await program.methods
    .deposit(new anchor.BN(10_000_000))
    .accounts({
      vaultState,
      userCard,
      vaultTokenAccount,
      shareMint,
      userTokenAccount: userToken.address,
      userShareAccount: userShare.address,
      user: admin.publicKey,
    } as any)
    .rpc();

  console.log("deposit:", depositSig);
  console.log("Ссылка: https://explorer.solana.com/tx/" + depositSig + "?cluster=devnet");
  console.log("Карточка: https://explorer.solana.com/address/" + userCard.toBase58() + "?cluster=devnet");
}

main().catch(console.error);
