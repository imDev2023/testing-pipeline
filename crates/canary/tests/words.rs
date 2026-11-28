//! How Canary's sentences write numbers and mints (#244): amounts as the site writes them,
//! from the cases the site's own formatter is tested against
//! (`apps/terminal-web/test/fixtures/token-amounts.json`, checked by its `format.test.ts`).

use canary::words;
use serde_json::Value;

#[test]
fn amounts_read_as_the_site_writes_them() {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../apps/terminal-web/test/fixtures/token-amounts.json"
    );
    let cases: Vec<Value> = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    assert!(cases.len() > 30);
    for case in cases {
        let units: u64 = case["units"].as_str().unwrap().parse().unwrap();
        let decimals = case["decimals"].as_u64().unwrap() as u8;
        assert_eq!(
            words::amount(units, decimals),
            case["words"].as_str().unwrap(),
            "{units} at {decimals} decimals"
        );
    }
}

#[test]
fn one_whole_token_is_a_token() {
    assert_eq!(words::tokens(1_000_000, 6), "1 token");
    assert_eq!(words::tokens(277_002_875_954, 6), "277,000 tokens");
}
