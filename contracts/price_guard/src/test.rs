#![cfg(test)]

extern crate std;

use soroban_sdk::{
    contract, contractimpl,
    testutils::{Address as _, Ledger as _},
    Address, Env, Symbol, U256,
};

use crate::{
    AssetGuardPolicy, GuardError, OracleKind, OracleSourceConfig, OrbitPriceGuard,
    OrbitPriceGuardClient, RedStonePriceData, Sep40Asset, Sep40PriceData,
};

#[contract]
pub struct MockSep40Oracle;

#[contractimpl]
impl MockSep40Oracle {
    pub fn decimals(_env: Env) -> u32 {
        14
    }

    pub fn lastprice(env: Env, _asset: Sep40Asset) -> Option<Sep40PriceData> {
        Some(Sep40PriceData {
            // $0.4200000 at 14 decimals = 42_000_000_000_000
            price: 42_000_000_000_000,
            timestamp: env.ledger().timestamp(),
        })
    }
}

#[contract]
pub struct MockRedStoneFeed;

#[contractimpl]
impl MockRedStoneFeed {
    pub fn decimals(_env: Env) -> u64 {
        8
    }

    pub fn read_price_data(env: Env) -> RedStonePriceData {
        // $0.4220000 at 8 decimals = 42_200_000, millisecond write_timestamp
        RedStonePriceData {
            package_timestamp: env.ledger().timestamp() * 1000,
            price: U256::from_u128(&env, 42_200_000),
            write_timestamp: env.ledger().timestamp() * 1000,
        }
    }
}

#[contract]
pub struct BrokenOracle;

#[contractimpl]
impl BrokenOracle {
    pub fn decimals(_env: Env) -> u32 {
        panic!("oracle offline")
    }
}

fn setup_guard<'a>(env: &'a Env) -> (Address, OrbitPriceGuardClient<'a>) {
    env.mock_all_auths();
    env.ledger().set_timestamp(1_765_500_000);
    let admin = Address::generate(env);
    let contract_id = env.register(OrbitPriceGuard, (admin.clone(),));
    (admin, OrbitPriceGuardClient::new(env, &contract_id))
}

#[test]
fn test_multi_oracle_cross_contract_median_and_usd_quote() {
    let env = Env::default();
    let (admin, client) = setup_guard(&env);
    let sym = Symbol::new(&env, "XLM");

    let sep40_id = env.register(MockSep40Oracle, ());
    let redstone_id = env.register(MockRedStoneFeed, ());
    let broken_id = env.register(BrokenOracle, ());

    client.configure_asset(
        &sym,
        &AssetGuardPolicy {
            max_staleness_secs: 600,
            max_deviation_bps: 300, // 3.00%
            min_quorum: 3,
            asset_decimals: 7,
            circuit_open: false,
        },
    );

    client.register_source(
        &sym,
        &OracleSourceConfig {
            source_id: 1,
            kind: OracleKind::Sep40Reflector,
            contract_addr: sep40_id,
            remote_symbol: sym.clone(),
            enabled: true,
        },
    );
    client.register_source(
        &sym,
        &OracleSourceConfig {
            source_id: 2,
            kind: OracleKind::RedStoneFeed,
            contract_addr: redstone_id,
            remote_symbol: sym.clone(),
            enabled: true,
        },
    );
    client.register_source(
        &sym,
        &OracleSourceConfig {
            source_id: 3,
            kind: OracleKind::PushFeed,
            contract_addr: admin.clone(),
            remote_symbol: sym.clone(),
            enabled: true,
        },
    );
    // Fourth source fails at runtime; quorum of 3 must still succeed cleanly.
    client.register_source(
        &sym,
        &OracleSourceConfig {
            source_id: 4,
            kind: OracleKind::Sep40Reflector,
            contract_addr: broken_id,
            remote_symbol: sym.clone(),
            enabled: true,
        },
    );

    client.push_price(&admin, &sym, &3, &4_180_000, &1_765_500_000);

    // Readings normalized to 7 decimals: 4_180_000 ($0.418), 4_200_000 ($0.420), 4_220_000 ($0.422)
    let quote = client.evaluate_price(&sym);
    assert_eq!(quote.median_price_7d, 4_200_000);
    assert_eq!(quote.min_price_7d, 4_180_000);
    assert_eq!(quote.max_price_7d, 4_220_000);
    assert_eq!(quote.active_sources, 3);
    // (4_220_000 - 4_180_000) * 10_000 / 4_200_000 = 95 bps
    assert_eq!(quote.spread_bps, 95);

    // 100 XLM (1_000_000_000 stroops) * $0.42 = $42.00 (420_000_000 at 7 decimals)
    let usd = client.quote_usd_value(&sym, &1_000_000_000);
    assert_eq!(usd, 420_000_000);
}

#[test]
fn test_deviation_trips_circuit_breaker_and_staleness_blocks_quorum() {
    let env = Env::default();
    let (admin, client) = setup_guard(&env);
    let sym = Symbol::new(&env, "BTC");

    client.configure_asset(
        &sym,
        &AssetGuardPolicy {
            max_staleness_secs: 300,
            max_deviation_bps: 200, // 2%
            min_quorum: 2,
            asset_decimals: 8,
            circuit_open: false,
        },
    );

    for sid in [1_u32, 2_u32, 3_u32] {
        client.register_source(
            &sym,
            &OracleSourceConfig {
                source_id: sid,
                kind: OracleKind::PushFeed,
                contract_addr: admin.clone(),
                remote_symbol: sym.clone(),
                enabled: true,
            },
        );
    }

    let now = 1_765_500_000_u64;
    client.push_price(&admin, &sym, &1, &950_000_000_000, &now); // $95,000
    client.push_price(&admin, &sym, &2, &951_000_000_000, &now); // $95,100
    client.push_price(&admin, &sym, &3, &650_000_000_000, &now); // Flash-crash outlier $65,000

    assert_eq!(
        client.try_evaluate_price(&sym),
        Err(Ok(GuardError::PriceDeviationTooHigh))
    );

    // Bring source 3 back in line, then test manual circuit breaker and staleness.
    client.push_price(&admin, &sym, &3, &952_000_000_000, &now);
    assert_eq!(client.evaluate_price(&sym).median_price_7d, 951_000_000_000);

    client.set_circuit_breaker(&sym, &true);
    assert_eq!(
        client.try_evaluate_price(&sym),
        Err(Ok(GuardError::CircuitBreakerOpen))
    );

    client.set_circuit_breaker(&sym, &false);
    env.ledger().set_timestamp(now + 301);
    assert_eq!(
        client.try_evaluate_price(&sym),
        Err(Ok(GuardError::InsufficientOracleQuorum))
    );
}
