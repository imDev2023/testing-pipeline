//! Kamino's states in the tests, each made by editing the cloned accounts klend's deployed bytes
//! then run on (docs/spec/lending-pool.md, "When Kamino can't pay"), and withdraw mode's measure
//! of a market against them.

use lending_amm::kamino::{lending_market_offsets, offsets};

use super::{Env, Market};

/// A state of Kamino the market must react to, one per row of "When Kamino can't pay".
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum KaminoState {
    Normal,
    /// Borrowers have taken all but this much of the reserve's liquidity.
    LittleFreeLiquidity(u64),
    /// The reserve's withdrawal cap has nothing left in the current interval.
    CapUsedUp,
    BlockCtokenUsage,
    ReserveEmergencyMode,
    MarketEmergencyMode,
    /// A write-off reached the reserve's whole supply, so klend set its version to `u64::MAX`.
    Deprecated,
    /// The reserve no longer carries a reserve's discriminator, as after a layout change.
    FailsLayoutCheck,
}

fn u64_at(data: &[u8], at: usize) -> u64 {
    u64::from_le_bytes(data[at..at + 8].try_into().unwrap())
}

fn u128_at(data: &[u8], at: usize) -> u128 {
    u128::from_le_bytes(data[at..at + 16].try_into().unwrap())
}

impl Env {
    /// Puts the reserve a market lends to into `state`.
    pub fn set_kamino_state(&mut self, market: &Market, state: KaminoState) {
        let reserve = self.reserve_of(market);
        match state {
            KaminoState::Normal => {}
            KaminoState::LittleFreeLiquidity(free) => self.set_free_liquidity(market, free),
            KaminoState::CapUsedUp => {
                // A day-long interval that started now, with its whole capacity withdrawn.
                let now = self.clock().unix_timestamp as u64;
                let mut fields = Vec::new();
                fields.extend_from_slice(&1_000_000i64.to_le_bytes());
                fields.extend_from_slice(&1_000_000i64.to_le_bytes());
                fields.extend_from_slice(&now.to_le_bytes());
                fields.extend_from_slice(&86_400u64.to_le_bytes());
                self.patch(&reserve, offsets::WITHDRAWAL_CAP, &fields);
            }
            KaminoState::BlockCtokenUsage => {
                self.patch(&reserve, offsets::BLOCK_CTOKEN_USAGE, &[1])
            }
            KaminoState::ReserveEmergencyMode => {
                self.patch(&reserve, offsets::EMERGENCY_MODE, &[1])
            }
            KaminoState::MarketEmergencyMode => {
                let lending_market = self.kamino.address("lending-market");
                self.patch(
                    &lending_market,
                    lending_market_offsets::EMERGENCY_MODE,
                    &[1],
                );
            }
            KaminoState::Deprecated => {
                self.patch(&reserve, offsets::VERSION, &u64::MAX.to_le_bytes())
            }
            KaminoState::FailsLayoutCheck => self.patch(&reserve, 0, &[0u8; 8]),
        }
    }

    /// Sets the freely available liquidity of the reserve a market lends to, as borrowers
    /// borrowing it or repaying it would: what leaves `total_available_amount` joins
    /// `borrowed_amount_sf` and back, so the reserve's total supply, and with it the rate, stays
    /// as it was, and the tokens leave the reserve's liquidity supply or come back to it.
    pub fn set_free_liquidity(&mut self, market: &Market, free: u64) {
        let reserve = self.reserve_of(market);
        let data = self.data(&reserve);
        let available = u64_at(&data, offsets::TOTAL_AVAILABLE_AMOUNT);
        let borrowed = u128_at(&data, offsets::BORROWED_AMOUNT_SF);
        // Queued withdrawal tickets would hold some of it back; the dumps have none.
        assert_eq!(u64_at(&data, offsets::QUEUED_COLLATERAL_AMOUNT), 0);
        let borrowed = if free <= available {
            borrowed + (((available - free) as u128) << 60)
        } else {
            borrowed
                .checked_sub(((free - available) as u128) << 60)
                .expect("borrowers can repay only what they owe")
        };
        self.patch(
            &reserve,
            offsets::TOTAL_AVAILABLE_AMOUNT,
            &free.to_le_bytes(),
        );
        self.patch(
            &reserve,
            offsets::BORROWED_AMOUNT_SF,
            &borrowed.to_le_bytes(),
        );
        // The liquidity itself leaves the reserve's liquidity supply for the borrowers, or comes
        // back, as klend's borrow and repay move it, lamports and all for WSOL.
        let lent = self.lent_entry_of(market);
        let vault_address = self.kamino.address(&format!(
            "liquidity-supply-{}",
            super::kamino::lent_name(lent)
        ));
        let mut vault = self.svm.get_account(&vault_address).unwrap();
        let held = (u64_at(&vault.data, 64) + free)
            .checked_sub(available)
            .expect("the supply holds what is available");
        vault.data[64..72].copy_from_slice(&held.to_le_bytes());
        if lending_amm::config::LENT_MINTS[lent].mint == lending_amm::config::WSOL {
            vault.lamports = (vault.lamports + free) - available;
        }
        self.svm.set_account(vault_address, vault).unwrap();
        assert_eq!(self.free_liquidity(market), free);
    }

    /// The freely available liquidity of the reserve a market lends to, as the program reads it.
    pub fn free_liquidity(&self, market: &Market) -> u64 {
        self.program_reserve(market).freely_available()
    }

    /// Withdraw mode's measure of a market, `X = max(V, T)`: the larger of its lent value `V` and
    /// its target lent value `T`, what it would lend with the buffer at its target, from the
    /// market state and the reserve as they are.
    pub fn exposure(&self, market: &Market) -> u64 {
        let state = self.market_state(&market.market_state);
        let value = self
            .program_reserve(market)
            .lent_value(state.ctokens)
            .unwrap();
        let total = state.reserves[market.lent_index] + value;
        value.max(total - lending_amm::buffer::target(total))
    }
}

/// How much of a reserve's supply a write-off forgives.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Loss {
    /// This much, in base units of the lent mint.
    Part(u64),
    /// All of it: after borrowers have taken all the free liquidity, a debt of exactly the
    /// reserve's total supply, so the write-off reaches its whole supply and klend deprecates the
    /// reserve.
    Everything,
}

impl Env {
    /// Kamino's lending market owner writes off `loss` of the reserve a market lends to, with
    /// klend's real `socialize_loss`, as after a liquidation that left bad debt: a borrower owes
    /// that much with no collateral, the debt taken from the reserve's free liquidity where its
    /// borrowed amount is short of it (which leaves the rate as it was), in an obligation written
    /// for it; then one transaction runs klend's `refresh_reserve`, `refresh_obligation` and
    /// `socialize_loss`, signed by the owner, which lowers the reserve's total supply by the debt
    /// forgiven.
    ///
    /// The edits beyond the obligation only let the transaction run in a VM without live
    /// oracles or Kamino's keys: the lending market's owner becomes a test key, the reserve's
    /// oracles are made fresh at its saved price as [`Env::refresh_reserve_instruction`] makes
    /// them, and any debt farm is cleared, so klend needs no farm accounts around the
    /// write-off.
    pub fn write_off(
        &mut self,
        market: &Market,
        loss: Loss,
    ) -> litesvm::types::TransactionMetadata {
        use super::kamino::{klend_layout as k, refresh_obligation, socialize_loss};
        use solana_signer::Signer;
        self.load_klend();
        let lent = self.lent_entry_of(market);
        let reserve = self.reserve_of(market);
        let lending_market = self.kamino.address("lending-market");
        let free = self.free_liquidity(market);
        let (debt_sf, amount) = match loss {
            Loss::Part(loss) => {
                let borrowed =
                    (u128_at(&self.data(&reserve), offsets::BORROWED_AMOUNT_SF) >> 60) as u64;
                let needed = loss.saturating_sub(borrowed);
                self.set_free_liquidity(
                    market,
                    free.checked_sub(needed).expect("less than is free"),
                );
                ((loss as u128) << 60, loss)
            }
            Loss::Everything => {
                // Exactly the whole supply, as of a refresh this slot, which accrues nothing:
                // klend deprecates a reserve once a write-off reaches its whole supply, and
                // panics on one beyond it where protocol fees make the supply smaller than what
                // is borrowed.
                self.set_free_liquidity(market, 0);
                let clock = self.clock();
                self.patch(
                    &reserve,
                    k::RESERVE_LAST_UPDATE_SLOT,
                    &clock.slot.to_le_bytes(),
                );
                self.patch(
                    &reserve,
                    k::RESERVE_LAST_UPDATE_TIMESTAMP,
                    &(clock.unix_timestamp as u32).to_le_bytes(),
                );
                (
                    self.program_reserve(market).total_supply_sf().unwrap(),
                    u64::MAX,
                )
            }
        };

        let owner = solana_keypair::Keypair::new();
        self.svm.airdrop(&owner.pubkey(), super::SOL).unwrap();
        self.patch(&lending_market, k::MARKET_OWNER, owner.pubkey().as_ref());
        let refresh = self.refresh_reserve_instruction(market);
        let now = self.clock().unix_timestamp as u64;
        self.patch(&reserve, k::RESERVE_FARM_DEBT, &[0u8; 32]);

        let rate = self.data(&reserve)[k::RESERVE_CUMULATIVE_BORROW_RATE..][..48].to_vec();
        let mut data = vec![0u8; k::OBLIGATION_LEN];
        data[..8].copy_from_slice(&k::OBLIGATION_DISCRIMINATOR);
        data[k::OBLIGATION_LENDING_MARKET..][..32].copy_from_slice(lending_market.as_ref());
        data[k::OBLIGATION_OWNER..][..32].copy_from_slice(owner.pubkey().as_ref());
        data[k::OBLIGATION_BORROW_RESERVE..][..32].copy_from_slice(reserve.as_ref());
        data[k::OBLIGATION_BORROW_RATE..][..48].copy_from_slice(&rate);
        data[k::OBLIGATION_BORROWED_AT..][..8].copy_from_slice(&now.to_le_bytes());
        data[k::OBLIGATION_BORROWED_SF..][..16].copy_from_slice(&debt_sf.to_le_bytes());
        data[k::OBLIGATION_HAS_DEBT] = 1;
        let obligation = pipeline_client::Pubkey::new_unique();
        let lamports = self.svm.minimum_balance_for_rent_exemption(data.len());
        self.svm
            .set_account(
                obligation,
                solana_account::Account {
                    lamports,
                    data,
                    owner: super::kamino::klend(),
                    executable: false,
                    rent_epoch: 0,
                },
            )
            .unwrap();

        let instructions = [
            refresh,
            refresh_obligation(&self.kamino, lent, &obligation),
            socialize_loss(&self.kamino, lent, &owner.pubkey(), &obligation, amount),
        ];
        self.send_meta(&instructions, &[&owner])
            .unwrap_or_else(|e| panic!("klend's socialize_loss: {e}"))
    }
}

impl Env {
    /// klend's `refresh_reserve` for the reserve a market lends to, as a keeper puts it before
    /// `rebalance` in the same transaction when the reserve's stored rate is stale, so the
    /// redeem is planned at a rate refreshed this slot (docs/spec/lending-pool.md, "The rule").
    /// A keeper passes the reserve's oracle accounts, and so does this, but the VM has no live
    /// oracle, so first the oracles the reserve's config names are made to quote its saved
    /// price as of this second, which passes klend's age, twap and heuristic checks and leaves
    /// the price as it was to within 10^-8:
    ///
    /// - Both mainnet reserves are priced by Scope alone, so a Scope prices account is written
    ///   at the address their config names, each entry of their price and twap chains at the
    ///   saved price (the first entry, the rest at 1).
    /// - Both devnet reserves are priced by Pyth alone, so a Pyth price update is written at the
    ///   address their config names, its price and EMA price (klend's twap) both the saved one.
    ///
    /// klend reads them at every refresh: 1.28.1 and later (mainnet runs 1.29.0 since slot
    /// 487,055,247) always do, and 1.28.0 (devnet's) does at the lending market's refresh trigger of 0, which both
    /// dumps hold and this keeps, so no test leans on 1.28.0's skip of the oracle for a price
    /// saved recently enough, and the devnet build's tests refresh as they must once devnet runs
    /// 1.28.1 (#345).
    pub fn refresh_reserve_instruction(&mut self, market: &Market) -> pipeline_client::Instruction {
        use super::kamino::{klend_layout as k, Oracles};
        let reserve = self.reserve_of(market);
        let lending_market = self.kamino.address("lending-market");
        if super::kamino::cluster() == "devnet" {
            // A field of klend 1.28.0's only: 1.28.1 and later (mainnet's) keep the byte reserved.
            self.patch(&lending_market, k::MARKET_PRICE_REFRESH_TRIGGER_PCT, &[0]);
        }
        let data = self.data(&reserve);
        let oracles = Oracles::of_reserve(&data);
        assert!(
            oracles.switchboard_price.is_none() && oracles.switchboard_twap.is_none(),
            "the harness writes Scope and Pyth prices only, not Switchboard's: {oracles:?}"
        );
        // value / 10^8, as Scope's and Pyth's own prices of these mints carry 8 decimals,
        // rounded up from the saved price: klend rounds value / 10^8 down to 60 fractional bits,
        // so the first refresh raises the saved price by under 10^-8 and every later one finds
        // the value it wrote and saves that same price again, rather than creeping down.
        let value = u64::try_from(
            (u128_at(&data, k::RESERVE_MARKET_PRICE_SF) * 10u128.pow(ORACLE_DECIMALS))
                .div_ceil(1 << 60),
        )
        .expect("a saved price under i64::MAX / 10^8");
        if let Some(scope_prices) = oracles.scope_prices {
            self.write_scope_prices(&scope_prices, &data, value);
        }
        if let Some(pyth) = oracles.pyth {
            self.write_pyth_price(&pyth, value);
        }
        super::kamino::refresh_reserve(&self.kamino, self.lent_entry_of(market), &oracles)
    }

    /// Writes `value / 10^8` as of this second into each entry of the price and twap chains a
    /// reserve's config (`reserve`, its data) names in the Scope prices account at
    /// `scope_prices`, created if the VM has none.
    fn write_scope_prices(
        &mut self,
        scope_prices: &pipeline_client::Pubkey,
        reserve: &[u8],
        value: u64,
    ) {
        use super::kamino::klend_layout as k;
        let clock = self.clock();
        let now = clock.unix_timestamp as u64;
        let mut account = self.svm.get_account(scope_prices).unwrap_or_else(|| {
            let mut data = vec![0u8; k::SCOPE_PRICES_LEN];
            data[..8].copy_from_slice(&k::SCOPE_PRICES_DISCRIMINATOR);
            solana_account::Account {
                lamports: self.svm.minimum_balance_for_rent_exemption(data.len()),
                data,
                owner: k::SCOPE_PROGRAM.parse().unwrap(),
                executable: false,
                rent_epoch: 0,
            }
        });
        let chain = |at: usize| -> Vec<u16> {
            reserve[at..at + 8]
                .chunks(2)
                .map(|id| u16::from_le_bytes([id[0], id[1]]))
                .take_while(|&id| id != u16::MAX)
                .collect()
        };
        let (price_chain, twap_chain) = (
            chain(k::TOKEN_INFO_SCOPE_PRICE_CHAIN),
            chain(k::TOKEN_INFO_SCOPE_TWAP_CHAIN),
        );
        // Each entry is written once, as the first of its chain or a factor of 1, so the
        // chains must not share one.
        assert!(
            price_chain.iter().all(|id| !twap_chain.contains(id)),
            "the price chain {price_chain:?} and twap chain {twap_chain:?} share an entry"
        );
        for chain in [price_chain, twap_chain] {
            for (position, id) in chain.into_iter().enumerate() {
                let (value, exp) = if position == 0 {
                    (value, u64::from(ORACLE_DECIMALS))
                } else {
                    (1, 0)
                };
                let entry = k::SCOPE_PRICES_ENTRIES + usize::from(id) * k::SCOPE_DATED_PRICE_LEN;
                let dated = &mut account.data[entry..entry + 32];
                dated[..8].copy_from_slice(&value.to_le_bytes());
                dated[8..16].copy_from_slice(&exp.to_le_bytes());
                dated[16..24].copy_from_slice(&clock.slot.to_le_bytes());
                dated[24..32].copy_from_slice(&now.to_le_bytes());
            }
        }
        self.svm.set_account(*scope_prices, account).unwrap();
    }

    /// Writes a fully verified Pyth price update at `pyth`, `value / 10^8` with no confidence
    /// interval, its EMA price the same, published this second and posted this slot.
    fn write_pyth_price(&mut self, pyth: &pipeline_client::Pubkey, value: u64) {
        use super::kamino::klend_layout as k;
        let clock = self.clock();
        let price = i64::try_from(value).expect("a price under i64::MAX / 10^8");
        let exponent = -i32::try_from(ORACLE_DECIMALS).unwrap();
        let mut data = vec![0u8; k::PYTH_PRICE_UPDATE_LEN];
        data[..8].copy_from_slice(&k::PYTH_PRICE_UPDATE_DISCRIMINATOR);
        data[k::PYTH_VERIFICATION_LEVEL] = k::PYTH_VERIFIED_FULLY;
        let mut put = |at: usize, bytes: &[u8]| data[at..at + bytes.len()].copy_from_slice(bytes);
        put(k::PYTH_PRICE, &price.to_le_bytes());
        put(k::PYTH_EXPONENT, &exponent.to_le_bytes());
        put(k::PYTH_PUBLISH_TIME, &clock.unix_timestamp.to_le_bytes());
        put(
            k::PYTH_PREVIOUS_PUBLISH_TIME,
            &(clock.unix_timestamp - 1).to_le_bytes(),
        );
        put(k::PYTH_EMA_PRICE, &price.to_le_bytes());
        put(k::PYTH_POSTED_SLOT, &clock.slot.to_le_bytes());
        let account = solana_account::Account {
            lamports: self.svm.minimum_balance_for_rent_exemption(data.len()),
            data,
            owner: k::PYTH_RECEIVER.parse().unwrap(),
            executable: false,
            rent_epoch: 0,
        };
        self.svm.set_account(*pyth, account).unwrap();
    }
}

/// The decimals of the prices the harness writes into the oracles, as Scope's and Pyth's own
/// prices of these mints carry.
const ORACLE_DECIMALS: u32 = 8;
