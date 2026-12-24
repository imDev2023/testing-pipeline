//! Transfer-hook accounts for every trade (`docs/spec/pipescope-canary.md`, "How a run
//! works"), resolved as `pipeline-check` 0.5 resolves them, with its resolver: one list per
//! mint for every transfer of it a swap makes (`pipeline_client::hooks::swap_transfers_with_refund`),
//! as the hosted API builds it. The input mint's (the trade into the vault, the strategy's
//! refund of what it doesn't keep and Pipeline's fee when taken in the input) is passed as
//! the router's `input_hook_accounts`; the output mint's (the payout, and Pipeline's fee when
//! taken in the output) after the strategy's own accounts, since the router passes one list
//! for every transfer of a mint. An account a hook's list reads, or names, that the copy
//! lacks is read from the source like any other, within a byte budget for the whole run, as
//! `pipeline-check` copies a market's hook accounts within one (`CANARY-77`); hooks that
//! cannot be resolved get no accounts, so the swap fails and says why.

use litesvm::LiteSVM;
use pipeline_check::hooks;
use pipeline_client::hooks::{swap_transfers_with_refund, HookTransfer, InputRefund, SwapAmounts};
use pipeline_client::{self as client, AccountMeta, FeeSide, Pubkey};
use pipeline_strategy_interface::fees;

use crate::config::{HOOK_ACCOUNT_MAX_BYTES, MIB, SNAPSHOT_DATA_MAX_BYTES};
use crate::market::{LeftOutBy, MintFacts, Session};
use crate::trade::Quote;

/// A trade's transfer-hook accounts.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct HookAccounts {
    /// For every transfer of the input mint: the trader's to the vault, the strategy's
    /// refund and Pipeline's fee when it is taken in the input.
    pub input: Vec<AccountMeta>,
    /// For every transfer of the output mint: the strategy's payout to the trader and
    /// Pipeline's fee when it is taken in the output.
    pub output: Vec<AccountMeta>,
}

/// A token account's owner, if the account holds one.
pub fn token_owner(svm: &LiteSVM, account: &Pubkey) -> Option<Pubkey> {
    const OWNER: std::ops::Range<usize> = 32..64;
    svm.get_account(account).and_then(|a| {
        a.data
            .get(OWNER)
            .map(|b| Pubkey::new_from_array(b.try_into().expect("32 bytes")))
    })
}

impl Session<'_> {
    /// The hook accounts for `transfers` of `mint`'s, merged, when it has a hook, resolved by
    /// `pipeline-check`'s resolver (at most [`hooks::MAX_HOOK_FETCHES`] accounts read), which
    /// asks for each account its list reads: one the copy lacks is loaded from the source
    /// first, so entries that read an earlier account's data see it. Every account the
    /// transfer is then given is loaded too, so the hook runs on what it names. Both loads
    /// stay within the run's byte budget for hooks ([`HOOK_ACCOUNT_MAX_BYTES`], `CANARY-77`):
    /// an account left out reads as absent, the transfer is still given its address, and the
    /// run's notes name it.
    pub(crate) fn transfer_hook_accounts(
        &mut self,
        svm: &mut LiteSVM,
        mint: usize,
        transfers: &[HookTransfer],
    ) -> Vec<AccountMeta> {
        let Some(program) = self.market.mints[mint].transfer_hook_program() else {
            return vec![];
        };
        let mut left_out = vec![];
        let resolved = hooks::resolve_all(&program, transfers, |key| {
            left_out.extend(self.load_hook_accounts(svm, &[*key]));
            Ok(svm.get_account(key).map(|a| a.data))
        });
        if let Ok(metas) = &resolved {
            let keys: Vec<Pubkey> = metas.iter().map(|m| m.pubkey).collect();
            left_out.extend(self.load_hook_accounts(svm, &keys));
        }
        for (key, len, by) in left_out {
            // A source that cannot tell a size without the data stops reading past the budget,
            // and gives no size.
            let holds = if len == usize::MAX {
                "more than".to_string()
            } else {
                format!("{len} bytes, more than")
            };
            let limit = match by {
                LeftOutBy::HookBudget => format!(
                    "is left of the {} MiB a run loads for transfer hooks",
                    HOOK_ACCOUNT_MAX_BYTES / MIB
                ),
                LeftOutBy::Snapshot => format!(
                    "the run can still read of the {} MiB of account data one snapshot carries",
                    SNAPSHOT_DATA_MAX_BYTES / MIB
                ),
            };
            let note = format!(
                "the transfer hook {program} of mint {} names {key}, which holds {holds} \
                 {limit}; it was not loaded",
                self.market.mint(mint),
            );
            if !self.notes.contains(&note) {
                self.notes.push(note);
            }
        }
        match resolved {
            Ok(metas) => metas,
            Err(error) => {
                // The hook program itself, so the swap fails in the hook and says why.
                self.load(svm, &[program]);
                let note = format!(
                    "the transfer hook {program} of mint {} could not be resolved: {error}",
                    self.market.mint(mint)
                );
                if !self.notes.contains(&note) {
                    self.notes.push(note);
                }
                vec![]
            }
        }
    }

    /// The hook accounts of a trade by `trader` sending `amount_in` of `input` for `output`,
    /// for every transfer the swap makes, with the amounts `quote` gives (hooks may derive
    /// accounts from them). Without a quote the payout is taken as 0 and Pipeline's fee as
    /// the fee on all of the input (or 1 in the output), as `pipeline-check` takes them.
    pub fn hook_accounts(
        &mut self,
        svm: &mut LiteSVM,
        trader: &Pubkey,
        input: usize,
        output: usize,
        amount_in: u64,
        quote: Option<&Quote>,
    ) -> HookAccounts {
        let market = &self.market;
        if market.mints[input].transfer_hook_program().is_none()
            && market.mints[output].transfer_hook_program().is_none()
        {
            return HookAccounts::default();
        }
        let side = FeeSide::of(&market.record, &market.mint(output));
        let accounts = client::SwapAccounts {
            trader: *trader,
            strategy_program: market.strategy(),
            market_state: market.record.market_state,
            trader_input: market.ata(trader, input),
            trader_output: market.ata(trader, output),
            input_vault: market.vault(input),
            input_mint: market.mint(input),
            output_mint: market.mint(output),
            input_token_program: market.token_program(input),
            output_token_program: market.token_program(output),
            integrator_fee_account: None,
            strategy_accounts: vec![],
            input_hook_accounts: vec![],
        };
        let amounts = match quote {
            Some(quote) => SwapAmounts {
                amount_in,
                strategy_amount_out: quote.strategy_amount_out,
                pipeline_fee: quote.pipeline_fee,
                integrator_fee: 0,
                integrator_side: FeeSide::Input,
            },
            None => SwapAmounts {
                amount_in,
                strategy_amount_out: 0,
                pipeline_fee: match side {
                    FeeSide::Input => fees::pipeline_fee(amount_in),
                    FeeSide::Output => 1,
                },
                integrator_fee: 0,
                integrator_side: FeeSide::Input,
            },
        };
        let refund = quote.map(|quote| InputRefund {
            authority: token_owner(svm, &accounts.input_vault).unwrap_or_default(),
            amount: quote.refund,
        });
        let output_vault = market.vault(output);
        let transfers = swap_transfers_with_refund(
            &accounts,
            side,
            output_vault,
            token_owner(svm, &output_vault).unwrap_or_default(),
            amounts,
            refund,
        );
        HookAccounts {
            input: self.transfer_hook_accounts(svm, input, &transfers.input),
            output: self.transfer_hook_accounts(svm, output, &transfers.output),
        }
    }
}

/// What a strategy that keeps `kept` of an exact-in trade of `amount_in` of `input` sends
/// back to the trader (`pipeline_client::hooks::InputRefund::amount`): what reached its
/// vault, after the input's transfer fee, less what it keeps. The refund's own transfer fee
/// comes off afterwards, so on a mint with a transfer fee this is more than what the trader
/// gets back, `amount_in - net_sent`, and a hook is called with this amount.
pub fn refund_sent(input: &MintFacts, epoch: u64, amount_in: u64, kept: u64) -> u64 {
    (amount_in - input.transfer_fee_on(epoch, amount_in)).saturating_sub(kept)
}
