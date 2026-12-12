#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contractmeta, contracttype, vec,
    Address, Env, IntoVal, Symbol, Vec, I256, U256,
};

contractmeta!(key = "binver", val = "1.0.0");
contractmeta!(key = "project", val = "OrbitGuard Protocol 30 Price Guard");

pub const PRICE_DECIMALS: u32 = 7;
pub const PRICE_SCALE: i128 = 10_000_000;
const MAX_SOURCES_PER_ASSET: usize = 5;
const MAX_FUTURE_SKEW_SECS: u64 = 60;
const DAY_IN_LEDGERS: u32 = 17_280;
const BUMP_THRESHOLD: u32 = 30 * DAY_IN_LEDGERS;
const BUMP_TO: u32 = 120 * DAY_IN_LEDGERS;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum GuardError {
    NotInitialized = 1,
    Unauthorized = 2,
    AssetNotConfigured = 3,
    InvalidPolicy = 4,
    TooManySources = 5,
    InvalidPrice = 6,
    FutureTimestamp = 7,
    CircuitBreakerOpen = 8,
    InsufficientOracleQuorum = 9,
    PriceDeviationTooHigh = 10,
    NegativeAmount = 11,
    MathOverflow = 12,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum OracleKind {
    PushFeed = 0,
    Sep40Reflector = 1,
    RedStoneFeed = 2,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OracleSourceConfig {
    pub source_id: u32,
    pub kind: OracleKind,
    pub contract_addr: Address,
    pub remote_symbol: Symbol,
    pub enabled: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AssetGuardPolicy {
    pub max_staleness_secs: u64,
    pub max_deviation_bps: u32,
    pub min_quorum: u32,
    pub asset_decimals: u32,
    pub circuit_open: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PushedReading {
    pub price_7d: i128,
    pub timestamp: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GuardQuote {
    pub symbol: Symbol,
    pub median_price_7d: i128,
    pub min_price_7d: i128,
    pub max_price_7d: i128,
    pub spread_bps: u32,
    pub active_sources: u32,
    pub evaluated_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Sep40Asset {
    Stellar(Address),
    Other(Symbol),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Sep40PriceData {
    pub price: i128,
    pub timestamp: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RedStonePriceData {
    pub package_timestamp: u64,
    pub price: U256,
    pub write_timestamp: u64,
}

#[contracttype]
#[derive(Clone)]
pub enum GuardDataKey {
    Admin,
    Feeder(Address),
    Policy(Symbol),
    Sources(Symbol),
    PushedPrice(Symbol, u32),
}

#[contractevent]
pub struct PricePushed {
    #[topic]
    pub symbol: Symbol,
    #[topic]
    pub source_id: u32,
    pub price_7d: i128,
    pub timestamp: u64,
}

#[contractevent]
pub struct CircuitToggled {
    #[topic]
    pub symbol: Symbol,
    pub circuit_open: bool,
}

#[contract]
pub struct OrbitPriceGuard;

#[contractimpl]
impl OrbitPriceGuard {
    pub fn __constructor(env: Env, admin: Address) {
        env.storage().instance().set(&GuardDataKey::Admin, &admin);
        env.storage()
            .instance()
            .set(&GuardDataKey::Feeder(admin.clone()), &true);
        extend_instance(&env);
    }

    pub fn set_feeder(env: Env, feeder: Address, allowed: bool) -> Result<(), GuardError> {
        require_admin(&env)?;
        let key = GuardDataKey::Feeder(feeder);
        if allowed {
            env.storage().instance().set(&key, &true);
        } else {
            env.storage().instance().remove(&key);
        }
        extend_instance(&env);
        Ok(())
    }

    pub fn configure_asset(
        env: Env,
        symbol: Symbol,
        policy: AssetGuardPolicy,
    ) -> Result<(), GuardError> {
        require_admin(&env)?;
        if policy.min_quorum == 0
            || policy.min_quorum as usize > MAX_SOURCES_PER_ASSET
            || policy.asset_decimals > 18
            || policy.max_staleness_secs == 0
        {
            return Err(GuardError::InvalidPolicy);
        }
        let key = GuardDataKey::Policy(symbol);
        env.storage().persistent().set(&key, &policy);
        env.storage()
            .persistent()
            .extend_ttl(&key, BUMP_THRESHOLD, BUMP_TO);
        extend_instance(&env);
        Ok(())
    }

    pub fn register_source(
        env: Env,
        symbol: Symbol,
        source: OracleSourceConfig,
    ) -> Result<(), GuardError> {
        require_admin(&env)?;
        let key = GuardDataKey::Sources(symbol);
        let current: Vec<OracleSourceConfig> = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| Vec::new(&env));

        let mut updated = Vec::new(&env);
        let mut replaced = false;
        for item in current.iter() {
            if item.source_id == source.source_id {
                updated.push_back(source.clone());
                replaced = true;
            } else {
                updated.push_back(item);
            }
        }
        if !replaced {
            if updated.len() as usize >= MAX_SOURCES_PER_ASSET {
                return Err(GuardError::TooManySources);
            }
            updated.push_back(source);
        }

        env.storage().persistent().set(&key, &updated);
        env.storage()
            .persistent()
            .extend_ttl(&key, BUMP_THRESHOLD, BUMP_TO);
        extend_instance(&env);
        Ok(())
    }

    pub fn push_price(
        env: Env,
        caller: Address,
        symbol: Symbol,
        source_id: u32,
        price_7d: i128,
        timestamp: u64,
    ) -> Result<(), GuardError> {
        caller.require_auth();
        let is_feeder: bool = env
            .storage()
            .instance()
            .get(&GuardDataKey::Feeder(caller))
            .unwrap_or(false);
        if !is_feeder {
            return Err(GuardError::Unauthorized);
        }
        if price_7d <= 0 {
            return Err(GuardError::InvalidPrice);
        }
        let now = env.ledger().timestamp();
        if timestamp > now.saturating_add(MAX_FUTURE_SKEW_SECS) {
            return Err(GuardError::FutureTimestamp);
        }

        let key = GuardDataKey::PushedPrice(symbol.clone(), source_id);
        let reading = PushedReading {
            price_7d,
            timestamp,
        };
        env.storage().persistent().set(&key, &reading);
        env.storage()
            .persistent()
            .extend_ttl(&key, BUMP_THRESHOLD, BUMP_TO);
        extend_instance(&env);

        PricePushed {
            symbol,
            source_id,
            price_7d,
            timestamp,
        }
        .publish(&env);
        Ok(())
    }

    pub fn set_circuit_breaker(
        env: Env,
        symbol: Symbol,
        circuit_open: bool,
    ) -> Result<(), GuardError> {
        require_admin(&env)?;
        let key = GuardDataKey::Policy(symbol.clone());
        let mut policy: AssetGuardPolicy = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(GuardError::AssetNotConfigured)?;
        policy.circuit_open = circuit_open;
        env.storage().persistent().set(&key, &policy);
        env.storage()
            .persistent()
            .extend_ttl(&key, BUMP_THRESHOLD, BUMP_TO);
        extend_instance(&env);

        CircuitToggled {
            symbol,
            circuit_open,
        }
        .publish(&env);
        Ok(())
    }

    pub fn get_policy(env: Env, symbol: Symbol) -> Option<AssetGuardPolicy> {
        env.storage().persistent().get(&GuardDataKey::Policy(symbol))
    }

    pub fn get_sources(env: Env, symbol: Symbol) -> Vec<OracleSourceConfig> {
        env.storage()
            .persistent()
            .get(&GuardDataKey::Sources(symbol))
            .unwrap_or_else(|| Vec::new(&env))
    }

    pub fn evaluate_price(env: Env, symbol: Symbol) -> Result<GuardQuote, GuardError> {
        let policy: AssetGuardPolicy = env
            .storage()
            .persistent()
            .get(&GuardDataKey::Policy(symbol.clone()))
            .ok_or(GuardError::AssetNotConfigured)?;
        if policy.circuit_open {
            return Err(GuardError::CircuitBreakerOpen);
        }

        let sources: Vec<OracleSourceConfig> = env
            .storage()
            .persistent()
            .get(&GuardDataKey::Sources(symbol.clone()))
            .unwrap_or_else(|| Vec::new(&env));

        let now = env.ledger().timestamp();
        let mut prices = [0_i128; MAX_SOURCES_PER_ASSET];
        let mut count: usize = 0;

        for source in sources.iter() {
            if !source.enabled || count >= MAX_SOURCES_PER_ASSET {
                continue;
            }
            if let Some((price_7d, ts)) = read_source_price(&env, &symbol, &source) {
                if price_7d > 0 && is_fresh(ts, now, policy.max_staleness_secs) {
                    prices[count] = price_7d;
                    count += 1;
                }
            }
        }

        if (count as u32) < policy.min_quorum || count == 0 {
            return Err(GuardError::InsufficientOracleQuorum);
        }

        // Insertion sort over at most 5 readings.
        for i in 1..count {
            let val = prices[i];
            let mut j = i;
            while j > 0 && prices[j - 1] > val {
                prices[j] = prices[j - 1];
                j -= 1;
            }
            prices[j] = val;
        }

        let min_price_7d = prices[0];
        let max_price_7d = prices[count - 1];
        let median_price_7d = if count % 2 == 1 {
            prices[count / 2]
        } else {
            let sum = prices[count / 2 - 1]
                .checked_add(prices[count / 2])
                .ok_or(GuardError::MathOverflow)?;
            sum / 2
        };

        if median_price_7d <= 0 {
            return Err(GuardError::InvalidPrice);
        }

        let spread_num = I256::from_i128(&env, max_price_7d - min_price_7d)
            .checked_mul(&I256::from_i128(&env, 10_000))
            .ok_or(GuardError::MathOverflow)?;
        let spread_i128 = spread_num
            .checked_div(&I256::from_i128(&env, median_price_7d))
            .ok_or(GuardError::MathOverflow)?
            .to_i128()
            .ok_or(GuardError::MathOverflow)?;
        let spread_bps = u32::try_from(spread_i128).map_err(|_| GuardError::MathOverflow)?;

        if spread_bps > policy.max_deviation_bps {
            return Err(GuardError::PriceDeviationTooHigh);
        }

        Ok(GuardQuote {
            symbol,
            median_price_7d,
            min_price_7d,
            max_price_7d,
            spread_bps,
            active_sources: count as u32,
            evaluated_at: now,
        })
    }

    pub fn quote_usd_value(
        env: Env,
        symbol: Symbol,
        token_amount: i128,
    ) -> Result<i128, GuardError> {
        if token_amount < 0 {
            return Err(GuardError::NegativeAmount);
        }
        let policy: AssetGuardPolicy = env
            .storage()
            .persistent()
            .get(&GuardDataKey::Policy(symbol.clone()))
            .ok_or(GuardError::AssetNotConfigured)?;
        let quote = Self::evaluate_price(env.clone(), symbol)?;
        if token_amount == 0 {
            return Ok(0);
        }

        let token_scale = 10_i128
            .checked_pow(policy.asset_decimals)
            .ok_or(GuardError::MathOverflow)?;
        let prod = I256::from_i128(&env, token_amount)
            .checked_mul(&I256::from_i128(&env, quote.median_price_7d))
            .ok_or(GuardError::MathOverflow)?;
        let usd_7d = prod
            .checked_div(&I256::from_i128(&env, token_scale))
            .ok_or(GuardError::MathOverflow)?
            .to_i128()
            .ok_or(GuardError::MathOverflow)?;
        Ok(usd_7d)
    }
}

fn require_admin(env: &Env) -> Result<(), GuardError> {
    let admin: Address = env
        .storage()
        .instance()
        .get(&GuardDataKey::Admin)
        .ok_or(GuardError::NotInitialized)?;
    admin.require_auth();
    Ok(())
}

fn extend_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(BUMP_THRESHOLD, BUMP_TO);
}

fn is_fresh(ts: u64, now: u64, max_staleness_secs: u64) -> bool {
    if ts > now {
        ts - now <= MAX_FUTURE_SKEW_SECS
    } else {
        now - ts <= max_staleness_secs
    }
}

fn scale_to_7d(price: i128, remote_decimals: u32) -> Option<i128> {
    if price <= 0 || remote_decimals > 24 {
        return None;
    }
    if remote_decimals == PRICE_DECIMALS {
        Some(price)
    } else if remote_decimals > PRICE_DECIMALS {
        let factor = 10_i128.checked_pow(remote_decimals - PRICE_DECIMALS)?;
        Some(price / factor)
    } else {
        let factor = 10_i128.checked_pow(PRICE_DECIMALS - remote_decimals)?;
        price.checked_mul(factor)
    }
}

fn read_source_price(
    env: &Env,
    symbol: &Symbol,
    source: &OracleSourceConfig,
) -> Option<(i128, u64)> {
    match source.kind {
        OracleKind::PushFeed => {
            let reading: PushedReading = env
                .storage()
                .persistent()
                .get(&GuardDataKey::PushedPrice(symbol.clone(), source.source_id))?;
            Some((reading.price_7d, reading.timestamp))
        }
        OracleKind::Sep40Reflector => {
            let dec_res = env.try_invoke_contract::<u32, soroban_sdk::Error>(
                &source.contract_addr,
                &Symbol::new(env, "decimals"),
                Vec::new(env),
            );
            let Ok(Ok(remote_decimals)) = dec_res else {
                return None;
            };
            let asset = Sep40Asset::Other(source.remote_symbol.clone());
            let price_res = env.try_invoke_contract::<Option<Sep40PriceData>, soroban_sdk::Error>(
                &source.contract_addr,
                &Symbol::new(env, "lastprice"),
                vec![env, asset.into_val(env)],
            );
            let Ok(Ok(Some(data))) = price_res else {
                return None;
            };
            let normalized = scale_to_7d(data.price, remote_decimals)?;
            Some((normalized, data.timestamp))
        }
        OracleKind::RedStoneFeed => {
            let dec_res = env.try_invoke_contract::<u64, soroban_sdk::Error>(
                &source.contract_addr,
                &Symbol::new(env, "decimals"),
                Vec::new(env),
            );
            let Ok(Ok(remote_decimals_u64)) = dec_res else {
                return None;
            };
            let remote_decimals = u32::try_from(remote_decimals_u64).ok()?;
            let data_res = env.try_invoke_contract::<RedStonePriceData, soroban_sdk::Error>(
                &source.contract_addr,
                &Symbol::new(env, "read_price_data"),
                Vec::new(env),
            );
            let Ok(Ok(data)) = data_res else {
                return None;
            };
            let raw_u128 = data.price.to_u128()?;
            let raw_i128 = i128::try_from(raw_u128).ok()?;
            let normalized = scale_to_7d(raw_i128, remote_decimals)?;
            let ts = if data.write_timestamp > 100_000_000_000 {
                data.write_timestamp / 1000
            } else {
                data.write_timestamp
            };
            Some((normalized, ts))
        }
    }
}

#[cfg(test)]
mod test;
