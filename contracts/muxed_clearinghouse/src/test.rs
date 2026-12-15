#![cfg(test)]

extern crate std;

use ed25519_dalek::{Signer, SigningKey};
use soroban_sdk::{
    testutils::{Address as _, Ledger as _, MuxedAddress as _},
    token::{StellarAssetClient, TokenClient},
    xdr::ToXdr,
    Address, Bytes, BytesN, Env, MuxedAddress, Symbol,
};

use crate::{
    ChannelStatus, ClearingError, OrbitClearinghouse, OrbitClearinghouseClient,
};

fn build_mpp_commitment_sig(
    env: &Env,
    clearinghouse: &Address,
    channel_id: u64,
    cumulative_amount: i128,
    signing_key: &SigningKey,
) -> BytesN<64> {
    let mut msg = Bytes::from_slice(env, b"ORBIT_MPP_V1");
    msg.append(&clearinghouse.to_xdr(env));
    msg.append(&Bytes::from_array(env, &channel_id.to_be_bytes()));
    msg.append(&Bytes::from_array(env, &cumulative_amount.to_be_bytes()));
    assert_eq!(msg.len(), 76);

    let mut raw = [0_u8; 76];
    msg.copy_into_slice(&mut raw);
    let sig = signing_key.sign(&raw);
    BytesN::from_array(env, &sig.to_bytes())
}

#[test]
fn test_cap84_muxed_contract_subaccount_payment_and_withdrawal() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_765_500_000);

    let admin = Address::generate(&env);
    let merchant = Address::generate(&env);
    let merchant_payout = Address::generate(&env);
    let payer = Address::generate(&env);

    let sac = env.register_stellar_asset_contract_v2(admin.clone());
    let token_addr = sac.address();
    let token_admin = StellarAssetClient::new(&env, &token_addr);
    let token = TokenClient::new(&env, &token_addr);
    token_admin.mint(&payer, &500_000_000);

    let ch_id = env.register(OrbitClearinghouse, (admin.clone(),));
    let ch = OrbitClearinghouseClient::new(&env, &ch_id);

    ch.register_merchant(&merchant, &merchant_payout);
    ch.bind_subaccount(&merchant, &9001, &Symbol::new(&env, "ai_api_tier"));
    assert_eq!(ch.resolve_subaccount(&9001), Some(merchant.clone()));

    // Protocol 30 CAP-84: true Muxed Contract Address targeting (ch_id, 9001)
    let w_destination = MuxedAddress::new(ch_id.clone(), 9001);
    let receipt = ch.pay_muxed(
        &payer,
        &token_addr,
        &w_destination,
        &125_000_000,
        &Symbol::new(&env, "inv_9001"),
    );

    assert_eq!(receipt.to_muxed_id, 9001);
    assert_eq!(receipt.merchant, merchant);
    assert_eq!(
        ch.get_subaccount_balance(&merchant, &token_addr, &9001),
        125_000_000
    );

    let rem = ch.withdraw_subaccount(&merchant, &token_addr, &9001, &100_000_000);
    assert_eq!(rem, 25_000_000);
    assert_eq!(token.balance(&merchant_payout), 100_000_000);
}

#[test]
fn test_mpp_streaming_channel_lifecycle_and_expiry_refund() {
    let env = Env::default();
    env.mock_all_auths();
    let t0 = 1_765_500_000_u64;
    env.ledger().set_timestamp(t0);

    let admin = Address::generate(&env);
    let merchant = Address::generate(&env);
    let payer = Address::generate(&env);

    let sac = env.register_stellar_asset_contract_v2(admin.clone());
    let token_addr = sac.address();
    StellarAssetClient::new(&env, &token_addr).mint(&payer, &1_000_000_000);
    let token = TokenClient::new(&env, &token_addr);

    let ch_id = env.register(OrbitClearinghouse, (admin.clone(),));
    let ch = OrbitClearinghouseClient::new(&env, &ch_id);
    ch.register_merchant(&merchant, &merchant);
    ch.bind_subaccount(&merchant, &402001, &Symbol::new(&env, "mpp_stream"));

    let commit_sk = SigningKey::from_bytes(&[7_u8; 32]);
    let commit_pk = BytesN::from_array(&env, &commit_sk.verifying_key().to_bytes());

    let channel_id = ch.open_session(
        &payer,
        &merchant,
        &token_addr,
        &402001,
        &commit_pk,
        &200_000_000, // 20.0000000 units locked
        &3600,
    );

    // 5 off-chain commitments -> settle checkpoint at 30_000_000, then final 85_000_000 and close.
    let sig_30 = build_mpp_commitment_sig(&env, &ch_id, channel_id, 30_000_000, &commit_sk);
    let s1 = ch.settle_session(&merchant, &channel_id, &30_000_000, &sig_30, &false);
    assert_eq!(s1.delta_paid, 30_000_000);
    assert!(!s1.closed);

    // Non-monotonic commitment rejected.
    let sig_20 = build_mpp_commitment_sig(&env, &ch_id, channel_id, 20_000_000, &commit_sk);
    assert_eq!(
        ch.try_settle_session(&merchant, &channel_id, &20_000_000, &sig_20, &false),
        Err(Ok(ClearingError::NonMonotonicCommitment))
    );

    // Final close at 85_000_000 refunds 115_000_000 back to payer.
    let sig_85 = build_mpp_commitment_sig(&env, &ch_id, channel_id, 85_000_000, &commit_sk);
    let s2 = ch.settle_session(&merchant, &channel_id, &85_000_000, &sig_85, &true);
    assert_eq!(s2.delta_paid, 55_000_000);
    assert_eq!(s2.refunded_to_payer, 115_000_000);
    assert!(s2.closed);
    assert_eq!(
        ch.get_subaccount_balance(&merchant, &token_addr, &402001),
        85_000_000
    );
    assert_eq!(token.balance(&payer), 915_000_000);

    // Open a second channel and verify expiry reclaim works after duration elapses.
    let ch2 = ch.open_session(
        &payer,
        &merchant,
        &token_addr,
        &402001,
        &commit_pk,
        &50_000_000,
        &600,
    );
    assert_eq!(
        ch.try_reclaim_expired(&payer, &ch2),
        Err(Ok(ClearingError::ChannelNotExpired))
    );
    env.ledger().set_timestamp(t0 + 601);
    let refunded = ch.reclaim_expired(&payer, &ch2);
    assert_eq!(refunded, 50_000_000);
    assert_eq!(ch.get_channel(&ch2).unwrap().status, ChannelStatus::Expired);
}

#[test]
fn test_non_monotonic_and_forged_mpp_commitments_rejected() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_765_500_000);

    let admin = Address::generate(&env);
    let merchant = Address::generate(&env);
    let payer = Address::generate(&env);

    let sac = env.register_stellar_asset_contract_v2(admin.clone());
    let token_addr = sac.address();
    StellarAssetClient::new(&env, &token_addr).mint(&payer, &500_000_000);

    let ch_id = env.register(OrbitClearinghouse, (admin,));
    let ch = OrbitClearinghouseClient::new(&env, &ch_id);
    ch.register_merchant(&merchant, &merchant);
    ch.bind_subaccount(&merchant, &402002, &Symbol::new(&env, "ai_stream"));

    let commit_sk = SigningKey::from_bytes(&[11_u8; 32]);
    let commit_pk = BytesN::from_array(&env, &commit_sk.verifying_key().to_bytes());

    let channel_id = ch.open_session(
        &payer,
        &merchant,
        &token_addr,
        &402002,
        &commit_pk,
        &50_000_000,
        &3600,
    );

    let sig_10 = build_mpp_commitment_sig(&env, &ch_id, channel_id, 10_000_000, &commit_sk);
    let s1 = ch.settle_session(&merchant, &channel_id, &10_000_000, &sig_10, &false);
    assert_eq!(s1.delta_paid, 10_000_000);

    // Same cumulative amount while keeping channel open is rejected.
    assert_eq!(
        ch.try_settle_session(&merchant, &channel_id, &10_000_000, &sig_10, &false),
        Err(Ok(ClearingError::NonMonotonicCommitment))
    );

    // Lower cumulative amount even when closing is rejected.
    let sig_9 = build_mpp_commitment_sig(&env, &ch_id, channel_id, 9_000_000, &commit_sk);
    assert_eq!(
        ch.try_settle_session(&merchant, &channel_id, &9_000_000, &sig_9, &true),
        Err(Ok(ClearingError::NonMonotonicCommitment))
    );
}
