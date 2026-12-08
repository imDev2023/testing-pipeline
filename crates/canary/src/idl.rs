//! A strategy's Anchor IDL, in Anchor's IDL format `0.1.0` (Anchor 0.30 and later), as far as
//! `authority_acts` needs it (`CANARY-68`; `docs/spec/pipescope-canary-acting.md`, "Where the
//! calls come from"): each instruction's discriminator, accounts and arguments, each account
//! type's discriminator, and the types to decode accounts and encode arguments with.
//!
//! An IDL is author text. [`Idl::check`] accepts one only when its address is the strategy's
//! and every discriminator in it is in the program's bytes, found as `terminal-api` finds an
//! instruction's (`packages/terminal-indexer/src/instructions.ts`): side by side, or split over
//! two instruction slots as a 64-bit immediate.

use std::collections::BTreeMap;

use pipeline_client::Pubkey;
use serde_json::{json, Value as Json};

/// An integer type: its width in bits and whether it is signed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct IntTy {
    pub bits: u32,
    pub signed: bool,
}

impl IntTy {
    /// The smallest value Canary works with. A 128-bit integer is worked in `i128`, so an
    /// unsigned one's largest value is taken as `i128::MAX`.
    pub fn min(self) -> i128 {
        if self.signed {
            if self.bits >= i128::BITS {
                i128::MIN
            } else {
                -(1i128 << (self.bits - 1))
            }
        } else {
            0
        }
    }

    pub fn max(self) -> i128 {
        match (self.bits >= i128::BITS, self.signed) {
            (true, _) => i128::MAX,
            (false, true) => (1i128 << (self.bits - 1)) - 1,
            (false, false) => (1i128 << self.bits) - 1,
        }
    }

    fn bytes(self) -> usize {
        (self.bits / 8) as usize
    }
}

/// A type as the IDL writes it.
#[derive(Clone, Debug, PartialEq)]
pub enum Ty {
    Bool,
    Int(IntTy),
    F32,
    F64,
    String,
    Bytes,
    Pubkey,
    Option(Box<Ty>),
    COption(Box<Ty>),
    Vec(Box<Ty>),
    Array(Box<Ty>, usize),
    Defined(String),
}

impl Ty {
    fn parse(value: &Json) -> Result<Ty, String> {
        if let Some(name) = value.as_str() {
            let int = |bits, signed| Ok(Ty::Int(IntTy { bits, signed }));
            return match name {
                "bool" => Ok(Ty::Bool),
                "u8" => int(u8::BITS, false),
                "i8" => int(i8::BITS, true),
                "u16" => int(u16::BITS, false),
                "i16" => int(i16::BITS, true),
                "u32" => int(u32::BITS, false),
                "i32" => int(i32::BITS, true),
                "u64" => int(u64::BITS, false),
                "i64" => int(i64::BITS, true),
                "u128" => int(u128::BITS, false),
                "i128" => int(i128::BITS, true),
                "f32" => Ok(Ty::F32),
                "f64" => Ok(Ty::F64),
                "string" => Ok(Ty::String),
                "bytes" => Ok(Ty::Bytes),
                "pubkey" => Ok(Ty::Pubkey),
                other => Err(format!("the type {other} is not one Canary reads")),
            };
        }
        let object = value
            .as_object()
            .ok_or_else(|| format!("a type is neither a name nor an object: {value}"))?;
        if let Some(inner) = object.get("option") {
            return Ok(Ty::Option(Box::new(Ty::parse(inner)?)));
        }
        if let Some(inner) = object.get("coption") {
            return Ok(Ty::COption(Box::new(Ty::parse(inner)?)));
        }
        if let Some(inner) = object.get("vec") {
            return Ok(Ty::Vec(Box::new(Ty::parse(inner)?)));
        }
        if let Some(array) = object.get("array").and_then(Json::as_array) {
            let [inner, len] = array.as_slice() else {
                return Err(format!("an array type is not [type, length]: {value}"));
            };
            let len = len
                .as_u64()
                .ok_or_else(|| format!("an array's length is generic: {value}"))?;
            return Ok(Ty::Array(Box::new(Ty::parse(inner)?), len as usize));
        }
        if let Some(defined) = object.get("defined") {
            let name = defined
                .get("name")
                .and_then(Json::as_str)
                .or_else(|| defined.as_str())
                .ok_or_else(|| format!("a defined type has no name: {value}"))?;
            return Ok(Ty::Defined(name.to_string()));
        }
        Err(format!("the type {value} is not one Canary reads"))
    }

    /// How the type reads in a reason.
    pub fn words(&self) -> String {
        match self {
            Ty::Bool => "bool".into(),
            Ty::Int(i) => format!("{}{}", if i.signed { "i" } else { "u" }, i.bits),
            Ty::F32 => "f32".into(),
            Ty::F64 => "f64".into(),
            Ty::String => "string".into(),
            Ty::Bytes => "bytes".into(),
            Ty::Pubkey => "pubkey".into(),
            Ty::Option(t) => format!("an option of {}", t.words()),
            Ty::COption(t) => format!("an option of {}", t.words()),
            Ty::Vec(t) => format!("a vector of {}", t.words()),
            Ty::Array(t, n) => format!("an array of {n} {}", t.words()),
            Ty::Defined(name) => name.clone(),
        }
    }
}

/// A named field.
#[derive(Clone, Debug, PartialEq)]
pub struct Field {
    pub name: String,
    pub ty: Ty,
}

fn fields(value: Option<&Json>) -> Result<Vec<Field>, String> {
    value
        .and_then(Json::as_array)
        .map(|list| {
            list.iter()
                .map(|f| {
                    Ok(Field {
                        name: f
                            .get("name")
                            .and_then(Json::as_str)
                            .ok_or_else(|| format!("a field has no name: {f}"))?
                            .to_string(),
                        ty: Ty::parse(
                            f.get("type")
                                .ok_or_else(|| format!("a field has no type: {f}"))?,
                        )?,
                    })
                })
                .collect()
        })
        .unwrap_or_else(|| Ok(vec![]))
}

/// The shape of a defined type.
#[derive(Clone, Debug, PartialEq)]
pub enum Shape {
    Struct(Vec<Field>),
    Tuple(Vec<Ty>),
    Enum(Vec<(String, Shape)>),
    Alias(Ty),
    Unit,
}

fn shape_of_fields(value: Option<&Json>) -> Result<Shape, String> {
    match value.and_then(Json::as_array) {
        None => Ok(Shape::Unit),
        Some(list) if list.first().is_some_and(|f| f.get("name").is_some()) => {
            Ok(Shape::Struct(fields(value)?))
        }
        Some(list) => Ok(Shape::Tuple(
            list.iter().map(Ty::parse).collect::<Result<_, _>>()?,
        )),
    }
}

/// A defined type: its shape and how its bytes are laid out.
#[derive(Clone, Debug, PartialEq)]
pub struct TypeDef {
    pub name: String,
    pub shape: Shape,
    /// Laid out as `bytemuck` lays out a `repr(C)` struct, aligned field by field; otherwise
    /// Borsh.
    pub bytemuck: bool,
    pub packed: bool,
}

/// A seed of a PDA.
#[derive(Clone, Debug, PartialEq)]
pub enum Seed {
    Const(Vec<u8>),
    /// An argument of the call, by its path ("params.fee_bps").
    Arg(String),
    /// Another account of the call, or a field of it ("market_state" or "market_state.mint").
    Account(String),
}

fn seed(value: &Json) -> Result<Seed, String> {
    let path = || {
        value
            .get("path")
            .and_then(Json::as_str)
            .map(str::to_string)
            .ok_or_else(|| format!("a seed has no path: {value}"))
    };
    match value.get("kind").and_then(Json::as_str) {
        Some("const") => Ok(Seed::Const(
            serde_json::from_value(value.get("value").cloned().unwrap_or(Json::Null))
                .map_err(|e| format!("a constant seed is not bytes ({e}): {value}"))?,
        )),
        Some("arg") => Ok(Seed::Arg(path()?)),
        Some("account") => Ok(Seed::Account(path()?)),
        _ => Err(format!("a seed of unknown kind: {value}")),
    }
}

/// A PDA as the IDL gives it.
#[derive(Clone, Debug, PartialEq)]
pub struct Pda {
    pub seeds: Vec<Seed>,
    pub program: Option<Seed>,
}

/// One account of an instruction, composites flattened in order.
#[derive(Clone, Debug, PartialEq)]
pub struct AccountSpec {
    pub name: String,
    pub writable: bool,
    pub signer: bool,
    pub optional: bool,
    pub address: Option<Pubkey>,
    pub pda: Option<Pda>,
}

fn accounts(list: Option<&Json>, out: &mut Vec<AccountSpec>) -> Result<(), String> {
    for item in list.and_then(Json::as_array).into_iter().flatten() {
        if let Some(inner) = item.get("accounts") {
            accounts(Some(inner), out)?;
            continue;
        }
        let flag = |key: &str| item.get(key).and_then(Json::as_bool).unwrap_or(false);
        let pda = match item.get("pda") {
            Some(pda) => Some(Pda {
                seeds: pda
                    .get("seeds")
                    .and_then(Json::as_array)
                    .into_iter()
                    .flatten()
                    .map(seed)
                    .collect::<Result<_, _>>()?,
                program: pda.get("program").map(seed).transpose()?,
            }),
            None => None,
        };
        out.push(AccountSpec {
            name: item
                .get("name")
                .and_then(Json::as_str)
                .ok_or_else(|| format!("an account has no name: {item}"))?
                .to_string(),
            writable: flag("writable"),
            signer: flag("signer"),
            optional: flag("optional"),
            address: item
                .get("address")
                .and_then(Json::as_str)
                .map(|a| {
                    a.parse()
                        .map_err(|_| format!("an account's address is not a key: {a}"))
                })
                .transpose()?,
            pda,
        });
    }
    Ok(())
}

/// One instruction.
#[derive(Clone, Debug, PartialEq)]
pub struct Instruction {
    pub name: String,
    pub discriminator: Vec<u8>,
    pub accounts: Vec<AccountSpec>,
    pub args: Vec<Field>,
}

/// An account type: its discriminator, and the defined type of its fields.
#[derive(Clone, Debug, PartialEq)]
pub struct AccountType {
    pub name: String,
    pub discriminator: Vec<u8>,
}

/// An IDL, parsed.
#[derive(Clone, Debug, PartialEq)]
pub struct Idl {
    pub address: Pubkey,
    pub instructions: Vec<Instruction>,
    pub accounts: Vec<AccountType>,
    pub types: BTreeMap<String, TypeDef>,
}

fn discriminator(value: &Json, what: &str) -> Result<Vec<u8>, String> {
    let bytes: Vec<u8> = value
        .get("discriminator")
        .cloned()
        .map(serde_json::from_value)
        .transpose()
        .map_err(|e| format!("{what}'s discriminator is not bytes ({e})"))?
        .ok_or_else(|| {
            format!(
                "{what} has no discriminator, as an IDL older than Anchor's format 0.1.0 has none"
            )
        })?;
    if bytes.is_empty() {
        return Err(format!("{what}'s discriminator is empty"));
    }
    Ok(bytes)
}

impl Idl {
    /// Parses an IDL in Anchor's format `0.1.0`.
    pub fn parse(value: &Json) -> Result<Idl, String> {
        let address = value
            .get("address")
            .and_then(Json::as_str)
            .ok_or("it has no address, as an IDL older than Anchor's format 0.1.0 has none")?
            .parse()
            .map_err(|_| "its address is not a key".to_string())?;
        let mut instructions = vec![];
        for ix in value
            .get("instructions")
            .and_then(Json::as_array)
            .ok_or("it lists no instructions")?
        {
            let name = ix
                .get("name")
                .and_then(Json::as_str)
                .ok_or("an instruction has no name")?
                .to_string();
            let mut list = vec![];
            accounts(ix.get("accounts"), &mut list)?;
            instructions.push(Instruction {
                discriminator: discriminator(ix, &format!("the instruction {name}"))?,
                accounts: list,
                args: fields(ix.get("args"))?,
                name,
            });
        }
        let mut account_types = vec![];
        for account in value
            .get("accounts")
            .and_then(Json::as_array)
            .into_iter()
            .flatten()
        {
            let name = account
                .get("name")
                .and_then(Json::as_str)
                .ok_or("an account type has no name")?
                .to_string();
            account_types.push(AccountType {
                discriminator: discriminator(account, &format!("the account type {name}"))?,
                name,
            });
        }
        let mut types = BTreeMap::new();
        for def in value
            .get("types")
            .and_then(Json::as_array)
            .into_iter()
            .flatten()
        {
            let name = def
                .get("name")
                .and_then(Json::as_str)
                .ok_or("a type has no name")?
                .to_string();
            let ty = def
                .get("type")
                .ok_or_else(|| format!("the type {name} has no body"))?;
            let shape = match ty.get("kind").and_then(Json::as_str) {
                Some("struct") => shape_of_fields(ty.get("fields"))?,
                Some("enum") => Shape::Enum(
                    ty.get("variants")
                        .and_then(Json::as_array)
                        .into_iter()
                        .flatten()
                        .map(|v| {
                            Ok((
                                v.get("name")
                                    .and_then(Json::as_str)
                                    .ok_or("a variant has no name")?
                                    .to_string(),
                                shape_of_fields(v.get("fields"))?,
                            ))
                        })
                        .collect::<Result<_, String>>()?,
                ),
                Some("type") => Shape::Alias(Ty::parse(
                    ty.get("alias")
                        .ok_or_else(|| format!("the alias {name} has no type"))?,
                )?),
                _ => return Err(format!("the type {name} is of a kind Canary does not read")),
            };
            let serialization = def.get("serialization").and_then(Json::as_str);
            types.insert(
                name.clone(),
                TypeDef {
                    name,
                    shape,
                    bytemuck: matches!(serialization, Some("bytemuck") | Some("bytemuckunsafe")),
                    packed: def
                        .get("repr")
                        .and_then(|r| r.get("packed"))
                        .and_then(Json::as_bool)
                        .unwrap_or(false),
                },
            );
        }
        Ok(Idl {
            address,
            instructions,
            accounts: account_types,
            types,
        })
    }

    /// Whether this IDL describes `program`, whose executable bytes are `code`: the same
    /// address, and every discriminator in the code. Errs with the test it failed.
    pub fn check(&self, program: &Pubkey, code: &[u8]) -> Result<(), String> {
        if self.address != *program {
            return Err(format!(
                "its address is {}, not the strategy's {program}",
                self.address
            ));
        }
        for ix in &self.instructions {
            if !in_code(code, &ix.discriminator) {
                return Err(format!(
                    "the discriminator of its instruction {} is not in the program's bytes",
                    ix.name
                ));
            }
        }
        for account in &self.accounts {
            if !in_code(code, &account.discriminator) {
                return Err(format!(
                    "the discriminator of its account type {} is not in the program's bytes",
                    account.name
                ));
            }
        }
        Ok(())
    }

    pub fn instruction(&self, name: &str) -> Option<&Instruction> {
        self.instructions.iter().find(|i| i.name == name)
    }

    /// The account type whose discriminator `data` starts with.
    pub fn account_type(&self, data: &[u8]) -> Option<&AccountType> {
        self.accounts
            .iter()
            .find(|a| data.starts_with(&a.discriminator))
    }

    /// Decodes an account of one of the IDL's account types: its type's name and fields.
    pub fn decode_account(&self, data: &[u8]) -> Option<(String, Value)> {
        let account = self.account_type(data)?;
        let def = self.types.get(&account.name)?;
        let mut reader = Reader {
            data,
            at: account.discriminator.len(),
            bytemuck: def.bytemuck,
            packed: def.packed,
        };
        let value = reader.defined(self, &account.name, 0).ok()?;
        Some((account.name.clone(), value))
    }

    /// The Borsh encoding of `value` as `ty`, as Anchor encodes arguments.
    pub fn encode(&self, ty: &Ty, value: &Value, out: &mut Vec<u8>) -> Result<(), String> {
        encode(self, ty, value, out, 0)
    }
}

/// SBF's `lddw`, which loads a 64-bit immediate split over two eight-byte slots.
const LDDW: u8 = 0x18;
/// SBPF v2's `hor64`, which loads the upper half of a 64-bit immediate.
const HOR64: u8 = 0xf7;

/// Whether `code` holds `discriminator`: side by side (a constant slice compared with
/// `starts_with`), or, for eight bytes, split over two instruction slots as a 64-bit
/// immediate (a `u64` compared in a `match`), by `lddw` or by SBPF v2's `mov32` and `hor64`.
pub fn in_code(code: &[u8], discriminator: &[u8]) -> bool {
    if code
        .windows(discriminator.len())
        .any(|w| w == discriminator)
    {
        return true;
    }
    let Ok(d) = <[u8; 8]>::try_from(discriminator) else {
        return false;
    };
    let (low, high) = (&d[..4], &d[4..]);
    (0..code.len().saturating_sub(11)).any(|j| {
        &code[j..j + 4] == low
            && &code[j + 8..j + 12] == high
            && ((j >= 4 && code[j - 4] == LDDW) || code[j + 4] == HOR64)
    })
}

/// A value of an IDL type.
#[derive(Clone, Debug, PartialEq)]
pub enum Value {
    Bool(bool),
    Int(IntTy, i128),
    Float(f64),
    String(String),
    Bytes(Vec<u8>),
    Key(Pubkey),
    List(Vec<Value>),
    Option(Option<Box<Value>>),
    Struct(Vec<(String, Value)>),
    Tuple(Vec<Value>),
    Enum(u32, String, Box<Value>),
    Unit,
}

impl Value {
    /// A field of a struct by name.
    pub fn field(&self, name: &str) -> Option<&Value> {
        match self {
            Value::Struct(fields) => fields.iter().find(|(n, _)| n == name).map(|(_, v)| v),
            _ => None,
        }
    }

    /// The value as JSON for a record: integers as numbers when they fit, otherwise text;
    /// keys and enums by name.
    pub fn to_json(&self) -> Json {
        match self {
            Value::Bool(b) => json!(b),
            Value::Int(_, v) => {
                if let Ok(v) = u64::try_from(*v) {
                    json!(v)
                } else if let Ok(v) = i64::try_from(*v) {
                    json!(v)
                } else {
                    json!(v.to_string())
                }
            }
            Value::Float(f) => json!(f),
            Value::String(s) => json!(s),
            Value::Bytes(b) => json!(b),
            Value::Key(k) => json!(k.to_string()),
            Value::List(items) | Value::Tuple(items) => {
                Json::Array(items.iter().map(Value::to_json).collect())
            }
            Value::Option(None) => Json::Null,
            Value::Option(Some(v)) => v.to_json(),
            Value::Struct(fields) => Json::Object(
                fields
                    .iter()
                    .map(|(n, v)| (n.clone(), v.to_json()))
                    .collect(),
            ),
            Value::Enum(_, name, inner) => match inner.as_ref() {
                Value::Unit => json!(name),
                inner => json!({ name.clone(): inner.to_json() }),
            },
            Value::Unit => Json::Null,
        }
    }
}

/// Nesting deeper than this is refused, so a type that names itself cannot loop.
pub const MAX_DEPTH: usize = 12;

struct Reader<'a> {
    data: &'a [u8],
    at: usize,
    bytemuck: bool,
    packed: bool,
}

impl Reader<'_> {
    fn take(&mut self, n: usize) -> Result<&[u8], String> {
        let bytes = self
            .data
            .get(self.at..self.at + n)
            .ok_or("the account is shorter than its type")?;
        self.at += n;
        Ok(bytes)
    }

    fn align(&mut self, idl: &Idl, ty: &Ty) {
        if self.bytemuck && !self.packed {
            let a = alignment(idl, ty, 0);
            self.at = self.at.div_ceil(a) * a;
        }
    }

    fn read(&mut self, idl: &Idl, ty: &Ty, depth: usize) -> Result<Value, String> {
        if depth > MAX_DEPTH {
            return Err("the type nests too deep".into());
        }
        self.align(idl, ty);
        Ok(match ty {
            Ty::Bool => Value::Bool(self.take(1)?[0] != 0),
            Ty::Int(int) => {
                let bytes = self.take(int.bytes())?;
                let mut wide = [0u8; std::mem::size_of::<i128>()];
                wide[..bytes.len()].copy_from_slice(bytes);
                if int.signed && bytes.last().is_some_and(|b| b & 0x80 != 0) {
                    wide[bytes.len()..].fill(0xff);
                }
                Value::Int(*int, i128::from_le_bytes(wide))
            }
            Ty::F32 => Value::Float(f32::from_le_bytes(self.take(4)?.try_into().unwrap()) as f64),
            Ty::F64 => Value::Float(f64::from_le_bytes(self.take(8)?.try_into().unwrap())),
            Ty::Pubkey => Value::Key(Pubkey::new_from_array(self.take(32)?.try_into().unwrap())),
            Ty::String | Ty::Bytes | Ty::Vec(_) if self.bytemuck => {
                return Err("a bytemuck account cannot hold a variable length".into())
            }
            Ty::String => {
                let n = u32::from_le_bytes(self.take(4)?.try_into().unwrap()) as usize;
                Value::String(String::from_utf8_lossy(self.take(n)?).into_owned())
            }
            Ty::Bytes => {
                let n = u32::from_le_bytes(self.take(4)?.try_into().unwrap()) as usize;
                Value::Bytes(self.take(n)?.to_vec())
            }
            Ty::Vec(inner) => {
                let n = u32::from_le_bytes(self.take(4)?.try_into().unwrap()) as usize;
                if n > self.data.len() {
                    return Err("a vector is longer than the account".into());
                }
                Value::List(
                    (0..n)
                        .map(|_| self.read(idl, inner, depth + 1))
                        .collect::<Result<_, _>>()?,
                )
            }
            Ty::Array(inner, n) => Value::List(
                (0..*n)
                    .map(|_| self.read(idl, inner, depth + 1))
                    .collect::<Result<_, _>>()?,
            ),
            Ty::Option(inner) => match self.take(1)?[0] {
                0 => Value::Option(None),
                _ => Value::Option(Some(Box::new(self.read(idl, inner, depth + 1)?))),
            },
            Ty::COption(inner) => match self.take(4)?[0] {
                0 => {
                    self.read(idl, inner, depth + 1)?;
                    Value::Option(None)
                }
                _ => Value::Option(Some(Box::new(self.read(idl, inner, depth + 1)?))),
            },
            Ty::Defined(name) => self.defined(idl, name, depth + 1)?,
        })
    }

    fn defined(&mut self, idl: &Idl, name: &str, depth: usize) -> Result<Value, String> {
        let def = idl
            .types
            .get(name)
            .ok_or_else(|| format!("the IDL does not define {name}"))?;
        let start = self.at;
        let value = self.shape(idl, &def.shape, depth)?;
        if self.bytemuck && !self.packed {
            let a = alignment(idl, &Ty::Defined(name.to_string()), 0);
            self.at = start + (self.at - start).div_ceil(a) * a;
        }
        Ok(value)
    }

    fn shape(&mut self, idl: &Idl, shape: &Shape, depth: usize) -> Result<Value, String> {
        Ok(match shape {
            Shape::Struct(fields) => Value::Struct(
                fields
                    .iter()
                    .map(|f| Ok((f.name.clone(), self.read(idl, &f.ty, depth)?)))
                    .collect::<Result<_, String>>()?,
            ),
            Shape::Tuple(tys) => Value::Tuple(
                tys.iter()
                    .map(|t| self.read(idl, t, depth))
                    .collect::<Result<_, _>>()?,
            ),
            Shape::Alias(ty) => self.read(idl, ty, depth)?,
            Shape::Unit => Value::Unit,
            Shape::Enum(_) if self.bytemuck => {
                return Err("a bytemuck account cannot hold an enum Canary reads".into())
            }
            Shape::Enum(variants) => {
                let tag = self.take(1)?[0] as usize;
                let (name, inner) = variants
                    .get(tag)
                    .ok_or_else(|| format!("variant {tag} is not in the IDL"))?;
                Value::Enum(
                    tag as u32,
                    name.clone(),
                    Box::new(self.shape(idl, inner, depth)?),
                )
            }
        })
    }
}

/// A type's alignment as `repr(C)` lays it out on SBF.
fn alignment(idl: &Idl, ty: &Ty, depth: usize) -> usize {
    if depth > MAX_DEPTH {
        return 1;
    }
    match ty {
        Ty::Bool | Ty::Pubkey | Ty::String | Ty::Bytes => 1,
        Ty::Int(int) => int.bytes().min(std::mem::size_of::<i128>()),
        Ty::F32 => 4,
        Ty::F64 => 8,
        Ty::Array(inner, _) | Ty::Option(inner) | Ty::COption(inner) | Ty::Vec(inner) => {
            alignment(idl, inner, depth + 1)
        }
        Ty::Defined(name) => match idl.types.get(name) {
            Some(def) if def.packed => 1,
            Some(TypeDef {
                shape: Shape::Struct(fields),
                ..
            }) => fields
                .iter()
                .map(|f| alignment(idl, &f.ty, depth + 1))
                .max()
                .unwrap_or(1),
            Some(TypeDef {
                shape: Shape::Tuple(tys),
                ..
            }) => tys
                .iter()
                .map(|t| alignment(idl, t, depth + 1))
                .max()
                .unwrap_or(1),
            Some(TypeDef {
                shape: Shape::Alias(t),
                ..
            }) => alignment(idl, t, depth + 1),
            _ => 1,
        },
    }
}

fn mismatch(ty: &Ty, value: &Value) -> String {
    format!("{value:?} is not a value of {}", ty.words())
}

fn encode(
    idl: &Idl,
    ty: &Ty,
    value: &Value,
    out: &mut Vec<u8>,
    depth: usize,
) -> Result<(), String> {
    if depth > MAX_DEPTH {
        return Err("the type nests too deep".into());
    }
    match (ty, value) {
        (Ty::Bool, Value::Bool(b)) => out.push(*b as u8),
        (Ty::Int(int), Value::Int(_, v)) => {
            if *v < int.min() || *v > int.max() {
                return Err(format!("{v} does not fit {}", ty.words()));
            }
            out.extend_from_slice(&v.to_le_bytes()[..int.bytes()]);
        }
        (Ty::F32, Value::Float(f)) => out.extend_from_slice(&(*f as f32).to_le_bytes()),
        (Ty::F64, Value::Float(f)) => out.extend_from_slice(&f.to_le_bytes()),
        (Ty::Pubkey, Value::Key(k)) => out.extend_from_slice(k.as_ref()),
        (Ty::String, Value::String(s)) => {
            out.extend_from_slice(&(s.len() as u32).to_le_bytes());
            out.extend_from_slice(s.as_bytes());
        }
        (Ty::Bytes, Value::Bytes(b)) => {
            out.extend_from_slice(&(b.len() as u32).to_le_bytes());
            out.extend_from_slice(b);
        }
        (Ty::Vec(inner), Value::List(items)) => {
            out.extend_from_slice(&(items.len() as u32).to_le_bytes());
            for item in items {
                encode(idl, inner, item, out, depth + 1)?;
            }
        }
        (Ty::Array(inner, n), Value::List(items)) if items.len() == *n => {
            for item in items {
                encode(idl, inner, item, out, depth + 1)?;
            }
        }
        (Ty::Option(inner), Value::Option(v)) => match v {
            None => out.push(0),
            Some(v) => {
                out.push(1);
                encode(idl, inner, v, out, depth + 1)?;
            }
        },
        (Ty::COption(inner), Value::Option(v)) => match v {
            None => {
                out.extend_from_slice(&[0; 4]);
                let mut zero = vec![];
                encode(
                    idl,
                    inner,
                    &zero_of(idl, inner, depth + 1)?,
                    &mut zero,
                    depth + 1,
                )?;
                out.extend_from_slice(&zero);
            }
            Some(v) => {
                out.extend_from_slice(&[1, 0, 0, 0]);
                encode(idl, inner, v, out, depth + 1)?;
            }
        },
        (Ty::Defined(name), value) => {
            let def = idl
                .types
                .get(name)
                .ok_or_else(|| format!("the IDL does not define {name}"))?;
            encode_shape(idl, &def.shape, value, out, depth + 1)?;
        }
        (ty, value) => return Err(mismatch(ty, value)),
    }
    Ok(())
}

fn encode_shape(
    idl: &Idl,
    shape: &Shape,
    value: &Value,
    out: &mut Vec<u8>,
    depth: usize,
) -> Result<(), String> {
    match (shape, value) {
        (Shape::Struct(fields), Value::Struct(values)) if fields.len() == values.len() => {
            for (f, (_, v)) in fields.iter().zip(values) {
                encode(idl, &f.ty, v, out, depth)?;
            }
        }
        (Shape::Tuple(tys), Value::Tuple(values)) if tys.len() == values.len() => {
            for (t, v) in tys.iter().zip(values) {
                encode(idl, t, v, out, depth)?;
            }
        }
        (Shape::Alias(ty), value) => encode(idl, ty, value, out, depth)?,
        (Shape::Unit, Value::Unit) => {}
        (Shape::Enum(variants), Value::Enum(tag, _, inner)) => {
            let (_, inner_shape) = variants
                .get(*tag as usize)
                .ok_or_else(|| format!("variant {tag} is not in the IDL"))?;
            out.push(*tag as u8);
            encode_shape(idl, inner_shape, inner, out, depth)?;
        }
        _ => return Err(format!("{value:?} does not have the shape {shape:?}")),
    }
    Ok(())
}

/// The all-zero value of `ty`: false, zero, the all-zero key, empty, `None`; a struct of
/// zeroes; an enum's first variant.
pub fn zero_of(idl: &Idl, ty: &Ty, depth: usize) -> Result<Value, String> {
    if depth > MAX_DEPTH {
        return Err("the type nests too deep".into());
    }
    Ok(match ty {
        Ty::Bool => Value::Bool(false),
        Ty::Int(int) => Value::Int(*int, 0),
        Ty::F32 | Ty::F64 => Value::Float(0.0),
        Ty::String => Value::String(String::new()),
        Ty::Bytes => Value::Bytes(vec![]),
        Ty::Pubkey => Value::Key(Pubkey::default()),
        Ty::Option(_) | Ty::COption(_) => Value::Option(None),
        Ty::Vec(_) => Value::List(vec![]),
        Ty::Array(inner, n) => Value::List(
            (0..*n)
                .map(|_| zero_of(idl, inner, depth + 1))
                .collect::<Result<_, _>>()?,
        ),
        Ty::Defined(name) => {
            let def = idl
                .types
                .get(name)
                .ok_or_else(|| format!("the IDL does not define {name}"))?;
            zero_shape(idl, &def.shape, depth + 1)?
        }
    })
}

fn zero_shape(idl: &Idl, shape: &Shape, depth: usize) -> Result<Value, String> {
    Ok(match shape {
        Shape::Struct(fields) => Value::Struct(
            fields
                .iter()
                .map(|f| Ok((f.name.clone(), zero_of(idl, &f.ty, depth)?)))
                .collect::<Result<_, String>>()?,
        ),
        Shape::Tuple(tys) => Value::Tuple(
            tys.iter()
                .map(|t| zero_of(idl, t, depth))
                .collect::<Result<_, _>>()?,
        ),
        Shape::Alias(ty) => zero_of(idl, ty, depth)?,
        Shape::Unit => Value::Unit,
        Shape::Enum(variants) => {
            let (name, inner) = variants.first().ok_or("an enum without variants")?;
            Value::Enum(0, name.clone(), Box::new(zero_shape(idl, inner, depth)?))
        }
    })
}
