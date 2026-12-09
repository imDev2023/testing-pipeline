// The buy wall AMM's own endpoint (#363): `POST /v1/buy-wall/staking/prepare`, a staker's claim or
// unstake paid into another account of the token it owns than its associated token account
// (./buyWallPayout; docs/spec/pool4-for-solana.md, In Aviary; POOL4-67; R2-02 of #326).
import { TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { address, type Address } from "@solana/kit";
import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { BUY_WALL_AMM_PROGRAM_ADDRESS } from "buy-wall-amm-scripts/client/programs/buyWallAmm.ts";
import { PreparedStakingPayout, PrepareStakingPayout } from "../contract";
import type { AppEnv } from "../index";
import { limitTrades } from "../rateLimits";
import { prepareActionResponse, unprocessable } from "../trading/actionRoutes";
import { COMMITMENT } from "../trading/quote";
import { addressOf, bodyOf } from "../trading/routes";
import { payInto, payoutPlan, SPL_TOKEN_ACCOUNT_SIZE } from "./buyWallPayout";

/**
 * `POST /v1/buy-wall/staking/prepare` (contract `PrepareStakingPayout`): the market's `claim` or
 * `unstake` from the strategy's metadata, as `POST /v1/actions/prepare` builds and simulates it, paying
 * the account `payoutPlan` picks from the wallet's own accounts of the token, read from the chain.
 */
export function buyWallPayoutRoutes(app: Hono<AppEnv>) {
  app.post("/v1/buy-wall/staking/prepare", limitTrades, async (c) => {
    const request = await bodyOf(c, PrepareStakingPayout);
    for (const [name, value] of [["market", request.market], ["trader", request.trader], ["new_account", request.new_account]] as const) addressOf(value, name);
    if (request.new_account === request.trader) throw new HTTPException(400, { message: "new_account is a fresh address for a new token account, not the wallet." });
    const newAccount = address(request.new_account);
    return prepareActionResponse(
      c,
      { market: request.market, action: request.action, args: request.args, inputs: {}, trader: request.trader },
      {
        strategyIs: BUY_WALL_AMM_PROGRAM_ADDRESS,
        answer: PreparedStakingPayout,
        rewrite: async ({ rpc, market, trader, action, instruction }) => {
          const token = market.mints[0];
          if (!token || token.tokenProgram !== TOKEN_PROGRAM_ADDRESS)
            throw unprocessable("This market's token is a Token-2022 token, whose associated token accounts can never belong to another wallet: claim and unstake with the strategy's own forms, which pay yours.");
          const [listed, rent] = await Promise.all([
            rpc.getTokenAccountsByOwner(trader, { mint: token.address }, { encoding: "jsonParsed", commitment: COMMITMENT }).send(),
            rpc.getMinimumBalanceForRentExemption(SPL_TOKEN_ACCOUNT_SIZE, { commitment: COMMITMENT }).send(),
          ]);
          const owned = (listed.value as unknown as ParsedTokenAccount[]).map(({ pubkey, account }) => ({ account: pubkey, amount: BigInt(account.data.parsed.info.tokenAmount.amount), frozen: account.data.parsed.info.state === "frozen", delegated: Boolean(account.data.parsed.info.delegate) }));
          const plan = payoutPlan({ trader, mint: token.address, owned, newAccount, rent });
          return { instruction: payInto(instruction, action, plan.account), before: plan.before, answer: { payout: { account: plan.account, created: plan.created } } };
        },
      },
    );
  });
}

type ParsedTokenAccount = { pubkey: Address; account: { data: { parsed: { info: { tokenAmount: { amount: string }; state: string; delegate?: string } } } } };
