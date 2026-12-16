//! `custom_instructions`: lists every instruction in the strategy's code beyond Pipeline's
//! own, each with how often it has been called and by which signers (`CANARY-18`). Noted
//! only: Canary v1 never calls them.
//!
//! The list is not worked out here (`PIPESCOPE-92`): `terminal-api` works it out once per
//! strategy version when the indexer records it, with the callers from the indexer's history,
//! and the `CanaryRun` Durable Object posts it in the snapshot ([`StrategyInstructions`]), with
//! the calls up to the snapshot's slot. When the indexer had not read the strategy's calls that
//! far, the list carries only names and the note says their calls are not counted, never "never
//! called" (`CANARY-50`). A run given no list is "not run".

use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::record::{Outcome, Verdict};

/// One instruction compiled into the strategy, with its callers.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct InstructionCalls {
    /// Its name as Anchor compiles it in ("Instruction: Name").
    pub name: String,
    /// How many times it has been called up to the snapshot's slot; required in a counted list,
    /// absent in one that is not.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub calls: Option<u64>,
    /// The signers that have called it; absent in a list that is not counted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub signers: Option<Vec<String>>,
}

/// A strategy version's instructions, as `terminal-api` stores them. A counted list whose
/// instruction lacks its calls is refused, so a missing count never reads as "never called".
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "UncheckedInstructions")]
pub struct StrategyInstructions {
    /// Whether the program is built with Anchor; when not, no names can be found.
    pub anchor: bool,
    /// Whether each instruction carries its calls up to the snapshot's slot; false when the
    /// indexer had not read the strategy's calls that far. A list without it was counted.
    #[serde(default = "counted_by_default")]
    pub counted: bool,
    /// Every instruction found, Pipeline's own included.
    #[serde(default)]
    pub instructions: Vec<InstructionCalls>,
}

fn counted_by_default() -> bool {
    true
}

/// [`StrategyInstructions`] as posted, before its counts are checked.
#[derive(Deserialize)]
struct UncheckedInstructions {
    anchor: bool,
    #[serde(default = "counted_by_default")]
    counted: bool,
    #[serde(default)]
    instructions: Vec<InstructionCalls>,
}

impl TryFrom<UncheckedInstructions> for StrategyInstructions {
    type Error = String;

    fn try_from(list: UncheckedInstructions) -> Result<Self, String> {
        if list.counted {
            if let Some(i) = list.instructions.iter().find(|i| i.calls.is_none()) {
                return Err(format!(
                    "the instruction list is counted, but {} has no calls",
                    i.name
                ));
            }
        }
        Ok(Self {
            anchor: list.anchor,
            counted: list.counted,
            instructions: list.instructions,
        })
    }
}

/// Pipeline's own instructions, every one `pipeline-strategy-interface` defines in its
/// `discriminator` module (the five every strategy answers, then the optional
/// `pipeline_seed_liquidity` and, since 0.1.2 of Pipeline 0.5.1, `pipeline_check_seed`), by
/// their snake-case names; a unit test holds each to the crate's discriminator
/// (`PIPESCOPE-332`).
const PIPELINE_OWN: [&str; 7] = [
    "pipeline_init_market",
    "pipeline_market_info",
    "pipeline_resolve_accounts",
    "pipeline_quote",
    "pipeline_swap",
    "pipeline_seed_liquidity",
    "pipeline_check_seed",
];

/// Lower case without underscores, so "PipelineCheckSeed" as Anchor logs it meets
/// "pipeline_check_seed".
fn plain(name: &str) -> String {
    name.chars()
        .filter(|c| *c != '_')
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

fn is_pipelines(name: &str) -> bool {
    let name = plain(name);
    PIPELINE_OWN.iter().any(|own| plain(own) == name)
}

fn plural(n: usize, one: &str, many: &str) -> String {
    format!("{n} {}", if n == 1 { one } else { many })
}

/// One counted instruction as the note names it: how often it was called, and by how many
/// signers, or by none when only programs called it (a program signing for its own address in a
/// CPI is not a transaction signer).
fn called(i: &InstructionCalls) -> String {
    let calls = i.calls.unwrap_or_default();
    let signers = i.signers.as_ref().map_or(0, Vec::len);
    match (calls, signers) {
        (0, _) => format!("{} (never called)", i.name),
        (calls, 0) => format!(
            "{} (called {}, by no signer)",
            i.name,
            plural(calls as usize, "time", "times")
        ),
        (calls, signers) => format!(
            "{} (called {} by {})",
            i.name,
            plural(calls as usize, "time", "times"),
            plural(signers, "signer", "signers")
        ),
    }
}

pub fn judge(list: Option<&StrategyInstructions>) -> Verdict {
    let Some(list) = list else {
        return Verdict::not_run(
            "Not run: the run was given no instruction list; terminal-api works it out once per strategy version and the snapshot carries it.",
        );
    };
    let custom: Vec<&InstructionCalls> = list
        .instructions
        .iter()
        .filter(|i| !is_pipelines(&i.name))
        .collect();
    let inputs = json!({ "source": "the strategy version's instruction list, from terminal-api" });
    let numbers = if list.counted {
        json!({ "anchor": list.anchor, "counted": true, "instructions": custom })
    } else {
        let names: Vec<_> = custom.iter().map(|i| json!({ "name": i.name })).collect();
        json!({ "anchor": list.anchor, "counted": false, "instructions": names })
    };
    let reason = if !list.anchor {
        "Instructions beyond Pipeline's own: none found, because the program is not built with Anchor, so its instructions cannot be named.".to_string()
    } else if custom.is_empty() {
        "The strategy has no instructions beyond Pipeline's own.".to_string()
    } else if !list.counted {
        let names: Vec<&str> = custom.iter().map(|i| i.name.as_str()).collect();
        format!(
            "The strategy has {} beyond Pipeline's own, which Canary does not call: {}. Their calls are not counted: Aviary could not read the strategy's history up to this slot in time for this run.",
            plural(custom.len(), "instruction", "instructions"),
            names.join(", ")
        )
    } else {
        let each: Vec<String> = custom.iter().map(|i| called(i)).collect();
        format!(
            "The strategy has {} beyond Pipeline's own, which Canary does not call: {}.",
            plural(custom.len(), "instruction", "instructions"),
            each.join(", ")
        )
    };
    Verdict::new(Outcome::Noted, reason, inputs, numbers)
}

#[cfg(test)]
mod tests {
    use super::*;
    use pipeline_strategy_interface::discriminator;
    use sha2::{Digest, Sha256};

    fn anchor(snake: &str) -> [u8; 8] {
        let digest = Sha256::digest(format!("global:{snake}").as_bytes());
        digest[..8].try_into().unwrap()
    }

    #[test]
    fn pipelines_own_are_the_interface_crates_instructions() {
        let interface = [
            discriminator::INIT_MARKET,
            discriminator::MARKET_INFO,
            discriminator::RESOLVE_ACCOUNTS,
            discriminator::QUOTE,
            discriminator::SWAP,
            discriminator::SEED_LIQUIDITY,
            discriminator::CHECK_SEED,
        ];
        assert_eq!(PIPELINE_OWN.map(anchor), interface);
    }

    fn listed(names: &[&str]) -> StrategyInstructions {
        StrategyInstructions {
            anchor: true,
            counted: true,
            instructions: names
                .iter()
                .map(|name| InstructionCalls {
                    name: name.to_string(),
                    calls: Some(0),
                    signers: Some(vec![]),
                })
                .collect(),
        }
    }

    #[test]
    fn pipeline_check_seed_is_pipelines_own_and_not_noted() {
        let verdict = judge(Some(&listed(&[
            "PipelineSwap",
            "PipelineSeedLiquidity",
            "PipelineCheckSeed",
        ])));
        assert_eq!(
            verdict.reason,
            "The strategy has no instructions beyond Pipeline's own."
        );
        let verdict = judge(Some(&listed(&["PipelineCheckSeed", "Deposit"])));
        assert_eq!(
            verdict.reason,
            "The strategy has 1 instruction beyond Pipeline's own, which Canary does not call: Deposit (never called)."
        );
        assert_eq!(
            verdict.numbers["instructions"],
            json!([{ "name": "Deposit", "calls": 0, "signers": [] }])
        );
    }
}
