#![cfg(test)]

extern crate std;

use ed25519_dalek::{Signer as EdSigner, SigningKey as EdSigningKey};
use ml_dsa::{ExpandedSigningKey, MlDsa65};
use soroban_sdk::{
    auth::{ContractContext, CustomAccountInterface, Context},
    contract, contractimpl,
    testutils::{Address as _, Ledger as _, MuxedAddress as _},
    token::{StellarAssetClient, TokenClient},
    vec,
    xdr::{
        ScErrorCode, ScErrorType, SorobanAddressCredentials, SorobanAddressCredentialsWithDelegates,
        SorobanAuthorizationEntry, SorobanAuthorizedFunction, SorobanAuthorizedInvocation,
        SorobanCredentials, SorobanDelegateSignature, VecM,
    },
    Address, BytesN, Env, Error, IntoVal, MuxedAddress, Symbol, TryFromVal, Vec,
};

use crate::{
    AgentSessionPolicy, OrbitAuthSig, OrbitPqTreasury, OrbitPqTreasuryClient, TreasuryError,
    ML_DSA_65_PK_LEN, ML_DSA_65_SIG_LEN, PQ_CONTEXT,
};

// Mock PriceGuard matching OrbitPriceGuard::quote_usd_value(symbol, amount)
#[contract]
pub struct MockPriceGuard;

#[contractimpl]
impl MockPriceGuard {
    pub fn set_price(env: Env, price_7d: i128) {
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "price"), &price_7d);
    }

    pub fn set_fail(env: Env, fail: bool) {
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "fail"), &fail);
    }

    pub fn quote_usd_value(env: Env, _symbol: Symbol, token_amount: i128) -> i128 {
        let fail: bool = env
            .storage()
            .instance()
            .get(&Symbol::new(&env, "fail"))
            .unwrap_or(false);
        if fail {
            panic!("circuit breaker open");
        }
        let price_7d: i128 = env
            .storage()
            .instance()
            .get(&Symbol::new(&env, "price"))
            .unwrap_or(5_000_000); // $0.50 default
        (token_amount * price_7d) / 10_000_000
    }
}

// Mock Clearinghouse implementing resolve_subaccount + pay_muxed
#[contract]
pub struct MockClearinghouse;

#[contractimpl]
impl MockClearinghouse {
    pub fn bind_sub(env: Env, sub_id: u64, merchant: Address) {
        env.storage().instance().set(&sub_id, &merchant);
    }

    pub fn resolve_subaccount(env: Env, subaccount_id: u64) -> Option<Address> {
        env.storage().instance().get(&subaccount_id)
    }

    pub fn pay_muxed(
        env: Env,
        payer: Address,
        token: Address,
        _destination: MuxedAddress,
        amount: i128,
        _invoice_ref: Symbol,
    ) {
        payer.require_auth();
        TokenClient::new(&env, &token).transfer(&payer, env.current_contract_address(), &amount);
    }
}

// Minimal CAP-71 Delegate Signer Account that always approves
#[contract]
pub struct DelegateVerifierAccount;

#[contractimpl]
impl CustomAccountInterface for DelegateVerifierAccount {
    type Signature = ();
    type Error = TreasuryError;

    #[allow(non_snake_case)]
    fn __check_auth(
        _env: Env,
        _signature_payload: soroban_sdk::crypto::Hash<32>,
        _signature: (),
        _auth_contexts: Vec<Context>,
    ) -> Result<(), TreasuryError> {
        Ok(())
    }
}

fn pq_keypair(seed: u8) -> ExpandedSigningKey<MlDsa65> {
    ExpandedSigningKey::from_seed(&[seed; 32].into())
}

fn sign_pq(
    env: &Env,
    sk: &ExpandedSigningKey<MlDsa65>,
    payload: &BytesN<32>,
    context: &[u8],
) -> soroban_sdk::Val {
    let sig = sk
        .sign_deterministic(payload.to_array().as_slice(), context)
        .unwrap();
    let bytes = BytesN::<ML_DSA_65_SIG_LEN>::from_array(env, &sig.encode().into());
    OrbitAuthSig::PqGuardian(bytes).into_val(env)
}

fn sign_agent(env: &Env, sk: &EdSigningKey, payload: &BytesN<32>) -> soroban_sdk::Val {
    let pk = BytesN::<32>::from_array(env, &sk.verifying_key().to_bytes());
    let sig = BytesN::<64>::from_array(env, &sk.sign(&payload.to_array()).to_bytes());
    OrbitAuthSig::AgentSession(pk, sig).into_val(env)
}

struct Harness<'a> {
    env: Env,
    treasury_id: Address,
    client: OrbitPqTreasuryClient<'a>,
    guard_id: Address,
    token_id: Address,
    merchant: Address,
    pq_sk: ExpandedSigningKey<MlDsa65>,
    agent_sk: EdSigningKey,
    agent_pk: BytesN<32>,
}

fn setup_harness<'a>(env: &'a Env) -> Harness<'a> {
    env.mock_all_auths();
    env.ledger().set_timestamp(1_765_500_000);

    let admin = Address::generate(env);
    let merchant = Address::generate(env);

    let guard_id = env.register(MockPriceGuard, ());
    let token_sac = env.register_stellar_asset_contract_v2(admin.clone());
    let token_id = token_sac.address();

    let pq_sk = pq_keypair(42);
    let pq_pk = BytesN::<ML_DSA_65_PK_LEN>::from_array(env, &pq_sk.verifying_key().encode().into());

    let treasury_id = env.register(OrbitPqTreasury, (pq_pk, guard_id.clone()));
    let client = OrbitPqTreasuryClient::new(env, &treasury_id);

    StellarAssetClient::new(env, &token_id).mint(&treasury_id, &5_000_000_000);

    client.register_token(&token_id, &Symbol::new(env, "XLM"));
    client.set_merchant(&merchant, &true);

    let agent_sk = EdSigningKey::from_bytes(&[9_u8; 32]);
    let agent_pk = BytesN::<32>::from_array(env, &agent_sk.verifying_key().to_bytes());

    client.upsert_agent(
        &agent_pk,
        &AgentSessionPolicy {
            label: Symbol::new(env, "claude_bot"),
            daily_usd_limit_7d: 500_000_000, // $50.00 / day
            max_tx_usd_7d: 200_000_000,      // $20.00 / tx
            expires_at: 1_765_600_000,
            active: true,
        },
    );

    Harness {
        env: env.clone(),
        treasury_id,
        client,
        guard_id,
        token_id,
        merchant,
        pq_sk,
        agent_sk,
        agent_pk,
    }
}

#[test]
fn test_pq_guardian_mldsa65_verifies_and_rejects_forgery() {
    let env = Env::default();
    let h = setup_harness(&env);
    let payload = BytesN::from_array(&h.env, &[0xAB_u8; 32]);

    let admin_ctx = vec![
        &h.env,
        Context::Contract(ContractContext {
            contract: h.treasury_id.clone(),
            fn_name: Symbol::new(&h.env, "set_frozen"),
            args: vec![&h.env, true.into_val(&h.env)],
        }),
    ];

    // Valid ML-DSA-65 signature succeeds even for admin contexts.
    assert_eq!(
        h.env.try_invoke_contract_check_auth::<TreasuryError>(
            &h.treasury_id,
            &payload,
            sign_pq(&h.env, &h.pq_sk, &payload, PQ_CONTEXT),
            &admin_ctx,
        ),
        Ok(())
    );

    // Wrong FIPS 204 context traps inside CAP-87 host crypto verification.
    let invalid_sig_err = Error::from_type_and_code(ScErrorType::Crypto, ScErrorCode::InvalidInput);
    assert_eq!(
        h.env.try_invoke_contract_check_auth::<Error>(
            &h.treasury_id,
            &payload,
            sign_pq(&h.env, &h.pq_sk, &payload, b"wrong-context"),
            &admin_ctx,
        ),
        Err(Ok(invalid_sig_err))
    );

    // 1-bit flipped signature traps inside host crypto verification.
    let mut forged = h
        .pq_sk
        .sign_deterministic(payload.to_array().as_slice(), PQ_CONTEXT)
        .unwrap()
        .encode();
    forged[100] ^= 0x01;
    let forged_sig = OrbitAuthSig::PqGuardian(BytesN::<ML_DSA_65_SIG_LEN>::from_array(
        &h.env,
        &forged.into(),
    ));
    assert_eq!(
        h.env.try_invoke_contract_check_auth::<Error>(
            &h.treasury_id,
            &payload,
            forged_sig.into_val(&h.env),
            &admin_ctx,
        ),
        Err(Ok(invalid_sig_err))
    );
}

#[test]
fn test_agent_bounded_spend_and_security_blocks() {
    let env = Env::default();
    let h = setup_harness(&env);
    let payload = BytesN::from_array(&h.env, &[0x11_u8; 32]);

    // 30 XLM at $0.50 = $15.00 (within $20/tx and $50/day).
    let valid_ctx = vec![
        &h.env,
        Context::Contract(ContractContext {
            contract: h.token_id.clone(),
            fn_name: Symbol::new(&h.env, "transfer"),
            args: vec![
                &h.env,
                h.treasury_id.clone().into_val(&h.env),
                h.merchant.clone().into_val(&h.env),
                300_000_000_i128.into_val(&h.env),
            ],
        }),
    ];
    assert_eq!(
        h.env.try_invoke_contract_check_auth::<TreasuryError>(
            &h.treasury_id,
            &payload,
            sign_agent(&h.env, &h.agent_sk, &payload),
            &valid_ctx,
        ),
        Ok(())
    );

    // 42 XLM at $0.50 = $21.00 -> exceeds $20/tx limit.
    let over_tx_ctx = vec![
        &h.env,
        Context::Contract(ContractContext {
            contract: h.token_id.clone(),
            fn_name: Symbol::new(&h.env, "transfer"),
            args: vec![
                &h.env,
                h.treasury_id.clone().into_val(&h.env),
                h.merchant.clone().into_val(&h.env),
                420_000_000_i128.into_val(&h.env),
            ],
        }),
    ];
    assert_eq!(
        h.env.try_invoke_contract_check_auth::<TreasuryError>(
            &h.treasury_id,
            &payload,
            sign_agent(&h.env, &h.agent_sk, &payload),
            &over_tx_ctx,
        ),
        Err(Ok(TreasuryError::PerTxUsdLimitExceeded))
    );

    // Agent trying approve() backdoor -> blocked.
    let approve_ctx = vec![
        &h.env,
        Context::Contract(ContractContext {
            contract: h.token_id.clone(),
            fn_name: Symbol::new(&h.env, "approve"),
            args: vec![
                &h.env,
                h.treasury_id.clone().into_val(&h.env),
                h.merchant.clone().into_val(&h.env),
                100_i128.into_val(&h.env),
                999_999_u32.into_val(&h.env),
            ],
        }),
    ];
    assert_eq!(
        h.env.try_invoke_contract_check_auth::<TreasuryError>(
            &h.treasury_id,
            &payload,
            sign_agent(&h.env, &h.agent_sk, &payload),
            &approve_ctx,
        ),
        Err(Ok(TreasuryError::DisallowedFunction))
    );

    // Agent trying self-admin call -> blocked (PqRequiredForAdmin).
    let admin_ctx = vec![
        &h.env,
        Context::Contract(ContractContext {
            contract: h.treasury_id.clone(),
            fn_name: Symbol::new(&h.env, "set_frozen"),
            args: vec![&h.env, true.into_val(&h.env)],
        }),
    ];
    assert_eq!(
        h.env.try_invoke_contract_check_auth::<TreasuryError>(
            &h.treasury_id,
            &payload,
            sign_agent(&h.env, &h.agent_sk, &payload),
            &admin_ctx,
        ),
        Err(Ok(TreasuryError::PqRequiredForAdmin))
    );

    // Agent sending to unapproved merchant -> UnapprovedMerchant.
    let stranger = Address::generate(&h.env);
    let stranger_ctx = vec![
        &h.env,
        Context::Contract(ContractContext {
            contract: h.token_id.clone(),
            fn_name: Symbol::new(&h.env, "transfer"),
            args: vec![
                &h.env,
                h.treasury_id.clone().into_val(&h.env),
                stranger.into_val(&h.env),
                10_000_000_i128.into_val(&h.env),
            ],
        }),
    ];
    assert_eq!(
        h.env.try_invoke_contract_check_auth::<TreasuryError>(
            &h.treasury_id,
            &payload,
            sign_agent(&h.env, &h.agent_sk, &payload),
            &stranger_ctx,
        ),
        Err(Ok(TreasuryError::UnapprovedMerchant))
    );

    // Circuit breaker open on PriceGuard -> OracleValuationFailed.
    MockPriceGuardClient::new(&h.env, &h.guard_id).set_fail(&true);
    assert_eq!(
        h.env.try_invoke_contract_check_auth::<TreasuryError>(
            &h.treasury_id,
            &payload,
            sign_agent(&h.env, &h.agent_sk, &payload),
            &valid_ctx,
        ),
        Err(Ok(TreasuryError::OracleValuationFailed))
    );
    MockPriceGuardClient::new(&h.env, &h.guard_id).set_fail(&false);

    // Accumulate daily spend until $50 daily cap trips ($15 + $15 + $15 = $45 ok, next $15 fails).
    for _ in 0..2 {
        assert_eq!(
            h.env.try_invoke_contract_check_auth::<TreasuryError>(
                &h.treasury_id,
                &payload,
                sign_agent(&h.env, &h.agent_sk, &payload),
                &valid_ctx,
            ),
            Ok(())
        );
    }
    assert_eq!(
        h.env.try_invoke_contract_check_auth::<TreasuryError>(
            &h.treasury_id,
            &payload,
            sign_agent(&h.env, &h.agent_sk, &payload),
            &valid_ctx,
        ),
        Err(Ok(TreasuryError::DailyUsdLimitExceeded))
    );

    // Next UTC day resets daily bucket.
    h.env.ledger().set_timestamp(1_765_500_000 + 86_400);
    assert_eq!(
        h.env.try_invoke_contract_check_auth::<TreasuryError>(
            &h.treasury_id,
            &payload,
            sign_agent(&h.env, &h.agent_sk, &payload),
            &valid_ctx,
        ),
        Ok(())
    );

    // Expired session -> AgentSessionExpired.
    h.env.ledger().set_timestamp(1_765_600_001);
    assert_eq!(
        h.env.try_invoke_contract_check_auth::<TreasuryError>(
            &h.treasury_id,
            &payload,
            sign_agent(&h.env, &h.agent_sk, &payload),
            &valid_ctx,
        ),
        Err(Ok(TreasuryError::AgentSessionExpired))
    );
    let _ = &h.agent_pk;
}

#[test]
fn test_router_cap84_muxed_w_address_and_cap71_delegation() {
    let env = Env::default();
    let h = setup_harness(&env);

    let router_id = h.env.register(MockClearinghouse, ());
    MockClearinghouseClient::new(&h.env, &router_id).bind_sub(&777, &h.merchant);
    h.client.set_router(&router_id, &true);
    h.client.set_router_subaccount(&router_id, &777, &true);

    let delegate_id = h.env.register(DelegateVerifierAccount, ());
    h.client.upsert_delegate(
        &delegate_id,
        &AgentSessionPolicy {
            label: Symbol::new(&h.env, "cap71_key"),
            daily_usd_limit_7d: 300_000_000, // $30
            max_tx_usd_7d: 150_000_000,      // $15
            expires_at: 1_765_600_000,
            active: true,
        },
    );

    // Verify CAP-84 W... muxed clearinghouse call + transfer paired context works under agent auth.
    let w_dest = MuxedAddress::new(router_id.clone(), 777);
    let payload = BytesN::from_array(&h.env, &[0x55_u8; 32]);
    let paired_ctx = vec![
        &h.env,
        Context::Contract(ContractContext {
            contract: router_id.clone(),
            fn_name: Symbol::new(&h.env, "pay_muxed"),
            args: vec![
                &h.env,
                h.treasury_id.clone().into_val(&h.env),
                h.token_id.clone().into_val(&h.env),
                w_dest.clone().into_val(&h.env),
                200_000_000_i128.into_val(&h.env),
                Symbol::new(&h.env, "inv_777").into_val(&h.env),
            ],
        }),
        Context::Contract(ContractContext {
            contract: h.token_id.clone(),
            fn_name: Symbol::new(&h.env, "transfer"),
            args: vec![
                &h.env,
                h.treasury_id.clone().into_val(&h.env),
                router_id.clone().into_val(&h.env),
                200_000_000_i128.into_val(&h.env),
            ],
        }),
    ];
    assert_eq!(
        h.env.try_invoke_contract_check_auth::<TreasuryError>(
            &h.treasury_id,
            &payload,
            sign_agent(&h.env, &h.agent_sk, &payload),
            &paired_ctx,
        ),
        Ok(())
    );

    // Raw transfer to router WITHOUT pay_muxed/open_session is blocked.
    let raw_router_transfer = vec![
        &h.env,
        Context::Contract(ContractContext {
            contract: h.token_id.clone(),
            fn_name: Symbol::new(&h.env, "transfer"),
            args: vec![
                &h.env,
                h.treasury_id.clone().into_val(&h.env),
                router_id.clone().into_val(&h.env),
                100_000_000_i128.into_val(&h.env),
            ],
        }),
    ];
    assert_eq!(
        h.env.try_invoke_contract_check_auth::<TreasuryError>(
            &h.treasury_id,
            &payload,
            sign_agent(&h.env, &h.agent_sk, &payload),
            &raw_router_transfer,
        ),
        Err(Ok(TreasuryError::DisallowedFunction))
    );

    // Full end-to-end CAP-71 AddressWithDelegates transaction calling MockClearinghouse::pay_muxed!
    let to_sc = |v: soroban_sdk::Val| -> soroban_sdk::xdr::ScVal {
        soroban_sdk::xdr::ScVal::try_from_val(&h.env, &v).unwrap()
    };
    let treasury_sc_addr: soroban_sdk::xdr::ScAddress = (&h.treasury_id).into();
    let delegate_sc_addr: soroban_sdk::xdr::ScAddress = (&delegate_id).into();

    h.env.set_auths(&[SorobanAuthorizationEntry {
        credentials: SorobanCredentials::AddressWithDelegates(
            SorobanAddressCredentialsWithDelegates {
                address_credentials: SorobanAddressCredentials {
                    address: treasury_sc_addr,
                    nonce: 1,
                    signature_expiration_ledger: 1000,
                    signature: to_sc(OrbitAuthSig::DelegatedPolicy.into_val(&h.env)),
                },
                delegates: std::vec![SorobanDelegateSignature {
                    address: delegate_sc_addr,
                    signature: soroban_sdk::xdr::ScVal::Void,
                    nested_delegates: VecM::default(),
                }]
                .try_into()
                .unwrap(),
            },
        ),
        root_invocation: SorobanAuthorizedInvocation {
            function: SorobanAuthorizedFunction::ContractFn(
                soroban_sdk::xdr::InvokeContractArgs {
                    contract_address: (&router_id).into(),
                    function_name: "pay_muxed".try_into().unwrap(),
                    args: std::vec![
                        to_sc(h.treasury_id.clone().into_val(&h.env)),
                        to_sc(h.token_id.clone().into_val(&h.env)),
                        to_sc(w_dest.clone().into_val(&h.env)),
                        to_sc(100_000_000_i128.into_val(&h.env)),
                        to_sc(Symbol::new(&h.env, "cap71").into_val(&h.env)),
                    ]
                    .try_into()
                    .unwrap(),
                },
            ),
            sub_invocations: std::vec![SorobanAuthorizedInvocation {
                function: SorobanAuthorizedFunction::ContractFn(
                    soroban_sdk::xdr::InvokeContractArgs {
                        contract_address: (&h.token_id).into(),
                        function_name: "transfer".try_into().unwrap(),
                        args: std::vec![
                            to_sc(h.treasury_id.clone().into_val(&h.env)),
                            to_sc(router_id.clone().into_val(&h.env)),
                            to_sc(100_000_000_i128.into_val(&h.env)),
                        ]
                        .try_into()
                        .unwrap(),
                    },
                ),
                sub_invocations: VecM::default(),
            }]
            .try_into()
            .unwrap(),
        },
    }]);

    MockClearinghouseClient::new(&h.env, &router_id).pay_muxed(
        &h.treasury_id,
        &h.token_id,
        &w_dest,
        &100_000_000,
        &Symbol::new(&h.env, "cap71"),
    );

    assert_eq!(TokenClient::new(&h.env, &h.token_id).balance(&router_id), 100_000_000);
}

#[test]
fn test_emergency_freeze_blocks_agent_until_pq_guardian_unfreezes() {
    let env = Env::default();
    let h = setup_harness(&env);
    let payload = BytesN::from_array(&h.env, &[0x77_u8; 32]);

    let agent_transfer_ctx = vec![
        &h.env,
        Context::Contract(ContractContext {
            contract: h.token_id.clone(),
            fn_name: Symbol::new(&h.env, "transfer"),
            args: vec![
                &h.env,
                h.treasury_id.clone().into_val(&h.env),
                h.merchant.clone().into_val(&h.env),
                100_000_000_i128.into_val(&h.env),
            ],
        }),
    ];

    // Freeze via Tier 1 governance
    let freeze_ctx = vec![
        &h.env,
        Context::Contract(ContractContext {
            contract: h.treasury_id.clone(),
            fn_name: Symbol::new(&h.env, "set_frozen"),
            args: vec![&h.env, true.into_val(&h.env)],
        }),
    ];
    assert_eq!(
        h.env.try_invoke_contract_check_auth::<TreasuryError>(
            &h.treasury_id,
            &payload,
            sign_pq(&h.env, &h.pq_sk, &payload, PQ_CONTEXT),
            &freeze_ctx,
        ),
        Ok(())
    );
    h.client.set_frozen(&true);
    assert!(h.client.get_summary().frozen);

    // Bounded agent transfer is rejected while frozen
    assert_eq!(
        h.env.try_invoke_contract_check_auth::<TreasuryError>(
            &h.treasury_id,
            &payload,
            sign_agent(&h.env, &h.agent_sk, &payload),
            &agent_transfer_ctx,
        ),
        Err(Ok(TreasuryError::TreasuryFrozen))
    );

    // Agent cannot unfreeze itself (frozen gate returns TreasuryFrozen first)
    let unfreeze_ctx = vec![
        &h.env,
        Context::Contract(ContractContext {
            contract: h.treasury_id.clone(),
            fn_name: Symbol::new(&h.env, "set_frozen"),
            args: vec![&h.env, false.into_val(&h.env)],
        }),
    ];
    assert_eq!(
        h.env.try_invoke_contract_check_auth::<TreasuryError>(
            &h.treasury_id,
            &payload,
            sign_agent(&h.env, &h.agent_sk, &payload),
            &unfreeze_ctx,
        ),
        Err(Ok(TreasuryError::TreasuryFrozen))
    );

    // Tier 1 ML-DSA-65 Guardian unfreezes and restores agent execution
    assert_eq!(
        h.env.try_invoke_contract_check_auth::<TreasuryError>(
            &h.treasury_id,
            &payload,
            sign_pq(&h.env, &h.pq_sk, &payload, PQ_CONTEXT),
            &unfreeze_ctx,
        ),
        Ok(())
    );
    h.client.set_frozen(&false);
    assert!(!h.client.get_summary().frozen);

    assert_eq!(
        h.env.try_invoke_contract_check_auth::<TreasuryError>(
            &h.treasury_id,
            &payload,
            sign_agent(&h.env, &h.agent_sk, &payload),
            &agent_transfer_ctx,
        ),
        Ok(())
    );
}
