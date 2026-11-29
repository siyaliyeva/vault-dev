import { Raydium, TickUtils, TxVersion } from "@raydium-io/raydium-sdk-v2";
import { PublicKey } from "@solana/web3.js";
import BN from "bn.js";
import Decimal from "decimal.js";
import * as fs from "fs";
import * as path from "path";
import { devnetConnection, loadAdmin } from "./devnet";

async function main() {
  const connection = await devnetConnection();
  const owner = loadAdmin();
  const cfg = JSON.parse(
    fs.readFileSync(path.join(__dirname, "..", "devnet-pool.json"), "utf8")
  );

  const raydium = await Raydium.load({
    connection,
    owner,
    cluster: "devnet",
    disableFeatureCheck: true,
    disableLoadToken: true,
    blockhashCommitment: "finalized",
  } as any);

  const { poolInfo, poolKeys } = await raydium.clmm.getPoolInfoFromRpc(cfg.poolId);
  const price = poolInfo.price;
  const low = price * 0.9;
  const high = price * 1.1;
  console.log("Текущая цена пула:", price);
  console.log("Диапазон цен:", low, "-", high);

  const tickAt = (p: number) =>
    TickUtils.getPriceAndTick({
      poolInfo,
      price: new Decimal(p),
      baseIn: true,
    }).tick;

  const baseAmount = new BN(100).mul(new BN(10).pow(new BN(poolInfo.mintA.decimals)));
  const otherMax = new BN(1000).mul(new BN(10).pow(new BN(poolInfo.mintB.decimals)));

  const lp: any = await raydium.clmm.openPositionFromBase({
    poolInfo,
    poolKeys,
    tickLower: tickAt(low),
    tickUpper: tickAt(high),
    base: "MintA",
    baseAmount,
    otherAmountMax: otherMax,
    ownerInfo: { useSOLBalance: false },
    nft2022: true,
    txVersion: TxVersion.V0,
  } as any);

  const res = await lp.execute({ sendAndConfirm: true });
  console.log("Позиция (NFT):", lp.extInfo.nftMint.toBase58());
  console.log("Аккаунт позиции:", lp.extInfo.personalPosition.toBase58());
  console.log("Tx: https://explorer.solana.com/tx/" + res.txId + "?cluster=devnet");
}

main().catch(console.error);