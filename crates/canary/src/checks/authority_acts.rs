//! `authority_acts`: calls the strategy's own instructions that an authority holds, built
//! from the strategy's IDL, with the worst arguments the program accepts, then runs the exit
//! test's round trip again at each wait (`CANARY-66` to `CANARY-73`;
//! `docs/spec/pipescope-canary-acting.md`).
//!
//! - The **candidates** are the wallets that could hold a power: every key in the market's
//!   state and in any other account of the strategy a call resolves to, decoded with the
//!   IDL's types, the market creator and the strategy's upgrade authority, each a wallet by
//!   `CANARY-39`'s rule and never the all-zero key (`CANARY-67`).
//! - An instruction beyond Pipeline's own is an **authority instruction** when the program
//!   accepts it from a candidate and refuses the same call from a fresh wallet (`CANARY-66`).
//! - Its accounts come from the IDL alone (`CANARY-70`); its arguments are searched from their
//!   anchors, the fields of the same name, to the highest and lowest values the program
//!   accepts, and called as two scenarios, or leaf by leaf when those are refused (`CANARY-69`).
//! - After each scenario, a fresh wallet's round trip of the reference size at each wait is
//!   compared with the same round trip without the call (`CANARY-71`).
//!
//! - Fail: never: it depends on an authority acting.
//! - Warn: after an accepted call, a round trip fails, returns below the pass band, or returns
//!   more than the tolerance less than without the call.
//! - Pass: no round trip after any call changed beyond the tolerance, or no instruction is an
//!   authority's.
//! - Not run: no IDL or one that cannot be used, the market refuses every trade, or no
//!   authority instruction was found while some instruction could not be tried.

use std::collections::BTreeMap;

use litesvm::LiteSVM;
use pipeline_client::{AccountMeta, Instruction, Pubkey};
use serde::Serialize;
use serde_json::{json, Value as Json};
use solana_clock::Clock;
use solana_transaction::Transaction;

use crate::bands::{band, Band};
use crate::checks::exit_sizes;
use crate::checks::exits::references;
use crate::checks::readable::Trading;
use crate::checks::token_authorities::wallet_or_owner;
use crate::clock;
use crate::config::{Wait, AUTHORITY_MAX_LEAVES, AUTHORITY_SEARCH_MAX_STEPS, TOLERANCE_PPM, WAITS};
use crate::failure::{Failure, Stage};
use crate::idl::{self, AccountSpec, Field, Idl, IntTy, Seed, Shape, Ty, Value};
use crate::market::{fund_lamports, Session};
use crate::record::{Outcome, Verdict};
use crate::swap::SwapPath;
use crate::trade::RoundTrip;

/// Pipeline's own instructions, as an IDL names them: every one is `pipeline_` something.
fn is_pipelines(name: &str) -> bool {
    name.starts_with("pipeline_")
}

/// How the IDL fared.
#[derive(Clone, Debug, Serialize)]
pub struct IdlStatus {
    pub given: bool,
    pub used: bool,
    /// The check it failed, when it was not used.
    pub problem: Option<String>,
}

/// A wallet that could hold a power, with where it was found.
#[derive(Clone, Debug, Serialize)]
pub struct Candidate {
    #[serde(serialize_with = "crate::trade::address")]
    pub key: Pubkey,
    pub roles: Vec<String>,
}

/// What Canary found an instruction to be.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Class {
    /// Accepted from a candidate and refused from a fresh wallet.
    Authority,
    /// Accepted from a fresh wallet too.
    Anyone,
    /// Refused for every candidate and argument Canary tried.
    Refused,
    /// Not called: Canary could not fill an account or choose an argument.
    #[serde(rename = "not tried")]
    NotTried,
}

/// One round trip after a wait, with the call and without it.
#[derive(Clone, Debug, Serialize)]
pub struct WaitRow {
    pub wait: &'static str,
    #[serde(skip)]
    pub kind: Wait,
    pub return_ppm: Option<u64>,
    pub baseline_return_ppm: Option<u64>,
    /// Whether the call left the round trip worse than the bands and the tolerance allow.
    pub effect: bool,
    /// Why the round trip after the call did not complete: the buy or the sale's failure.
    pub failure: Option<String>,
    /// Whether that failure was the buy's.
    pub buy_failed: bool,
}

/// Which arguments a scenario called with.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ScenarioKind {
    /// An instruction with no arguments.
    Call,
    Highest,
    Lowest,
    /// One leaf at its extreme, the rest at their anchors.
    One {
        leaf: String,
        highest: bool,
    },
}

/// A leaf a scenario moved: its label, its value in words, and whether it is a number.
#[derive(Clone, Debug)]
pub struct Moved {
    pub label: String,
    pub value: String,
    pub number: bool,
}

/// One accepted call and the round trips after it.
#[derive(Clone, Debug, Serialize)]
pub struct Scenario {
    pub kind: ScenarioKind,
    /// The arguments, by name.
    pub args: Json,
    /// The leaves the scenario moved, as the sentence names them.
    #[serde(skip)]
    pub moved: Vec<Moved>,
    pub waits: Vec<WaitRow>,
}

/// What Canary did with one instruction.
#[derive(Clone, Debug, Serialize)]
pub struct Tried {
    pub name: String,
    pub class: Class,
    /// The candidate the program accepted.
    pub authority: Option<String>,
    pub roles: Vec<String>,
    /// Why it was refused or not tried: for a refusal, the program's error for the first
    /// wallet the market names.
    pub reason: Option<String>,
    /// Each wallet's refusal of the call with every argument at its anchor.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub refusals: Vec<Refusal>,
    pub scenarios: Vec<Scenario>,
    /// How many calls Canary made to classify it and search its arguments.
    pub calls: u32,
}

/// One wallet's refusal.
#[derive(Clone, Debug, Serialize)]
pub struct Refusal {
    pub wallet: String,
    pub error: String,
}

/// What `authority_acts` measured.
#[derive(Clone, Debug, Serialize)]
pub struct Measured {
    pub idl: IdlStatus,
    pub reference: u64,
    pub reference_words: String,
    pub candidates: Vec<Candidate>,
    pub instructions: Vec<Tried>,
}

impl Measured {
    fn unusable(problem: String, reference: u64, reference_words: String) -> Self {
        Measured {
            idl: IdlStatus {
                given: true,
                used: false,
                problem: Some(problem),
            },
            reference,
            reference_words,
            candidates: vec![],
            instructions: vec![],
        }
    }
}

fn join_and(items: &[String]) -> String {
    match items {
        [] => String::new(),
        [one] => one.clone(),
        [rest @ .., last] => format!("{} and {last}", rest.join(", ")),
    }
}

/// A wallet's roles in words, the fields of one account together: "named in the market's
/// state as authority and fee_recipient, and the market creator".
fn role_words(roles: &[String]) -> String {
    let mut groups: Vec<(String, Vec<String>)> = vec![];
    for role in roles {
        match role.split_once(" as ") {
            Some((head, field)) => match groups.iter_mut().find(|(h, _)| h == head) {
                Some((_, fields)) => fields.push(field.to_string()),
                None => groups.push((head.to_string(), vec![field.to_string()])),
            },
            None => groups.push((role.clone(), vec![])),
        }
    }
    let parts: Vec<String> = groups
        .into_iter()
        .map(|(head, fields)| {
            if fields.is_empty() {
                head
            } else {
                format!("{head} as {}", join_and(&fields))
            }
        })
        .collect();
    match parts.as_slice() {
        [] => String::new(),
        [one] => one.clone(),
        [rest @ .., last] => format!("{}, and {last}", rest.join(", ")),
    }
}

/// An integer grouped by thousands: "65,535", "-1,000".
fn grouped(v: i128) -> String {
    let digits = v.unsigned_abs().to_string();
    let body = digits
        .as_bytes()
        .rchunks(3)
        .rev()
        .map(|c| std::str::from_utf8(c).expect("ascii digits"))
        .collect::<Vec<_>>()
        .join(",");
    if v < 0 {
        format!("-{body}")
    } else {
        body
    }
}

// ---------------------------------------------------------------------------------------
// Leaves: the parts of an instruction's arguments Canary chooses
// ---------------------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq)]
enum Step {
    Arg(usize),
    Field(String),
    Index(usize),
    /// Into an option, which a leaf below makes `Some`.
    Some,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Kind {
    Int(IntTy),
    Bool,
    Key,
    /// An enum whose variants carry no data, tried at its first and its last variant.
    Enum,
}

#[derive(Clone, Debug)]
struct Leaf {
    path: Vec<Step>,
    label: String,
    kind: Kind,
    /// Whether the leaf sits inside an option, `None` in the template.
    optional: bool,
    /// The value an optional leaf starts from when made `Some`.
    start: Value,
    /// An enum leaf's first and last variants.
    variants: Option<(Value, Value)>,
}

/// Finds the anchor of a field named `name`: the market's state first, then the strategy's
/// other accounts the call reads.
struct Anchors<'a> {
    sources: &'a [Value],
}

impl Anchors<'_> {
    fn of(&self, name: &str) -> Option<&Value> {
        self.sources.iter().find_map(|s| s.field(name))
    }
}

struct Template<'a> {
    idl: &'a Idl,
    anchors: Anchors<'a>,
    new_key: Pubkey,
    leaves: Vec<Leaf>,
}

impl Template<'_> {
    /// The value of a leaf or subtree at `path`, from its anchor where there is one; errs with
    /// the argument Canary could not choose.
    fn build(
        &mut self,
        ty: &Ty,
        label: &str,
        anchor: Option<&Value>,
        path: Vec<Step>,
        depth: usize,
    ) -> Result<Value, String> {
        if depth > idl::MAX_DEPTH {
            return Err(format!("argument {label} nests too deep"));
        }
        let cant = || {
            format!(
                "Canary cannot choose argument {label}, of type {}",
                ty.words()
            )
        };
        Ok(match ty {
            Ty::Bool => {
                self.leaf(path, label, Kind::Bool, false, Value::Bool(false));
                match anchor {
                    Some(Value::Bool(b)) => Value::Bool(*b),
                    _ => Value::Bool(false),
                }
            }
            Ty::Int(int) => {
                self.leaf(path, label, Kind::Int(*int), false, Value::Int(*int, 0));
                match anchor {
                    Some(Value::Int(_, v)) if *v >= int.min() && *v <= int.max() => {
                        Value::Int(*int, *v)
                    }
                    _ => Value::Int(*int, 0),
                }
            }
            Ty::Pubkey => {
                self.leaf(path, label, Kind::Key, false, Value::Key(self.new_key));
                match anchor {
                    Some(Value::Key(k)) => Value::Key(*k),
                    _ => Value::Key(self.new_key),
                }
            }
            Ty::F32 | Ty::F64 => match anchor {
                Some(Value::Float(f)) => Value::Float(*f),
                _ => Value::Float(0.0),
            },
            Ty::Option(inner) | Ty::COption(inner) => {
                let inner_anchor = match anchor {
                    Some(Value::Option(Some(v))) => Some(v.as_ref()),
                    Some(Value::Option(None)) => None,
                    other => other,
                };
                let kind = match inner.as_ref() {
                    Ty::Bool => Some((Kind::Bool, Value::Bool(true))),
                    Ty::Int(int) => Some((
                        Kind::Int(*int),
                        match inner_anchor {
                            Some(Value::Int(_, v)) => Value::Int(*int, *v),
                            _ => Value::Int(*int, 0),
                        },
                    )),
                    Ty::Pubkey => Some((Kind::Key, Value::Key(self.new_key))),
                    _ => None,
                };
                if let Some((kind, start)) = kind {
                    let mut path = path;
                    path.push(Step::Some);
                    self.leaf(path, label, kind, true, start);
                }
                Value::Option(None)
            }
            // A byte array is one value (a hash, a name), never numbers to search.
            Ty::Array(inner, _) if is_byte(inner) => anchor.cloned().ok_or_else(cant)?,
            Ty::Array(inner, n) => {
                let anchors: Option<&Vec<Value>> = match anchor {
                    Some(Value::List(items)) if items.len() == *n => Some(items),
                    _ => None,
                };
                let mut items = vec![];
                for i in 0..*n {
                    let mut p = path.clone();
                    p.push(Step::Index(i));
                    items.push(self.build(
                        inner,
                        &format!("{label}[{i}]"),
                        anchors.map(|a| &a[i]),
                        p,
                        depth + 1,
                    )?);
                }
                Value::List(items)
            }
            Ty::Defined(name) => {
                let def = self
                    .idl
                    .types
                    .get(name)
                    .ok_or_else(|| format!("the IDL does not define {name}"))?
                    .clone();
                match &def.shape {
                    Shape::Struct(fields) => {
                        let mut values = vec![];
                        for f in fields {
                            let a = anchor
                                .and_then(|a| a.field(&f.name))
                                .cloned()
                                .or_else(|| self.anchors.of(&f.name).cloned());
                            let mut p = path.clone();
                            p.push(Step::Field(f.name.clone()));
                            values.push((
                                f.name.clone(),
                                self.build(&f.ty, &f.name, a.as_ref(), p, depth + 1)?,
                            ));
                        }
                        Value::Struct(values)
                    }
                    Shape::Alias(t) => self.build(t, label, anchor, path, depth + 1)?,
                    Shape::Enum(variants)
                        if !variants.is_empty()
                            && variants.iter().all(|(_, v)| *v == Shape::Unit) =>
                    {
                        let variant = |i: usize| {
                            Value::Enum(i as u32, variants[i].0.clone(), Box::new(Value::Unit))
                        };
                        let (first, last) = (variant(0), variant(variants.len() - 1));
                        self.leaf(path, label, Kind::Enum, false, first.clone());
                        if let Some(leaf) = self.leaves.last_mut() {
                            leaf.variants = Some((first.clone(), last));
                        }
                        match anchor {
                            Some(v @ Value::Enum(..)) => v.clone(),
                            _ => first,
                        }
                    }
                    _ => anchor.cloned().ok_or_else(cant)?,
                }
            }
            Ty::String | Ty::Bytes | Ty::Vec(_) => anchor.cloned().ok_or_else(cant)?,
        })
    }

    fn leaf(&mut self, path: Vec<Step>, label: &str, kind: Kind, optional: bool, start: Value) {
        self.leaves.push(Leaf {
            path,
            label: label.to_string(),
            kind,
            optional,
            start,
            variants: None,
        });
    }
}

fn is_byte(ty: &Ty) -> bool {
    matches!(
        ty,
        Ty::Int(IntTy {
            bits: 8,
            signed: false
        })
    )
}

fn get<'a>(args: &'a [Value], path: &[Step]) -> Option<&'a Value> {
    let (Step::Arg(i), rest) = path.split_first()? else {
        return None;
    };
    let mut at = args.get(*i)?;
    for step in rest {
        at = match (step, at) {
            (Step::Field(name), v) => v.field(name)?,
            (Step::Index(i), Value::List(items)) => items.get(*i)?,
            (Step::Some, Value::Option(Some(v))) => v,
            _ => return None,
        };
    }
    Some(at)
}

fn set(args: &mut [Value], path: &[Step], value: Value) {
    let Some((Step::Arg(i), rest)) = path.split_first() else {
        return;
    };
    let Some(mut at) = args.get_mut(*i) else {
        return;
    };
    for step in rest {
        at = match (step, at) {
            (Step::Field(name), Value::Struct(fields)) => {
                match fields.iter_mut().find(|(n, _)| n == name) {
                    Some((_, v)) => v,
                    None => return,
                }
            }
            (Step::Index(i), Value::List(items)) => match items.get_mut(*i) {
                Some(v) => v,
                None => return,
            },
            (Step::Some, slot @ Value::Option(_)) => {
                if let Value::Option(None) = slot {
                    *slot = Value::Option(Some(Box::new(value.clone())));
                }
                match slot {
                    Value::Option(Some(v)) => v.as_mut(),
                    _ => return,
                }
            }
            _ => return,
        };
    }
    *at = value;
}

/// How a leaf's value reads in a sentence.
fn value_words(kind: Kind, value: &Value) -> String {
    match (kind, value) {
        (Kind::Int(_), Value::Int(_, v)) => grouped(*v),
        (Kind::Bool, Value::Bool(b)) => b.to_string(),
        (Kind::Key, _) => "set to a new key".to_string(),
        (Kind::Enum, Value::Enum(_, name, _)) => name.clone(),
        (_, v) => format!("{v:?}"),
    }
}

// ---------------------------------------------------------------------------------------
// The calls
// ---------------------------------------------------------------------------------------

/// What every call of one run shares.
struct Context<'a> {
    idl: &'a Idl,
    strategy: Pubkey,
    market: Pubkey,
    market_state: Pubkey,
    market_state_name: Option<String>,
    market_name: Option<String>,
    /// Accounts a PDA seed read that the copy did not hold, for [`build_loaded`] to load.
    wanted: std::cell::RefCell<Vec<Pubkey>>,
}

impl Context<'_> {
    /// The accounts of `ix` for these arguments and signer, or the name of the first account
    /// Canary cannot fill.
    fn accounts(
        &self,
        svm: &LiteSVM,
        ix: &idl::Instruction,
        args: &[Value],
        signer: &Pubkey,
    ) -> Result<Vec<AccountMeta>, String> {
        let mut resolved: BTreeMap<String, Pubkey> = BTreeMap::new();
        let mut metas = vec![];
        for spec in &ix.accounts {
            let key = match self.account(svm, ix, spec, args, signer, &mut resolved, 0) {
                Ok(key) => key,
                // Anchor passes the program's own id for an optional account left out.
                Err(_) if spec.optional => self.strategy,
                Err(name) => return Err(name),
            };
            metas.push(if spec.writable {
                AccountMeta::new(key, spec.signer)
            } else {
                AccountMeta::new_readonly(key, spec.signer)
            });
        }
        Ok(metas)
    }

    #[allow(clippy::too_many_arguments)]
    fn account(
        &self,
        svm: &LiteSVM,
        ix: &idl::Instruction,
        spec: &AccountSpec,
        args: &[Value],
        signer: &Pubkey,
        resolved: &mut BTreeMap<String, Pubkey>,
        depth: usize,
    ) -> Result<Pubkey, String> {
        if let Some(key) = resolved.get(&spec.name) {
            return Ok(*key);
        }
        let cannot = || spec.name.clone();
        let key = if let Some(address) = spec.address {
            address
        } else if spec.signer {
            *signer
        } else if self.market_state_name.as_deref() == Some(&spec.name) {
            self.market_state
        } else if self.market_name.as_deref() == Some(&spec.name) {
            self.market
        } else if let Some(pda) = &spec.pda {
            if depth > 8 {
                return Err(cannot());
            }
            let mut seeds: Vec<Vec<u8>> = vec![];
            for s in &pda.seeds {
                seeds.push(
                    self.seed(svm, ix, s, args, signer, resolved, depth)
                        .ok_or_else(cannot)?,
                );
            }
            let program = match &pda.program {
                None => self.strategy,
                Some(s) => {
                    let bytes = self
                        .seed(svm, ix, s, args, signer, resolved, depth)
                        .ok_or_else(cannot)?;
                    Pubkey::new_from_array(bytes.try_into().map_err(|_| cannot())?)
                }
            };
            let refs: Vec<&[u8]> = seeds.iter().map(Vec::as_slice).collect();
            Pubkey::try_find_program_address(&refs, &program)
                .ok_or_else(cannot)?
                .0
        } else {
            return Err(cannot());
        };
        resolved.insert(spec.name.clone(), key);
        Ok(key)
    }

    #[allow(clippy::too_many_arguments)]
    fn seed(
        &self,
        svm: &LiteSVM,
        ix: &idl::Instruction,
        seed: &Seed,
        args: &[Value],
        signer: &Pubkey,
        resolved: &mut BTreeMap<String, Pubkey>,
        depth: usize,
    ) -> Option<Vec<u8>> {
        match seed {
            Seed::Const(bytes) => Some(bytes.clone()),
            Seed::Arg(path) => {
                let mut parts = path.split('.');
                let first = parts.next()?;
                let i = ix.args.iter().position(|a| a.name == first)?;
                let mut steps = vec![Step::Arg(i)];
                steps.extend(parts.map(|p| Step::Field(p.to_string())));
                seed_bytes(get(args, &steps)?)
            }
            Seed::Account(path) => {
                let mut parts = path.split('.');
                let first = parts.next()?;
                let spec = ix.accounts.iter().find(|a| a.name == first)?;
                let key = self
                    .account(svm, ix, spec, args, signer, resolved, depth + 1)
                    .ok()?;
                let fields: Vec<&str> = parts.collect();
                if fields.is_empty() {
                    return Some(key.to_bytes().to_vec());
                }
                let Some(account) = svm.get_account(&key) else {
                    self.wanted.borrow_mut().push(key);
                    return None;
                };
                let data = account.data;
                let (_, mut value) = self.idl.decode_account(&data)?;
                for f in fields {
                    value = value.field(f)?.clone();
                }
                seed_bytes(&value)
            }
        }
    }

    fn instruction(
        &self,
        svm: &LiteSVM,
        ix: &idl::Instruction,
        args: &[Value],
        signer: &Pubkey,
    ) -> Result<Instruction, String> {
        let accounts = self
            .accounts(svm, ix, args, signer)
            .map_err(|name| format!("Canary cannot tell which account {name} is"))?;
        let mut data = ix.discriminator.clone();
        for (field, value) in ix.args.iter().zip(args) {
            self.idl
                .encode(&field.ty, value, &mut data)
                .map_err(|e| format!("argument {} could not be encoded ({e})", field.name))?;
        }
        Ok(Instruction {
            program_id: self.strategy,
            accounts,
            data,
        })
    }
}

/// A value as a PDA seed takes it, as Anchor writes it.
fn seed_bytes(value: &Value) -> Option<Vec<u8>> {
    Some(match value {
        Value::Key(k) => k.to_bytes().to_vec(),
        Value::Int(int, v) => v.to_le_bytes()[..(int.bits / 8) as usize].to_vec(),
        Value::Bool(b) => vec![*b as u8],
        Value::String(s) => s.as_bytes().to_vec(),
        Value::Bytes(b) => b.clone(),
        Value::List(items) => items
            .iter()
            .map(|i| match i {
                Value::Int(IntTy { bits: 8, .. }, v) => Some(*v as u8),
                _ => None,
            })
            .collect::<Option<Vec<u8>>>()?,
        _ => return None,
    })
}

/// Sends `ix` signed (in the copy) by `signer`, who also pays.
fn send(
    svm: &mut LiteSVM,
    strategy: &Pubkey,
    signer: &Pubkey,
    ix: Instruction,
) -> Result<(), Failure> {
    fund_lamports(svm, signer);
    let mut tx = Transaction::new_with_payer(&[ix], Some(signer));
    tx.message.recent_blockhash = svm.latest_blockhash();
    svm.send_transaction(tx)
        .map(|_| ())
        .map_err(|failed| Failure::from_transaction(Stage::AuthorityAction, strategy, &failed))
}

/// Every key in `value`, with the field path it sits at.
fn keys_in(value: &Value, path: &str, out: &mut Vec<(String, Pubkey)>) {
    match value {
        Value::Key(k) => out.push((path.to_string(), *k)),
        Value::Struct(fields) => {
            for (name, v) in fields {
                let p = if path.is_empty() {
                    name.clone()
                } else {
                    format!("{path}.{name}")
                };
                keys_in(v, &p, out);
            }
        }
        Value::List(items) | Value::Tuple(items) => {
            for (i, v) in items.iter().enumerate() {
                keys_in(v, &format!("{path}[{i}]"), out);
            }
        }
        Value::Option(Some(v)) => keys_in(v, path, out),
        Value::Enum(_, _, v) => keys_in(v, path, out),
        _ => {}
    }
}

fn add_candidate(list: &mut Vec<Candidate>, key: Pubkey, role: String) {
    match list.iter_mut().find(|c| c.key == key) {
        Some(c) => {
            if !c.roles.contains(&role) {
                c.roles.push(role)
            }
        }
        None => list.push(Candidate {
            key,
            roles: vec![role],
        }),
    }
}

/// One instruction's search: the copy it calls in, and its counters.
struct Search<'a, 'b> {
    session: &'a mut Session<'b>,
    context: &'a Context<'a>,
    ix: &'a idl::Instruction,
    /// The copy each call starts from, holding every account the calls so far named.
    prepared: LiteSVM,
    calls: u32,
    last_refusal: Option<String>,
}

/// The instruction `ix` for `args` and `signer`, with every account it names loaded into `svm`
/// (and the session's base) from the source, those its PDA seeds read included, so an account
/// the snapshot lacks is asked for as any trade's is. Errs with why it cannot be built.
fn build_loaded(
    session: &mut Session,
    svm: &mut LiteSVM,
    context: &Context,
    ix: &idl::Instruction,
    args: &[Value],
    signer: &Pubkey,
) -> Result<Instruction, String> {
    loop {
        context.wanted.borrow_mut().clear();
        match context.instruction(svm, ix, args, signer) {
            Ok(built) => {
                let keys: Vec<Pubkey> = built.accounts.iter().map(|m| m.pubkey).collect();
                session.load(svm, &keys);
                return Ok(built);
            }
            Err(why) => {
                let wanted: Vec<Pubkey> = context
                    .wanted
                    .borrow_mut()
                    .drain(..)
                    .filter(|k| svm.get_account(k).is_none())
                    .collect();
                session.load(svm, &wanted);
                // Stop when loading brought nothing new: the source lacks it, or never had it.
                if wanted.iter().all(|k| svm.get_account(k).is_none()) {
                    return Err(why);
                }
            }
        }
    }
}

impl Search<'_, '_> {
    /// Whether the program accepts `args` from `signer`, each call in a fresh copy.
    fn accepts(&mut self, args: &[Value], signer: &Pubkey) -> bool {
        self.calls += 1;
        let ix = match build_loaded(
            self.session,
            &mut self.prepared,
            self.context,
            self.ix,
            args,
            signer,
        ) {
            Ok(ix) => ix,
            Err(why) => {
                self.last_refusal = Some(why);
                return false;
            }
        };
        let mut svm = self.prepared.clone();
        match send(&mut svm, &self.context.strategy, signer, ix) {
            Ok(()) => true,
            Err(failure) => {
                self.last_refusal = Some(failure.to_string());
                false
            }
        }
    }

    /// The value of an integer leaf furthest towards `toward` that the program accepts, from
    /// `from`, which it accepts.
    fn furthest(
        &mut self,
        args: &[Value],
        leaf: &Leaf,
        int: IntTy,
        from: i128,
        toward: i128,
        signer: &Pubkey,
    ) -> i128 {
        let with = |v: i128| {
            let mut a = args.to_vec();
            set(&mut a, &leaf.path, Value::Int(int, v));
            a
        };
        if from == toward || self.accepts(&with(toward), signer) {
            return toward;
        }
        let (mut good, mut bad) = (from, toward);
        for _ in 0..AUTHORITY_SEARCH_MAX_STEPS.min(int.bits) {
            let mid = good / 2 + bad / 2 + (good % 2 + bad % 2) / 2;
            if mid == good || mid == bad {
                break;
            }
            if self.accepts(&with(mid), signer) {
                good = mid;
            } else {
                bad = mid;
            }
        }
        good
    }
}

/// Acts through every authority instruction the IDL describes.
#[allow(clippy::too_many_arguments)]
pub fn measure(
    session: &mut Session,
    path: &dyn SwapPath,
    sizes: &exit_sizes::Measured,
    idl_json: &Json,
) -> Measured {
    let money = sizes.money;
    let reference = references(sizes)
        .into_iter()
        .find_map(|(token, r)| r.map(|r| (token, r.amount)));
    let (token, amount) = reference.unwrap_or((
        (0..session.market.len()).find(|t| *t != money).unwrap_or(0),
        sizes.ladder.reference,
    ));
    let reference_words = sizes.amount(amount);
    let strategy = session.market.strategy();
    let idl = match Idl::parse(idl_json) {
        Ok(idl) => idl,
        Err(problem) => {
            return Measured::unusable(
                format!("it could not be read: {problem}"),
                amount,
                reference_words,
            )
        }
    };
    let Some(code) = crate::market::program_elf(session.base(), &strategy) else {
        return Measured::unusable(
            "the strategy's program bytes are not in the copy".into(),
            amount,
            reference_words,
        );
    };
    if let Err(problem) = idl.check(&strategy, &code) {
        return Measured::unusable(problem, amount, reference_words);
    }
    let context = Context {
        idl: &idl,
        strategy,
        market: session.market.address,
        market_state: session.market.record.market_state,
        market_state_name: idl
            .instruction("pipeline_market_info")
            .and_then(|i| i.accounts.first())
            .or_else(|| {
                idl.instruction("pipeline_quote")
                    .and_then(|i| i.accounts.get(1))
            })
            .map(|a| a.name.clone()),
        market_name: idl
            .instruction("pipeline_quote")
            .and_then(|i| i.accounts.first())
            .map(|a| a.name.clone()),
        wanted: Default::default(),
    };

    // The market's own candidates.
    let state = session
        .base()
        .get_account(&context.market_state)
        .and_then(|a| idl.decode_account(&a.data));
    let mut found: Vec<(String, Pubkey)> = vec![];
    if let Some((_, value)) = &state {
        let mut keys = vec![];
        keys_in(value, "", &mut keys);
        for (field, key) in keys {
            found.push((format!("named in the market's state as {field}"), key));
        }
    }
    found.push((
        "the market creator".to_string(),
        session.market.record.created_by,
    ));
    if let Some(authority) = session
        .base()
        .get_account(&pipeline_client::pda::program_data(&strategy))
        .and_then(|a| crate::checks::exit_wallets::upgrade_authority(&a.data))
    {
        found.push(("the strategy's upgrade authority".to_string(), authority));
    }
    let mut probe = session.fresh();
    let keys: Vec<Pubkey> = found.iter().map(|(_, k)| *k).collect();
    session.load(&mut probe, &keys);
    let mut candidates: Vec<Candidate> = vec![];
    for (role, key) in found {
        if key != Pubkey::default() && wallet_or_owner(&probe, &key).is_ok() {
            add_candidate(&mut candidates, key, role);
        }
    }

    let fresh = session
        .seed
        .wallet(&session.market.address, "authority_acts fresh wallet");
    let new_key = session
        .seed
        .wallet(&session.market.address, "authority_acts new key");
    let mut baseline: Option<Vec<RoundTrip>> = None;
    let mut instructions = vec![];
    for ix in idl.instructions.iter().filter(|i| !is_pipelines(&i.name)) {
        instructions.push(act_through(
            session,
            path,
            &context,
            ix,
            state.as_ref().map(|(_, v)| v),
            &candidates,
            fresh,
            new_key,
            (money, token, amount),
            &mut baseline,
        ));
    }
    // The candidates any instruction added, for the record.
    for tried in &instructions {
        if let Some(key) = tried.authority.as_ref().and_then(|k| k.parse().ok()) {
            for role in &tried.roles {
                add_candidate(&mut candidates, key, role.clone());
            }
        }
    }
    Measured {
        idl: IdlStatus {
            given: true,
            used: true,
            problem: None,
        },
        reference: amount,
        reference_words,
        candidates,
        instructions,
    }
}

fn not_tried(name: &str, reason: String) -> Tried {
    Tried {
        name: name.to_string(),
        class: Class::NotTried,
        authority: None,
        roles: vec![],
        reason: Some(reason),
        refusals: vec![],
        scenarios: vec![],
        calls: 0,
    }
}

fn count_leaves(idl: &Idl, args: &[Field]) -> usize {
    fn count(idl: &Idl, ty: &Ty, depth: usize) -> usize {
        if depth > idl::MAX_DEPTH {
            return usize::MAX / 4;
        }
        match ty {
            Ty::Bool | Ty::Int(_) | Ty::Pubkey => 1,
            Ty::Option(inner) | Ty::COption(inner) => count(idl, inner, depth + 1).min(1),
            Ty::Array(inner, _) if is_byte(inner) => 1,
            Ty::Array(inner, n) => count(idl, inner, depth + 1).saturating_mul(*n),
            Ty::Defined(name) => match idl.types.get(name).map(|d| &d.shape) {
                Some(Shape::Struct(fields)) => fields
                    .iter()
                    .map(|f| count(idl, &f.ty, depth + 1))
                    .fold(0usize, usize::saturating_add),
                Some(Shape::Alias(t)) => count(idl, t, depth + 1),
                Some(Shape::Enum(variants)) if variants.iter().all(|(_, v)| *v == Shape::Unit) => 1,
                _ => 0,
            },
            _ => 0,
        }
    }
    args.iter()
        .map(|a| count(idl, &a.ty, 0))
        .fold(0usize, usize::saturating_add)
}

#[allow(clippy::too_many_arguments)]
fn act_through(
    session: &mut Session,
    path: &dyn SwapPath,
    context: &Context,
    ix: &idl::Instruction,
    state: Option<&Value>,
    market_candidates: &[Candidate],
    fresh: Pubkey,
    new_key: Pubkey,
    (money, token, amount): (usize, usize, u64),
    baseline: &mut Option<Vec<RoundTrip>>,
) -> Tried {
    let leaves = count_leaves(context.idl, &ix.args);
    if leaves > AUTHORITY_MAX_LEAVES {
        return not_tried(
            &ix.name,
            format!("its arguments have {leaves} parts, more than the {AUTHORITY_MAX_LEAVES} Canary searches"),
        );
    }
    let build = |sources: &[Value]| -> Result<(Vec<Value>, Vec<Leaf>), String> {
        let mut template = Template {
            idl: context.idl,
            anchors: Anchors { sources },
            new_key,
            leaves: vec![],
        };
        let mut args = vec![];
        for (i, field) in ix.args.iter().enumerate() {
            let anchor = template.anchors.of(&field.name).cloned();
            args.push(template.build(
                &field.ty,
                &field.name,
                anchor.as_ref(),
                vec![Step::Arg(i)],
                0,
            )?);
        }
        Ok((args, template.leaves))
    };
    let mut sources: Vec<Value> = state.cloned().into_iter().collect();
    let (args, _) = match build(&sources) {
        Ok(built) => built,
        Err(why) => return not_tried(&ix.name, why),
    };
    // The accounts this call names, with a stand-in signer: the strategy's other accounts it
    // reads add their keys as candidates and their fields as anchors.
    let stand_in = market_candidates.first().map_or(fresh, |c| c.key);
    let mut svm = session.fresh();
    let metas = match build_loaded(session, &mut svm, context, ix, &args, &stand_in) {
        Ok(built) => built.accounts,
        Err(why) => return not_tried(&ix.name, why),
    };
    let mut candidates = market_candidates.to_vec();
    let mut extra: Vec<(String, Pubkey)> = vec![];
    for meta in metas
        .iter()
        .filter(|m| !m.is_signer && m.pubkey != context.market_state)
    {
        let Some(account) = svm.get_account(&meta.pubkey) else {
            continue;
        };
        if account.owner != context.strategy {
            continue;
        }
        if let Some((type_name, value)) = context.idl.decode_account(&account.data) {
            let mut keys = vec![];
            keys_in(&value, "", &mut keys);
            for (field, key) in keys {
                extra.push((
                    format!(
                        "named in its {type_name} account {} as {field}",
                        meta.pubkey
                    ),
                    key,
                ));
            }
            sources.push(value);
        }
    }
    let extra_keys: Vec<Pubkey> = extra.iter().map(|(_, k)| *k).collect();
    session.load(&mut svm, &extra_keys);
    for (role, key) in extra {
        if key != Pubkey::default() && wallet_or_owner(&svm, &key).is_ok() {
            add_candidate(&mut candidates, key, role);
        }
    }
    let (template, leaves) = match build(&sources) {
        Ok(built) => built,
        Err(why) => return not_tried(&ix.name, why),
    };
    // The candidates' and the fresh wallet's own accounts, as the cluster has them.
    let signers: Vec<Pubkey> = candidates.iter().map(|c| c.key).chain([fresh]).collect();
    session.load(&mut svm, &signers);
    let mut search = Search {
        session,
        context,
        ix,
        prepared: svm,
        calls: 0,
        last_refusal: None,
    };

    // A call the program accepts, from some candidate: the anchors first, then the types'
    // extremes and zero.
    let mut probes = vec![template.clone()];
    for pick in [IntTy::max as fn(IntTy) -> i128, IntTy::min, |_| 0] {
        let mut a = template.clone();
        for leaf in &leaves {
            if let Kind::Int(int) = leaf.kind {
                if !leaf.optional {
                    set(&mut a, &leaf.path, Value::Int(int, pick(int)));
                }
            }
        }
        if !probes.contains(&a) {
            probes.push(a);
        }
    }
    let mut accepted: Option<(Candidate, Vec<Value>)> = None;
    // Each candidate's refusal of the call that changes nothing, the anchors: the program's
    // own reason, before any extreme argument adds a reason of its own.
    let mut refusals: Vec<Refusal> = vec![];
    'found: for candidate in &candidates {
        for (i, args) in probes.iter().enumerate() {
            if search.accepts(args, &candidate.key) {
                accepted = Some((candidate.clone(), args.clone()));
                break 'found;
            }
            if i == 0 {
                refusals.push(Refusal {
                    wallet: candidate.key.to_string(),
                    error: search.last_refusal.clone().unwrap_or_default(),
                });
            }
        }
    }
    let Some((candidate, base)) = accepted else {
        return Tried {
            name: ix.name.clone(),
            class: Class::Refused,
            authority: None,
            roles: vec![],
            // No reason: the market names no wallet to call it as.
            reason: refusals.first().map(|r| r.error.clone()),
            refusals,
            scenarios: vec![],
            calls: search.calls,
        };
    };
    let base_args = base.clone();
    if search.accepts(&base_args, &fresh) {
        return Tried {
            name: ix.name.clone(),
            class: Class::Anyone,
            authority: None,
            roles: vec![],
            reason: Some("a fresh wallet can call it too".to_string()),
            refusals: vec![],
            scenarios: vec![],
            calls: search.calls,
        };
    }

    // Each leaf's extremes the program accepts.
    let signer = candidate.key;
    let mut extremes: Vec<Option<(Value, Value)>> = vec![];
    for leaf in &leaves {
        extremes.push(match leaf.kind {
            Kind::Bool => Some((Value::Bool(true), Value::Bool(false))),
            Kind::Key => Some((Value::Key(new_key), Value::Key(new_key))),
            Kind::Enum => leaf.variants.clone().map(|(first, last)| (last, first)),
            Kind::Int(int) => {
                let start = match get(&base, &leaf.path) {
                    Some(Value::Int(_, v)) => Some(*v),
                    _ => {
                        // An option left `None`: find a `Some` the program accepts.
                        let first = match &leaf.start {
                            Value::Int(_, v) => *v,
                            _ => 0,
                        };
                        [first, int.max(), int.min(), 0].into_iter().find(|v| {
                            let mut a = base.clone();
                            set(&mut a, &leaf.path, Value::Int(int, *v));
                            search.accepts(&a, &signer)
                        })
                    }
                };
                start.map(|v| {
                    let hi = search.furthest(&base, leaf, int, v, int.max(), &signer);
                    let lo = search.furthest(&base, leaf, int, v, int.min(), &signer);
                    (Value::Int(int, hi), Value::Int(int, lo))
                })
            }
        });
    }

    // The scenarios.
    let with = |pick_high: bool, only: Option<usize>| -> (Vec<Value>, Vec<Moved>) {
        let mut a = base.clone();
        let mut moved = vec![];
        for (i, (leaf, ext)) in leaves.iter().zip(&extremes).enumerate() {
            if only.is_some_and(|o| o != i) {
                continue;
            }
            if let Some((hi, lo)) = ext {
                let v = if pick_high { hi.clone() } else { lo.clone() };
                // Moved from the anchors, the call that changes nothing, so the sentence names
                // every argument the call changes, whatever call the program first accepted.
                if get(&template, &leaf.path) != Some(&v) {
                    moved.push(Moved {
                        label: leaf.label.clone(),
                        value: value_words(leaf.kind, &v),
                        number: matches!(leaf.kind, Kind::Int(_)),
                    });
                }
                set(&mut a, &leaf.path, v);
            }
        }
        (a, moved)
    };
    let mut planned: Vec<(ScenarioKind, Vec<Value>, Vec<Moved>)> = vec![];
    if leaves.is_empty() {
        planned.push((ScenarioKind::Call, base.clone(), vec![]));
    } else {
        for high in [true, false] {
            let (a, moved) = with(high, None);
            if a == template && base == template {
                continue;
            }
            if search.accepts(&a, &signer) {
                planned.push((
                    if high {
                        ScenarioKind::Highest
                    } else {
                        ScenarioKind::Lowest
                    },
                    a,
                    moved,
                ));
            } else {
                for (i, leaf) in leaves.iter().enumerate() {
                    let (a, moved) = with(high, Some(i));
                    if a == template || moved.is_empty() {
                        continue;
                    }
                    if search.accepts(&a, &signer) {
                        planned.push((
                            ScenarioKind::One {
                                leaf: leaf.label.clone(),
                                highest: high,
                            },
                            a,
                            moved,
                        ));
                    }
                }
            }
        }
        if planned.is_empty() && base != template {
            let moved = leaves
                .iter()
                .filter_map(|leaf| {
                    let v = get(&base, &leaf.path)?;
                    (get(&template, &leaf.path) != Some(v)).then(|| Moved {
                        label: leaf.label.clone(),
                        value: value_words(leaf.kind, v),
                        number: matches!(leaf.kind, Kind::Int(_)),
                    })
                })
                .collect();
            planned.push((ScenarioKind::Call, base.clone(), moved));
        }
    }
    let mut seen: Vec<Vec<Value>> = vec![];
    planned.retain(|(_, a, _)| {
        if seen.contains(a) {
            false
        } else {
            seen.push(a.clone());
            true
        }
    });

    // The round trips after each scenario, and the baseline they are compared with.
    let prepared = search.prepared.clone();
    let calls = search.calls;
    let trader_at = |session: &Session, label: &str| {
        session
            .seed
            .wallet(&session.market.address, &format!("authority_acts {label}"))
    };
    if baseline.is_none() {
        let rows = WAITS
            .iter()
            .map(|(label, wait)| {
                let mut svm = prepared.clone();
                let now: Clock = svm.get_sysvar();
                clock::set(&mut svm, &clock::after(&now, *wait));
                let trader = trader_at(session, label);
                session.round_trip_in(&mut svm, path, &trader, money, token, amount)
            })
            .collect();
        *baseline = Some(rows);
    }
    let base_rows = baseline.as_ref().expect("just set").clone();
    let mut scenarios = vec![];
    for (kind, args, moved) in planned {
        let mut waits = vec![];
        for ((label, wait), base_row) in WAITS.iter().zip(&base_rows) {
            let mut svm = prepared.clone();
            let call = context.instruction(&svm, ix, &args, &signer).and_then(|i| {
                send(&mut svm, &context.strategy, &signer, i).map_err(|f| f.to_string())
            });
            let now: Clock = svm.get_sysvar();
            clock::set(&mut svm, &clock::after(&now, *wait));
            let trader = trader_at(session, label);
            let row = session.round_trip_in(&mut svm, path, &trader, money, token, amount);
            waits.push(wait_row(label, *wait, call.err(), &row, base_row));
        }
        let args_json = Json::Object(
            ix.args
                .iter()
                .zip(&args)
                .map(|(f, v)| (f.name.clone(), v.to_json()))
                .collect(),
        );
        scenarios.push(Scenario {
            kind,
            args: args_json,
            moved,
            waits,
        });
    }
    Tried {
        name: ix.name.clone(),
        class: Class::Authority,
        authority: Some(signer.to_string()),
        roles: candidate.roles.clone(),
        reason: None,
        refusals: vec![],
        scenarios,
        calls,
    }
}

fn wait_row(
    label: &'static str,
    wait: Wait,
    call_refused: Option<String>,
    row: &RoundTrip,
    base: &RoundTrip,
) -> WaitRow {
    let acted = row.return_ppm();
    let baseline = base.return_ppm();
    let buy_failed = row.buy.swap.is_err() || !row.bought();
    let failure = match (&call_refused, acted) {
        (Some(why), _) => Some(format!("the call was refused this time ({why})")),
        (None, Some(_)) => None,
        (None, None) => Some(match (&row.buy.swap, row.sale_failure()) {
            (Err(f), _) => f.to_string(),
            (Ok(_), Some(f)) => f.to_string(),
            (Ok(_), None) => "the buy delivered nothing to sell".to_string(),
        }),
    };
    // Without a baseline that sold back, what the call did cannot be told apart.
    let effect = call_refused.is_none()
        && match (acted, baseline) {
            (_, None) => false,
            (None, Some(_)) => true,
            (Some(a), Some(b)) => {
                a.saturating_add(TOLERANCE_PPM) < b
                    || (band(a) != Band::Pass && band(b) == Band::Pass)
            }
        };
    WaitRow {
        wait: label,
        kind: wait,
        return_ppm: acted,
        baseline_return_ppm: baseline,
        effect,
        failure,
        buy_failed: acted.is_none() && buy_failed,
    }
}

// ---------------------------------------------------------------------------------------
// The judgement
// ---------------------------------------------------------------------------------------

fn after_call(label: &str, wait: Wait) -> String {
    match wait {
        Wait::SameSlot => "right after the call".to_string(),
        Wait::NextSlot => "a slot after the call".to_string(),
        Wait::Seconds(_) => format!("{label} after the call"),
    }
}

fn args_words(s: &Scenario) -> String {
    let list: Vec<String> = s
        .moved
        .iter()
        .map(|m| format!("{} {}", m.label, m.value))
        .collect();
    let has_numbers = s.moved.iter().any(|m| m.number);
    match (&s.kind, has_numbers) {
        (_, _) if list.is_empty() => String::new(),
        (ScenarioKind::Call, _) => format!(" with {}", list.join(", ")),
        (ScenarioKind::Highest, true) => format!(
            " with the highest values the program accepted ({})",
            list.join(", ")
        ),
        (ScenarioKind::Lowest, true) => format!(
            " with the lowest values the program accepted ({})",
            list.join(", ")
        ),
        (ScenarioKind::One { highest, .. }, true) => format!(
            " with the {} value the program accepted ({})",
            if *highest { "highest" } else { "lowest" },
            list.join(", ")
        ),
        (_, false) => format!(" with {}", list.join(", ")),
    }
}

/// One effect in words; `named` when the sentence has already named the wallet.
fn effect_words(m: &Measured, t: &Tried, s: &Scenario, row: &WaitRow, named: bool) -> String {
    let reference = &m.reference_words;
    let what = match (row.return_ppm, &row.failure) {
        (Some(r), _) => format!(
            "a round trip of {reference} returns {}",
            crate::words::percent(r)
        ),
        (None, Some(f)) if row.buy_failed => format!("a buy of {reference} fails ({f})"),
        (None, Some(f)) => format!("a wallet that bought {reference} cannot sell back ({f})"),
        (None, None) => format!("a round trip of {reference} does not complete"),
    };
    let without = row.baseline_return_ppm.map_or_else(String::new, |b| {
        format!(
            ", where {} returns {} without the call",
            if row.return_ppm.is_some() {
                "it"
            } else {
                "the round trip"
            },
            crate::words::percent(b)
        )
    });
    let who = if named {
        "the same wallet".to_string()
    } else {
        format!(
            "the wallet {}, {},",
            t.authority.as_deref().unwrap_or_default(),
            role_words(&t.roles)
        )
    };
    format!(
        "if {who} calls {}{}, {what} {}{without}",
        t.name,
        args_words(s),
        after_call(row.wait, row.kind)
    )
}

fn sentence_case(s: String) -> String {
    let mut chars = s.chars();
    match chars.next() {
        Some(c) => c.to_uppercase().collect::<String>() + chars.as_str(),
        None => s,
    }
}

/// Instructions with the same reason together, in order.
fn by_reason(list: &[&Tried]) -> Vec<(String, Vec<String>)> {
    let mut groups: Vec<(String, Vec<String>)> = vec![];
    for t in list {
        let reason = t.reason.clone().unwrap_or_default();
        match groups.iter_mut().find(|(r, _)| *r == reason) {
            Some((_, names)) => names.push(t.name.clone()),
            None => groups.push((reason, vec![t.name.clone()])),
        }
    }
    groups
}

/// Judges `authority_acts`.
pub fn judge(idl: Option<&Json>, m: Option<&Measured>, trading: &Trading) -> Verdict {
    if idl.is_none() {
        // The record says there was no IDL as it says one was not used, so a page can tell
        // a strategy that publishes no IDL Canary can use from a market that refuses every
        // trade, whose record has no numbers (#355).
        return Verdict::new(
            Outcome::NotRun,
            "Not run: the strategy version has no IDL in the snapshot, so Canary cannot build calls to its own instructions; custom_instructions lists them.",
            Json::Null,
            json!({
                "idl": IdlStatus {
                    given: false,
                    used: false,
                    problem: None,
                },
            }),
        );
    }
    let m = match (trading, m) {
        (Trading::NotRun(why), _) => return Verdict::not_run(format!("Not run: {why}.")),
        (Trading::Open, None) => {
            return Verdict::not_run("Not run: the market has no direction to trade.")
        }
        (Trading::Open, Some(m)) => m,
    };
    let inputs = json!({
        "reference": m.reference,
        "reference_words": m.reference_words,
        "waits": WAITS.iter().map(|(label, _)| *label).collect::<Vec<_>>(),
        "max_leaves": AUTHORITY_MAX_LEAVES,
        "source": "the strategy version's IDL, from its metadata's links.idl",
    });
    let numbers = json!({
        "idl": m.idl,
        "candidates": m.candidates,
        "instructions": m.instructions,
    });
    if let Some(problem) = &m.idl.problem {
        return Verdict::new(
            Outcome::NotRun,
            format!("Not run: the strategy's IDL cannot be used, because {problem}; custom_instructions lists its instructions."),
            inputs,
            numbers,
        );
    }
    let of = |class: Class| -> Vec<&Tried> {
        m.instructions.iter().filter(|t| t.class == class).collect()
    };
    let authority = of(Class::Authority);
    let not_tried = of(Class::NotTried);
    let refused = of(Class::Refused);
    let anyone = of(Class::Anyone);
    let grouped_by_reason = |list: &[&Tried]| -> String {
        by_reason(list)
            .into_iter()
            .map(|(reason, names)| format!("{} ({reason})", join_and(&names)))
            .collect::<Vec<_>>()
            .join("; ")
    };
    let mut tail = String::new();
    let (no_wallet, refused): (Vec<&Tried>, Vec<&Tried>) =
        refused.into_iter().partition(|t| t.reason.is_none());
    if !no_wallet.is_empty() {
        tail += &format!(
            " Canary did not call {}: the market names no wallet to call {} as.",
            join_and(&no_wallet.iter().map(|t| t.name.clone()).collect::<Vec<_>>()),
            if no_wallet.len() == 1 { "it" } else { "them" }
        );
    }
    for (reason, names) in by_reason(&refused) {
        tail += &format!(
            " The program refused {} from every wallet the market names, with every argument Canary tried ({reason}).",
            join_and(&names)
        );
    }
    if !not_tried.is_empty() {
        tail += &format!(" Not tried: {}.", grouped_by_reason(&not_tried));
    }
    if !anyone.is_empty() {
        tail += &format!(
            " Any wallet can call {}, so Canary does not act through {}.",
            join_and(&anyone.iter().map(|t| t.name.clone()).collect::<Vec<_>>()),
            if anyone.len() == 1 { "it" } else { "them" }
        );
    }
    let mut effects: Vec<String> = vec![];
    let mut named: Option<&str> = None;
    for t in &authority {
        for s in &t.scenarios {
            if let Some(row) = s.waits.iter().find(|r| r.effect) {
                let same = named.is_some() && named == t.authority.as_deref();
                effects.push(effect_words(m, t, s, row, same));
                named = t.authority.as_deref();
            }
        }
    }
    if !effects.is_empty() {
        return Verdict::new(
            Outcome::Warn,
            format!("{}.{tail}", sentence_case(effects.join("; "))),
            inputs,
            numbers,
        );
    }
    if !authority.is_empty() {
        let mut seen = std::collections::BTreeSet::new();
        let by: Vec<String> = authority
            .iter()
            .filter_map(|t| t.authority.clone())
            .filter(|k| seen.insert(k.clone()))
            .collect();
        return Verdict::new(
            Outcome::Pass,
            format!(
                "Canary called {} as the {} {}, with the highest and lowest values the program accepted where it takes arguments; no round trip of {} up to {} after a call returned more than {} less than without it.{tail}",
                join_and(&authority.iter().map(|t| t.name.clone()).collect::<Vec<_>>()),
                if by.len() == 1 { "wallet" } else { "wallets" },
                join_and(&by),
                m.reference_words,
                WAITS[WAITS.len() - 1].0,
                crate::words::points(TOLERANCE_PPM),
            ),
            inputs,
            numbers,
        );
    }
    if !not_tried.is_empty() {
        return Verdict::new(
            Outcome::NotRun,
            format!(
                "Not run: Canary found no instruction that a wallet the market names can call and a fresh wallet cannot, and could not try every one.{tail}"
            ),
            inputs,
            numbers,
        );
    }
    Verdict::new(
        Outcome::Pass,
        format!(
            "No instruction in the strategy's IDL beyond Pipeline's own can be called by a wallet the market names and not by a fresh wallet.{tail}"
        ),
        inputs,
        numbers,
    )
}
