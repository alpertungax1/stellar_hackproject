#![no_std]

use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contracterror, contractevent, contractimpl, contractmeta, contracttype,
    crypto::Hash,
    vec, Address, Bytes, BytesN, ContractExecutable, Env, IntoVal, MuxedAddress, Symbol,
    TryFromVal, Vec,
};

contractmeta!(key = "binver", val = "1.0.0");
contractmeta!(
    key = "project",
    val = "OrbitGuard Protocol 30 Post-Quantum Hybrid AI Treasury"
);

pub const ML_DSA_65_PK_LEN: usize = 1952;
pub const ML_DSA_65_SIG_LEN: usize = 3309;
pub const PQ_CONTEXT: &[u8] = b"orbitguard-pq:v1";

const DAY_IN_LEDGERS: u32 = 17_280;
const BUMP_THRESHOLD: u32 = 30 * DAY_IN_LEDGERS;
const BUMP_TO: u32 = 120 * DAY_IN_LEDGERS;
const SECONDS_PER_DAY: u64 = 86_400;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum TreasuryError {
    NotInitialized = 1,
    TreasuryFrozen = 2,
    PqRequiredForAdmin = 3,
    UnsupportedAuthContext = 4,
    AgentNotFoundOrInactive = 5,
    AgentSessionExpired = 6,
    DisallowedFunction = 7,
    UnapprovedToken = 8,
    UnapprovedMerchant = 9,
    NegativeOrZeroSpend = 10,
    PerTxUsdLimitExceeded = 11,
    DailyUsdLimitExceeded = 12,
    OracleValuationFailed = 13,
    InsufficientDelegates = 14,
    UnknownDelegate = 15,
    InvalidPolicy = 16,
    MathOverflow = 17,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum OrbitAuthSig {
    PqGuardian(BytesN<ML_DSA_65_SIG_LEN>),
    AgentSession(BytesN<32>, BytesN<64>),
    DelegatedPolicy,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AgentSessionPolicy {
    pub label: Symbol,
    pub daily_usd_limit_7d: i128,
    pub max_tx_usd_7d: i128,
    pub expires_at: u64,
    pub active: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TreasurySummary {
    pub price_guard: Address,
    pub frozen: bool,
    pub tx_count: u64,
    pub total_agent_settled_usd_7d: i128,
    pub pq_key_fingerprint: BytesN<32>,
}

#[contracttype]
#[derive(Clone)]
pub enum TreasuryDataKey {
    PqPublicKey,
    PriceGuard,
    Frozen,
    TxCount,
    TotalAgentUsd,
    Agent(BytesN<32>),
    AgentDailyUsd(BytesN<32>, u64),
    Delegate(Address),
    DelegateDailyUsd(Address, u64),
    ApprovedToken(Address),
    AllowedMerchant(Address),
    AllowedRouter(Address),
    AllowedRouterSubaccount(Address, u64),
}

enum SpendTracker {
    Agent(BytesN<32>),
    Delegate(Address),
}

#[contractevent]
pub struct AgentPolicyUpdated {
    #[topic]
    pub agent_key: BytesN<32>,
    pub label: Symbol,
    pub daily_usd_limit_7d: i128,
    pub max_tx_usd_7d: i128,
    pub active: bool,
}

#[contractevent]
pub struct TreasuryFrozenEvent {
    pub frozen: bool,
}

#[contractevent]
pub struct AgentSpendRecorded {
    #[topic]
    pub day_bucket: u64,
    pub usd_7d: i128,
}

#[contract]
pub struct OrbitPqTreasury;

#[contractimpl]
impl OrbitPqTreasury {
    pub fn __constructor(env: Env, pq_public_key: BytesN<ML_DSA_65_PK_LEN>, price_guard: Address) {
        env.storage()
            .instance()
            .set(&TreasuryDataKey::PqPublicKey, &pq_public_key);
        env.storage()
            .instance()
            .set(&TreasuryDataKey::PriceGuard, &price_guard);
        env.storage()
            .instance()
            .set(&TreasuryDataKey::Frozen, &false);
        env.storage()
            .instance()
            .set(&TreasuryDataKey::TxCount, &0_u64);
        env.storage()
            .instance()
            .set(&TreasuryDataKey::TotalAgentUsd, &0_i128);
        extend_instance(&env);
    }

    pub fn rotate_pq_key(
        env: Env,
        new_pq_public_key: BytesN<ML_DSA_65_PK_LEN>,
    ) -> Result<(), TreasuryError> {
        env.current_contract_address().require_auth();
        env.storage()
            .instance()
            .set(&TreasuryDataKey::PqPublicKey, &new_pq_public_key);
        extend_instance(&env);
        Ok(())
    }

    pub fn set_frozen(env: Env, frozen: bool) -> Result<(), TreasuryError> {
        env.current_contract_address().require_auth();
        env.storage()
            .instance()
            .set(&TreasuryDataKey::Frozen, &frozen);
        extend_instance(&env);
        TreasuryFrozenEvent { frozen }.publish(&env);
        Ok(())
    }

    pub fn set_price_guard(env: Env, price_guard: Address) -> Result<(), TreasuryError> {
        env.current_contract_address().require_auth();
        env.storage()
            .instance()
            .set(&TreasuryDataKey::PriceGuard, &price_guard);
        extend_instance(&env);
        Ok(())
    }

    pub fn register_token(
        env: Env,
        token: Address,
        oracle_symbol: Symbol,
    ) -> Result<(), TreasuryError> {
        env.current_contract_address().require_auth();
        let key = TreasuryDataKey::ApprovedToken(token);
        env.storage().persistent().set(&key, &oracle_symbol);
        env.storage()
            .persistent()
            .extend_ttl(&key, BUMP_THRESHOLD, BUMP_TO);
        extend_instance(&env);
        Ok(())
    }

    pub fn set_merchant(env: Env, merchant: Address, allowed: bool) -> Result<(), TreasuryError> {
        env.current_contract_address().require_auth();
        let key = TreasuryDataKey::AllowedMerchant(merchant);
        if allowed {
            env.storage().persistent().set(&key, &true);
            env.storage()
                .persistent()
                .extend_ttl(&key, BUMP_THRESHOLD, BUMP_TO);
        } else {
            env.storage().persistent().remove(&key);
        }
        extend_instance(&env);
        Ok(())
    }

    pub fn set_router(env: Env, router: Address, allowed: bool) -> Result<(), TreasuryError> {
        env.current_contract_address().require_auth();
        let key = TreasuryDataKey::AllowedRouter(router);
        if allowed {
            env.storage().persistent().set(&key, &true);
            env.storage()
                .persistent()
                .extend_ttl(&key, BUMP_THRESHOLD, BUMP_TO);
        } else {
            env.storage().persistent().remove(&key);
        }
        extend_instance(&env);
        Ok(())
    }

    pub fn set_router_subaccount(
        env: Env,
        router: Address,
        subaccount_id: u64,
        allowed: bool,
    ) -> Result<(), TreasuryError> {
        env.current_contract_address().require_auth();
        let key = TreasuryDataKey::AllowedRouterSubaccount(router, subaccount_id);
        if allowed {
            env.storage().persistent().set(&key, &true);
            env.storage()
                .persistent()
                .extend_ttl(&key, BUMP_THRESHOLD, BUMP_TO);
        } else {
            env.storage().persistent().remove(&key);
        }
        extend_instance(&env);
        Ok(())
    }

    pub fn upsert_agent(
        env: Env,
        agent_key: BytesN<32>,
        policy: AgentSessionPolicy,
    ) -> Result<(), TreasuryError> {
        env.current_contract_address().require_auth();
        if policy.daily_usd_limit_7d <= 0
            || policy.max_tx_usd_7d <= 0
            || policy.max_tx_usd_7d > policy.daily_usd_limit_7d
        {
            return Err(TreasuryError::InvalidPolicy);
        }
        let key = TreasuryDataKey::Agent(agent_key.clone());
        env.storage().persistent().set(&key, &policy);
        env.storage()
            .persistent()
            .extend_ttl(&key, BUMP_THRESHOLD, BUMP_TO);
        extend_instance(&env);

        AgentPolicyUpdated {
            agent_key,
            label: policy.label,
            daily_usd_limit_7d: policy.daily_usd_limit_7d,
            max_tx_usd_7d: policy.max_tx_usd_7d,
            active: policy.active,
        }
        .publish(&env);
        Ok(())
    }

    pub fn revoke_agent(env: Env, agent_key: BytesN<32>) -> Result<(), TreasuryError> {
        env.current_contract_address().require_auth();
        let key = TreasuryDataKey::Agent(agent_key.clone());
        let mut policy: AgentSessionPolicy = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(TreasuryError::AgentNotFoundOrInactive)?;
        policy.active = false;
        env.storage().persistent().set(&key, &policy);
        env.storage()
            .persistent()
            .extend_ttl(&key, BUMP_THRESHOLD, BUMP_TO);
        extend_instance(&env);

        AgentPolicyUpdated {
            agent_key,
            label: policy.label,
            daily_usd_limit_7d: policy.daily_usd_limit_7d,
            max_tx_usd_7d: policy.max_tx_usd_7d,
            active: false,
        }
        .publish(&env);
        Ok(())
    }

    pub fn upsert_delegate(
        env: Env,
        delegate: Address,
        policy: AgentSessionPolicy,
    ) -> Result<(), TreasuryError> {
        env.current_contract_address().require_auth();
        if policy.daily_usd_limit_7d <= 0
            || policy.max_tx_usd_7d <= 0
            || policy.max_tx_usd_7d > policy.daily_usd_limit_7d
        {
            return Err(TreasuryError::InvalidPolicy);
        }
        let key = TreasuryDataKey::Delegate(delegate);
        env.storage().persistent().set(&key, &policy);
        env.storage()
            .persistent()
            .extend_ttl(&key, BUMP_THRESHOLD, BUMP_TO);
        extend_instance(&env);
        Ok(())
    }

    pub fn upgrade(env: Env, new_wasm_hash: BytesN<32>) -> Result<(), TreasuryError> {
        env.current_contract_address().require_auth();
        env.deployer()
            .update_current_contract(ContractExecutable::Wasm(new_wasm_hash));
        Ok(())
    }

    pub fn get_summary(env: Env) -> Result<TreasurySummary, TreasuryError> {
        let pq_pk: BytesN<ML_DSA_65_PK_LEN> = env
            .storage()
            .instance()
            .get(&TreasuryDataKey::PqPublicKey)
            .ok_or(TreasuryError::NotInitialized)?;
        let price_guard: Address = env
            .storage()
            .instance()
            .get(&TreasuryDataKey::PriceGuard)
            .ok_or(TreasuryError::NotInitialized)?;
        let frozen: bool = env
            .storage()
            .instance()
            .get(&TreasuryDataKey::Frozen)
            .unwrap_or(false);
        let tx_count: u64 = env
            .storage()
            .instance()
            .get(&TreasuryDataKey::TxCount)
            .unwrap_or(0);
        let total_agent_settled_usd_7d: i128 = env
            .storage()
            .instance()
            .get(&TreasuryDataKey::TotalAgentUsd)
            .unwrap_or(0);
        let pq_bytes: Bytes = pq_pk.into();
        let pq_key_fingerprint: BytesN<32> = env.crypto().sha256(&pq_bytes).into();

        Ok(TreasurySummary {
            price_guard,
            frozen,
            tx_count,
            total_agent_settled_usd_7d,
            pq_key_fingerprint,
        })
    }

    pub fn get_pq_public_key(env: Env) -> Result<BytesN<ML_DSA_65_PK_LEN>, TreasuryError> {
        env.storage()
            .instance()
            .get(&TreasuryDataKey::PqPublicKey)
            .ok_or(TreasuryError::NotInitialized)
    }

    pub fn get_agent_policy(env: Env, agent_key: BytesN<32>) -> Option<AgentSessionPolicy> {
        env.storage()
            .persistent()
            .get(&TreasuryDataKey::Agent(agent_key))
    }

    pub fn get_agent_daily_spend(env: Env, agent_key: BytesN<32>, day_bucket: u64) -> i128 {
        env.storage()
            .persistent()
            .get(&TreasuryDataKey::AgentDailyUsd(agent_key, day_bucket))
            .unwrap_or(0)
    }

    pub fn is_merchant_allowed(env: Env, merchant: Address) -> bool {
        env.storage()
            .persistent()
            .get(&TreasuryDataKey::AllowedMerchant(merchant))
            .unwrap_or(false)
    }

    pub fn is_router_allowed(env: Env, router: Address) -> bool {
        env.storage()
            .persistent()
            .get(&TreasuryDataKey::AllowedRouter(router))
            .unwrap_or(false)
    }
}

#[contractimpl]
impl CustomAccountInterface for OrbitPqTreasury {
    type Signature = OrbitAuthSig;
    type Error = TreasuryError;

    #[allow(non_snake_case)]
    fn __check_auth(
        env: Env,
        signature_payload: Hash<32>,
        signature: Self::Signature,
        auth_contexts: Vec<Context>,
    ) -> Result<(), Self::Error> {
        match signature {
            OrbitAuthSig::PqGuardian(pq_sig) => {
                let pq_pk: BytesN<ML_DSA_65_PK_LEN> = env
                    .storage()
                    .instance()
                    .get(&TreasuryDataKey::PqPublicKey)
                    .ok_or(TreasuryError::NotInitialized)?;
                let context = Bytes::from_slice(&env, PQ_CONTEXT);
                // Traps with Error(Crypto, InvalidInput) if ML-DSA-65 verification fails.
                env.crypto().ml_dsa_65_verify(
                    &pq_pk,
                    &signature_payload.into(),
                    &pq_sig,
                    &context,
                );
                increment_tx_count(&env);
                extend_instance(&env);
                Ok(())
            }
            OrbitAuthSig::AgentSession(agent_pk, ed_sig) => {
                if is_frozen(&env) {
                    return Err(TreasuryError::TreasuryFrozen);
                }
                let policy: AgentSessionPolicy = env
                    .storage()
                    .persistent()
                    .get(&TreasuryDataKey::Agent(agent_pk.clone()))
                    .ok_or(TreasuryError::AgentNotFoundOrInactive)?;
                if !policy.active {
                    return Err(TreasuryError::AgentNotFoundOrInactive);
                }
                if env.ledger().timestamp() > policy.expires_at {
                    return Err(TreasuryError::AgentSessionExpired);
                }

                env.crypto()
                    .ed25519_verify(&agent_pk, &signature_payload.into(), &ed_sig);

                enforce_bounded_policy(&env, &auth_contexts, &policy, SpendTracker::Agent(agent_pk))
            }
            OrbitAuthSig::DelegatedPolicy => {
                if is_frozen(&env) {
                    return Err(TreasuryError::TreasuryFrozen);
                }
                let delegates = env.custom_account().get_delegated_signers();
                if delegates.is_empty() {
                    return Err(TreasuryError::InsufficientDelegates);
                }

                let now = env.ledger().timestamp();
                let mut primary_policy: Option<(Address, AgentSessionPolicy)> = None;

                for delegate in delegates.iter() {
                    let policy: AgentSessionPolicy = env
                        .storage()
                        .persistent()
                        .get(&TreasuryDataKey::Delegate(delegate.clone()))
                        .ok_or(TreasuryError::UnknownDelegate)?;
                    if !policy.active {
                        return Err(TreasuryError::UnknownDelegate);
                    }
                    if now > policy.expires_at {
                        return Err(TreasuryError::AgentSessionExpired);
                    }
                    if primary_policy.is_none() {
                        primary_policy = Some((delegate.clone(), policy));
                    }
                }

                for delegate in delegates.iter() {
                    env.custom_account().delegate_auth(&delegate);
                }

                let (primary_addr, policy) =
                    primary_policy.ok_or(TreasuryError::InsufficientDelegates)?;
                enforce_bounded_policy(
                    &env,
                    &auth_contexts,
                    &policy,
                    SpendTracker::Delegate(primary_addr),
                )
            }
        }
    }
}

fn is_frozen(env: &Env) -> bool {
    env.storage()
        .instance()
        .get(&TreasuryDataKey::Frozen)
        .unwrap_or(false)
}

fn extend_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(BUMP_THRESHOLD, BUMP_TO);
}

fn increment_tx_count(env: &Env) {
    let tx_count: u64 = env
        .storage()
        .instance()
        .get(&TreasuryDataKey::TxCount)
        .unwrap_or(0_u64)
        .saturating_add(1);
    env.storage()
        .instance()
        .set(&TreasuryDataKey::TxCount, &tx_count);
}

fn enforce_bounded_policy(
    env: &Env,
    auth_contexts: &Vec<Context>,
    policy: &AgentSessionPolicy,
    tracker: SpendTracker,
) -> Result<(), TreasuryError> {
    if auth_contexts.is_empty() {
        return Err(TreasuryError::UnsupportedAuthContext);
    }

    let curr_contract = env.current_contract_address();
    let price_guard: Address = env
        .storage()
        .instance()
        .get(&TreasuryDataKey::PriceGuard)
        .ok_or(TreasuryError::NotInitialized)?;

    let transfer_fn = Symbol::new(env, "transfer");
    let pay_muxed_fn = Symbol::new(env, "pay_muxed");
    let open_session_fn = Symbol::new(env, "open_session");

    let mut batch_usd_total: i128 = 0;
    let mut saw_router_transfer = false;
    let mut saw_verified_router_call = false;

    for context in auth_contexts.iter() {
        let c = match context {
            Context::Contract(ctx) => ctx,
            Context::CreateContractHostFn(_) | Context::CreateContractWithCtorHostFn(_) => {
                return Err(TreasuryError::UnsupportedAuthContext);
            }
        };

        if c.contract == curr_contract {
            return Err(TreasuryError::PqRequiredForAdmin);
        }

        if c.fn_name == transfer_fn {
            let oracle_symbol: Symbol = env
                .storage()
                .persistent()
                .get(&TreasuryDataKey::ApprovedToken(c.contract.clone()))
                .ok_or(TreasuryError::UnapprovedToken)?;

            let dest_val = c.args.get(1).ok_or(TreasuryError::DisallowedFunction)?;
            let dest_muxed = MuxedAddress::try_from_val(env, &dest_val)
                .map_err(|_| TreasuryError::DisallowedFunction)?;
            let dest_addr = dest_muxed.address();

            let is_router: bool = env
                .storage()
                .persistent()
                .get(&TreasuryDataKey::AllowedRouter(dest_addr.clone()))
                .unwrap_or(false);
            let is_merchant: bool = env
                .storage()
                .persistent()
                .get(&TreasuryDataKey::AllowedMerchant(dest_addr))
                .unwrap_or(false);

            if is_router {
                saw_router_transfer = true;
            } else if !is_merchant {
                return Err(TreasuryError::UnapprovedMerchant);
            }

            let amount_val = c.args.get(2).ok_or(TreasuryError::DisallowedFunction)?;
            let amount: i128 =
                i128::try_from_val(env, &amount_val).map_err(|_| TreasuryError::DisallowedFunction)?;
            if amount <= 0 {
                return Err(TreasuryError::NegativeOrZeroSpend);
            }

            let quote_res = env.try_invoke_contract::<i128, soroban_sdk::Error>(
                &price_guard,
                &Symbol::new(env, "quote_usd_value"),
                vec![env, oracle_symbol.into_val(env), amount.into_val(env)],
            );
            let Ok(Ok(usd_val)) = quote_res else {
                return Err(TreasuryError::OracleValuationFailed);
            };
            if usd_val < 0 {
                return Err(TreasuryError::OracleValuationFailed);
            }
            if usd_val > policy.max_tx_usd_7d {
                return Err(TreasuryError::PerTxUsdLimitExceeded);
            }

            batch_usd_total = batch_usd_total
                .checked_add(usd_val)
                .ok_or(TreasuryError::MathOverflow)?;
        } else {
            let is_router: bool = env
                .storage()
                .persistent()
                .get(&TreasuryDataKey::AllowedRouter(c.contract.clone()))
                .unwrap_or(false);
            if !is_router {
                return Err(TreasuryError::DisallowedFunction);
            }

            if c.fn_name == pay_muxed_fn {
                // pay_muxed(payer, token, destination: MuxedAddress, amount, invoice_ref)
                let dest_val = c.args.get(2).ok_or(TreasuryError::DisallowedFunction)?;
                let destination = MuxedAddress::try_from_val(env, &dest_val)
                    .map_err(|_| TreasuryError::DisallowedFunction)?;
                let dest_addr = destination.address();

                if dest_addr == c.contract {
                    let sub_id = destination.id().ok_or(TreasuryError::UnapprovedMerchant)?;
                    let sub_allowed: bool = env
                        .storage()
                        .persistent()
                        .get(&TreasuryDataKey::AllowedRouterSubaccount(
                            c.contract.clone(),
                            sub_id,
                        ))
                        .unwrap_or(false);
                    if !sub_allowed {
                        return Err(TreasuryError::UnapprovedMerchant);
                    }
                } else {
                    let allowed: bool = env
                        .storage()
                        .persistent()
                        .get(&TreasuryDataKey::AllowedMerchant(dest_addr))
                        .unwrap_or(false);
                    if !allowed {
                        return Err(TreasuryError::UnapprovedMerchant);
                    }
                }
                saw_verified_router_call = true;
            } else if c.fn_name == open_session_fn {
                // open_session(payer, merchant, token, subaccount_id, commitment_key, deposit, duration_secs)
                let merchant_val = c.args.get(1).ok_or(TreasuryError::DisallowedFunction)?;
                let merchant = Address::try_from_val(env, &merchant_val)
                    .map_err(|_| TreasuryError::DisallowedFunction)?;
                let allowed: bool = env
                    .storage()
                    .persistent()
                    .get(&TreasuryDataKey::AllowedMerchant(merchant))
                    .unwrap_or(false);
                if !allowed {
                    return Err(TreasuryError::UnapprovedMerchant);
                }
                saw_verified_router_call = true;
            } else {
                return Err(TreasuryError::DisallowedFunction);
            }
        }
    }

    if saw_router_transfer && !saw_verified_router_call {
        return Err(TreasuryError::DisallowedFunction);
    }

    let day_bucket = env.ledger().timestamp() / SECONDS_PER_DAY;
    let spend_key = match tracker {
        SpendTracker::Agent(pk) => TreasuryDataKey::AgentDailyUsd(pk, day_bucket),
        SpendTracker::Delegate(addr) => TreasuryDataKey::DelegateDailyUsd(addr, day_bucket),
    };
    let already_spent: i128 = env.storage().persistent().get(&spend_key).unwrap_or(0);
    let new_daily = already_spent
        .checked_add(batch_usd_total)
        .ok_or(TreasuryError::MathOverflow)?;
    if new_daily > policy.daily_usd_limit_7d {
        return Err(TreasuryError::DailyUsdLimitExceeded);
    }

    env.storage().persistent().set(&spend_key, &new_daily);
    env.storage()
        .persistent()
        .extend_ttl(&spend_key, BUMP_THRESHOLD, BUMP_TO);

    let total_usd: i128 = env
        .storage()
        .instance()
        .get(&TreasuryDataKey::TotalAgentUsd)
        .unwrap_or(0);
    let next_total = total_usd
        .checked_add(batch_usd_total)
        .ok_or(TreasuryError::MathOverflow)?;
    env.storage()
        .instance()
        .set(&TreasuryDataKey::TotalAgentUsd, &next_total);

    increment_tx_count(env);
    extend_instance(env);

    AgentSpendRecorded {
        day_bucket,
        usd_7d: batch_usd_total,
    }
    .publish(env);

    Ok(())
}

#[cfg(test)]
mod test;
