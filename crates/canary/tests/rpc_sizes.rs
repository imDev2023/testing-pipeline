//! A run on RPC sizes a transfer hook's accounts before reading them (`CANARY-77`), so an
//! account too large for the budget is never downloaded: the size comes from
//! `getMultipleAccounts` with an empty `dataSlice`, as `pipeline-check`'s RPC source reads it.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::sync::{Arc, Mutex};

use base64::Engine;
use canary::RpcAccounts;
use pipeline_check::AccountSource;
use pipeline_client::{Pubkey, BPF_LOADER_UPGRADEABLE_ID};
use serde_json::{json, Value};

/// A large account, a program and an address that holds nothing.
const LARGE: usize = 10 << 20;
const PROGRAM_LEN: usize = 36;

/// What the mock RPC served: for each `getMultipleAccounts`, the addresses it was asked
/// for and whether it sent their data.
#[derive(Default)]
struct Served {
    reads: Vec<(Vec<String>, bool)>,
}

/// A JSON-RPC server on a local port that answers `getMultipleAccounts` for `large` and
/// `program`, with `space` and the data unless a `dataSlice` asks for none.
fn mock_rpc(large: Pubkey, program: Pubkey) -> (String, Arc<Mutex<Served>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let served = Arc::new(Mutex::new(Served::default()));
    let log = served.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut length = 0;
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if line == "\r\n" || line.is_empty() {
                    break;
                }
                if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    length = value.trim().parse().unwrap();
                }
            }
            let mut body = vec![0; length];
            reader.read_exact(&mut body).unwrap();
            let request: Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(request["method"], "getMultipleAccounts");
            let keys: Vec<String> = request["params"][0]
                .as_array()
                .unwrap()
                .iter()
                .map(|k| k.as_str().unwrap().to_string())
                .collect();
            let with_data = request["params"][1]["dataSlice"]["length"] != 0;
            let values: Vec<Value> = keys
                .iter()
                .map(|key| {
                    let (len, owner, executable) = if *key == large.to_string() {
                        (LARGE, Pubkey::new_unique(), false)
                    } else if *key == program.to_string() {
                        (PROGRAM_LEN, BPF_LOADER_UPGRADEABLE_ID, true)
                    } else {
                        return Value::Null;
                    };
                    let data = if with_data {
                        base64::engine::general_purpose::STANDARD.encode(vec![0u8; len])
                    } else {
                        String::new()
                    };
                    json!({
                        "lamports": 1,
                        "owner": owner.to_string(),
                        "executable": executable,
                        "rentEpoch": 0,
                        "space": len,
                        "data": [data, "base64"],
                    })
                })
                .collect();
            log.lock().unwrap().reads.push((keys, with_data));
            let answer = json!({
                "jsonrpc": "2.0",
                "id": request["id"],
                "result": { "context": { "slot": 1 }, "value": values },
            })
            .to_string();
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{answer}",
                answer.len()
            )
            .unwrap();
        }
    });
    (url, served)
}

#[test]
fn an_rpc_source_sizes_accounts_without_downloading_them() {
    let (large, program, absent) = (
        Pubkey::new_unique(),
        Pubkey::new_unique(),
        Pubkey::new_unique(),
    );
    let (url, served) = mock_rpc(large, program);
    let mut source = RpcAccounts::new(&url).unwrap();

    let sizes = source.account_sizes(&[large, absent], usize::MAX).unwrap();

    assert_eq!(sizes[0].map(|s| s.len), Some(LARGE));
    assert_eq!(sizes[1], None);
    let reads = std::mem::take(&mut served.lock().unwrap().reads);
    assert_eq!(reads.len(), 1, "one call");
    assert!(!reads[0].1, "no data sent");
    assert_eq!(source.calls(), 1);
}

/// Programs read once are kept for a sweep's later markets, and sized from what was kept.
#[test]
fn an_rpc_source_sizes_a_program_it_read_without_asking_again() {
    let (large, program) = (Pubkey::new_unique(), Pubkey::new_unique());
    let (url, served) = mock_rpc(large, program);
    let mut source = RpcAccounts::new(&url).unwrap();
    source.get_accounts(&[program]).unwrap();
    let calls = source.calls();

    let sizes = source.account_sizes(&[program], usize::MAX).unwrap();

    let size = sizes[0].expect("the program");
    assert_eq!(size.len, PROGRAM_LEN);
    assert!(size.executable);
    assert_eq!(size.owner, BPF_LOADER_UPGRADEABLE_ID);
    assert_eq!(served.lock().unwrap().reads.len(), 1, "only the first read");
    assert_eq!(source.calls(), calls);
}
