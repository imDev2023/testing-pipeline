//! `custom_instructions`: lists every instruction in the strategy's code beyond Pipeline's
//! six, each with how often it has been called and by which signers (`CANARY-18`). Noted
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
    /// How many times it has been called up to the snapshot's slot; absent, and not read, when
    /// the list is not counted.
    #[serde(default)]
    pub calls: u64,
    /// The signers that have called it; absent, and not read, when the list is not counted.
    #[serde(default)]
    pub signers: Vec<String>,
}

/// A strategy version's instructions, as `terminal-api` stores them.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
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

/// Pipeline's six instructions, as names compare: lower case without underscores.
const PIPELINE_SIX: [&str; 6] = [
    "pipelineinitmarket",
    "pipelinemarketinfo",
    "pipelineresolveaccounts",
    "pipelinequote",
    "pipelineswap",
    "pipelineseedliquidity",
];

fn is_pipelines(name: &str) -> bool {
    let plain: String = name
        .chars()
        .filter(|c| *c != '_')
        .map(|c| c.to_ascii_lowercase())
        .collect();
    PIPELINE_SIX.contains(&plain.as_str())
}

fn plural(n: usize, one: &str, many: &str) -> String {
    format!("{n} {}", if n == 1 { one } else { many })
}

/// One counted instruction as the note names it: how often it was called, and by how many
/// signers, or by none when only programs called it (a program signing for its own address in a
/// CPI is not a transaction signer).
fn called(i: &InstructionCalls) -> String {
    match (i.calls, i.signers.len()) {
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
        "Instructions beyond Pipeline's six: none found, because the program is not built with Anchor, so its instructions cannot be named.".to_string()
    } else if custom.is_empty() {
        "The strategy has no instructions beyond Pipeline's six.".to_string()
    } else if !list.counted {
        let names: Vec<&str> = custom.iter().map(|i| i.name.as_str()).collect();
        format!(
            "The strategy has {} beyond Pipeline's six, which Canary does not call: {}. Their calls are not counted, because Aviary had not yet read the strategy's history up to this slot.",
            plural(custom.len(), "instruction", "instructions"),
            names.join(", ")
        )
    } else {
        let each: Vec<String> = custom.iter().map(|i| called(i)).collect();
        format!(
            "The strategy has {} beyond Pipeline's six, which Canary does not call: {}.",
            plural(custom.len(), "instruction", "instructions"),
            each.join(", ")
        )
    };
    Verdict::new(Outcome::Noted, reason, inputs, numbers)
}
